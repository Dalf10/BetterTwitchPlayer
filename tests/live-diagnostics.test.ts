// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { readDiagnostics, traceLiveStart } from '../src/player/live-diagnostics';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps negative PDT, sync offset and independent buffer readings', () => {
  vi.useFakeTimers();
  const video = document.createElement('video');
  video.currentTime = 5;
  Object.defineProperty(video, 'buffered', { value: {
    length: 2, start: (i: number) => [3, 6][i], end: (i: number) => [5.625, 9][i],
  } });
  const hls = {
    playingDate: new Date(Date.now() + 450), liveSyncPosition: 4, latency: 2,
    mainForwardBufferInfo: { start: 3, end: 9, len: 4, bufferedIndex: 0, nextStart: undefined },
  };
  expect(readDiagnostics(video, hls, true)).toMatchObject({
    pdtLatency: -0.45, hlsLatency: 2, syncDelta: 1, videoBuffer: 0.625, hlsBuffer: 4,
  });
  expect(readDiagnostics(video, hls, false)).toMatchObject({
    pdtLatency: null, hlsLatency: null, syncDelta: null,
  });
  expect(readDiagnostics(video, null, true).hlsBuffer).toBeNull();
});

it('distinguishes startup, completed waits and an unfinished wait on backup', () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const video = document.createElement('video');
  Object.defineProperty(video, 'paused', { value: false });
  const trace = traceLiveStart(video, () => null, 'ultra-low',
    () => ({ adSwap: true, prefetchDisabled: true }));
  video.dispatchEvent(new Event('waiting'));
  vi.advanceTimersByTime(200);
  video.dispatchEvent(new Event('playing'));
  trace.append();
  video.dispatchEvent(new Event('waiting'));
  vi.advanceTimersByTime(1200);
  trace.append();
  video.dispatchEvent(new Event('playing'));
  video.dispatchEvent(new Event('waiting'));
  vi.advanceTimersByTime(500);
  trace.stop();
  const { rows, summary } = JSON.parse(log.mock.calls[0][1]);
  expect(rows[0].adSwap).toBe(true);
  expect(summary).toMatchObject({ firstPlayingMs: 200, rebufferMs: [1200], openWaitMs: 500, maxAppendGapMs: 1200 });
});

it('counts seek waits after playback starts, including an open wait, without doubling totals', () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const video = document.createElement('video');
  Object.defineProperties(video, { paused: { value: false }, seeking: { value: true } });
  const trace = traceLiveStart(video, () => null, 'ultra-low');
  const emit = (event: string) => video.dispatchEvent(new Event(event));
  emit('waiting');
  emit('playing');
  emit('seeking');
  emit('waiting');
  vi.advanceTimersByTime(2447);
  emit('seeked');
  vi.advanceTimersByTime(1);
  emit('playing');
  emit('waiting');
  vi.advanceTimersByTime(100);
  trace.stop();
  expect(JSON.parse(log.mock.calls[0][1]).summary).toMatchObject({
    rebufferMs: [2448], seekRebufferMs: [2448], openWaitMs: 100, openWaitDuringSeek: true,
  });
});

it('logs once after 30s and detaches observers without changing playback', () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const video = document.createElement('video');
  const trace = traceLiveStart(video, () => null, 'ultra-low');
  video.dispatchEvent(new Event('waiting'));
  video.dispatchEvent(new Event('stalled'));
  vi.advanceTimersByTime(29999);
  expect(log).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  video.dispatchEvent(new Event('waiting'));
  trace.stop();
  expect(log).toHaveBeenCalledTimes(1);
  expect(trace.counts).toEqual({ waiting: 1, stalled: 1, seek: null });
  const { rows } = JSON.parse(log.mock.calls[0][1]);
  expect(rows[3]).toMatchObject({ event: 'sample', ms: 250 });
  expect(rows.at(-1)).toMatchObject({ event: 'end', ms: 30000 });
  expect(vi.getTimerCount()).toBe(0);
  trace.adEvent('ad-return-buffered', { sn: 10 });
  expect(log.mock.calls[1][0]).toBe('[BTP ad-swap]');
  expect(JSON.parse(log.mock.calls[1][1])).toMatchObject({ event: 'ad-return-buffered', sn: 10 });
  expect(video.currentTime).toBe(0);
  expect(video.paused).toBe(true);
});
