// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareUltraLowStart } from '../src/player/ultra-low-start';

function setup(ranges = [[18, 22.5]], align = true) {
  vi.useFakeTimers();
  const video = document.createElement('video');
  video.autoplay = true;
  video.currentTime = 19.5;
  Object.defineProperties(video, {
    readyState: { value: 3 },
    buffered: { value: {
      length: ranges.length,
      start: (i: number) => ranges[i][0],
      end: (i: number) => ranges[i][1],
    } },
  });
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  const hls = { hasEnoughToStart: true, liveSyncPosition: 19.5 as number | null };
  const blocked = vi.fn();
  const start = prepareUltraLowStart(video, hls, () => align, blocked);
  const ready = () => video.dispatchEvent(new Event('canplay'));
  return { video, play, hls, start, ready, blocked };
}

afterEach(() => vi.useRealTimers());

describe('initial ultra-low live playback', () => {
  it.each([true, false])('waits for contiguous buffer without a target (alignment %s)', align => {
    const ranges = [[18, 20.03], [22, 30]];
    const { video, play, hls, ready } = setup(ranges, align);
    if (align) hls.liveSyncPosition = null;
    ready();
    vi.advanceTimersByTime(600);
    expect(play).not.toHaveBeenCalled();
    ranges[0][1] = 21;
    video.dispatchEvent(new Event('progress'));
    expect(play).toHaveBeenCalledOnce();
    expect(video.currentTime).toBe(19.5);
  });

  it('uses the updated position before play and ignores subsequent appends', async () => {
    const { video, play, hls, start, ready } = setup();
    expect(video.autoplay).toBe(false);
    hls.liveSyncPosition = 21.5;
    play.mockImplementationOnce(async () => {
      expect(video.currentTime).toBe(21.25);
      expect(video.style.opacity).toBe('0');
    });
    ready();
    await play.mock.results[0].value;
    expect(video.style.opacity).toBe('');
    expect(video.autoplay).toBe(true);
    hls.liveSyncPosition = 22;
    start.check();
    ready();
    expect(play).toHaveBeenCalledTimes(1);
    expect(video.currentTime).toBe(21.25);
    expect(video.playbackRate).toBe(1);
  });

  it('waits for the initial HLS seek and a progressive append', () => {
    const ranges = [[18, 20]];
    const { video, play, hls, start, ready } = setup(ranges);
    hls.hasEnoughToStart = false;
    ready();
    hls.hasEnoughToStart = true;
    hls.liveSyncPosition = 20;
    start.check();
    expect(play).not.toHaveBeenCalled();
    ranges[0][1] = 21.5;
    video.dispatchEvent(new Event('progress'));
    expect(video.currentTime).toBe(20);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('caps the wait and leaves a reserve without crossing a buffer gap', () => {
    const { video, play, hls, ready } = setup([[18, 20.7], [21, 24]]);
    hls.liveSyncPosition = 21.5;
    ready();
    vi.advanceTimersByTime(2499);
    expect(play).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(video.currentTime).toBe(19.5);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it.each([null, NaN])('starts immediately without seeking for target %s', target => {
    const { video, play, hls, ready } = setup();
    hls.liveSyncPosition = target;
    ready();
    expect(video.currentTime).toBe(19.5);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending start when the session is replaced', () => {
    const { video, play, hls, start, ready } = setup();
    hls.hasEnoughToStart = false;
    ready();
    start.cancel();
    ready();
    vi.advanceTimersByTime(3000);
    expect(play).not.toHaveBeenCalled();
    expect(video.autoplay).toBe(true);
    expect(video.style.opacity).toBe('');
  });

  it('leaves manual playback alone', () => {
    const { video, play, hls, ready } = setup();
    video.dispatchEvent(new Event('play'));
    hls.liveSyncPosition = 21.5;
    ready();
    expect(play).not.toHaveBeenCalled();
    expect(video.currentTime).toBe(19.5);
  });

  it('reveals the player if autoplay is denied', async () => {
    const { video, play, ready, blocked } = setup();
    play.mockRejectedValueOnce(new Error('denied'));
    ready();
    await Promise.resolve();
    await Promise.resolve();
    expect(blocked).toHaveBeenCalledOnce();
    expect(video.style.opacity).toBe('');
  });
});

describe('initial ultra-low live edge', () => {
  it.each([18, 19.7])('starts 1.5 seconds behind the buffered edge for target %s', target => {
    const { video, play, hls, ready } = setup();
    hls.liveSyncPosition = target;
    ready();
    expect(video.currentTime).toBe(21);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
