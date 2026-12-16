import type Hls from 'hls.js';

type Metrics = Pick<Hls, 'playingDate' | 'mainForwardBufferInfo' | 'liveSyncPosition' | 'latency'>;

export function readDiagnostics(video: HTMLVideoElement, hls: Metrics | null, live: boolean) {
  const time = video.currentTime;
  const ranges = video.buffered;
  let videoBuffer = 0;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= time && time < ranges.end(i)) {
      videoBuffer = ranges.end(i) - time;
      break;
    }
  }
  const sync = live ? hls?.liveSyncPosition : null;
  const pdt = live ? hls?.playingDate?.getTime() : null;
  const finite = (n?: number | null) => n != null && Number.isFinite(n) ? n : null;
  return {
    videoBuffer,
    hlsBuffer: finite(hls?.mainForwardBufferInfo?.len),
    pdtLatency: pdt == null ? null : finite((Date.now() - pdt) / 1000),
    hlsLatency: live && sync != null ? finite(hls?.latency) : null,
    syncDelta: sync == null ? null : finite(time - sync),
    rate: video.playbackRate,
  };
}

const events = ['loadedmetadata', 'canplay', 'play', 'playing', 'waiting', 'stalled',
  'seeking', 'seeked', 'pause', 'ratechange', 'error'];

// Keep logging off the playback path. Only scalar measurements leave this object.
export function traceLiveStart(video: HTMLVideoElement, getHls: () => Metrics | null, profile: string,
  state = () => ({ adSwap: false, prefetchDisabled: false })) {
  const started = performance.now();
  const counts = { waiting: 0, stalled: 0, seek: null as number | null };
  const rows: object[] = [];
  let active = true;
  let firstPlayingMs: number | null = null;
  let waitingSince: number | null = null;
  const waits: number[] = [];
  const seekWaits: number[] = [];
  let waitDuringSeek = false;
  let lastAppend: number | null = null;
  let maxAppendGapMs = 0;
  let appends = 0;
  const buffers: number[] = [];
  const elapsed = () => Math.round(performance.now() - started);
  function record(event: string, extra?: object) {
    if (!active || rows.length >= 400) return;
    const quality = video.getVideoPlaybackQuality?.();
    const metrics = readDiagnostics(video, getHls(), true);
    if (event === 'sample' && firstPlayingMs !== null && !video.paused && !video.seeking) {
      buffers.push(metrics.videoBuffer);
    }
    rows.push({
      ms: elapsed(), event, ...state(), ...extra,
      time: video.currentTime, ready: video.readyState, paused: video.paused,
      seeking: video.seeking, dropped: quality?.droppedVideoFrames, frames: quality?.totalVideoFrames,
      ...metrics,
    });
  }
  // An ad break can outlast the initial 30-second trace.
  function adEvent(event: string, fields: object = {}) {
    if (active && rows.length < 400) {
      record(event, fields);
    } else {
      console.info('[BTP ad-swap]', JSON.stringify({
        event, ms: elapsed(), ...state(), ...fields, time: video.currentTime,
        ...readDiagnostics(video, getHls(), true),
      }));
    }
  }
  function observe({ type }: Event) {
    if (type === 'waiting' || type === 'stalled') counts[type]++;
    if (type === 'playing') {
      firstPlayingMs ??= elapsed();
      if (waitingSince !== null) {
        const duration = elapsed() - waitingSince;
        waits.push(duration);
        if (waitDuringSeek) seekWaits.push(duration);
      }
      waitingSince = null;
      waitDuringSeek = false;
    } else if (type === 'waiting' && firstPlayingMs !== null && !video.paused) {
      waitingSince ??= elapsed();
      waitDuringSeek ||= video.seeking;
    } else if (type === 'seeking' && waitingSince !== null) {
      waitDuringSeek = true;
    } else if (type === 'pause') {
      waitingSince = null;
      waitDuringSeek = false;
    }
    record(type);
  }
  function stop(reason = 'end') {
    if (!active) return;
    clearInterval(interval);
    clearTimeout(timeout);
    for (const event of events) video.removeEventListener(event, observe);
    record(reason);
    active = false;
    const summary = {
      firstPlayingMs, rebufferMs: waits, openWaitMs: waitingSince === null ? null : elapsed() - waitingSince,
      seekRebufferMs: seekWaits, openWaitDuringSeek: waitDuringSeek,
      appends, maxAppendGapMs,
      buffer: buffers.length ? { min: Math.min(...buffers), max: Math.max(...buffers),
        mean: buffers.reduce((a, b) => a + b, 0) / buffers.length } : null,
    };
    console.info('[BTP startup]', JSON.stringify({ profile, ...counts, summary, rows },
      (_, value) => typeof value === 'number' ? Math.round(value * 1000) / 1000 : value));
    rows.length = 0;
  }
  for (const event of events) video.addEventListener(event, observe);
  const interval = setInterval(() => record('sample'), 250);
  const timeout = setTimeout(stop, 30_000);
  record('start');
  return {
    counts, stop, record, adEvent,
    append() {
      if (!active) return;
      const ms = elapsed();
      const gapMs = lastAppend === null ? null : ms - lastAppend;
      maxAppendGapMs = Math.max(maxAppendGapMs, gapMs ?? 0);
      lastAppend = ms;
      appends++;
      if (gapMs === null || gapMs >= 300) record('append', { gapMs });
    },
    playlist(text: string, source: string, promoted: number) {
      if (!active) return;
      const durations = Array.from(text.matchAll(/^#EXTINF:([\d.]+)/gm), m => Number(m[1]));
      const start = text.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m);
      const startSN = start ? Number(start[1]) : 0;
      record('playlist', { source, promoted, startSN, endSN: startSN + durations.length - 1, segments: durations.length,
        duration: durations.reduce((sum, d) => sum + d, 0) });
    },
    aligned(from: number, to: number) {
      if (!active) return;
      counts.seek = to - from;
      record('startup-seek');
    },
  };
}
