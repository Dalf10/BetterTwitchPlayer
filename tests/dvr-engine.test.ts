// @vitest-environment jsdom
import Hls, { type FragmentLoaderContext, type LoaderConfiguration } from 'hls.js';
import { describe, expect, it, vi } from 'vitest';
import {
  BUFFER_PROFILES,
  DEFAULT_SETTINGS,
  DVR_INIT_PREFIX,
  DVR_SEGMENT_PREFIX,
  LIVE_EDGE_SNAP_THRESHOLD_MS,
  MAX_BYTES_PER_MINUTE_ESTIMATE,
} from '../src/shared/constants';
import { DvrRingBuffer, type SegmentEntry } from '../src/player/dvr-ring-buffer';
import {
  buildHlsSessionConfig,
  canStreamProgressively,
  computeUltraLowSnapTarget,
  getCodecFamily,
  guardEmptyLiveSync,
  HlsDvrEngine,
  pickFallbackQualityLevel,
  resolvePausedLiveResume,
  resolveSeekTarget,
  resolveUltraLowLiveParams,
  shouldResetPlaybackRateAtLiveEdge,
} from '../src/player/hls-dvr-engine';
import {
  buildVirtualPlaylist,
  normalizeTwitchTargetDuration,
  parseMediaPlaylistSegments,
  promoteTwitchPrefetch,
} from '../src/player/virtual-playlist';

function makeSegment(
  sn: number,
  overrides: Partial<SegmentEntry> = {}
): SegmentEntry {
  const byteLength = overrides.byteLength ?? 1024;
  const data = overrides.data ?? new ArrayBuffer(byteLength);
  return {
    sn,
    url: `https://cdn.example.com/seg-${sn}.ts`,
    duration: 2,
    programDateTimeMs: 1_700_000_000_000 + sn * 2000,
    data,
    byteLength: data.byteLength,
    discontinuity: false,
    ...overrides,
  };
}

describe('DvrRingBuffer', () => {
  it('evicts oldest segments FIFO when total duration exceeds maxMinutes', () => {
    // 0.1 minutes = 6 seconds max duration
    const buffer = new DvrRingBuffer(0.1);

    buffer.push(makeSegment(1, { duration: 2 }));
    buffer.push(makeSegment(2, { duration: 2 }));
    buffer.push(makeSegment(3, { duration: 2 }));
    expect(buffer.getStats().count).toBe(3);
    expect(buffer.getStats().durationSeconds).toBe(6);

    buffer.push(makeSegment(4, { duration: 2 }));
    expect(buffer.getStats().count).toBe(3);
    expect(buffer.getStats().durationSeconds).toBe(6);
    expect(buffer.get(1)).toBeUndefined();
    expect(buffer.getAll().map((s) => s.sn)).toEqual([2, 3, 4]);
  });

  it('evicts oldest segments FIFO when total bytes exceed maxBytes', () => {
    const buffer = new DvrRingBuffer(1); // maxBytes = 55 MiB
    const chunkBytes = 20 * 1024 * 1024; // 20 MiB each

    buffer.push(makeSegment(10, { data: new ArrayBuffer(chunkBytes), byteLength: chunkBytes }));
    buffer.push(makeSegment(11, { data: new ArrayBuffer(chunkBytes), byteLength: chunkBytes }));
    expect(buffer.getStats().count).toBe(2);
    expect(buffer.getStats().totalBytes).toBe(40 * 1024 * 1024);

    // 3rd 20 MiB chunk -> 60 MiB > 55 MiB ceiling -> evicts sn=10
    buffer.push(makeSegment(12, { data: new ArrayBuffer(chunkBytes), byteLength: chunkBytes }));
    expect(buffer.getStats().count).toBe(2);
    expect(buffer.getStats().totalBytes).toBe(40 * 1024 * 1024);
    expect(buffer.get(10)).toBeUndefined();
    expect(buffer.getAll().map((s) => s.sn)).toEqual([11, 12]);
  });

  it('keeps at least the newest segment if a single oversized chunk exceeds limits', () => {
    const buffer = new DvrRingBuffer(1);
    const hugeBytes = MAX_BYTES_PER_MINUTE_ESTIMATE + 1024;

    buffer.push(makeSegment(1, { byteLength: 1024, data: new ArrayBuffer(1024) }));
    buffer.push(makeSegment(2, { byteLength: hugeBytes, data: new ArrayBuffer(hugeBytes) }));

    expect(buffer.getStats().count).toBe(1);
    expect(buffer.get(2)).toBeDefined();
  });

  it('replaces duplicate sequence numbers cleanly without inflating totals', () => {
    const buffer = new DvrRingBuffer(5);
    buffer.push(makeSegment(5, { duration: 2, data: new ArrayBuffer(1000) }));
    buffer.push(makeSegment(6, { duration: 2, data: new ArrayBuffer(1000) }));
    buffer.push(makeSegment(5, { duration: 3, data: new ArrayBuffer(2500) }));

    expect(buffer.getStats()).toEqual({
      count: 2,
      durationSeconds: 5,
      totalBytes: 3500,
    });
    expect(buffer.getAll().map((s) => s.sn)).toEqual([5, 6]);
    expect(buffer.get(5)?.duration).toBe(3);
  });

  it('resizes retention window immediately via setMaxMinutes', () => {
    const buffer = new DvrRingBuffer(1); // 60s
    for (let i = 1; i <= 6; i++) {
      buffer.push(makeSegment(i, { duration: 10 }));
    }
    expect(buffer.getStats().count).toBe(6);
    expect(buffer.getStats().durationSeconds).toBe(60);

    buffer.setMaxMinutes(0.5); // 30s
    expect(buffer.getStats().count).toBe(3);
    expect(buffer.getStats().durationSeconds).toBe(30);
    expect(buffer.getAll().map((s) => s.sn)).toEqual([4, 5, 6]);
  });

  it('tracks time range, init segments, and clear()', () => {
    const buffer = new DvrRingBuffer(5);
    expect(buffer.getTimeRange()).toBeNull();

    const initUrl = 'https://cdn.example.com/init.mp4';
    buffer.setInitSegment(initUrl, new ArrayBuffer(256));
    expect(buffer.getInitSegment(initUrl)?.byteLength).toBe(256);

    buffer.push(makeSegment(1, { programDateTimeMs: 10_000, duration: 2, initSegmentUrl: initUrl }));
    buffer.push(makeSegment(2, { programDateTimeMs: 12_000, duration: 3, initSegmentUrl: initUrl }));

    expect(buffer.getTimeRange()).toEqual({ startMs: 10_000, endMs: 15_000 });

    buffer.clear();
    expect(buffer.getTimeRange()).toBeNull();
    expect(buffer.getInitSegment(initUrl)).toBeUndefined();
    expect(buffer.getStats()).toEqual({ count: 0, durationSeconds: 0, totalBytes: 0 });
  });
});

describe('virtual-playlist', () => {
  it('builds a valid HLS playlist with discontinuities, PDT, and btp-dvr segment URLs', () => {
    const segments: SegmentEntry[] = [
      makeSegment(42, {
        duration: 2.5,
        programDateTimeMs: Date.parse('2026-12-14T20:00:00.000Z'),
        discontinuity: false,
      }),
      makeSegment(43, {
        duration: 3.1,
        programDateTimeMs: Date.parse('2026-12-14T20:00:02.500Z'),
        discontinuity: true,
      }),
    ];

    const m3u8 = buildVirtualPlaylist(segments);
    expect(m3u8).toContain('#EXTM3U');
    expect(m3u8).toContain('#EXT-X-VERSION:3');
    expect(m3u8).toContain('#EXT-X-TARGETDURATION:4');
    expect(m3u8).toContain('#EXT-X-MEDIA-SEQUENCE:42');
    expect(m3u8).toContain('#EXT-X-PLAYLIST-TYPE:EVENT');
    expect(m3u8).toContain('#EXT-X-PROGRAM-DATE-TIME:2026-12-14T20:00:00.000Z');
    expect(m3u8).toContain('#EXT-X-DISCONTINUITY');
    expect(m3u8).toContain('#EXT-X-PROGRAM-DATE-TIME:2026-12-14T20:00:02.500Z');
    expect(m3u8).toContain('#EXTINF:2.500,');
    expect(m3u8).toContain(`${DVR_SEGMENT_PREFIX}42`);
    expect(m3u8).toContain(`${DVR_SEGMENT_PREFIX}43`);
    expect(m3u8).toContain('#EXT-X-ENDLIST');
  });

  it('omits EXT-X-ENDLIST when endList is false for open growing local DVR playback', () => {
    const segments: SegmentEntry[] = [
      makeSegment(10, { duration: 2 }),
      makeSegment(11, { duration: 2 }),
    ];

    const m3u8 = buildVirtualPlaylist(segments, 2, false);
    expect(m3u8).toContain('#EXT-X-PLAYLIST-TYPE:EVENT');
    expect(m3u8).toContain('#EXT-X-MEDIA-SEQUENCE:10');
    expect(m3u8).not.toContain('#EXT-X-ENDLIST');
  });

  it('emits version 6 and EXT-X-MAP tags when initSegmentUrl is present', () => {
    const initA = 'https://cdn.example.com/init-a.mp4';
    const initB = 'https://cdn.example.com/init-b.mp4';
    const segments: SegmentEntry[] = [
      makeSegment(1, { initSegmentUrl: initA }),
      makeSegment(2, { initSegmentUrl: initA }),
      makeSegment(3, { initSegmentUrl: initB }),
    ];

    const m3u8 = buildVirtualPlaylist(segments, 2, false);
    expect(m3u8).toContain('#EXT-X-VERSION:6');
    expect(m3u8).toContain(`#EXT-X-MAP:URI="${DVR_INIT_PREFIX}${encodeURIComponent(initA)}"`);
    expect(m3u8).toContain(`#EXT-X-MAP:URI="${DVR_INIT_PREFIX}${encodeURIComponent(initB)}"`);
    expect(m3u8.match(/#EXT-X-MAP:/g)?.length).toBe(2);
    expect(m3u8).not.toContain('#EXT-X-ENDLIST');
  });

  it('parses media playlist segments and resolves relative URLs against baseUrl', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:3',
      '#EXT-X-MEDIA-SEQUENCE:100',
      '#EXT-X-MAP:URI="init/header.mp4"',
      '#EXT-X-PROGRAM-DATE-TIME:2026-12-14T20:00:00.000Z',
      '#EXT-X-PART:DURATION=0.5,URI="part0.m4s"',
      '#EXTINF:2.002,live',
      'seg100.m4s',
      '#EXT-X-DISCONTINUITY',
      '#EXT-X-PROGRAM-DATE-TIME:2026-12-14T20:00:02.002Z',
      '#EXTINF:2.500,',
      'https://other.cdn.example.com/seg101.m4s',
    ].join('\n');

    const baseUrl = 'https://video-edge.ttvnw.net/v1/playlist/master/chunked/index.m3u8';
    const parsed = parseMediaPlaylistSegments(playlist, baseUrl);

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      sn: 100,
      url: 'https://video-edge.ttvnw.net/v1/playlist/master/chunked/seg100.m4s',
      duration: 2.002,
      programDateTimeMs: Date.parse('2026-12-14T20:00:00.000Z'),
      discontinuity: false,
      initSegmentUrl: 'https://video-edge.ttvnw.net/v1/playlist/master/chunked/init/header.mp4',
      targetDuration: 3,
    });
    expect(parsed[1]).toEqual({
      sn: 101,
      url: 'https://other.cdn.example.com/seg101.m4s',
      duration: 2.5,
      programDateTimeMs: Date.parse('2026-12-14T20:00:02.002Z'),
      discontinuity: true,
      initSegmentUrl: 'https://video-edge.ttvnw.net/v1/playlist/master/chunked/init/header.mp4',
      targetDuration: 3,
    });
  });
});

describe('resolveSeekTarget', () => {
  const liveEdgeEpochMs = 1_700_001_000_000;
  const localBufferStartEpochMs = liveEdgeEpochMs - 300_000; // 5 min local DVR
  const vodStartEpochMs = liveEdgeEpochMs - 3_600_000; // 1 hour stream

  it('snaps to live when target is within LIVE_EDGE_SNAP_THRESHOLD_MS or ahead of live edge', () => {
    const nearEdge = resolveSeekTarget({
      targetEpochMs: liveEdgeEpochMs - LIVE_EDGE_SNAP_THRESHOLD_MS + 500,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs,
      vodAvailable: true,
      enableVodRewind: true,
    });

    expect(nearEdge).toEqual({
      targetMode: 'live',
      clampedEpochMs: liveEdgeEpochMs,
      vodOffsetSeconds: null,
    });

    const futureTarget = resolveSeekTarget({
      targetEpochMs: liveEdgeEpochMs + 10_000,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs,
      vodAvailable: true,
      enableVodRewind: true,
    });

    expect(futureTarget).toEqual({
      targetMode: 'live',
      clampedEpochMs: liveEdgeEpochMs,
      vodOffsetSeconds: null,
    });
  });

  it('routes to local-dvr when target falls within the local ring buffer window', () => {
    const targetEpochMs = liveEdgeEpochMs - 60_000;
    const res = resolveSeekTarget({
      targetEpochMs,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs,
      vodAvailable: true,
      enableVodRewind: true,
    });

    expect(res).toEqual({
      targetMode: 'local-dvr',
      clampedEpochMs: targetEpochMs,
      vodOffsetSeconds: null,
    });
  });

  it('routes to vod-dvr and clamps to vodStartEpochMs when target precedes local buffer', () => {
    const targetEpochMs = vodStartEpochMs + 600_000; // 10 min after stream start
    const res = resolveSeekTarget({
      targetEpochMs,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs,
      vodAvailable: true,
      enableVodRewind: true,
    });

    expect(res).toEqual({
      targetMode: 'vod-dvr',
      clampedEpochMs: targetEpochMs,
      vodOffsetSeconds: 600,
    });

    const beforeVod = resolveSeekTarget({
      targetEpochMs: vodStartEpochMs - 120_000,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs,
      vodAvailable: true,
      enableVodRewind: true,
    });

    expect(beforeVod).toEqual({
      targetMode: 'vod-dvr',
      clampedEpochMs: vodStartEpochMs,
      vodOffsetSeconds: 0,
    });
  });

  it('clamps to localBufferStartEpochMs in local-dvr when VOD is unavailable or disabled', () => {
    const deepPast = vodStartEpochMs + 60_000;

    const vodDisabled = resolveSeekTarget({
      targetEpochMs: deepPast,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs,
      vodAvailable: true,
      enableVodRewind: false,
    });

    expect(vodDisabled).toEqual({
      targetMode: 'local-dvr',
      clampedEpochMs: localBufferStartEpochMs,
      vodOffsetSeconds: null,
    });

    const vodUnavailable = resolveSeekTarget({
      targetEpochMs: deepPast,
      liveEdgeEpochMs,
      localBufferStartEpochMs,
      vodStartEpochMs: null,
      vodAvailable: false,
      enableVodRewind: true,
    });

    expect(vodUnavailable).toEqual({
      targetMode: 'local-dvr',
      clampedEpochMs: localBufferStartEpochMs,
      vodOffsetSeconds: null,
    });

    const noBufferNoVod = resolveSeekTarget({
      targetEpochMs: deepPast,
      liveEdgeEpochMs,
      localBufferStartEpochMs: null,
      vodStartEpochMs: null,
      vodAvailable: false,
      enableVodRewind: true,
    });

    expect(noBufferNoVod).toEqual({
      targetMode: 'live',
      clampedEpochMs: liveEdgeEpochMs,
      vodOffsetSeconds: null,
    });
  });

  it('preserves progressive live chunks when the worker takes ownership immediately', () => {
    const engine = new HlsDvrEngine(document.createElement('video'), DEFAULT_SETTINGS);
    const load = vi.spyOn(Hls.DefaultConfig.loader.prototype, 'load').mockImplementation(() => {});
    const capture = vi.spyOn(
      engine as unknown as { captureLiveFragment: HlsDvrEngine['captureLiveFragment'] },
      'captureLiveFragment'
    ).mockImplementation(() => undefined);
    try {
      const Loader = engine['createFragmentLoaderClass'](false);
      const loader = new Loader(Hls.DefaultConfig);
      const url = 'https://example.org/live.ts';
      const context = { type: 'media-fragment', url, frag: { url } } as FragmentLoaderContext;
      loader.load(context, {} as LoaderConfiguration, {
        onProgress: (_stats, _ctx, data) => structuredClone(data, { transfer: [data as ArrayBuffer] }),
        onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(),
      });
      const [ctx, , callbacks] = load.mock.calls[0] as Parameters<typeof loader.load>;
      const chunk = new Uint8Array([1, 2, 3]).buffer;
      callbacks.onProgress!(loader.stats, ctx, chunk, null);
      expect(chunk.byteLength).toBe(0);
      callbacks.onSuccess({ url, data: new ArrayBuffer(0) }, loader.stats, ctx, null);
      expect(capture).toHaveBeenCalledWith(context.frag, new Uint8Array([1, 2, 3]).buffer, true);
    } finally {
      load.mockRestore();
      capture.mockRestore();
      engine.destroy();
    }
  });

  it('reserves forward buffer for standalone recordings only', () => {
    const settings = { ...DEFAULT_SETTINGS, bufferProfile: 'ultra-low' as const };
    expect(buildHlsSessionConfig('vod-dvr', settings, 0, true)).toMatchObject({
      maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30,
      progressive: canStreamProgressively(),
    });
    expect(buildHlsSessionConfig('vod-dvr', settings, 0).maxMaxBufferLength).toBe(16);
  });

  it('builds valid hls.js configs across all profiles and modes without config validation errors', () => {
    for (const bufferProfile of ['ultra-low', 'balanced', 'smooth'] as const) {
      for (const mode of ['live', 'local-dvr', 'vod-dvr'] as const) {
        const cfg = buildHlsSessionConfig(
          mode,
          { ...DEFAULT_SETTINGS, bufferProfile },
          mode === 'live' ? -1 : 10
        );
        expect(cfg.backBufferLength).toBe(mode === 'live'
          ? BUFFER_PROFILES[bufferProfile].backBufferLength
          : 300);
        if (mode !== 'live') {
          expect(cfg.liveMaxLatencyDurationCount).toBe(Infinity);
          expect(cfg.liveMaxLatencyDuration).toBeUndefined();
          expect(cfg.lowLatencyMode).toBe(false);
        }
        const instance = new Hls(cfg);
        instance.destroy();
      }
    }
  });

  it('promotes every EXT-X-TWITCH-PREFETCH segment and ignores stitched-ad playlists', () => {
    const rawPlaylist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:2',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-100.ts',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.ts',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-102.ts',
    ].join('\n');

    const promoted = promoteTwitchPrefetch(rawPlaylist);
    expect(promoted).toContain('#EXTINF:2.000,\nhttps://cdn.example.com/seg-101.ts');
    expect(promoted).toContain('#EXTINF:2.000,\nhttps://cdn.example.com/seg-102.ts');
    expect(promoted).not.toContain('#EXT-X-TWITCH-PREFETCH');

    const adPlaylist = [
      '#EXTM3U',
      '#EXT-X-DATERANGE:ID="ad-1",CLASS="twitch-stitched-ad"',
      '#EXTINF:2.000,',
      'https://cdn.example.com/ad.ts',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.ts',
    ].join('\n');

    expect(promoteTwitchPrefetch(adPlaylist)).toBe(adPlaylist);
  });

  it('auto-resets playback rate to 1x at live buffer limit without touching standalone VODs', () => {
    expect(
      shouldResetPlaybackRateAtLiveEdge({
        mode: 'live',
        isStandaloneVod: false,
        paused: false,
        playbackRate: 1.5,
        readyState: 4,
        forwardBufferSeconds: 1.2,
        distanceToLiveSyncSeconds: 2.0,
        distanceToLiveEdgeMs: 2500,
      })
    ).toBe('reset-rate');

    expect(
      shouldResetPlaybackRateAtLiveEdge({
        mode: 'live',
        isStandaloneVod: false,
        paused: false,
        playbackRate: 1.25,
        readyState: 4,
        forwardBufferSeconds: 4.0,
        distanceToLiveSyncSeconds: 0.8,
        distanceToLiveEdgeMs: 1200,
      })
    ).toBe('reset-rate');

    expect(
      shouldResetPlaybackRateAtLiveEdge({
        mode: 'live',
        isStandaloneVod: false,
        paused: false,
        playbackRate: 1.0,
        readyState: 4,
        forwardBufferSeconds: 0.5,
        distanceToLiveSyncSeconds: 0.2,
        distanceToLiveEdgeMs: 500,
      })
    ).toBe('keep');

    expect(
      shouldResetPlaybackRateAtLiveEdge({
        mode: 'vod-dvr',
        isStandaloneVod: true,
        paused: false,
        playbackRate: 2.0,
        readyState: 4,
        forwardBufferSeconds: 0.4,
        distanceToLiveSyncSeconds: null,
        distanceToLiveEdgeMs: 500,
      })
    ).toBe('keep');

    expect(
      shouldResetPlaybackRateAtLiveEdge({
        mode: 'local-dvr',
        isStandaloneVod: false,
        paused: false,
        playbackRate: 1.5,
        readyState: 4,
        forwardBufferSeconds: 2.0,
        distanceToLiveSyncSeconds: null,
        distanceToLiveEdgeMs: 3000,
      })
    ).toBe('go-live');
  });

  it('preserves 0.5x slow-motion playback rate without letting external ratechange reset it', () => {
    const video = document.createElement('video');
    const engine = new HlsDvrEngine(video, DEFAULT_SETTINGS);

    engine.setPlaybackRate(0.5);
    expect(video.playbackRate).toBe(0.5);
    expect(engine.getTimelineState().playbackRate).toBe(0.5);

    // Simulate hls.js LatencyController trying to overwrite video.playbackRate back to 1
    video.playbackRate = 1.0;
    video.dispatchEvent(new Event('ratechange'));

    expect(video.playbackRate).toBe(0.5);
    expect(engine.getTimelineState().playbackRate).toBe(0.5);

    engine.setPlaybackRate(1);
    expect(video.playbackRate).toBe(1);
    engine.destroy();
  });

  it('promotes EXT-X-TWITCH-PREFETCH on fMP4 EXT-X-MAP playlists for progressive streaming while skipping EXT-X-PART', () => {
    const fmp4Playlist = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:2',
      '#EXT-X-MAP:URI="https://cdn.example.com/init-0.mp4"',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-100.m4s',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.m4s',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-102.m4s',
    ].join('\n');

    const promotedFmp4 = promoteTwitchPrefetch(fmp4Playlist);
    expect(promotedFmp4).toContain('#EXTINF:2.000,\nhttps://cdn.example.com/seg-101.m4s');
    expect(promotedFmp4).toContain('#EXTINF:2.000,\nhttps://cdn.example.com/seg-102.m4s');

    const llHlsPartPlaylist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:2',
      '#EXT-X-PART:DURATION=0.334,URI="https://cdn.example.com/part-1.m4s"',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.m4s',
    ].join('\n');

    expect(promoteTwitchPrefetch(llHlsPartPlaylist)).toBe(llHlsPartPlaylist);

    const withDiscontinuitySequence = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-MEDIA-SEQUENCE:100',
      '#EXT-X-DISCONTINUITY-SEQUENCE:0',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-100.mp4',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.mp4',
    ].join('\n');
    expect(promoteTwitchPrefetch(withDiscontinuitySequence)).toContain(
      '#EXTINF:2.000,\nhttps://cdn.example.com/seg-101.mp4'
    );

    const withActualDiscontinuity = [
      '#EXTM3U',
      '#EXT-X-DISCONTINUITY-SEQUENCE:0',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-100.mp4',
      '#EXT-X-DISCONTINUITY',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.mp4',
    ].join('\n');
    expect(promoteTwitchPrefetch(withActualDiscontinuity)).toBe(
      withActualDiscontinuity
    );
  });

  it('detects codec families and picks the best non-failed H.264 fallback level', () => {
    expect(getCodecFamily('av01.0.08M.08')).toBe('av1');
    expect(getCodecFamily('hvc1.1.6.L120.90')).toBe('hevc');
    expect(getCodecFamily('hev1.1.6.L120.90')).toBe('hevc');
    expect(getCodecFamily('avc1.64002a')).toBe('h264');
    expect(getCodecFamily(undefined)).toBe('unknown');

    const levels = [
      { height: 1440, bitrate: 12_000_000, videoCodec: 'hvc1.1.6.L150.90' },
      { height: 1440, bitrate: 10_000_000, videoCodec: 'av01.0.12M.08' },
      { height: 1080, bitrate: 8_000_000, videoCodec: 'avc1.64002a' },
      { height: 720, bitrate: 4_500_000, videoCodec: 'avc1.4d401f' },
    ];

    expect(pickFallbackQualityLevel(levels, new Set([0]))).toBe(2);
    expect(pickFallbackQualityLevel(levels, new Set([0, 2]))).toBe(3);
    expect(pickFallbackQualityLevel(levels, new Set([0, 1, 2, 3]))).toBe(-1);
  });

  it('disables automatic rate catch-up for all ultra-low streams', () => {
    const ultraLow = BUFFER_PROFILES['ultra-low'];

    expect(resolveUltraLowLiveParams(ultraLow, false, false)).toEqual({
      lowLatencyMode: true,
      liveSyncDuration: 2.5,
      liveMaxLatencyDuration: Infinity,
      maxLiveSyncPlaybackRate: 1,
      maxBufferLength: 8,
      maxMaxBufferLength: 16,
      highBufferWatchdogPeriod: 2,
    });

    expect(resolveUltraLowLiveParams(ultraLow, true, false)).toEqual({
      lowLatencyMode: true,
      liveSyncDuration: 2.8,
      liveMaxLatencyDuration: Infinity,
      maxLiveSyncPlaybackRate: 1,
      maxBufferLength: 10,
      maxMaxBufferLength: 20,
      highBufferWatchdogPeriod: 2,
    });

    expect(resolveUltraLowLiveParams(ultraLow, true, true).maxLiveSyncPlaybackRate).toBe(1);

    const balanced = BUFFER_PROFILES.balanced;
    expect(resolveUltraLowLiveParams(balanced, true, false)).toEqual({
      lowLatencyMode: false,
      liveSyncDuration: undefined,
      liveMaxLatencyDuration: undefined,
      maxLiveSyncPlaybackRate: balanced.maxLiveSyncPlaybackRate,
      maxBufferLength: balanced.maxBufferLength,
      maxMaxBufferLength: balanced.maxMaxBufferLength,
      highBufferWatchdogPeriod: balanced.highBufferWatchdogPeriod,
    });
  });

  it('keeps the playhead buffered on a playlist jump and waits for data outside the window', () => {
    const hls = new Hls(buildHlsSessionConfig('live', { ...DEFAULT_SETTINGS, bufferProfile: 'ultra-low' }, -1));
    const controller = (hls as any).streamController;
    const media = { currentTime: 37.36, duration: 60, readyState: 4, buffered: {
      length: 1, start: () => 30, end: () => 38.97,
    } };
    Object.defineProperty(hls, 'liveSyncPosition', { value: 41.12 });
    Object.defineProperty(hls, 'hasEnoughToStart', { value: true });
    controller.media = media;
    try {
      guardEmptyLiveSync(hls);
      expect(hls.config.liveMaxLatencyDuration).toBe(Infinity);
      expect(hls.config.liveSyncMode).toBe('buffered');
      controller.synchronizeToLiveEdge({ fragmentStart: 10, edge: 44.12 });
      expect(media.currentTime).toBe(37.36);
      media.readyState = 2;
      media.buffered.length = 0;
      controller.synchronizeToLiveEdge({ fragmentStart: 40, edge: 44.12 });
      expect(media.currentTime).toBe(37.36);
      media.buffered = { length: 1, start: () => 40, end: () => 43 };
      controller.synchronizeToLiveEdge({ fragmentStart: 40, edge: 44.12 });
      expect(media.currentTime).toBe(40);
    } finally {
      controller.media = null;
      hls.destroy();
    }
  });

  it('enables progressive FetchLoader streaming with autoStartLoad disabled in ultra-low live mode and computes non-oscillating live-edge snaps', () => {
    const cfg = buildHlsSessionConfig(
      'live',
      { ...DEFAULT_SETTINGS, bufferProfile: 'ultra-low' },
      -1
    );
    const hls = new Hls(cfg);
    expect(hls.config.maxLiveSyncPlaybackRate).toBe(1);
    expect(hls.config.progressive).toBe(canStreamProgressively());
    expect(hls.config.autoStartLoad).toBe(false);
    expect(canStreamProgressively()).toBe(typeof fetch === 'function');
    hls.destroy();

    // Steady-state 3.5s buffer must never snap
    expect(
      computeUltraLowSnapTarget({
        mode: 'live',
        isStandaloneVod: false,
        bufferProfile: 'ultra-low',
        paused: false,
        readyState: 4,
        userPlaybackRate: 1,
        currentTime: 10,
        forwardBufferSeconds: 3.5,
        consecutiveHighBufferTicks: 5,
        msSinceLastSnap: 20_000,
      })
    ).toEqual({
      shouldSnap: false,
      nextHighBufferTicks: 0,
      targetTime: 10,
    });

    // Excess drift (>=6.0s buffered ahead) snaps on 6th consecutive tick (3s) to 2.5s cushion
    const tick1 = computeUltraLowSnapTarget({
      mode: 'live',
      isStandaloneVod: false,
      bufferProfile: 'ultra-low',
      paused: false,
      readyState: 4,
      userPlaybackRate: 1,
      currentTime: 12,
      forwardBufferSeconds: 6.5,
      consecutiveHighBufferTicks: 0,
      msSinceLastSnap: Infinity,
    });
    expect(tick1.shouldSnap).toBe(false);
    expect(tick1.nextHighBufferTicks).toBe(1);

    const tick6 = computeUltraLowSnapTarget({
      mode: 'live',
      isStandaloneVod: false,
      bufferProfile: 'ultra-low',
      paused: false,
      readyState: 4,
      userPlaybackRate: 1,
      currentTime: 12,
      forwardBufferSeconds: 6.5,
      consecutiveHighBufferTicks: 5,
      msSinceLastSnap: 16_000,
    });
    expect(tick6.shouldSnap).toBe(true);
    expect(tick6.nextHighBufferTicks).toBe(0);
    expect(tick6.targetTime).toBeCloseTo(16.0, 3);
  });

  it('tightens inflated Twitch EXT-X-TARGETDURATION:6 to actual EXTINF ceiling without breaking longer segments', () => {
    const twitchLive2s = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-MEDIA-SEQUENCE:390',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-390.mp4',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-391.mp4',
    ].join('\n');

    expect(normalizeTwitchTargetDuration(twitchLive2s)).toContain(
      '#EXT-X-TARGETDURATION:2'
    );
    expect(normalizeTwitchTargetDuration(twitchLive2s)).not.toContain(
      '#EXT-X-TARGETDURATION:6'
    );

    const mixedDurations = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-1.mp4',
      '#EXTINF:2.400,',
      'https://cdn.example.com/seg-2.mp4',
    ].join('\n');

    expect(normalizeTwitchTargetDuration(mixedDurations)).toContain(
      '#EXT-X-TARGETDURATION:3'
    );

    const alreadyTight = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:2',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-1.mp4',
    ].join('\n');

    expect(normalizeTwitchTargetDuration(alreadyTight)).toBe(alreadyTight);
  });

  it('resumes paused live stream from exact pause point via local-dvr or vod-dvr without jumping to live', () => {
    const liveEdge = 1_700_000_600_000;
    const localStart = liveEdge - 300_000; // 5m ring buffer
    const vodStart = liveEdge - 3_600_000; // 1h VOD

    // Short pause (3s behind live edge): still stays in local-dvr at exact pause timestamp
    expect(
      resolvePausedLiveResume({
        pausedEpochMs: liveEdge - 3_000,
        liveEdgeEpochMs: liveEdge,
        localBufferStartEpochMs: localStart,
        localBufferEndEpochMs: liveEdge,
        vodStartEpochMs: vodStart,
        vodAvailable: true,
        enableVodRewind: true,
        hasRingSegments: true,
      })
    ).toEqual({
      targetMode: 'local-dvr',
      clampedEpochMs: liveEdge - 3_000,
      vodOffsetSeconds: null,
    });

    // Long pause (10m behind live edge, past local buffer): falls back to vod-dvr at exact offset
    expect(
      resolvePausedLiveResume({
        pausedEpochMs: liveEdge - 600_000,
        liveEdgeEpochMs: liveEdge,
        localBufferStartEpochMs: localStart,
        localBufferEndEpochMs: liveEdge,
        vodStartEpochMs: vodStart,
        vodAvailable: true,
        enableVodRewind: true,
        hasRingSegments: true,
      })
    ).toEqual({
      targetMode: 'vod-dvr',
      clampedEpochMs: liveEdge - 600_000,
      vodOffsetSeconds: 3000,
    });

    // Long pause without VOD: clamps to oldest segment still in local ring buffer
    expect(
      resolvePausedLiveResume({
        pausedEpochMs: liveEdge - 600_000,
        liveEdgeEpochMs: liveEdge,
        localBufferStartEpochMs: localStart,
        localBufferEndEpochMs: liveEdge,
        vodStartEpochMs: null,
        vodAvailable: false,
        enableVodRewind: true,
        hasRingSegments: true,
      })
    ).toEqual({
      targetMode: 'local-dvr',
      clampedEpochMs: localStart,
      vodOffsetSeconds: null,
    });

    // No ring segments and no VOD: falls back to live
    expect(
      resolvePausedLiveResume({
        pausedEpochMs: liveEdge - 3_000,
        liveEdgeEpochMs: liveEdge,
        localBufferStartEpochMs: null,
        localBufferEndEpochMs: null,
        vodStartEpochMs: null,
        vodAvailable: false,
        enableVodRewind: true,
        hasRingSegments: false,
      })
    ).toEqual({
      targetMode: 'live',
      clampedEpochMs: liveEdge,
      vodOffsetSeconds: null,
    });
  });
});
