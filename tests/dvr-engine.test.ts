import Hls from 'hls.js';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  DVR_INIT_PREFIX,
  DVR_SEGMENT_PREFIX,
  LIVE_EDGE_SNAP_THRESHOLD_MS,
  MAX_BYTES_PER_MINUTE_ESTIMATE,
} from '../src/shared/constants';
import { DvrRingBuffer, type SegmentEntry } from '../src/player/dvr-ring-buffer';
import {
  buildHlsSessionConfig,
  resolveSeekTarget,
} from '../src/player/hls-dvr-engine';
import {
  buildVirtualPlaylist,
  parseMediaPlaylistSegments,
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

  it('builds valid hls.js configs for live, local-dvr, and vod-dvr without config validation errors', () => {
    for (const mode of ['live', 'local-dvr', 'vod-dvr'] as const) {
      const cfg = buildHlsSessionConfig(mode, DEFAULT_SETTINGS, mode === 'live' ? -1 : 10);
      expect(cfg.liveMaxLatencyDuration).toBeUndefined();
      if (mode !== 'live') {
        expect(cfg.liveMaxLatencyDurationCount).toBe(Infinity);
        expect(cfg.lowLatencyMode).toBe(false);
      }
      const instance = new Hls(cfg);
      instance.destroy();
    }
  });
});
