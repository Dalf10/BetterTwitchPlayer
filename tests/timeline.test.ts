// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { TimelineState } from '../src/shared/types';
import {
  computeTimelineGeometry,
  formatDuration,
  formatRelativeOffset,
  HybridTimeline,
  ratioToEpochMs,
} from '../src/ui/timeline';
import {
  parseTwitchStoryboardInfo,
  pickLowestVideoVariantUrl,
  resolveStoryboardFrame,
  TimelinePreviewProvider,
} from '../src/player/storyboard-preview';

function makeTimelineState(overrides: Partial<TimelineState> = {}): TimelineState {
  return {
    mode: 'live',
    isLiveEdge: true,
    paused: false,
    currentEpochMs: 1_000_300_000,
    liveEdgeEpochMs: 1_000_300_000,
    timelineStartEpochMs: 1_000_000_000,
    localBufferStartEpochMs: 1_000_000_000,
    localBufferEndEpochMs: 1_000_300_000,
    vodStartEpochMs: null,
    vodAvailable: false,
    latencySeconds: 2.5,
    playbackRate: 1,
    ...overrides,
  };
}

describe('formatDuration', () => {
  it('formats zero and sub-minute durations as MM:SS', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(5)).toBe('00:05');
    expect(formatDuration(65)).toBe('01:05');
    expect(formatDuration(59.9)).toBe('00:59');
  });

  it('formats durations of an hour or more as H:MM:SS', () => {
    expect(formatDuration(3600)).toBe('1:00:00');
    expect(formatDuration(3729)).toBe('1:02:09');
    expect(formatDuration(36000)).toBe('10:00:00');
  });

  it('handles negative and non-finite inputs safely', () => {
    expect(formatDuration(-10)).toBe('00:00');
    expect(formatDuration(Number.NaN)).toBe('00:00');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('00:00');
  });
});

describe('formatRelativeOffset', () => {
  it('returns LIVE when within the 4000ms snap threshold', () => {
    expect(formatRelativeOffset(0)).toBe('LIVE');
    expect(formatRelativeOffset(2500)).toBe('LIVE');
    expect(formatRelativeOffset(4000)).toBe('LIVE');
    expect(formatRelativeOffset(-500)).toBe('LIVE');
    expect(formatRelativeOffset(Number.NaN)).toBe('LIVE');
  });

  it('returns negative offset strings when more than 4000ms behind live', () => {
    expect(formatRelativeOffset(4500)).toBe('-00:04');
    expect(formatRelativeOffset(135_000)).toBe('-02:15');
    expect(formatRelativeOffset(3_910_000)).toBe('-1:05:10');
  });
});

describe('computeTimelineGeometry', () => {
  it('computes ratios for local-only DVR timeline', () => {
    const state = makeTimelineState({
      mode: 'local-dvr',
      isLiveEdge: false,
      timelineStartEpochMs: 1_000_000_000,
      localBufferStartEpochMs: 1_000_000_000,
      localBufferEndEpochMs: 1_000_300_000,
      currentEpochMs: 1_000_150_000,
      liveEdgeEpochMs: 1_000_300_000,
      vodAvailable: false,
      vodStartEpochMs: null,
    });

    const geo = computeTimelineGeometry(state);
    expect(geo.totalMs).toBe(300_000);
    expect(geo.playheadRatio).toBeCloseTo(0.5);
    expect(geo.localBufferStartRatio).toBe(0);
    expect(geo.localBufferEndRatio).toBe(1);
  });

  it('computes ratios for hybrid VOD + local DVR timeline', () => {
    // 1 hour total stream: VOD covers first 55 min, local DVR covers last 5 min
    const start = 1_000_000_000;
    const total = 3_600_000;
    const localStart = start + 3_300_000; // 55 min mark
    const liveEdge = start + total;
    const state = makeTimelineState({
      mode: 'vod-dvr',
      isLiveEdge: false,
      timelineStartEpochMs: start,
      vodStartEpochMs: start,
      vodAvailable: true,
      localBufferStartEpochMs: localStart,
      localBufferEndEpochMs: liveEdge,
      currentEpochMs: start + 1_800_000, // 30 min mark
      liveEdgeEpochMs: liveEdge,
    });

    const geo = computeTimelineGeometry(state);
    expect(geo.totalMs).toBe(3_600_000);
    expect(geo.playheadRatio).toBeCloseTo(0.5);
    expect(geo.localBufferStartRatio).toBeCloseTo(3_300_000 / 3_600_000);
    expect(geo.localBufferEndRatio).toBe(1);
  });

  it('clamps out-of-bounds ratios to [0, 1]', () => {
    const state = makeTimelineState({
      timelineStartEpochMs: 1000,
      liveEdgeEpochMs: 2000,
      currentEpochMs: 5000,
      localBufferStartEpochMs: 500,
      localBufferEndEpochMs: 3000,
    });

    const geo = computeTimelineGeometry(state);
    expect(geo.playheadRatio).toBe(1);
    expect(geo.localBufferStartRatio).toBe(0);
    expect(geo.localBufferEndRatio).toBe(1);
  });

  it('snaps playheadRatio to 1 when isLiveEdge is true', () => {
    const state = makeTimelineState({
      mode: 'live',
      isLiveEdge: true,
      timelineStartEpochMs: 1_000_000,
      liveEdgeEpochMs: 1_300_000,
      currentEpochMs: 1_290_000,
      localBufferStartEpochMs: 1_000_000,
      localBufferEndEpochMs: 1_300_000,
    });

    const geo = computeTimelineGeometry(state);
    expect(geo.playheadRatio).toBe(1);
  });

  it('handles zero-span timeline safely without NaN', () => {
    const state = makeTimelineState({
      timelineStartEpochMs: 1_000_000,
      liveEdgeEpochMs: 1_000_000,
      currentEpochMs: 1_000_000,
      localBufferStartEpochMs: 1_000_000,
      localBufferEndEpochMs: 1_000_000,
    });

    const geo = computeTimelineGeometry(state);
    expect(geo.totalMs).toBe(0);
    expect(geo.playheadRatio).toBe(0);
    expect(geo.localBufferStartRatio).toBe(0);
    expect(geo.localBufferEndRatio).toBe(0);
  });
});

describe('ratioToEpochMs', () => {
  it('maps normalized ratios to epoch milliseconds and clamps extremes', () => {
    const state = makeTimelineState({
      timelineStartEpochMs: 1_000_000,
      liveEdgeEpochMs: 1_100_000,
    });

    expect(ratioToEpochMs(0, state)).toBe(1_000_000);
    expect(ratioToEpochMs(0.25, state)).toBe(1_025_000);
    expect(ratioToEpochMs(1, state)).toBe(1_100_000);
    expect(ratioToEpochMs(-0.5, state)).toBe(1_000_000);
    expect(ratioToEpochMs(1.5, state)).toBe(1_100_000);
    expect(ratioToEpochMs(Number.NaN, state)).toBe(1_000_000);
  });
});

describe('HybridTimeline', () => {
  it('seeks to the expected epoch timestamp when clicked', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onSeekEpoch = vi.fn();

    const timeline = new HybridTimeline(container, onSeekEpoch);
    const state = makeTimelineState({
      timelineStartEpochMs: 1_000_000,
      liveEdgeEpochMs: 2_000_000,
      localBufferStartEpochMs: 1_700_000,
      localBufferEndEpochMs: 2_000_000,
      currentEpochMs: 2_000_000,
      vodAvailable: true,
      vodStartEpochMs: 1_000_000,
    });
    timeline.update(state);

    const track = container.querySelector('.btp-timeline-track') as HTMLElement;
    const root = container.querySelector('.btp-timeline') as HTMLElement;
    expect(track).not.toBeNull();
    expect(root).not.toBeNull();

    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 300,
      width: 200,
      top: 0,
      bottom: 10,
      height: 10,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });

    // Click at 25% of track (x = 150) -> 1_250_000
    root.dispatchEvent(new MouseEvent('click', { clientX: 150, bubbles: true }));
    expect(onSeekEpoch).toHaveBeenCalledTimes(1);
    expect(onSeekEpoch).toHaveBeenCalledWith(1_250_000);

    // Click at 100% of track (x = 300) -> 2_000_000
    root.dispatchEvent(new MouseEvent('click', { clientX: 300, bubbles: true }));
    expect(onSeekEpoch).toHaveBeenCalledTimes(2);
    expect(onSeekEpoch).toHaveBeenLastCalledWith(2_000_000);

    timeline.destroy();
    expect(container.querySelector('.btp-timeline')).toBeNull();
    container.remove();
  });

  it('shows VOD Live, Buffer locale, and LIVE tooltip badges on hover', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const timeline = new HybridTimeline(container, vi.fn());

    timeline.update(
      makeTimelineState({
        timelineStartEpochMs: 1_000_000,
        liveEdgeEpochMs: 2_000_000,
        localBufferStartEpochMs: 1_800_000,
        localBufferEndEpochMs: 2_000_000,
        vodAvailable: true,
        vodStartEpochMs: 1_000_000,
      })
    );

    const track = container.querySelector('.btp-timeline-track') as HTMLElement;
    const root = container.querySelector('.btp-timeline') as HTMLElement;
    const badge = container.querySelector('.btp-tooltip-badge') as HTMLElement;

    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 100,
      width: 100,
      top: 0,
      bottom: 10,
      height: 10,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Hover inside VOD range (50%)
    root.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, bubbles: true }));
    expect(badge.textContent).toBe('VOD Live');

    // Hover inside local buffer (85%)
    root.dispatchEvent(new MouseEvent('mousemove', { clientX: 85, bubbles: true }));
    expect(badge.textContent).toBe('Buffer locale');

    // Hover at live edge (100%)
    root.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, bubbles: true }));
    expect(badge.textContent).toBe('LIVE');

    timeline.destroy();
    container.remove();
  });

  it('parses Twitch storyboards, resolves sprite frames, and renders hover previews in HybridTimeline', () => {
    const infoJson = JSON.stringify([
      {
        quality: 'low',
        width: 110,
        height: 62,
        count: 100,
        rows: 5,
        cols: 5,
        interval: 10,
        images: ['low-0.jpg'],
      },
      {
        quality: 'medium',
        width: 220,
        height: 124,
        count: 60,
        rows: 5,
        cols: 5,
        interval: 10,
        images: ['med-0.jpg', 'med-1.jpg', 'med-2.jpg'],
      },
    ]);
    const infoUrl = 'https://vod-storyboards.twitch.tv/abc/storyboards/123-info.json';
    const spec = parseTwitchStoryboardInfo(infoJson, infoUrl);
    expect(spec).not.toBeNull();
    expect(spec?.sheets[0].url).toBe(
      'https://vod-storyboards.twitch.tv/abc/storyboards/med-0.jpg'
    );

    // Offset 275s -> frameIndex = 27 -> sheet 1 (med-1.jpg), indexInSheet = 2 -> row 0, col 2
    const frame = resolveStoryboardFrame(spec!, 275);
    expect(frame).toEqual({
      kind: 'sprite',
      url: 'https://vod-storyboards.twitch.tv/abc/storyboards/med-1.jpg',
      cols: 5,
      rows: 5,
      col: 2,
      row: 0,
    });

    const provider = new TimelinePreviewProvider();
    provider.setStoryboard(spec);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const timeline = new HybridTimeline(container, vi.fn());
    timeline.setPreviewResolver((hoverEpochMs, state) =>
      provider.resolvePreview(hoverEpochMs, state)
    );

    timeline.update(
      makeTimelineState({
        mode: 'vod-dvr',
        isStandaloneVod: true,
        isLiveEdge: false,
        timelineStartEpochMs: 0,
        liveEdgeEpochMs: 600_000,
        vodStartEpochMs: 0,
        vodAvailable: true,
      })
    );

    const track = container.querySelector('.btp-timeline-track') as HTMLElement;
    const root = container.querySelector('.btp-timeline') as HTMLElement;
    const previewEl = container.querySelector('.btp-tooltip-preview') as HTMLElement;
    expect(previewEl).not.toBeNull();

    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 100,
      width: 100,
      top: 0,
      bottom: 10,
      height: 10,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Hover at ~45.8% of 600s (~275s) -> displays med-1.jpg sprite frame
    root.dispatchEvent(new MouseEvent('mousemove', { clientX: 46, bubbles: true }));
    expect(previewEl.classList.contains('btp-visible')).toBe(true);
    expect(previewEl.style.backgroundImage).toContain('med-1.jpg');
    expect(previewEl.style.backgroundSize).toBe('500% 500%');

    // Clearing resolver hides preview
    timeline.setPreviewResolver(null);
    root.dispatchEvent(new MouseEvent('mousemove', { clientX: 46, bubbles: true }));
    expect(previewEl.classList.contains('btp-visible')).toBe(false);

    timeline.destroy();
    container.remove();
  });

  it('parses Twitch object sheet-list storyboards with millisecond intervals', () => {
    const infoJson = JSON.stringify({
      width: 160,
      height: 90,
      interval: 1000.0,
      images: [
        { file: '0-0.jpg', rows: 5, cols: 5, count: 25 },
        { file: '0-1.jpg', rows: 5, cols: 5, count: 25 },
      ],
    });
    const infoUrl =
      'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/999-info.json';
    const spec = parseTwitchStoryboardInfo(infoJson, infoUrl);
    expect(spec).not.toBeNull();
    expect(spec?.intervalSeconds).toBe(1);
    expect(spec?.totalCount).toBe(50);

    // Offset 27s -> frameIndex 27 -> second sheet (0-1.jpg), index 2 -> row 0, col 2
    const frame = resolveStoryboardFrame(spec!, 27);
    expect(frame).toEqual({
      kind: 'sprite',
      url: 'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/0-1.jpg',
      cols: 5,
      rows: 5,
      col: 2,
      row: 0,
    });
  });

  it('parses Twitch qualities timed-image storyboard format', () => {
    const infoJson = JSON.stringify({
      template:
        'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/1/%{quality}/%{index}.jpg',
      qualities: [
        {
          quality: 'trimmed',
          width: 80,
          height: 45,
          images: [{ path: 'marquee/0.jpg', start: 0, duration: 60000 }],
        },
        {
          quality: 'default',
          width: 160,
          height: 90,
          images: [
            { path: '0.jpg', start: 0, duration: 5000 },
            { path: '1.jpg', start: 5000, duration: 5000 },
          ],
        },
      ],
    });
    const infoUrl =
      'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/1/info.json';
    const spec = parseTwitchStoryboardInfo(infoJson, infoUrl);
    expect(spec).not.toBeNull();
    expect(spec?.timedImages).toHaveLength(2);

    expect(resolveStoryboardFrame(spec!, 2)).toEqual({
      kind: 'image',
      url: 'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/1/default/0.jpg',
    });
    expect(resolveStoryboardFrame(spec!, 7)).toEqual({
      kind: 'image',
      url: 'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/1/default/1.jpg',
    });
  });

  it('picks lowest video variant skipping audio_only and refreshes open timeline hover previews asynchronously', () => {
    const masterM3u8 = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=6500000,RESOLUTION=1920x1080,VIDEO="chunked"',
      'https://cdn.example.com/1080p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=120000,VIDEO="audio_only"',
      'https://cdn.example.com/audio.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160,VIDEO="160p30"',
      'https://cdn.example.com/160p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,VIDEO="720p60"',
      'https://cdn.example.com/720p.m3u8',
    ].join('\n');

    expect(pickLowestVideoVariantUrl(masterM3u8)).toBe(
      'https://cdn.example.com/160p.m3u8'
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const timeline = new HybridTimeline(container, vi.fn());
    let readyFrame: { kind: 'image'; url: string } | null = null;
    timeline.setPreviewResolver(() => readyFrame);
    timeline.update(
      makeTimelineState({
        mode: 'vod-dvr',
        isStandaloneVod: true,
        isLiveEdge: false,
        timelineStartEpochMs: 0,
        liveEdgeEpochMs: 100_000,
        vodStartEpochMs: 0,
        vodAvailable: true,
      })
    );

    const track = container.querySelector('.btp-timeline-track') as HTMLElement;
    const root = container.querySelector('.btp-timeline') as HTMLElement;
    const previewEl = container.querySelector('.btp-tooltip-preview') as HTMLElement;
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 100,
      width: 100,
      top: 0,
      bottom: 10,
      height: 10,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    root.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, bubbles: true }));
    expect(previewEl.classList.contains('btp-visible')).toBe(false);

    readyFrame = { kind: 'image', url: 'data:image/jpeg;base64,AAA' };
    timeline.refreshHoverPreview();
    expect(previewEl.classList.contains('btp-visible')).toBe(true);
    expect(previewEl.style.backgroundImage).toContain('data:image/jpeg;base64,AAA');

    timeline.destroy();
    container.remove();
  });

  it('preserves long-VOD storyboard intervals >= 100s, supports columns/high quality, and handles seconds-based timedImages', () => {
    // 6-hour VOD with 200 frames -> 108s interval (must NOT be divided by 1000)
    const longVodJson = JSON.stringify([
      {
        quality: 'low',
        width: 110,
        height: 62,
        count: 200,
        rows: 10,
        columns: 5,
        interval: 108,
        images: ['low-0.jpg', 'low-1.jpg', 'low-2.jpg', 'low-3.jpg'],
      },
      {
        quality: 'high',
        width: 220,
        height: 124,
        count: 200,
        rows: 10,
        columns: 5,
        interval: 108,
        images: ['high-0.jpg', 'high-1.jpg', 'high-2.jpg', 'high-3.jpg'],
      },
    ]);
    const spec = parseTwitchStoryboardInfo(
      longVodJson,
      'https://vod-metro.twitch.tv/abc/storyboards/555-info.json'
    );
    expect(spec).not.toBeNull();
    expect(spec?.intervalSeconds).toBe(108);
    expect(spec?.sheets[0].url).toBe(
      'https://vod-metro.twitch.tv/abc/storyboards/high-0.jpg'
    );

    // At 30 minutes (1800s) -> frameIndex = floor(1800 / 108) = 16 (row 3, col 1 on sheet 0)
    expect(resolveStoryboardFrame(spec!, 1800)).toEqual({
      kind: 'sprite',
      url: 'https://vod-metro.twitch.tv/abc/storyboards/high-0.jpg',
      cols: 5,
      rows: 10,
      col: 1,
      row: 3,
    });

    // Seconds-based timedImages with start >= 100s must stay in seconds
    const timedSecondsJson = JSON.stringify({
      qualities: [
        {
          quality: 'default',
          width: 160,
          height: 90,
          images: [
            { path: '0.jpg', start: 0, duration: 60 },
            { path: '1.jpg', start: 60, duration: 60 },
            { path: '2.jpg', start: 120, duration: 60 },
          ],
        },
      ],
    });
    const timedSpec = parseTwitchStoryboardInfo(
      timedSecondsJson,
      'https://vod-storyboards.twitch.tv/abc/storyboards/info.json'
    );
    expect(timedSpec).not.toBeNull();
    expect(resolveStoryboardFrame(timedSpec!, 150)).toEqual({
      kind: 'image',
      url: 'https://vod-storyboards.twitch.tv/abc/storyboards/2.jpg',
    });
  });

  it('derives storyboard interval from vodDurationSeconds when interval is omitted', () => {
    const noIntervalJson = JSON.stringify({
      template: 'storyboards/{id}.jpg',
      files: [{ id: 'sheet-0' }, { id: 'sheet-1' }],
      rows: 5,
      columns: 5,
      width: 160,
      height: 90,
    });
    const spec = parseTwitchStoryboardInfo(
      noIntervalJson,
      'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/777-info.json',
      500
    );
    expect(spec).not.toBeNull();
    expect(spec?.intervalSeconds).toBe(10);
    expect(resolveStoryboardFrame(spec!, 275)).toEqual({
      kind: 'sprite',
      url: 'https://d1m7jfoe9zdc1j.cloudfront.net/abc/storyboards/storyboards/sheet-1.jpg',
      cols: 5,
      rows: 5,
      col: 2,
      row: 0,
    });
  });
});
