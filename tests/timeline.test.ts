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
});
