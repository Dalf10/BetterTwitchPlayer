import { getHlsWorkerPath } from './hls-worker';
import Hls, {
  type ErrorData,
  FetchLoader,
  type Fragment,
  type FragmentLoaderConstructor,
  type FragmentLoaderContext,
  type HlsConfig,
  type Loader,
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
  type LoaderOnSuccess,
  type LoaderResponse,
  type LoaderStats,
  type PlaylistLoaderConstructor,
  type PlaylistLoaderContext,
} from 'hls.js';
import {
  BUFFER_PROFILES,
  type BufferProfileHlsConfig,
  DVR_INIT_PREFIX,
  DVR_SEGMENT_PREFIX,
  DVR_VIRTUAL_PLAYLIST_URL,
  LIVE_EDGE_SNAP_THRESHOLD_MS,
} from '../shared/constants';
import { wrapProxiedCallbacks } from './hls-proxy-loader';
import { sendBackgroundRequest, toProxiedMediaUrl } from '../platform/bridge';
import type {
  BackgroundRequest,
  BufferProfile,
  LiveStreamInfo,
  PlaybackMode,
  PlayerSettings,
  PlayerStats,
  QualityLevel,
  TimelineState,
  VodStreamInfo,
} from '../shared/types';
import type { BackupLivePlaylistResult } from '../background/twitch-api';
import { getStitchedAdEndMs, hasActiveStitchedAd, hasStitchedAd } from './ad-swap';
import { prepareUltraLowStart } from './ultra-low-start';
import { PrefetchHls } from './prefetch-hls';
import { readDiagnostics, traceLiveStart } from './live-diagnostics';
import { DvrRingBuffer, type SegmentEntry } from './dvr-ring-buffer';
import {
  buildVirtualPlaylist,
  normalizeTwitchTargetDuration,
  parseMediaPlaylistSegments,
  promoteTwitchPrefetch,
} from './virtual-playlist';

export type EngineEvent =
  | 'levels'
  | 'levelSwitched'
  | 'modeChanged'
  | 'adSwap'
  | 'adSwapEnd'
  | 'loading'
  | 'error'
  | 'timeline';

export type EngineEventHandler = (payload?: unknown) => void;

export type CodecFamily = 'av1' | 'hevc' | 'h264' | 'unknown';

export function getCodecFamily(videoCodec?: string): CodecFamily {
  const c = (videoCodec ?? '').trim().toLowerCase();
  if (c.startsWith('av01')) {
    return 'av1';
  }
  if (c.startsWith('hvc1') || c.startsWith('hev1')) {
    return 'hevc';
  }
  if (c.startsWith('avc1')) {
    return 'h264';
  }
  return 'unknown';
}

export function pickFallbackQualityLevel(
  levels: ReadonlyArray<{ height?: number; bitrate?: number; videoCodec?: string }>,
  failedIndices: ReadonlySet<number>
): number {
  let bestIdx = -1;
  let bestH264Rank = -1;
  let bestHeight = -1;
  let bestBitrate = -1;

  for (let i = 0; i < levels.length; i++) {
    if (failedIndices.has(i)) {
      continue;
    }
    const lvl = levels[i];
    const h264Rank = getCodecFamily(lvl.videoCodec) === 'h264' ? 1 : 0;
    const height = lvl.height ?? 0;
    const bitrate = lvl.bitrate ?? 0;

    if (
      h264Rank > bestH264Rank ||
      (h264Rank === bestH264Rank &&
        (height > bestHeight || (height === bestHeight && bitrate > bestBitrate)))
    ) {
      bestIdx = i;
      bestH264Rank = h264Rank;
      bestHeight = height;
      bestBitrate = bitrate;
    }
  }

  return bestIdx;
}

export interface ResolvedUltraLowLiveParams {
  lowLatencyMode: boolean;
  liveSyncDuration: number | undefined;
  liveMaxLatencyDuration: number | undefined;
  maxLiveSyncPlaybackRate: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  highBufferWatchdogPeriod: number;
}

export function canStreamProgressively(): boolean {
  return (
    typeof fetch === 'function' &&
    typeof ReadableStream !== 'undefined' &&
    typeof Response !== 'undefined' &&
    'body' in Response.prototype
  );
}

export function resolveUltraLowLiveParams(
  cfg: BufferProfileHlsConfig,
  isFmp4OrHighRes: boolean,
  hasCustomSpeed: boolean
): ResolvedUltraLowLiveParams {
  if (
    isFmp4OrHighRes &&
    cfg.liveSyncDuration !== undefined &&
    cfg.liveMaxLatencyDuration !== undefined
  ) {
    return {
      lowLatencyMode: true,
      liveSyncDuration: Math.max(cfg.liveSyncDuration, 2.8),
      liveMaxLatencyDuration: Math.max(cfg.liveMaxLatencyDuration, 6.0),
      maxLiveSyncPlaybackRate: 1,
      maxBufferLength: Math.max(cfg.maxBufferLength, 10),
      maxMaxBufferLength: Math.max(cfg.maxMaxBufferLength, 20),
      highBufferWatchdogPeriod: Math.max(cfg.highBufferWatchdogPeriod, 2),
    };
  }

  return {
    lowLatencyMode: cfg.lowLatencyMode,
    liveSyncDuration: cfg.liveSyncDuration,
    liveMaxLatencyDuration: cfg.liveMaxLatencyDuration,
    maxLiveSyncPlaybackRate: hasCustomSpeed ? 1 : cfg.maxLiveSyncPlaybackRate,
    maxBufferLength: cfg.maxBufferLength,
    maxMaxBufferLength: cfg.maxMaxBufferLength,
    highBufferWatchdogPeriod: cfg.highBufferWatchdogPeriod,
  };
}

export interface UltraLowSnapCheckParams {
  mode: PlaybackMode;
  isStandaloneVod: boolean;
  bufferProfile: BufferProfile;
  paused: boolean;
  readyState: number;
  userPlaybackRate: number;
  currentTime: number;
  forwardBufferSeconds: number;
  consecutiveHighBufferTicks: number;
  msSinceLastSnap: number;
}

export interface UltraLowSnapDecision {
  shouldSnap: boolean;
  nextHighBufferTicks: number;
  targetTime: number;
}

export function computeUltraLowSnapTarget(
  params: UltraLowSnapCheckParams
): UltraLowSnapDecision {
  if (
    params.mode !== 'live' ||
    params.isStandaloneVod ||
    params.bufferProfile !== 'ultra-low' ||
    params.paused ||
    params.readyState < 3 ||
    Math.abs(params.userPlaybackRate - 1) > 0.01 ||
    !Number.isFinite(params.currentTime)
  ) {
    return {
      shouldSnap: false,
      nextHighBufferTicks: 0,
      targetTime: params.currentTime,
    };
  }

  if (params.forwardBufferSeconds < 6.0) {
    return {
      shouldSnap: false,
      nextHighBufferTicks: 0,
      targetTime: params.currentTime,
    };
  }

  const nextTicks = params.consecutiveHighBufferTicks + 1;
  if (nextTicks >= 6 && params.msSinceLastSnap >= 15_000) {
    return {
      shouldSnap: true,
      nextHighBufferTicks: 0,
      targetTime: Math.max(
        0,
        params.currentTime + params.forwardBufferSeconds - 2.5
      ),
    };
  }

  return {
    shouldSnap: false,
    nextHighBufferTicks: nextTicks,
    targetTime: params.currentTime,
  };
}

export interface ResolveSeekTargetParams {
  targetEpochMs: number;
  liveEdgeEpochMs: number;
  localBufferStartEpochMs: number | null;
  vodStartEpochMs: number | null;
  vodAvailable: boolean;
  enableVodRewind: boolean;
}

export interface SeekTargetResolution {
  targetMode: PlaybackMode;
  clampedEpochMs: number;
  vodOffsetSeconds: number | null;
}

/**
 * Pure routing helper that maps a requested epoch timestamp onto the best
 * playback source (`live`, `local-dvr`, or `vod-dvr`) within available bounds.
 */
export function resolveSeekTarget(params: ResolveSeekTargetParams): SeekTargetResolution {
  const {
    targetEpochMs,
    liveEdgeEpochMs,
    localBufferStartEpochMs,
    vodStartEpochMs,
    vodAvailable,
    enableVodRewind,
  } = params;

  if (targetEpochMs >= liveEdgeEpochMs - LIVE_EDGE_SNAP_THRESHOLD_MS) {
    return {
      targetMode: 'live',
      clampedEpochMs: liveEdgeEpochMs,
      vodOffsetSeconds: null,
    };
  }

  if (localBufferStartEpochMs !== null && targetEpochMs >= localBufferStartEpochMs) {
    return {
      targetMode: 'local-dvr',
      clampedEpochMs: targetEpochMs,
      vodOffsetSeconds: null,
    };
  }

  if (vodAvailable && enableVodRewind && vodStartEpochMs !== null) {
    const clampedEpochMs = Math.max(vodStartEpochMs, targetEpochMs);
    return {
      targetMode: 'vod-dvr',
      clampedEpochMs,
      vodOffsetSeconds: Math.max(0, (clampedEpochMs - vodStartEpochMs) / 1000),
    };
  }

  if (localBufferStartEpochMs !== null) {
    return {
      targetMode: 'local-dvr',
      clampedEpochMs: localBufferStartEpochMs,
      vodOffsetSeconds: null,
    };
  }

  return {
    targetMode: 'live',
    clampedEpochMs: liveEdgeEpochMs,
    vodOffsetSeconds: null,
  };
}

export interface PausedLiveResumeParams {
  pausedEpochMs: number;
  liveEdgeEpochMs: number;
  localBufferStartEpochMs: number | null;
  localBufferEndEpochMs: number | null;
  vodStartEpochMs: number | null;
  vodAvailable: boolean;
  enableVodRewind: boolean;
  hasRingSegments: boolean;
}

/**
 * Pure decision helper for resuming a paused live stream from the exact pause
 * timestamp without jumping forward to the live edge, as long as the local DVR
 * ring buffer or live-to-VOD archive still covers that timestamp.
 */
export function resolvePausedLiveResume(
  params: PausedLiveResumeParams
): SeekTargetResolution {
  const {
    pausedEpochMs,
    liveEdgeEpochMs,
    localBufferStartEpochMs,
    localBufferEndEpochMs,
    vodStartEpochMs,
    vodAvailable,
    enableVodRewind,
    hasRingSegments,
  } = params;

  if (
    hasRingSegments &&
    localBufferStartEpochMs !== null &&
    localBufferEndEpochMs !== null &&
    pausedEpochMs >= localBufferStartEpochMs
  ) {
    return {
      targetMode: 'local-dvr',
      clampedEpochMs: Math.min(pausedEpochMs, localBufferEndEpochMs),
      vodOffsetSeconds: null,
    };
  }

  if (
    vodAvailable &&
    enableVodRewind &&
    vodStartEpochMs !== null &&
    pausedEpochMs >= vodStartEpochMs
  ) {
    return {
      targetMode: 'vod-dvr',
      clampedEpochMs: pausedEpochMs,
      vodOffsetSeconds: Math.max(0, (pausedEpochMs - vodStartEpochMs) / 1000),
    };
  }

  if (hasRingSegments && localBufferStartEpochMs !== null) {
    return {
      targetMode: 'local-dvr',
      clampedEpochMs: localBufferStartEpochMs,
      vodOffsetSeconds: null,
    };
  }

  return {
    targetMode: 'live',
    clampedEpochMs: liveEdgeEpochMs,
    vodOffsetSeconds: null,
  };
}

export interface LivePlaybackRateCheckParams {
  mode: PlaybackMode;
  isStandaloneVod: boolean;
  paused: boolean;
  playbackRate: number;
  readyState: number;
  forwardBufferSeconds: number;
  distanceToLiveSyncSeconds: number | null;
  distanceToLiveEdgeMs: number;
}

export function shouldResetPlaybackRateAtLiveEdge(
  params: LivePlaybackRateCheckParams
): 'reset-rate' | 'go-live' | 'keep' {
  if (params.isStandaloneVod || params.paused || params.playbackRate <= 1.01) {
    return 'keep';
  }

  if (params.mode === 'live') {
    if (params.readyState < 2) {
      return 'keep';
    }
    if (
      (params.distanceToLiveSyncSeconds !== null &&
        params.distanceToLiveSyncSeconds <= 1.2) ||
      params.forwardBufferSeconds <= 1.5
    ) {
      return 'reset-rate';
    }
    return 'keep';
  }

  if (params.distanceToLiveEdgeMs <= LIVE_EDGE_SNAP_THRESHOLD_MS) {
    return 'go-live';
  }

  if (
    params.readyState >= 2 &&
    params.forwardBufferSeconds <= 1.0 &&
    params.distanceToLiveEdgeMs <= 8000
  ) {
    return 'reset-rate';
  }

  return 'keep';
}

export function buildHlsSessionConfig(
  mode: PlaybackMode,
  settings: PlayerSettings,
  startPosition: number,
  standaloneVod = false
): Partial<HlsConfig> {
  const profile = BUFFER_PROFILES[settings.bufferProfile];
  const isLive = mode === 'live';

  const base: Partial<HlsConfig> = {
    enableWorker: true,
    workerPath: getHlsWorkerPath(),
    autoStartLoad: false,
    startPosition,
    abrEwmaDefaultEstimate: 15_000_000,
    abrBandWidthFactor: 0.9,
    abrBandWidthUpFactor: 0.85,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    capLevelToPlayerSize: false,
    lowLatencyMode: isLive ? profile.lowLatencyMode : false,
    liveSyncMode: isLive && settings.bufferProfile === 'ultra-low' ? 'buffered' : 'edge',
    progressive: isLive && profile.lowLatencyMode && canStreamProgressively(),
    maxLiveSyncPlaybackRate: isLive ? profile.maxLiveSyncPlaybackRate : 1,
    liveDurationInfinity: false,
    maxBufferLength: profile.maxBufferLength,
    maxMaxBufferLength: profile.maxMaxBufferLength,
    backBufferLength: isLive
      ? profile.backBufferLength
      : Math.max(profile.backBufferLength, settings.localDvrMinutes * 60),
    highBufferWatchdogPeriod: profile.highBufferWatchdogPeriod,
  };

  if (
    isLive &&
    profile.liveSyncDuration !== undefined &&
    profile.liveMaxLatencyDuration !== undefined
  ) {
    base.liveSyncDuration = profile.liveSyncDuration;
    base.liveMaxLatencyDuration = profile.liveMaxLatencyDuration;
  } else {
    base.liveSyncDurationCount = isLive ? profile.liveSyncDurationCount : 3;
    base.liveMaxLatencyDurationCount = isLive
      ? profile.liveMaxLatencyDurationCount
      : Infinity;
  }

  if (standaloneVod && mode === 'vod-dvr') {
    // Feed long VOD segments to the transmuxer in chunks as they arrive.
    base.progressive = canStreamProgressively();
    // Recorded segments can be fetched again. Reserve memory for upcoming video.
    base.maxBufferLength = 30;
    base.maxMaxBufferLength = 60;
    base.backBufferLength = 30;
  }
  return base;
}

// hls.js 'buffered' still writes currentTime when there are no ranges at all
// and the playhead has fallen outside the sliding window. Defer that recovery
// until data arrives. Keep the loader's initial position and manual seeks intact.
// This narrow adapter depends on the installed hls.js controller implementation.
export function guardEmptyLiveSync(hls: Hls): void {
  const { streamController } = hls as unknown as {
    streamController?: {
      synchronizeToLiveEdge: (details: unknown) => void;
      media: HTMLMediaElement | null;
    };
  };
  if (!streamController?.synchronizeToLiveEdge) return;
  const sync = streamController.synchronizeToLiveEdge.bind(streamController);
  streamController.synchronizeToLiveEdge = details => {
    const media = streamController.media;
    if (hls.config.liveSyncMode === 'buffered' && media?.readyState && !media.buffered.length) {
      return;
    }
    sync(details);
  };
}

function createSyntheticStats(byteLength: number): LoaderStats {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    aborted: false,
    loaded: byteLength,
    retry: 0,
    total: byteLength,
    chunkCount: 1,
    bwEstimate: 8_000_000,
    loading: { start: now, first: now, end: now },
    parsing: { start: now, end: now },
    buffering: { start: now, first: now, end: now },
  };
}

function getPayloadByteLength(data: unknown): number {
  if (data instanceof ArrayBuffer) {
    return data.byteLength;
  }
  if (ArrayBuffer.isView(data)) {
    return data.byteLength;
  }
  return 0;
}

function cloneToArrayBuffer(data: unknown, allowTransfer = false): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) {
    return allowTransfer ? data : data.slice(0);
  }
  if (ArrayBuffer.isView(data)) {
    if (
      allowTransfer &&
      data.byteOffset === 0 &&
      data.byteLength === data.buffer.byteLength &&
      data.buffer instanceof ArrayBuffer
    ) {
      return data.buffer;
    }
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  return null;
}

function concatUint8Arrays(chunks: Uint8Array[]): ArrayBuffer {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

function computeVirtualOffsetSeconds(
  segments: SegmentEntry[],
  targetEpochMs: number
): number {
  let elapsed = 0;
  for (const seg of segments) {
    const startMs = seg.programDateTimeMs;
    const endMs = startMs + seg.duration * 1000;
    if (targetEpochMs <= startMs) {
      return elapsed;
    }
    if (targetEpochMs < endMs && seg.duration > 0) {
      return elapsed + (targetEpochMs - startMs) / 1000;
    }
    elapsed += seg.duration;
  }
  return elapsed;
}

function computeEpochFromVirtualTime(
  segments: SegmentEntry[],
  currentTimeSeconds: number
): number | null {
  if (segments.length === 0) {
    return null;
  }
  let elapsed = 0;
  for (const seg of segments) {
    if (currentTimeSeconds <= elapsed + seg.duration) {
      const localOffsetMs = Math.max(0, currentTimeSeconds - elapsed) * 1000;
      return seg.programDateTimeMs + localOffsetMs;
    }
    elapsed += seg.duration;
  }
  const last = segments[segments.length - 1];
  return last.programDateTimeMs + last.duration * 1000;
}

async function fetchTextWithFallback(url: string): Promise<string> {
  try {
    const response = await fetch(toProxiedMediaUrl(url));
    if (response.ok) {
      return await response.text();
    }
  } catch {
    // Fall through to background script fetch when CORS blocks direct access.
  }

  const req: BackgroundRequest = { type: 'FETCH_TEXT', url };
  const res = await sendBackgroundRequest<string>(req);
  if (res.ok && typeof res.data === 'string') {
    return res.data;
  }
  throw new Error(!res.ok ? res.error : 'Background FETCH_TEXT failed');
}

/**
 * Hybrid HLS playback engine providing anti-lag buffer profiles, an in-memory
 * local DVR ring buffer, and seamless fallback to live-to-VOD rewind.
 */
export class HlsDvrEngine {
  private readonly video: HTMLVideoElement;
  private settings: PlayerSettings;
  private readonly ringBuffer: DvrRingBuffer;
  private hls: PrefetchHls | null = null;
  private initialStart: ReturnType<typeof prepareUltraLowStart> | null = null;
  private trace: ReturnType<typeof traceLiveStart> | null = null;
  private streamInfo: LiveStreamInfo | null = null;
  private mode: PlaybackMode = 'live';
  private desiredLevelIndex = -1;
  private liveEdgeEpochMs = 0;
  private hasPlaylistEdge = false;
  private targetDurationSeconds = 2;
  private activeMediaPlaylistUrl: string | null = null;
  private loadedVirtualSegments: SegmentEntry[] = [];
  private pendingTargetEpochMs: number | null = null;
  private lastCapturedCc: number | null = null;
  private lastCapturedSn: number | null = null;

  private adSwapActive = false;
  private adSwapRecoveryCount = 0;
  private lastAdSwapAtMs = 0;
  /** Web App only: accommodations the extension does not need. */
  private webMode = false;
  private backupVariantUrl: string | null = null;
  private backupFetchPromise: Promise<BackupLivePlaylistResult | null> | null = null;
  private authToken?: string;
  private supportedCodecs?: string;

  private isStandaloneVod = false;
  private vodEvents = { waiting: 0, stalled: 0, seek: null };
  private readonly onVideoStalled = () => {
    if (this.isStandaloneVod) this.vodEvents.stalled++;
  };
  private vodDurationSeconds = 0;
  private userPlaybackRate = 1;

  private pollerTimer: ReturnType<typeof setInterval> | null = null;
  private pollingInFlight = false;
  private timelineTimer: ReturnType<typeof setInterval> | null = null;
  private mediaRecoveryTimestamps: number[] = [];
  private networkRetryCount = 0;
  private currentSourceUrl: string | null = null;
  private isFmp4LiveStream = false;
  private prefetchCooldown = 0;
  private lastCooldownSN = -1;
  private sessionUsesProgressiveLoader = false;
  private lastPromotedPrefetchUrls: string[] = [];
  private levelParsingRecoveryCount = 0;
  private highForwardBufferTicks = 0;
  private lastUltraLowSnapAtMs = 0;
  private pausedLiveEpochMs: number | null = null;
  private pausedDvrEpochMs: number | null = null;
  private readonly failedLevelIndices = new Set<number>();
  private readonly cleanRestartAttemptedLevels = new Set<number>();
  private destroyed = false;

  private readonly listeners = new Map<EngineEvent, Set<EngineEventHandler>>();
  private lastTimelineEmitAtMs = 0;
  private readonly onVideoPlay = () => {
    if (this.resumeFromPause()) {
      return;
    }
    this.emitTimeline();
  };
  private readonly onVideoPause = () => this.handleVideoPause();
  private readonly onVideoTimeUpdate = () => {
    this.checkLiveEdgePlaybackRate();
    const now = Date.now();
    if (now - this.lastTimelineEmitAtMs >= 250) {
      this.emitTimeline();
    }
  };
  private readonly onVideoSeeked = () => {
    this.pendingTargetEpochMs = null;
    this.emitTimeline();
  };
  private readonly onVideoRateChange = () => {
    if (
      Math.abs(this.userPlaybackRate - 1) > 0.01 &&
      Math.abs(this.video.playbackRate - this.userPlaybackRate) > 0.01
    ) {
      this.video.playbackRate = this.userPlaybackRate;
    }
    this.emitTimeline();
  };
  private readonly onVideoWaiting = () => {
    if (this.isStandaloneVod) this.vodEvents.waiting++;
    this.checkLiveEdgePlaybackRate();
    this.emit('loading', true);
  };
  private readonly onVideoPlaying = () => {
    this.emit('loading', false);
    this.emitTimeline();
  };
  private readonly onVideoEnded = () => this.handleVideoEnded();

  private preferredQualityRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  private webUserPaused = false;
  private webSessionStarted = false;

  /**
   * Web App only: every play() here swallows its rejection, so a blocked autoplay
   * or a play() aborted by a session restart left the live paused for good.
   */
  private ensureWebStartPlayback(hls: Hls): void {
    if (
      this.destroyed ||
      this.hls !== hls ||
      this.webSessionStarted ||
      this.webUserPaused ||
      this.initialStart?.pending ||
      !this.video.paused ||
      this.mode === 'local-dvr'
    ) {
      return;
    }
    this.video.play().catch((err: unknown) => {
      if ((err as { name?: string } | null)?.name === 'NotAllowedError' && !this.video.muted) {
        // Browsers allow muted autoplay without a user gesture.
        this.video.muted = true;
        this.video.play().catch(() => {});
      }
    });
  }

  /** Returns to the preferred quality after an unrequested downgrade. */
  private schedulePreferredQualityRestore(hls: Hls, switchedLevel: number): void {
    if (this.preferredQualityRestoreTimer !== null) {
      clearTimeout(this.preferredQualityRestoreTimer);
      this.preferredQualityRestoreTimer = null;
    }
    const target = this.desiredLevelIndex >= 0 ? this.desiredLevelIndex : hls.manualLevel;
    if (this.settings.autoQuality || target < 0 || switchedLevel === target) {
      return;
    }
    this.preferredQualityRestoreTimer = setTimeout(() => {
      this.preferredQualityRestoreTimer = null;
      if (this.destroyed || this.hls !== hls || this.mode === 'local-dvr' || this.settings.autoQuality) {
        return;
      }
      if (hls.currentLevel !== target && !this.failedLevelIndices.has(target)) {
        hls.currentLevel = target;
      }
    }, 15_000);
  }

  /** A network failure is transient, so try the level again later. */
  private scheduleLevelRetry(levelIdx: number): void {
    setTimeout(() => {
      if (this.destroyed || !this.failedLevelIndices.delete(levelIdx)) {
        return;
      }
      if (this.hls && this.mode === 'live' && !this.settings.autoQuality) {
        this.desiredLevelIndex = -1;
        this.applyPreferredQuality(this.hls.levels.length);
      }
    }, 60_000);
  }

  /** Enables Web App-only behaviors (startup playback retry with muted fallback). */
  enableWebMode(): void {
    this.webMode = true;
  }

  constructor(video: HTMLVideoElement, settings: PlayerSettings) {
    this.video = video;
    this.settings = { ...settings };
    this.ringBuffer = new DvrRingBuffer(settings.localDvrMinutes);

    this.video.playsInline = true;
    const hasManagedMediaSource =
      (typeof window !== 'undefined' &&
        typeof (window as Window & { ManagedMediaSource?: unknown })
          .ManagedMediaSource !== 'undefined') ||
      (typeof globalThis !== 'undefined' &&
        typeof (globalThis as { ManagedMediaSource?: unknown })
          .ManagedMediaSource !== 'undefined');
    if (hasManagedMediaSource) {
      (
        this.video as HTMLVideoElement & { disableRemotePlayback?: boolean }
      ).disableRemotePlayback = true;
    }
    this.video.volume = Math.max(0, Math.min(1, settings.volume));
    this.video.muted = settings.muted;

    this.attachVideoListeners();
    this.timelineTimer = setInterval(() => {
      if (!this.destroyed && (this.streamInfo || this.isStandaloneVod)) {
        if (
          this.adSwapActive &&
          this.lastAdSwapAtMs > 0 &&
          Date.now() - this.lastAdSwapAtMs > 10_000
        ) {
          this.setAdSwapActive(false);
          this.backupVariantUrl = null;
        }
        this.checkLiveEdgePlaybackRate();
        this.checkUltraLowLatencySnap();
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
          this.emitTimeline();
        }
      }
    }, 500);
  }

  /**
   * Stores optional auth token and codec context used by background ad-swap requests.
   */
  setStreamContext(authToken?: string, supportedCodecs?: string): void {
    this.authToken = authToken;
    this.supportedCodecs = supportedCodecs;
  }

  /**
   * Load a Twitch live stream (with optional VOD metadata) in low-latency live mode.
   */
  load(streamInfo: LiveStreamInfo): void {
    if (this.destroyed) {
      return;
    }

    this.stopBackgroundPoller();
    this.ringBuffer.clear();
    this.isStandaloneVod = false;
    this.vodDurationSeconds = 0;
    this.setAdSwapActive(false);
    this.adSwapRecoveryCount = 0;
    this.backupVariantUrl = null;
    this.backupFetchPromise = null;
    this.streamInfo = streamInfo;
    this.activeMediaPlaylistUrl = null;
    this.loadedVirtualSegments = [];
    this.pendingTargetEpochMs = null;
    this.lastCapturedCc = null;
    this.lastCapturedSn = null;
    this.targetDurationSeconds = 2;
    this.mediaRecoveryTimestamps = [];
    this.networkRetryCount = 0;
    this.isFmp4LiveStream = false;
    this.prefetchCooldown = 0;
    this.lastPromotedPrefetchUrls = [];
    this.levelParsingRecoveryCount = 0;
    this.highForwardBufferTicks = 0;
    this.lastUltraLowSnapAtMs = 0;
    this.pausedLiveEpochMs = null;
    this.pausedDvrEpochMs = null;
    this.failedLevelIndices.clear();
    this.cleanRestartAttemptedLevels.clear();

    const now = Date.now();
    this.liveEdgeEpochMs = Math.max(streamInfo.streamStartedAtMs || 0, now);
    this.hasPlaylistEdge = false;
    this.userPlaybackRate = 1;
    this.video.playbackRate = 1;

    this.setMode('live');
    this.emit('loading', true);
    this.startHlsSession(streamInfo.liveMasterPlaylistUrl, 'live', -1, true);
  }

  /**
   * Load a standalone Twitch VOD directly in VOD-DVR mode starting at `startSeconds`.
   */
  loadVod(vodInfo: VodStreamInfo, startSeconds = 0): void {
    if (this.destroyed) {
      return;
    }

    this.stopBackgroundPoller();
    this.ringBuffer.clear();
    this.isStandaloneVod = true;
    this.vodEvents = { waiting: 0, stalled: 0, seek: null };
    this.vodDurationSeconds = Math.max(0, vodInfo.lengthSeconds);
    this.streamInfo = null;
    this.setAdSwapActive(false);
    this.adSwapRecoveryCount = 0;
    this.backupVariantUrl = null;
    this.backupFetchPromise = null;
    this.activeMediaPlaylistUrl = null;
    this.loadedVirtualSegments = [];
    this.pendingTargetEpochMs = null;
    this.lastCapturedCc = null;
    this.lastCapturedSn = null;
    this.targetDurationSeconds = 2;
    this.liveEdgeEpochMs = 0;
    this.hasPlaylistEdge = false;
    this.mediaRecoveryTimestamps = [];
    this.networkRetryCount = 0;
    this.isFmp4LiveStream = false;
    this.prefetchCooldown = 0;
    this.lastPromotedPrefetchUrls = [];
    this.levelParsingRecoveryCount = 0;
    this.highForwardBufferTicks = 0;
    this.lastUltraLowSnapAtMs = 0;
    this.pausedLiveEpochMs = null;
    this.pausedDvrEpochMs = null;
    this.failedLevelIndices.clear();
    this.cleanRestartAttemptedLevels.clear();
    this.userPlaybackRate = 1;
    this.video.playbackRate = 1;

    this.setMode('vod-dvr');
    this.emit('loading', true);
    this.startHlsSession(
      vodInfo.vodMasterPlaylistUrl,
      'vod-dvr',
      Math.max(0, startSeconds)
    );
  }

  /**
   * Return playback to the live edge and stop background playlist polling.
   */
  goLive(): void {
    if (this.destroyed || this.isStandaloneVod || !this.streamInfo) {
      return;
    }

    this.stopBackgroundPoller();
    const wasPausedLive = this.pausedLiveEpochMs !== null;
    this.pausedLiveEpochMs = null;
    this.pausedDvrEpochMs = null;
    this.pendingTargetEpochMs = null;
    this.loadedVirtualSegments = [];
    this.networkRetryCount = 0;
    this.userPlaybackRate = 1;
    this.video.playbackRate = 1;
    this.applyLiveSyncPolicy();

    if (this.mode === 'live' && this.hls) {
      const syncPos = this.hls.liveSyncPosition;
      if (
        !wasPausedLive &&
        typeof syncPos === 'number' &&
        Number.isFinite(syncPos) &&
        syncPos >= 0
      ) {
        this.video.currentTime = syncPos;
        if (!this.isTimeBuffered(syncPos)) {
          this.hls.startLoad(-1);
        }
      } else {
        this.hls.startLoad(-1);
      }
      this.video.play().catch(() => {});
      this.emitTimeline();
      return;
    }

    this.setMode('live');
    this.emit('loading', true);
    this.startHlsSession(this.streamInfo.liveMasterPlaylistUrl, 'live', -1);
  }

  /**
   * Seek to an absolute UTC epoch timestamp, seamlessly routing between live,
   * local in-memory DVR, and VOD rewind.
   */
  seekToEpochMs(targetEpochMs: number): void {
    if (this.destroyed || !Number.isFinite(targetEpochMs)) {
      return;
    }

    if (this.isStandaloneVod) {
      const durationSec =
        Number.isFinite(this.video.duration) && this.video.duration > 0
          ? this.video.duration
          : this.vodDurationSeconds;
      const durationMs = Math.max(0, durationSec * 1000);
      const clampedMs = Math.max(0, Math.min(durationMs, targetEpochMs));
      this.video.currentTime = clampedMs / 1000;
      this.emitTimeline();
      return;
    }

    if (!this.streamInfo) {
      return;
    }

    this.pausedLiveEpochMs = null;
    this.pausedDvrEpochMs = null;

    const timeRange = this.ringBuffer.getTimeRange();
    const resolution = resolveSeekTarget({
      targetEpochMs,
      liveEdgeEpochMs: this.liveEdgeEpochMs,
      localBufferStartEpochMs: timeRange?.startMs ?? null,
      vodStartEpochMs: this.streamInfo.vodStartedAtMs,
      vodAvailable: this.streamInfo.vodAvailable,
      enableVodRewind: this.settings.enableVodRewind,
    });

    if (resolution.targetMode === 'live') {
      this.goLive();
      return;
    }

    if (resolution.targetMode === 'local-dvr') {
      this.seekToLocalDvr(resolution.clampedEpochMs);
      return;
    }

    if (
      resolution.targetMode === 'vod-dvr' &&
      this.streamInfo.vodMasterPlaylistUrl
    ) {
      this.seekToVodDvr(
        resolution.clampedEpochMs,
        resolution.vodOffsetSeconds ?? 0,
        this.streamInfo.vodMasterPlaylistUrl
      );
    }
  }

  /**
   * Seek relative to the current playback epoch timestamp.
   */
  seekRelative(deltaSeconds: number): void {
    if (
      this.destroyed ||
      (!this.streamInfo && !this.isStandaloneVod) ||
      !Number.isFinite(deltaSeconds)
    ) {
      return;
    }
    const current = this.getTimelineState().currentEpochMs;
    this.seekToEpochMs(current + deltaSeconds * 1000);
  }

  togglePlay(): void {
    if (this.destroyed) {
      return;
    }
    if (this.webMode) {
      this.webUserPaused = !this.video.paused;
    }
    if (this.video.paused) {
      if (this.resumeFromPause()) {
        return;
      }
      this.video.play().catch(() => {});
    } else {
      this.video.pause();
    }
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) {
      return;
    }
    const clamped = Math.max(0, Math.min(1, volume));
    this.video.volume = clamped;
    this.settings.volume = clamped;
  }

  setMuted(muted: boolean): void {
    this.video.muted = muted;
    this.settings.muted = muted;
  }

  setPlaybackRate(rate: number): void {
    if (!Number.isFinite(rate)) {
      return;
    }
    const clamped = Math.max(0.25, Math.min(4, rate));
    this.userPlaybackRate = clamped;
    this.video.playbackRate = clamped;
    this.applyLiveSyncPolicy();
    this.emitTimeline();
  }

  setQuality(levelIndex: number): void {
    this.desiredLevelIndex = levelIndex;
    if (levelIndex >= 0) {
      this.failedLevelIndices.delete(levelIndex);
      this.cleanRestartAttemptedLevels.delete(levelIndex);
    }
    if (!this.hls) {
      return;
    }

    if (
      levelIndex >= 0 &&
      this.mode !== 'local-dvr' &&
      this.currentSourceUrl &&
      this.hls.currentLevel >= 0 &&
      this.hls.currentLevel !== levelIndex
    ) {
      const currentFamily = getCodecFamily(
        this.hls.levels[this.hls.currentLevel]?.videoCodec
      );
      const targetFamily = getCodecFamily(
        this.hls.levels[levelIndex]?.videoCodec
      );
      if (
        currentFamily !== 'unknown' &&
        targetFamily !== 'unknown' &&
        currentFamily !== targetFamily
      ) {
        this.restartCurrentSession(true);
        return;
      }
    }

    this.hls.currentLevel = levelIndex;
  }

  setBufferProfile(profile: BufferProfile): void {
    this.settings.bufferProfile = profile;
    if (!this.hls || this.mode !== 'live') {
      return;
    }

    const nextUsesProgressive =
      BUFFER_PROFILES[profile].lowLatencyMode && canStreamProgressively();
    if (
      nextUsesProgressive !== this.sessionUsesProgressiveLoader &&
      this.currentSourceUrl &&
      !this.video.paused &&
      this.pausedLiveEpochMs === null
    ) {
      this.restartCurrentSession(false);
      return;
    }

    this.applyLiveSyncPolicy();

    const syncPos = this.hls.liveSyncPosition;
    if (
      !this.video.paused &&
      this.pausedLiveEpochMs === null &&
      typeof syncPos === 'number' &&
      Number.isFinite(syncPos) &&
      syncPos >= 0 &&
      syncPos - this.video.currentTime > 1.0 &&
      this.userPlaybackRate >= 0.99
    ) {
      this.video.currentTime = syncPos;
      if (!this.isTimeBuffered(syncPos)) {
        this.hls.startLoad(-1);
      }
      this.emitTimeline();
    }
  }

  private isActiveLevelHighResOrFmp4(): boolean {
    if (!this.hls) {
      return false;
    }
    const levelIdx =
      this.hls.currentLevel >= 0
        ? this.hls.currentLevel
        : this.desiredLevelIndex >= 0
          ? this.desiredLevelIndex
          : -1;
    if (levelIdx < 0 || levelIdx >= this.hls.levels.length) {
      return false;
    }
    const level = this.hls.levels[levelIdx];
    const family = getCodecFamily(level?.videoCodec);
    return (
      (level?.height ?? 0) >= 1440 ||
      family === 'hevc' ||
      family === 'av1'
    );
  }

  private applyLiveSyncPolicy(): void {
    if (!this.hls || this.mode !== 'live') {
      return;
    }

    const cfg = BUFFER_PROFILES[this.settings.bufferProfile];
    const hlsCfg = this.hls.config as Partial<HlsConfig>;
    hlsCfg.liveSyncMode = this.settings.bufferProfile === 'ultra-low' ? 'buffered' : 'edge';
    const hasCustomSpeed = Math.abs(this.userPlaybackRate - 1) > 0.01;
    const isSlowMotion = this.userPlaybackRate < 0.99;

    if (isSlowMotion) {
      hlsCfg.lowLatencyMode = false;
      this.hls.lowLatencyMode = false;
      hlsCfg.maxLiveSyncPlaybackRate = 1;
      hlsCfg.liveSyncDuration = undefined;
      hlsCfg.liveMaxLatencyDuration = undefined;
      hlsCfg.liveSyncDurationCount = 3;
      hlsCfg.liveMaxLatencyDurationCount = Infinity;
      hlsCfg.maxBufferLength = Math.max(cfg.maxBufferLength, 30);
      hlsCfg.maxMaxBufferLength = Math.max(cfg.maxMaxBufferLength, 60);
      hlsCfg.highBufferWatchdogPeriod = cfg.highBufferWatchdogPeriod;
      if (Math.abs(this.video.playbackRate - this.userPlaybackRate) > 0.001) {
        this.video.playbackRate = this.userPlaybackRate;
      }
    } else {
      const adaptive = resolveUltraLowLiveParams(
        cfg,
        this.isActiveLevelHighResOrFmp4(),
        hasCustomSpeed
      );
      hlsCfg.lowLatencyMode = adaptive.lowLatencyMode;
      this.hls.lowLatencyMode = adaptive.lowLatencyMode;
      hlsCfg.maxLiveSyncPlaybackRate = adaptive.maxLiveSyncPlaybackRate;
      if (
        adaptive.liveSyncDuration !== undefined &&
        adaptive.liveMaxLatencyDuration !== undefined
      ) {
        hlsCfg.liveSyncDurationCount = undefined;
        hlsCfg.liveMaxLatencyDurationCount = undefined;
        hlsCfg.liveSyncDuration = adaptive.liveSyncDuration;
        hlsCfg.liveMaxLatencyDuration = adaptive.liveMaxLatencyDuration;
      } else {
        hlsCfg.liveSyncDuration = undefined;
        hlsCfg.liveMaxLatencyDuration = undefined;
        hlsCfg.liveSyncDurationCount = cfg.liveSyncDurationCount;
        hlsCfg.liveMaxLatencyDurationCount = cfg.liveMaxLatencyDurationCount;
      }
      hlsCfg.maxBufferLength = adaptive.maxBufferLength;
      hlsCfg.maxMaxBufferLength = adaptive.maxMaxBufferLength;
      hlsCfg.highBufferWatchdogPeriod = adaptive.highBufferWatchdogPeriod;
      if (
        adaptive.maxLiveSyncPlaybackRate === 1 &&
        Math.abs(this.video.playbackRate - this.userPlaybackRate) > 0.001
      ) {
        this.video.playbackRate = this.userPlaybackRate;
      }
    }

    hlsCfg.backBufferLength = cfg.backBufferLength;
  }

  updateSettings(settings: PlayerSettings): void {
    const prev = this.settings;
    this.settings = { ...settings };

    if (prev.bufferProfile !== settings.bufferProfile) {
      this.setBufferProfile(settings.bufferProfile);
    }

    if (prev.localDvrMinutes !== settings.localDvrMinutes) {
      this.ringBuffer.setMaxMinutes(settings.localDvrMinutes);
      this.emitTimeline();
    }

    if (prev.volume !== settings.volume) {
      this.video.volume = Math.max(0, Math.min(1, settings.volume));
    }

    if (prev.muted !== settings.muted) {
      this.video.muted = settings.muted;
    }

    if (
      prev.autoQuality !== settings.autoQuality ||
      prev.preferredQuality !== settings.preferredQuality
    ) {
      if (settings.autoQuality) {
        this.desiredLevelIndex = -1;
        if (this.hls && this.mode !== 'local-dvr') {
          this.hls.currentLevel = -1;
        }
      } else if (this.hls && this.hls.levels.length > 0 && this.mode !== 'local-dvr') {
        this.desiredLevelIndex = -1;
        this.applyPreferredQuality(this.hls.levels.length);
      }
    }

    if (prev.adSwapEnabled && !settings.adSwapEnabled) {
      this.setAdSwapActive(false);
      this.backupVariantUrl = null;
    }
  }

  getTimelineState(): TimelineState {
    if (this.isStandaloneVod) {
      const durationSec =
        Number.isFinite(this.video.duration) && this.video.duration > 0
          ? this.video.duration
          : this.vodDurationSeconds;
      const durationMs = Math.max(0, durationSec * 1000);
      const currentMs = Math.max(
        0,
        Math.min(
          durationMs,
          (Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0) * 1000
        )
      );
      return {
        mode: 'vod-dvr',
        isLiveEdge: false,
        paused: this.video.paused,
        currentEpochMs: currentMs,
        liveEdgeEpochMs: durationMs,
        timelineStartEpochMs: 0,
        localBufferStartEpochMs: durationMs,
        localBufferEndEpochMs: durationMs,
        vodStartEpochMs: 0,
        vodAvailable: true,
        latencySeconds: 0,
        playbackRate: this.userPlaybackRate,
        isStandaloneVod: true,
      };
    }

    const range = this.ringBuffer.getTimeRange();
    const localBufferStartEpochMs = range?.startMs ?? this.liveEdgeEpochMs;
    const localBufferEndEpochMs = range?.endMs ?? this.liveEdgeEpochMs;
    const vodStartEpochMs =
      this.streamInfo?.vodAvailable && this.streamInfo.vodStartedAtMs !== null
        ? this.streamInfo.vodStartedAtMs
        : null;

    const timelineStartEpochMs =
      this.streamInfo?.vodAvailable &&
      this.settings.enableVodRewind &&
      vodStartEpochMs !== null
        ? Math.min(vodStartEpochMs, localBufferStartEpochMs)
        : localBufferStartEpochMs;

    const rawCurrentEpochMs = this.computeCurrentEpochMs(
      localBufferEndEpochMs,
      vodStartEpochMs
    );
    const latencySeconds = Math.max(
      0,
      (this.liveEdgeEpochMs - rawCurrentEpochMs) / 1000
    );
    const liveSyncPos = this.hls?.liveSyncPosition;
    const nearLiveSync =
      typeof liveSyncPos === 'number' &&
      Number.isFinite(liveSyncPos) &&
      liveSyncPos >= 0 &&
      liveSyncPos - this.video.currentTime <= 4.0;
    const profileLiveThresholdMs = Math.max(
      LIVE_EDGE_SNAP_THRESHOLD_MS,
      (BUFFER_PROFILES[this.settings.bufferProfile].liveSyncDurationCount + 2) *
        this.targetDurationSeconds *
        1000
    );
    const isLiveEdge =
      this.mode === 'live' &&
      !this.video.paused &&
      (nearLiveSync ||
        this.liveEdgeEpochMs - rawCurrentEpochMs <= profileLiveThresholdMs);
    const currentEpochMs = isLiveEdge ? this.liveEdgeEpochMs : rawCurrentEpochMs;

    return {
      mode: this.mode,
      isLiveEdge,
      paused: this.video.paused,
      currentEpochMs,
      liveEdgeEpochMs: this.liveEdgeEpochMs,
      timelineStartEpochMs,
      localBufferStartEpochMs,
      localBufferEndEpochMs,
      vodStartEpochMs,
      vodAvailable: Boolean(this.streamInfo?.vodAvailable && this.settings.enableVodRewind),
      latencySeconds,
      playbackRate: this.userPlaybackRate,
    };
  }

  getStats(): PlayerStats {
    const dvrStats = this.ringBuffer.getStats();

    const quality =
      typeof this.video.getVideoPlaybackQuality === 'function'
        ? this.video.getVideoPlaybackQuality()
        : null;

    const rawBw = this.hls?.bandwidthEstimate;
    const bandwidthKbps =
      typeof rawBw === 'number' && Number.isFinite(rawBw) && rawBw > 0
        ? Math.round(rawBw / 1000)
        : 0;

    const activeLevelIdx = this.getCurrentLevel();
    const activeLevel =
      activeLevelIdx >= 0 ? this.hls?.levels[activeLevelIdx] : undefined;

    const width = activeLevel?.width || this.video.videoWidth || 0;
    const height = activeLevel?.height || this.video.videoHeight || 0;
    const resolution = width > 0 && height > 0 ? `${width}x${height}` : '—';
    const fps = activeLevel?.frameRate ? Math.round(activeLevel.frameRate) : 0;

    return {
      mode: this.mode,
      bufferProfile: this.settings.bufferProfile,
      ...readDiagnostics(this.video, this.hls, this.mode === 'live'),
      startup: this.isStandaloneVod ? { ...this.vodEvents } : this.trace ? { ...this.trace.counts } : null,
      dvrSegmentsCount: dvrStats.count,
      dvrDurationSeconds: dvrStats.durationSeconds,
      dvrMemoryBytes: dvrStats.totalBytes,
      droppedFrames: quality?.droppedVideoFrames ?? 0,
      totalFrames: quality?.totalVideoFrames ?? 0,
      bandwidthKbps,
      resolution,
      fps,
      adSwapActive: this.adSwapActive,
    };
  }

  getLevels(): QualityLevel[] {
    if (!this.hls) {
      return [];
    }

    const detectCodec = (
      videoCodec?: string
    ): { label: string | null; rank: number } => {
      const c = (videoCodec ?? '').toLowerCase();
      if (c.startsWith('av01')) {
        return { label: 'AV1', rank: 3 };
      }
      if (c.startsWith('hvc1') || c.startsWith('hev1')) {
        return { label: 'HEVC', rank: 2 };
      }
      if (c.startsWith('avc1')) {
        return { label: 'H.264', rank: 1 };
      }
      return { label: null, rank: 0 };
    };

    const heightCounts = new Map<number, number>();
    for (const lvl of this.hls.levels) {
      heightCounts.set(lvl.height, (heightCounts.get(lvl.height) ?? 0) + 1);
    }

    return this.hls.levels
      .map((level, index) => {
        const fps = level.frameRate > 0 ? Math.round(level.frameRate) : undefined;
        const fallbackName =
          level.height > 0
            ? `${level.height}p${fps && fps > 30 ? fps : ''}`
            : `Level ${index + 1}`;
        let name = level.name || fallbackName;
        if (level.height >= 1440 && !/\b2k\b/i.test(name)) {
          name = `${name} (2K)`;
        }
        const codec = detectCodec(level.videoCodec);
        const duplicateHeight = (heightCounts.get(level.height) ?? 0) > 1;
        if (codec.label && (duplicateHeight || codec.rank >= 2)) {
          name = `${name} • ${codec.label}`;
        }
        return {
          index,
          name,
          width: level.width,
          height: level.height,
          bitrate: level.bitrate,
          fps,
          _codecRank: codec.rank,
        };
      })
      .sort(
        (a, b) =>
          b.height - a.height ||
          b._codecRank - a._codecRank ||
          b.bitrate - a.bitrate
      )
      .map(({ _codecRank: _ignored, ...rest }) => rest);
  }

  getSelectedLevel(): number {
    return this.hls?.manualLevel ?? -1;
  }

  getCurrentLevel(): number {
    if (!this.hls) {
      return -1;
    }
    return this.hls.currentLevel;
  }

  on(event: EngineEvent, handler: EngineEventHandler): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    this.stopBackgroundPoller();
    this.pausedLiveEpochMs = null;
    this.pausedDvrEpochMs = null;
    if (this.timelineTimer !== null) {
      clearInterval(this.timelineTimer);
      this.timelineTimer = null;
    }

    this.detachVideoListeners();
    this.trace?.stop('destroy');
    this.trace = null;
    this.destroyHlsInstance();
    this.ringBuffer.clear();
    this.listeners.clear();
  }

  private seekToLocalDvr(targetEpochMs: number): void {
    const segments = this.ringBuffer.getAll();
    if (segments.length === 0) {
      this.goLive();
      return;
    }

    const first = segments[0];
    const last = segments[segments.length - 1];
    const clampedEpochMs = Math.max(
      first.programDateTimeMs,
      Math.min(targetEpochMs, last.programDateTimeMs + last.duration * 1000)
    );

    // Fast path: if already playing local-dvr and target falls inside the currently loaded
    // virtual playlist window, seek the underlying <video> directly without recreating Hls.
    if (this.mode === 'local-dvr' && this.hls && this.loadedVirtualSegments.length > 0) {
      const loadedFirst = this.loadedVirtualSegments[0];
      const loadedLast =
        this.loadedVirtualSegments[this.loadedVirtualSegments.length - 1];
      const loadedEndMs = loadedLast.programDateTimeMs + loadedLast.duration * 1000;
      if (
        clampedEpochMs >= loadedFirst.programDateTimeMs &&
        clampedEpochMs <= loadedEndMs
      ) {
        const playingDate = this.hls.playingDate;
        if (playingDate instanceof Date && Number.isFinite(playingDate.getTime())) {
          this.video.currentTime = Math.max(
            0,
            this.video.currentTime + (clampedEpochMs - playingDate.getTime()) / 1000
          );
        } else {
          this.video.currentTime = computeVirtualOffsetSeconds(
            this.loadedVirtualSegments,
            clampedEpochMs
          );
        }
        this.emitTimeline();
        return;
      }
    }

    this.setMode('local-dvr');
    this.startBackgroundPoller();
    this.pendingTargetEpochMs = clampedEpochMs;
    this.loadedVirtualSegments = segments;
    this.networkRetryCount = 0;

    const startPosition = computeVirtualOffsetSeconds(segments, clampedEpochMs);
    this.emit('loading', true);
    this.startHlsSession(DVR_VIRTUAL_PLAYLIST_URL, 'local-dvr', startPosition);
  }

  private seekToVodDvr(
    clampedEpochMs: number,
    vodOffsetSeconds: number,
    vodUrl: string
  ): void {
    if (this.mode === 'vod-dvr' && this.hls) {
      this.video.currentTime = vodOffsetSeconds;
      this.emitTimeline();
      return;
    }

    this.setMode('vod-dvr');
    this.startBackgroundPoller();
    this.pendingTargetEpochMs = clampedEpochMs;
    this.loadedVirtualSegments = [];
    this.networkRetryCount = 0;

    this.emit('loading', true);
    this.startHlsSession(vodUrl, 'vod-dvr', vodOffsetSeconds);
  }

  private startHlsSession(
    sourceUrl: string,
    mode: PlaybackMode,
    startPosition: number,
    initialLiveLoad = false
  ): void {
    if (initialLiveLoad || mode !== 'live') {
      this.trace?.stop('session-change');
      this.trace = null;
    }
    this.destroyHlsInstance();
    this.currentSourceUrl = sourceUrl;
    this.isFmp4LiveStream = false;
    this.highForwardBufferTicks = 0;
    // Startup grace period so ultra-low snap never seeks during initial buffering.
    this.lastUltraLowSnapAtMs = Date.now();

    const baseConfig = buildHlsSessionConfig(mode, this.settings, startPosition, this.isStandaloneVod);
    if (this.isStandaloneVod && toProxiedMediaUrl(sourceUrl) !== sourceUrl) {
      baseConfig.progressive = false;
    }
    this.sessionUsesProgressiveLoader =
      Boolean(baseConfig.progressive) && canStreamProgressively();
    const config: Partial<HlsConfig> = {
      ...baseConfig,
      startLevel: this.desiredLevelIndex,
      // By default hls.js drops a manual quality to ABR on any transient network
      // error and never returns to it (Source -> 720p for the session).
      preserveManualLevelOnError: true,
      pLoader: this.createPlaylistLoaderClass(),
      fLoader: this.createFragmentLoaderClass(Boolean(baseConfig.progressive)),
    };

    let hls: PrefetchHls;
    try {
      hls = new PrefetchHls(config);
      hls.adTimeline.log = (event, fields) => this.trace?.adEvent(event, fields);
      hls.onTransition = transition => this.trace?.record('prefetch-transition', transition);
      if (mode === 'live') guardEmptyLiveSync(hls);
    } catch (err) {
      this.emit('loading', false);
      this.emit(
        'error',
        err instanceof Error ? err.message : 'Errore inizializzazione player HLS'
      );
      return;
    }
    this.hls = hls;
    if (initialLiveLoad && mode === 'live') {
      this.trace = traceLiveStart(this.video, () => this.hls, this.settings.bufferProfile,
        () => ({ adSwap: this.adSwapActive, prefetchDisabled: this.prefetchCooldown > 0 }));
    } else {
      this.trace?.record('hls-restart');
    }
    if (initialLiveLoad && mode === 'live' && this.settings.bufferProfile === 'ultra-low') {
      this.initialStart = prepareUltraLowStart(
        this.video,
        hls,
        () => this.settings.bufferProfile === 'ultra-low' &&
          this.userPlaybackRate === 1 && !this.adSwapActive,
        () => this.emit('loading', false),
        this.trace?.aligned,
        this.trace?.record
      );
      // A progressive fragment may be playable well before FRAG_BUFFERED.
      hls.on(Hls.Events.BUFFER_APPENDED, this.initialStart.check);
    }

    if (this.webMode) {
      this.webSessionStarted = false;
      const markStarted = (): void => {
        this.webSessionStarted = true;
        this.video.removeEventListener('playing', markStarted);
      };
      this.video.addEventListener('playing', markStarted);
      hls.on(Hls.Events.FRAG_BUFFERED, () => this.ensureWebStartPlayback(hls));
    }

    // Count consecutive failures only: a few network errors spread over hours
    // must not ban the preferred quality for the whole session.
    hls.on(Hls.Events.BUFFER_APPENDED, () => this.trace?.append());
    hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
      this.networkRetryCount = 0;
      const loading = data?.frag?.stats?.loading;
      if (loading) this.trace?.record('frag-loaded', {
        sn: data.frag.sn, downloadMs: loading.end - loading.start, ttfbMs: loading.first - loading.start,
      });
    });
    // hls.js error fail-over can still load a lower level: go back to the
    // preferred one once the network has had time to recover.
    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      this.schedulePreferredQualityRestore(hls, data.level);
    });

    hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
      if (this.destroyed || this.hls !== hls) {
        return;
      }
      this.applyPreferredQuality(data.levels.length);
      this.applyLiveSyncPolicy();
      hls.startLoad(startPosition);
      if (Math.abs(this.video.playbackRate - this.userPlaybackRate) > 0.01) {
        this.video.playbackRate = this.userPlaybackRate;
      }
      this.emit('levels', this.getLevels());
      if (!this.initialStart?.pending) {
        this.emit('loading', false);
        this.video.play().catch(() => {});
      }
      this.emitTimeline();
    });

    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      if (this.destroyed || this.hls !== hls) {
        return;
      }
      this.applyLiveSyncPolicy();
      this.emit('levelSwitched', data.level);
      this.emitTimeline();
    });

    hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
      if (this.destroyed || this.hls !== hls || this.mode !== 'live') {
        return;
      }
      if (data.details.url) {
        this.activeMediaPlaylistUrl = data.details.url;
      }
      if (data.details.targetduration > 0) {
        this.targetDurationSeconds = Math.ceil(data.details.targetduration);
      }
      const fragments = data.details.fragments;
      if (this.prefetchCooldown > 0 && !this.adSwapActive && fragments.length &&
          !data.details.playlistParsingError && !data.details.deltaUpdateFailed &&
          data.details.endSN > this.lastCooldownSN) {
        this.lastCooldownSN = data.details.endSN;
        this.prefetchCooldown--;
        this.trace?.record(this.prefetchCooldown ? 'prefetch-cooldown' : 'prefetch-retry',
          { remaining: this.prefetchCooldown, sn: this.lastCooldownSN });
      }
      const hasInitSeg = fragments.some((frag) => Boolean(frag.initSegment));
      if (hasInitSeg !== this.isFmp4LiveStream) {
        this.isFmp4LiveStream = hasInitSeg;
        this.applyLiveSyncPolicy();
      }
      if (fragments.length > 0) {
        const last = fragments[fragments.length - 1];
        const edgeMs =
          last.endProgramDateTime ??
          (last.programDateTime !== null
            ? last.programDateTime + last.duration * 1000
            : Date.now());
        if (!this.hasPlaylistEdge) {
          this.liveEdgeEpochMs = edgeMs;
          this.hasPlaylistEdge = true;
        } else {
          this.liveEdgeEpochMs = Math.max(this.liveEdgeEpochMs, edgeMs);
        }
      }
    });

    hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
      if (data?.frag) hls.adTimeline.buffered(data.frag);
      this.trace?.record('frag-buffered', { sn: data?.frag?.sn });
      if (this.destroyed || this.hls !== hls) {
        return;
      }
      this.levelParsingRecoveryCount = 0;
      this.pendingTargetEpochMs = null;
      this.initialStart?.check();
      if (!this.initialStart?.pending) {
        this.emit('loading', false);
      }
      this.emitTimeline();
    });

    hls.on(Hls.Events.ERROR, (_event, data) => {
      // Only include parser diagnostics, stripping URLs and playlist line payloads.
      const reason = data.details === Hls.ErrorDetails.LEVEL_PARSING_ERROR
        ? (data.reason || data.error?.message || '').split(/[\r\n(]/)[0]
            .replace(/https?:\S+/gi, '[url]').slice(0, 160)
        : undefined;
      this.trace?.record('hls-error/' + data.details, { fatal: data.fatal, reason, level: data.level });
      this.handleHlsError(hls, data);
    });

    hls.attachMedia(this.video);
    hls.loadSource(sourceUrl);
  }

  private isTimeBuffered(time: number): boolean {
    const buffered = this.video.buffered;
    for (let i = 0; i < buffered.length; i++) {
      if (time >= buffered.start(i) - 0.5 && time <= buffered.end(i) + 0.5) {
        return true;
      }
    }
    return false;
  }

  private createPlaylistLoaderClass(): PlaylistLoaderConstructor {
    const engine = this;
    const BaseLoaderClass = Hls.DefaultConfig.loader as {
      new (config: HlsConfig): Loader<PlaylistLoaderContext>;
    };

    return class DvrPlaylistLoader extends BaseLoaderClass {
      private localAborted = false;
      private localDestroyed = false;

      override load(
        context: PlaylistLoaderContext,
        config: LoaderConfiguration,
        callbacks: LoaderCallbacks<PlaylistLoaderContext>
      ): void {
        if (context.url.startsWith('btp-dvr://')) {
          this.context = context;
          this.localAborted = false;

          queueMicrotask(() => {
            if (this.localAborted || this.localDestroyed || engine.destroyed) {
              return;
            }
            engine.serveVirtualRequest(
              context,
              callbacks as unknown as LoaderCallbacks<LoaderContext>,
              (stats) => {
                this.stats = stats;
              }
            );
          });
          return;
        }

        const originalUrl = context.url;
        const requestUrl = toProxiedMediaUrl(originalUrl);
        const isProxied = requestUrl !== originalUrl;
        const requestContext = isProxied
          ? { ...context, url: requestUrl }
          : context;

        if (engine.mode !== 'live') {
          if (!isProxied) {
            super.load(context, config, callbacks);
            return;
          }
          super.load(
            requestContext,
            config,
            wrapProxiedCallbacks(
              callbacks,
              originalUrl,
              (response, stats, ctx, networkDetails) => {
                callbacks.onSuccess(response, stats, ctx, networkDetails);
              }
            )
          );
          return;
        }

        const handleLiveSuccess: LoaderOnSuccess<PlaylistLoaderContext> = (
          response,
          stats,
          ctx,
          networkDetails
        ) => {
          const isMediaPlaylist =
            typeof response.data === 'string' &&
            response.data.includes('#EXTINF');

          if (engine.mode === 'live' && isMediaPlaylist) {
            const playlistText = response.data as string;
            if (engine.settings.adSwapEnabled && hasActiveStitchedAd(playlistText)) {
              void engine.resolveBackupPlaylist().then((clean) => {
                if (this.localAborted || this.localDestroyed || engine.destroyed) {
                  return;
                }
                if (clean) {
                  engine.hls?.adTimeline.markBackup(ctx);
                  engine.lastAdSwapAtMs = Date.now();
                  engine.setAdSwapActive(true);
                  engine.emit('adSwapEnd', getStitchedAdEndMs(playlistText));
                } else {
                  engine.setAdSwapActive(false);
                }
                const finalResponse: LoaderResponse = clean
                  ? {
                      url: clean.url,
                      data: normalizeTwitchTargetDuration(clean.text),
                    }
                  : response;
                engine.trace?.playlist(clean?.text ?? playlistText, clean ? 'backup' : 'original', 0);
                engine.handleNetworkLoadSuccess(ctx, finalResponse);
                callbacks.onSuccess(finalResponse, stats, ctx, networkDetails);
              });
              return;
            }

            engine.setAdSwapActive(false);
            engine.adSwapRecoveryCount = 0;
            engine.backupVariantUrl = null;

            const promoted: string[] = [];
            const ultraLow = engine.settings.bufferProfile === 'ultra-low';
            const withPrefetch =
              ultraLow && !engine.prefetchCooldown
                ? promoteTwitchPrefetch(playlistText, promoted)
                : playlistText;
            if (ultraLow && ctx.type === 'level' &&
                !/^#EXT-X-(?:DISCONTINUITY\s*$|PART:|SKIP:)/m.test(playlistText) &&
                !/stitched-ad|x-tv-twitch-ad/i.test(playlistText)) {
              engine.hls?.markPromoted(ctx, promoted);
            }
            engine.lastPromotedPrefetchUrls = promoted;
            const normalizedText = normalizeTwitchTargetDuration(withPrefetch);
            engine.trace?.playlist(normalizedText, withPrefetch === playlistText ? 'original' : 'prefetch',
              engine.lastPromotedPrefetchUrls.length);
            const normalizedResponse =
              normalizedText !== playlistText
                ? { ...response, data: normalizedText }
                : response;
            engine.handleNetworkLoadSuccess(ctx, normalizedResponse);
            callbacks.onSuccess(normalizedResponse, stats, ctx, networkDetails);
            return;
          }

          engine.handleNetworkLoadSuccess(ctx, response);
          callbacks.onSuccess(response, stats, ctx, networkDetails);
        };

        const wrappedCallbacks: LoaderCallbacks<PlaylistLoaderContext> = isProxied
          ? wrapProxiedCallbacks(callbacks, originalUrl, handleLiveSuccess)
          : {
              ...callbacks,
              onSuccess: handleLiveSuccess,
            };

        super.load(requestContext, config, wrappedCallbacks);
      }

      override abort(): void {
        this.localAborted = true;
        super.abort();
      }

      override destroy(): void {
        this.localDestroyed = true;
        this.localAborted = true;
        super.destroy();
      }
    };
  }

  private createFragmentLoaderClass(
    useProgressiveFetch: boolean
  ): FragmentLoaderConstructor {
    const engine = this;
    const BaseFragmentLoader = (
      useProgressiveFetch && canStreamProgressively()
        ? FetchLoader
        : Hls.DefaultConfig.loader
    ) as unknown as {
      new (config: HlsConfig): Loader<FragmentLoaderContext>;
    };

    return class DvrFragmentLoader extends BaseFragmentLoader {
      private localAborted = false;
      private localDestroyed = false;

      override load(
        context: FragmentLoaderContext,
        config: LoaderConfiguration,
        callbacks: LoaderCallbacks<FragmentLoaderContext>
      ): void {
        if (context.url.startsWith('btp-dvr://')) {
          this.context = context;
          this.localAborted = false;

          queueMicrotask(() => {
            if (this.localAborted || this.localDestroyed || engine.destroyed) {
              return;
            }
            engine.serveVirtualRequest(
              context,
              callbacks as unknown as LoaderCallbacks<LoaderContext>,
              (stats) => {
                this.stats = stats;
              }
            );
          });
          return;
        }

        const originalUrl = context.url;
        const requestUrl = toProxiedMediaUrl(originalUrl);
        const isProxied = requestUrl !== originalUrl;
        const requestContext = isProxied
          ? { ...context, url: requestUrl }
          : context;

        if (engine.mode !== 'live') {
          if (!isProxied) {
            super.load(context, config, callbacks);
            return;
          }
          super.load(
            requestContext,
            config,
            wrapProxiedCallbacks(
              callbacks,
              originalUrl,
              (response, stats, ctx, networkDetails) => {
                callbacks.onSuccess(response, stats, ctx, networkDetails);
              }
            )
          );
          return;
        }

        const progressiveChunks: Uint8Array[] = [];
        const upstreamOnProgress = callbacks.onProgress;

        const handleLiveSuccess: LoaderOnSuccess<FragmentLoaderContext> = (
          response,
          stats,
          ctx,
          networkDetails
        ) => {
          callbacks.onSuccess(response, stats, ctx, networkDetails);
          if (engine.mode !== 'live' || ctx.part) {
            progressiveChunks.length = 0;
            return;
          }
          const usedProgressive =
            getPayloadByteLength(response.data) === 0 &&
            progressiveChunks.length > 0;
          const fullPayload = usedProgressive
            ? concatUint8Arrays(progressiveChunks)
            : response.data;
          progressiveChunks.length = 0;
          engine.handleNetworkLoadSuccess(
            ctx,
            {
              ...response,
              data: fullPayload,
            },
            usedProgressive
          );
        };

        const wrappedCallbacks: LoaderCallbacks<FragmentLoaderContext> = isProxied
          ? wrapProxiedCallbacks(callbacks, originalUrl, handleLiveSuccess)
          : {
              ...callbacks,
              onSuccess: handleLiveSuccess,
            };

        if (typeof upstreamOnProgress === 'function') {
          wrappedCallbacks.onProgress = (stats, ctx, data, networkDetails) => {
            const forwardCtx = isProxied ? { ...ctx, url: originalUrl } : ctx;
            // hls.js can synchronously transfer the buffer to its worker.
            // Copy DVR bytes before forwarding, while the buffer is attached.
            if (
              engine.mode === 'live' &&
              !engine.adSwapActive &&
              !ctx.part &&
              !originalUrl.toLowerCase().includes('stitched-ad')
            ) {
              const copied = cloneToArrayBuffer(data);
              if (copied && copied.byteLength > 0) {
                progressiveChunks.push(new Uint8Array(copied));
              }
            }
            upstreamOnProgress(stats, forwardCtx, data, networkDetails);
          };
        }

        super.load(requestContext, config, wrappedCallbacks);
      }

      override abort(): void {
        this.localAborted = true;
        super.abort();
      }

      override destroy(): void {
        this.localDestroyed = true;
        this.localAborted = true;
        super.destroy();
      }
    };
  }

  private serveVirtualRequest(
    context: LoaderContext,
    callbacks: LoaderCallbacks<LoaderContext>,
    assignStats: (stats: LoaderStats) => void
  ): void {
    const url = context.url;

    if (url === DVR_VIRTUAL_PLAYLIST_URL) {
      const segments = this.ringBuffer.getAll();
      this.loadedVirtualSegments = segments;
      // Keep virtual DVR playlist open (no #EXT-X-ENDLIST) so hls.js polls new
      // segments from the background ring buffer without firing `ended` and jumping to live.
      const playlist = buildVirtualPlaylist(segments, this.targetDurationSeconds, false);
      const byteLength = new TextEncoder().encode(playlist).byteLength;
      const stats = createSyntheticStats(byteLength);
      assignStats(stats);
      callbacks.onSuccess({ url, data: playlist }, stats, context, null);
      return;
    }

    if (url.startsWith(DVR_SEGMENT_PREFIX)) {
      const sn = Number.parseInt(url.slice(DVR_SEGMENT_PREFIX.length), 10);
      const entry = Number.isFinite(sn) ? this.ringBuffer.get(sn) : undefined;
      if (!entry) {
        const stats = createSyntheticStats(0);
        assignStats(stats);
        callbacks.onError(
          { code: 404, text: `DVR segment ${sn} unavailable` },
          context,
          null,
          stats
        );
        return;
      }

      const dataCopy = entry.data.slice(0);
      const stats = createSyntheticStats(dataCopy.byteLength);
      assignStats(stats);
      callbacks.onSuccess({ url, data: dataCopy }, stats, context, null);
      return;
    }

    if (url.startsWith(DVR_INIT_PREFIX)) {
      const rawInitUrl = decodeURIComponent(url.slice(DVR_INIT_PREFIX.length));
      const initData = this.ringBuffer.getInitSegment(rawInitUrl);
      if (!initData) {
        const stats = createSyntheticStats(0);
        assignStats(stats);
        callbacks.onError(
          { code: 404, text: 'DVR init segment unavailable' },
          context,
          null,
          stats
        );
        return;
      }

      const dataCopy = initData.slice(0);
      const stats = createSyntheticStats(dataCopy.byteLength);
      assignStats(stats);
      callbacks.onSuccess({ url, data: dataCopy }, stats, context, null);
      return;
    }

    const stats = createSyntheticStats(0);
    assignStats(stats);
    callbacks.onError({ code: 404, text: 'Unknown virtual DVR URL' }, context, null, stats);
  }

  private handleNetworkLoadSuccess(
    context: LoaderContext,
    response: LoaderResponse,
    ownsPayloadBuffer = false
  ): void {
    if (this.destroyed || this.mode !== 'live') {
      return;
    }

    if (context.type === 'level') {
      const playlistCtx = context as PlaylistLoaderContext;
      const activeUrl = playlistCtx.levelDetails?.url || context.url;
      if (activeUrl && !activeUrl.startsWith('btp-dvr://')) {
        this.activeMediaPlaylistUrl = activeUrl;
      }
      return;
    }

    if (context.type === 'media-fragment') {
      if (
        this.adSwapActive ||
        context.url.toLowerCase().includes('stitched-ad')
      ) {
        return;
      }
      const fragCtx = context as FragmentLoaderContext;
      if (fragCtx.frag) {
        if (fragCtx.frag.url?.toLowerCase().includes('stitched-ad')) {
          return;
        }
        this.captureLiveFragment(fragCtx.frag, response.data, ownsPayloadBuffer);
      }
    }
  }

  private getTargetBackupHeight(): number | undefined {
    if (!this.hls) {
      return undefined;
    }
    const idx =
      this.desiredLevelIndex >= 0
        ? this.desiredLevelIndex
        : this.hls.currentLevel;
    if (idx >= 0 && idx < this.hls.levels.length) {
      const h = this.hls.levels[idx]?.height ?? 0;
      if (h > 0) {
        return h;
      }
    }
    const prefMatch = /^(\d+)p/i.exec(this.settings.preferredQuality.trim());
    if (!this.settings.autoQuality && prefMatch) {
      const parsed = Number.parseInt(prefMatch[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    return undefined;
  }

  private async resolveBackupPlaylist(): Promise<{ url: string; text: string } | null> {
    if (this.destroyed || !this.streamInfo) {
      return null;
    }

    if (this.backupVariantUrl) {
      try {
        const cachedText = await fetchTextWithFallback(this.backupVariantUrl);
        if (!hasStitchedAd(cachedText)) {
          return { url: this.backupVariantUrl, text: cachedText };
        }
      } catch {
        // Cached backup playlist failed or expired; fall back to fresh resolution.
      }
      this.backupVariantUrl = null;
    }

    if (!this.backupFetchPromise) {
      const channel = this.streamInfo.channel;
      const authToken = this.authToken;
      const supportedCodecs = this.supportedCodecs;
      const targetHeight = this.getTargetBackupHeight();

      this.backupFetchPromise = this.requestBackupLivePlaylist(
        channel,
        authToken,
        supportedCodecs,
        targetHeight
      ).finally(() => {
        this.backupFetchPromise = null;
      });
    }

    const result = await this.backupFetchPromise;
    if (!result || hasStitchedAd(result.variantText)) {
      return null;
    }

    this.backupVariantUrl = result.variantUrl;
    return { url: result.variantUrl, text: result.variantText };
  }

  private async requestBackupLivePlaylist(
    channel: string,
    authToken?: string,
    supportedCodecs?: string,
    targetHeight?: number
  ): Promise<BackupLivePlaylistResult | null> {
    const req: BackgroundRequest = {
      type: 'FETCH_BACKUP_LIVE_PLAYLIST',
      channel,
      authToken,
      supportedCodecs,
      targetHeight,
    };

    try {
      const reply = await sendBackgroundRequest<BackupLivePlaylistResult | null>(req);
      if (!reply.ok) {
        return null;
      }
      return reply.data ?? null;
    } catch {
      return null;
    }
  }

  private captureLiveFragment(
    frag: Fragment,
    rawData: unknown,
    ownsBuffer = false
  ): void {
    if (this.adSwapActive || this.hls?.adTimeline.isBackup(frag) || frag.url?.toLowerCase().includes('stitched-ad')) {
      return;
    }
    const bufferCopy = cloneToArrayBuffer(rawData, ownsBuffer);
    if (!bufferCopy) {
      return;
    }

    if (frag.sn === 'initSegment') {
      if (frag.url) {
        this.ringBuffer.setInitSegment(frag.url, bufferCopy);
      }
      return;
    }

    if (typeof frag.sn !== 'number' || frag.sn < 0 || frag.bitrateTest) {
      return;
    }

    const prev = this.ringBuffer.getLast();

    let programDateTimeMs: number;
    if (
      typeof frag.programDateTime === 'number' &&
      Number.isFinite(frag.programDateTime) &&
      frag.programDateTime > 0
    ) {
      programDateTimeMs = frag.programDateTime;
    } else if (prev && frag.sn > prev.sn) {
      programDateTimeMs = prev.programDateTimeMs + prev.duration * 1000;
    } else {
      programDateTimeMs = Date.now() - frag.duration * 1000;
    }

    const discontinuity =
      (this.lastCapturedCc !== null &&
        frag.cc !== this.lastCapturedCc &&
        (this.lastCapturedSn === null || frag.sn > this.lastCapturedSn)) ||
      Boolean(frag.tagList?.some((tag) => tag[0] === 'DIS'));

    this.lastCapturedCc = frag.cc;
    this.lastCapturedSn = frag.sn;

    const initSegmentUrl = frag.initSegment?.url || undefined;
    if (
      initSegmentUrl &&
      !this.ringBuffer.getInitSegment(initSegmentUrl) &&
      frag.initSegment?.data
    ) {
      const initCopy = cloneToArrayBuffer(frag.initSegment.data);
      if (initCopy) {
        this.ringBuffer.setInitSegment(initSegmentUrl, initCopy);
      }
    }

    this.ringBuffer.push({
      sn: frag.sn,
      url: frag.url,
      duration: frag.duration,
      programDateTimeMs,
      data: bufferCopy,
      byteLength: bufferCopy.byteLength,
      discontinuity,
      initSegmentUrl,
    });

    this.liveEdgeEpochMs = Math.max(
      this.liveEdgeEpochMs,
      programDateTimeMs + frag.duration * 1000
    );
  }

  private startBackgroundPoller(): void {
    if (this.pollerTimer !== null) {
      return;
    }
    void this.pollLivePlaylist();
    this.pollerTimer = setInterval(() => {
      void this.pollLivePlaylist();
    }, 2000);
  }

  private stopBackgroundPoller(): void {
    if (this.pollerTimer !== null) {
      clearInterval(this.pollerTimer);
      this.pollerTimer = null;
    }
  }

  private shouldContinuePolling(): boolean {
    return (
      !this.destroyed &&
      !this.isStandaloneVod &&
      (this.mode !== 'live' || this.pausedLiveEpochMs !== null)
    );
  }

  private async pollLivePlaylist(): Promise<void> {
    if (
      !this.shouldContinuePolling() ||
      this.pollingInFlight ||
      !this.activeMediaPlaylistUrl
    ) {
      return;
    }

    this.pollingInFlight = true;
    const playlistUrl = this.activeMediaPlaylistUrl;

    try {
      const m3u8Text = await fetchTextWithFallback(playlistUrl);
      if (!this.shouldContinuePolling()) {
        return;
      }

      if (hasStitchedAd(m3u8Text)) {
        // Never pollute the local DVR ring buffer with stitched-ad segments while paused/rewound.
        return;
      }

      const parsed = parseMediaPlaylistSegments(m3u8Text, playlistUrl);
      if (parsed.length === 0) {
        return;
      }

      const lastParsed = parsed[parsed.length - 1];
      this.targetDurationSeconds = Math.max(1, lastParsed.targetDuration);

      const lastCached = this.ringBuffer.getLast();
      const maxCachedSn = lastCached ? lastCached.sn : -1;

      const missing = parsed.filter(
        (seg) =>
          !this.ringBuffer.get(seg.sn) &&
          seg.sn > maxCachedSn &&
          !seg.url.toLowerCase().includes('stitched-ad')
      );

      // Process sequentially in small batches to stay gentle on bandwidth while keeping order.
      for (const seg of missing) {
        if (!this.shouldContinuePolling()) {
          return;
        }

        if (seg.initSegmentUrl && !this.ringBuffer.getInitSegment(seg.initSegmentUrl)) {
          try {
            const initResp = await fetch(toProxiedMediaUrl(seg.initSegmentUrl));
            if (initResp.ok) {
              const initBuf = await initResp.arrayBuffer();
              if (this.shouldContinuePolling()) {
                this.ringBuffer.setInitSegment(seg.initSegmentUrl, initBuf);
              }
            }
          } catch {
            // Skip failed init fetch; next poll will retry.
          }
        }

        const segResp = await fetch(toProxiedMediaUrl(seg.url));
        if (!segResp.ok) {
          continue;
        }
        const segBuf = await segResp.arrayBuffer();
        if (!this.shouldContinuePolling()) {
          return;
        }

        const prev = this.ringBuffer.getLast();
        const pdtMs =
          seg.programDateTimeMs ??
          (prev
            ? prev.programDateTimeMs + prev.duration * 1000
            : Date.now() - seg.duration * 1000);

        this.ringBuffer.push({
          sn: seg.sn,
          url: seg.url,
          duration: seg.duration,
          programDateTimeMs: pdtMs,
          data: segBuf,
          byteLength: segBuf.byteLength,
          discontinuity: seg.discontinuity,
          initSegmentUrl: seg.initSegmentUrl,
        });

        this.liveEdgeEpochMs = Math.max(
          this.liveEdgeEpochMs,
          pdtMs + seg.duration * 1000
        );
      }

      const lastRange = this.ringBuffer.getTimeRange();
      if (lastRange) {
        this.liveEdgeEpochMs = Math.max(this.liveEdgeEpochMs, lastRange.endMs);
      }
      this.emitTimeline();
    } catch {
      // Background polling errors are transient; ignore and wait for next interval.
    } finally {
      this.pollingInFlight = false;
    }
  }

  private restartCurrentSession(clearBuffer = false): void {
    if (this.destroyed || !this.currentSourceUrl) {
      return;
    }

    if (clearBuffer && this.mode === 'live') {
      this.ringBuffer.clear();
      this.lastCapturedCc = null;
      this.lastCapturedSn = null;
    }

    this.mediaRecoveryTimestamps = [];
    this.networkRetryCount = 0;
    const startPos =
      this.mode === 'vod-dvr' ? Math.max(0, this.video.currentTime || 0) : -1;
    this.emit('loading', true);
    this.startHlsSession(this.currentSourceUrl, this.mode, startPos);
  }

  private handleHlsError(hls: Hls, data: ErrorData): void {
    if (this.destroyed || this.hls !== hls) {
      return;
    }

    if (
      this.mode === 'live' &&
      this.settings.bufferProfile === 'ultra-low' &&
      !this.adSwapActive &&
      (this.lastPromotedPrefetchUrls.length > 0 || this.prefetchCooldown > 0) &&
      (data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR ||
        data.details === Hls.ErrorDetails.LEVEL_PARSING_ERROR ||
        (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR &&
          Boolean(
            data.frag?.url &&
              this.lastPromotedPrefetchUrls.includes(data.frag.url)
          )))
    ) {
      this.prefetchCooldown = 3;
      this.lastCooldownSN = -1;
      this.trace?.record('prefetch-paused', { cause: data.details, remaining: this.prefetchCooldown });
    }

    if (!data.fatal) {
      return;
    }

    if (
      this.adSwapActive &&
      this.mode === 'live' &&
      this.currentSourceUrl &&
      this.adSwapRecoveryCount < 3
    ) {
      this.adSwapRecoveryCount += 1;
      this.backupVariantUrl = null;
      this.setAdSwapActive(false);
      this.restartCurrentSession(true);
      return;
    }

    if (
      data.details === Hls.ErrorDetails.LEVEL_PARSING_ERROR &&
      this.mode === 'live' &&
      this.currentSourceUrl &&
      this.levelParsingRecoveryCount < 3
    ) {
      this.levelParsingRecoveryCount += 1;
      this.restartCurrentSession(true);
      return;
    }

    const fragLevel = data.frag?.level;
    const failedLevelIdx =
      typeof fragLevel === 'number' && fragLevel >= 0
        ? fragLevel
        : this.desiredLevelIndex >= 0
          ? this.desiredLevelIndex
          : hls.currentLevel;

    const isCodecError =
      data.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR ||
      data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR;

    const activeCodecFamily: CodecFamily =
      failedLevelIdx >= 0 && failedLevelIdx < hls.levels.length
        ? getCodecFamily(hls.levels[failedLevelIdx]?.videoCodec)
        : 'unknown';

    if (
      (data.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR ||
        (activeCodecFamily !== 'h264' &&
          data.type === Hls.ErrorTypes.MEDIA_ERROR)) &&
      failedLevelIdx >= 0 &&
      !this.cleanRestartAttemptedLevels.has(failedLevelIdx) &&
      this.currentSourceUrl &&
      this.mode !== 'local-dvr'
    ) {
      this.cleanRestartAttemptedLevels.add(failedLevelIdx);
      this.desiredLevelIndex = failedLevelIdx;
      this.restartCurrentSession(true);
      return;
    }

    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !isCodecError) {
      const now = Date.now();
      this.mediaRecoveryTimestamps = this.mediaRecoveryTimestamps.filter(
        (ts) => now - ts < 10_000
      );
      if (this.mediaRecoveryTimestamps.length < 2) {
        this.mediaRecoveryTimestamps.push(now);
        if (
          this.mediaRecoveryTimestamps.length === 2 &&
          (activeCodecFamily === 'h264' || activeCodecFamily === 'unknown')
        ) {
          hls.swapAudioCodec();
        }
        hls.recoverMediaError();
        return;
      }
    }

    if (data.type === Hls.ErrorTypes.NETWORK_ERROR && this.networkRetryCount < 3) {
      this.networkRetryCount += 1;
      hls.startLoad();
      return;
    }

    if (
      (isCodecError ||
        data.type === Hls.ErrorTypes.MEDIA_ERROR ||
        data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR ||
        data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR) &&
      failedLevelIdx >= 0 &&
      hls.levels.length > 1 &&
      this.currentSourceUrl &&
      this.mode !== 'local-dvr'
    ) {
      this.failedLevelIndices.add(failedLevelIdx);
      if (!isCodecError && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        this.scheduleLevelRetry(failedLevelIdx);
      }
      const fallbackIdx = pickFallbackQualityLevel(
        hls.levels,
        this.failedLevelIndices
      );
      if (fallbackIdx >= 0) {
        this.desiredLevelIndex = fallbackIdx;
        this.restartCurrentSession(true);
        return;
      }
    }

    const rawMessage = data.reason || data.error?.message || data.details;
    const safeMessage =
      typeof rawMessage === 'string' &&
      !rawMessage.includes('#EXTM3U') &&
      !rawMessage.includes('#EXTINF') &&
      rawMessage.length <= 180
        ? rawMessage
        : data.details || 'Errore HLS';

    this.initialStart?.cancel();
    this.emit('loading', false);
    this.emit('error', {
      message: safeMessage,
      type: data.type,
      details: data.details,
    });
  }

  private handleVideoEnded(): void {
    if (this.destroyed || this.mode !== 'local-dvr') {
      return;
    }

    // Never jump back to live automatically when watching local DVR;
    // instead fetch any newly arrived segments and resume loading in place.
    void this.pollLivePlaylist();
    if (this.hls) {
      this.hls.startLoad();
    }
  }

  private applyPreferredQuality(levelCount: number): void {
    if (!this.hls || levelCount <= 0) {
      return;
    }

    const levels = this.hls.levels;

    if (this.desiredLevelIndex >= 0 && this.desiredLevelIndex < levelCount) {
      if (!this.failedLevelIndices.has(this.desiredLevelIndex)) {
        this.hls.currentLevel = this.desiredLevelIndex;
        return;
      }
      const fallbackIdx = pickFallbackQualityLevel(levels, this.failedLevelIndices);
      if (fallbackIdx >= 0) {
        this.desiredLevelIndex = fallbackIdx;
        this.hls.currentLevel = fallbackIdx;
        return;
      }
    }

    if (this.settings.autoQuality && this.failedLevelIndices.size === 0) {
      this.hls.currentLevel = -1;
      return;
    }

    const pref = this.settings.preferredQuality.toLowerCase();

    if (pref === 'source' || pref === 'chunked') {
      let bestIdx = -1;
      for (let i = 0; i < levels.length; i++) {
        if (this.failedLevelIndices.has(i)) {
          continue;
        }
        const cur = levels[i];
        const best = bestIdx >= 0 ? levels[bestIdx] : null;
        if (
          !best ||
          cur.height > best.height ||
          (cur.height === best.height && cur.bitrate > best.bitrate)
        ) {
          bestIdx = i;
        }
      }
      if (bestIdx !== -1) {
        this.hls.currentLevel = bestIdx;
        return;
      }
    }

    const matchIdx = levels.findIndex((lvl, idx) => {
      if (this.failedLevelIndices.has(idx)) {
        return false;
      }
      const name = (lvl.name || '').toLowerCase();
      const resLabel = lvl.height > 0 ? `${lvl.height}p` : '';
      return name === pref || name.includes(pref) || resLabel === pref;
    });

    if (matchIdx !== -1) {
      this.hls.currentLevel = matchIdx;
      return;
    }

    if (this.failedLevelIndices.size > 0) {
      const fallbackIdx = pickFallbackQualityLevel(levels, this.failedLevelIndices);
      if (fallbackIdx >= 0) {
        this.hls.currentLevel = fallbackIdx;
      }
    }
  }

  private computeCurrentEpochMs(
    localBufferEndEpochMs: number,
    vodStartEpochMs: number | null
  ): number {
    if (this.pendingTargetEpochMs !== null) {
      return this.pendingTargetEpochMs;
    }

    if (this.mode === 'live') {
      if (this.pausedLiveEpochMs !== null) {
        const range = this.ringBuffer.getTimeRange();
        const localStart = range?.startMs ?? this.liveEdgeEpochMs;
        const minStart =
          this.streamInfo?.vodAvailable &&
          this.settings.enableVodRewind &&
          vodStartEpochMs !== null
            ? Math.min(vodStartEpochMs, localStart)
            : localStart;
        return Math.max(
          minStart,
          Math.min(this.liveEdgeEpochMs, this.pausedLiveEpochMs)
        );
      }
      const playingDate = this.hls?.playingDate;
      if (playingDate instanceof Date && Number.isFinite(playingDate.getTime())) {
        return playingDate.getTime();
      }
      const latencyMs = Math.max(0, (this.hls?.latency ?? 0) * 1000);
      return Math.max(0, this.liveEdgeEpochMs - latencyMs);
    }

    if (this.mode === 'local-dvr') {
      const playingDate = this.hls?.playingDate;
      if (playingDate instanceof Date && Number.isFinite(playingDate.getTime())) {
        return playingDate.getTime();
      }
      const currentTime = Number.isFinite(this.video.currentTime)
        ? this.video.currentTime
        : 0;
      const mapped = computeEpochFromVirtualTime(this.loadedVirtualSegments, currentTime);
      return mapped ?? localBufferEndEpochMs;
    }

    // 'vod-dvr'
    if (vodStartEpochMs !== null) {
      const currentTime = Number.isFinite(this.video.currentTime)
        ? this.video.currentTime
        : 0;
      return vodStartEpochMs + currentTime * 1000;
    }

    return localBufferEndEpochMs;
  }

  private checkLiveEdgePlaybackRate(): void {
    if (this.destroyed || this.isStandaloneVod || this.video.paused) {
      return;
    }

    // Only manage playback speed when the user explicitly chose > 1x;
    // never fight hls.js internal catch-up adjustments (maxLiveSyncPlaybackRate).
    const rate = this.userPlaybackRate;
    if (rate <= 1.01) {
      return;
    }

    const syncPos = this.hls?.liveSyncPosition;
    const distanceToLiveSyncSeconds =
      typeof syncPos === 'number' &&
      Number.isFinite(syncPos) &&
      syncPos >= 0 &&
      Number.isFinite(this.video.currentTime)
        ? syncPos - this.video.currentTime
        : null;

    const timeline = this.getTimelineState();
    const decision = shouldResetPlaybackRateAtLiveEdge({
      mode: this.mode,
      isStandaloneVod: this.isStandaloneVod,
      paused: this.video.paused,
      playbackRate: rate,
      readyState: this.video.readyState,
      forwardBufferSeconds: this.getForwardBufferLength(),
      distanceToLiveSyncSeconds,
      distanceToLiveEdgeMs: Math.max(
        0,
        timeline.liveEdgeEpochMs - timeline.currentEpochMs
      ),
    });

    if (decision === 'go-live') {
      this.goLive();
    } else if (decision === 'reset-rate') {
      this.userPlaybackRate = 1;
      this.video.playbackRate = 1;
      this.applyLiveSyncPolicy();
      this.emitTimeline();
    }
  }

  private checkUltraLowLatencySnap(): void {
    if (this.destroyed || !this.hls) {
      return;
    }

    const now = Date.now();
    const msSinceLastSnap =
      this.lastUltraLowSnapAtMs > 0 ? now - this.lastUltraLowSnapAtMs : Infinity;

    const decision = computeUltraLowSnapTarget({
      mode: this.mode,
      isStandaloneVod: this.isStandaloneVod,
      bufferProfile: this.settings.bufferProfile,
      paused: this.video.paused,
      readyState: this.video.readyState,
      userPlaybackRate: this.userPlaybackRate,
      currentTime: this.video.currentTime,
      forwardBufferSeconds: this.getForwardBufferLength(),
      consecutiveHighBufferTicks: this.highForwardBufferTicks,
      msSinceLastSnap,
    });

    this.highForwardBufferTicks = decision.nextHighBufferTicks;
    if (decision.shouldSnap && this.isTimeBuffered(decision.targetTime)) {
      this.lastUltraLowSnapAtMs = now;
      this.trace?.record('safety-snap', { target: decision.targetTime });
      this.video.currentTime = decision.targetTime;
      this.emitTimeline();
    }
  }

  private getForwardBufferLength(): number {
    const info = this.hls?.mainForwardBufferInfo;
    if (info && Number.isFinite(info.len)) {
      return Math.max(0, info.len);
    }

    const buffered = this.video.buffered;
    const current = this.video.currentTime;
    if (!buffered || !Number.isFinite(current)) {
      return 0;
    }
    for (let i = 0; i < buffered.length; i++) {
      if (current >= buffered.start(i) && current <= buffered.end(i)) {
        return Math.max(0, buffered.end(i) - current);
      }
    }
    return 0;
  }

  private setAdSwapActive(active: boolean): void {
    if (!active) {
      this.lastAdSwapAtMs = 0;
    }
    if (this.adSwapActive !== active) {
      this.adSwapActive = active;
      this.trace?.adEvent(active ? 'ad-swap-on' : 'ad-swap-off');
      this.emit('adSwap', active);
    }
  }

  private setMode(nextMode: PlaybackMode): void {
    if (nextMode !== 'live') {
      this.setAdSwapActive(false);
    }
    if (this.mode !== nextMode) {
      this.mode = nextMode;
      this.emit('modeChanged', nextMode);
    } else {
      this.mode = nextMode;
    }
  }

  private emit(event: EngineEvent, payload?: unknown): void {
    const set = this.listeners.get(event);
    if (!set) {
      return;
    }
    for (const handler of set) {
      handler(payload);
    }
  }

  private emitTimeline(): void {
    if (!this.destroyed && (this.streamInfo || this.isStandaloneVod)) {
      this.lastTimelineEmitAtMs = Date.now();
      this.emit('timeline', this.getTimelineState());
    }
  }

  private handleVideoPause(): void {
    if (this.destroyed || this.isStandaloneVod || !this.streamInfo) {
      this.emitTimeline();
      return;
    }

    const range = this.ringBuffer.getTimeRange();
    const localEnd = range?.endMs ?? this.liveEdgeEpochMs;
    const vodStart =
      this.streamInfo.vodAvailable && this.streamInfo.vodStartedAtMs !== null
        ? this.streamInfo.vodStartedAtMs
        : null;

    if (
      this.mode === 'live' &&
      this.hls &&
      this.liveEdgeEpochMs > 0 &&
      this.pausedLiveEpochMs === null
    ) {
      this.pausedLiveEpochMs = this.computeCurrentEpochMs(localEnd, vodStart);
      // Freeze hls.js live loader so synchronizeToLiveEdge cannot advance currentTime while paused.
      this.hls.stopLoad();
      // Keep capturing incoming live segments into the DVR ring buffer while paused.
      this.startBackgroundPoller();
    } else if (this.mode === 'local-dvr' && this.pausedDvrEpochMs === null) {
      this.pausedDvrEpochMs = this.computeCurrentEpochMs(localEnd, vodStart);
    }

    this.emitTimeline();
  }

  private resumeFromPause(): boolean {
    if (this.destroyed || this.isStandaloneVod) {
      this.pausedLiveEpochMs = null;
      this.pausedDvrEpochMs = null;
      return false;
    }

    if (this.pausedLiveEpochMs !== null) {
      const pausedEpochMs = this.pausedLiveEpochMs;
      this.pausedLiveEpochMs = null;

      if (!this.streamInfo) {
        return false;
      }

      const range = this.ringBuffer.getTimeRange();
      const resolution = resolvePausedLiveResume({
        pausedEpochMs,
        liveEdgeEpochMs: this.liveEdgeEpochMs,
        localBufferStartEpochMs: range?.startMs ?? null,
        localBufferEndEpochMs: range?.endMs ?? null,
        vodStartEpochMs: this.streamInfo.vodStartedAtMs,
        vodAvailable: this.streamInfo.vodAvailable,
        enableVodRewind: this.settings.enableVodRewind,
        hasRingSegments: this.ringBuffer.hasSegments(),
      });

      if (resolution.targetMode === 'local-dvr') {
        this.seekToLocalDvr(resolution.clampedEpochMs);
        return true;
      }

      if (
        resolution.targetMode === 'vod-dvr' &&
        this.streamInfo.vodMasterPlaylistUrl
      ) {
        this.seekToVodDvr(
          resolution.clampedEpochMs,
          resolution.vodOffsetSeconds ?? 0,
          this.streamInfo.vodMasterPlaylistUrl
        );
        return true;
      }

      this.stopBackgroundPoller();
      this.hls?.startLoad(-1);
      this.video.play().catch(() => {});
      this.emitTimeline();
      return true;
    }

    if (this.pausedDvrEpochMs !== null) {
      const pausedEpochMs = this.pausedDvrEpochMs;
      this.pausedDvrEpochMs = null;

      if (this.mode === 'local-dvr' && this.streamInfo) {
        const range = this.ringBuffer.getTimeRange();
        if (range && pausedEpochMs < range.startMs) {
          if (
            this.streamInfo.vodAvailable &&
            this.settings.enableVodRewind &&
            this.streamInfo.vodMasterPlaylistUrl &&
            this.streamInfo.vodStartedAtMs !== null &&
            pausedEpochMs >= this.streamInfo.vodStartedAtMs
          ) {
            this.seekToVodDvr(
              pausedEpochMs,
              Math.max(0, (pausedEpochMs - this.streamInfo.vodStartedAtMs) / 1000),
              this.streamInfo.vodMasterPlaylistUrl
            );
            return true;
          }
          this.seekToLocalDvr(range.startMs);
          return true;
        }
      }
    }

    return false;
  }

  private attachVideoListeners(): void {
    this.video.addEventListener('play', this.onVideoPlay);
    this.video.addEventListener('pause', this.onVideoPause);
    this.video.addEventListener('timeupdate', this.onVideoTimeUpdate);
    this.video.addEventListener('seeked', this.onVideoSeeked);
    this.video.addEventListener('ratechange', this.onVideoRateChange);
    this.video.addEventListener('waiting', this.onVideoWaiting);
    this.video.addEventListener('stalled', this.onVideoStalled);
    this.video.addEventListener('playing', this.onVideoPlaying);
    this.video.addEventListener('ended', this.onVideoEnded);
  }

  private detachVideoListeners(): void {
    this.video.removeEventListener('play', this.onVideoPlay);
    this.video.removeEventListener('pause', this.onVideoPause);
    this.video.removeEventListener('timeupdate', this.onVideoTimeUpdate);
    this.video.removeEventListener('seeked', this.onVideoSeeked);
    this.video.removeEventListener('ratechange', this.onVideoRateChange);
    this.video.removeEventListener('waiting', this.onVideoWaiting);
    this.video.removeEventListener('stalled', this.onVideoStalled);
    this.video.removeEventListener('playing', this.onVideoPlaying);
    this.video.removeEventListener('ended', this.onVideoEnded);
  }

  private destroyHlsInstance(): void {
    this.initialStart?.cancel();
    this.initialStart = null;
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
  }
}
