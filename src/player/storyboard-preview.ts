import Hls from 'hls.js';
import { getHlsWorkerPath } from './hls-worker';
import { toProxiedMediaUrl } from '../platform/bridge';
import { createMediaProxyLoader } from './hls-proxy-loader';
import type { TimelinePreviewFrame, TimelineState } from '../shared/types';

export interface StoryboardSheet {
  url: string;
  rows: number;
  cols: number;
  count: number;
}

export interface TimedStoryboardImage {
  url: string;
  startSeconds: number;
  durationSeconds: number;
}

export interface StoryboardSpec {
  width: number;
  height: number;
  intervalSeconds: number;
  totalCount: number;
  sheets: StoryboardSheet[];
  timedImages?: TimedStoryboardImage[];
}

interface RawStoryboardImageObject {
  file?: string;
  url?: string;
  path?: string;
  rows?: number;
  cols?: number;
  columns?: number;
  count?: number;
  start?: number;
  duration?: number;
}

interface RawStoryboardFileObject {
  id?: string | number;
  start?: number;
  end?: number;
}

interface RawStoryboardEntry {
  quality?: string;
  width?: number;
  height?: number;
  count?: number;
  rows?: number;
  cols?: number;
  columns?: number;
  interval?: number;
  template?: string;
  images?: unknown;
  files?: unknown;
}

interface RawQualitiesStoryboard {
  template?: string;
  qualities?: unknown;
}

const SNAPSHOT_INTERVAL_MS = 8000;
const SNAPSHOT_MATCH_WINDOW_MS = 15_000;
const MAX_LIVE_SNAPSHOTS = 120;
const SNAPSHOT_WIDTH = 160;
const SNAPSHOT_HEIGHT = 90;

const VOD_SCRUB_BUCKET_SECONDS = 10;
const VOD_SCRUB_DEBOUNCE_MS = 45;
const VOD_SCRUB_LEADING_COOLDOWN_MS = 180;
const VOD_SCRUB_PREWARM_DELAY_MS = 2000;
const VOD_SCRUB_IDLE_STOP_MS = 350;
const VOD_SCRUB_TIMEOUT_MS = 3500;
const VOD_SCRUB_CACHE_LIMIT = 150;

function normalizeIntervalSeconds(rawValue: number): number {
  return rawValue >= 1000 ? rawValue / 1000 : rawValue;
}

function revokeObjectUrlIfBlob(url: string | undefined): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors.
    }
  }
}

function encodeCanvasSnapshotAsync(
  canvas: HTMLCanvasElement,
  quality = 0.65
): Promise<string | null> {
  if (
    typeof canvas.toBlob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    return new Promise<string | null>((resolve) => {
      try {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              try {
                const fallback = canvas.toDataURL('image/jpeg', quality);
                resolve(fallback && fallback.startsWith('data:image/') ? fallback : null);
              } catch {
                resolve(null);
              }
              return;
            }
            try {
              resolve(URL.createObjectURL(blob));
            } catch {
              resolve(null);
            }
          },
          'image/jpeg',
          quality
        );
      } catch {
        resolve(null);
      }
    });
  }

  try {
    const url = canvas.toDataURL('image/jpeg', quality);
    return Promise.resolve(url && url.startsWith('data:image/') ? url : null);
  } catch {
    return Promise.resolve(null);
  }
}

function resolveSheetUrl(rawPath: string, infoUrl: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return new URL(trimmed, infoUrl).toString();
  } catch {
    return null;
  }
}

function resolveTemplatedUrl(
  rawPath: string,
  infoUrl: string,
  template?: string,
  quality?: string
): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return resolveSheetUrl(trimmed, infoUrl);
  }
  if (template && template.includes('%{index}')) {
    let candidate = template;
    if (quality) {
      candidate = candidate.replace(/%\{quality\}/g, encodeURIComponent(quality));
    }
    const indexPart = trimmed.replace(/\.[^.]+$/, '');
    candidate = candidate.replace(/%\{index\}/g, indexPart);
    if (!candidate.includes('%{')) {
      return resolveSheetUrl(candidate, infoUrl);
    }
  }
  return resolveSheetUrl(trimmed, infoUrl);
}

function parseSingleStoryboardEntry(
  raw: RawStoryboardEntry,
  infoUrl: string,
  template?: string,
  vodDurationSeconds?: number
): { quality: string; spec: StoryboardSpec } | null {
  if (
    typeof raw.width !== 'number' ||
    raw.width <= 0 ||
    typeof raw.height !== 'number' ||
    raw.height <= 0
  ) {
    return null;
  }

  const qualityStr = typeof raw.quality === 'string' ? raw.quality.trim() : '';
  const rawCols =
    typeof raw.cols === 'number' && raw.cols > 0
      ? raw.cols
      : typeof raw.columns === 'number' && raw.columns > 0
        ? raw.columns
        : undefined;

  // Format: { template: "storyboards/{id}.jpg", files: [{ id, start, end }], rows, cols/columns, interval }
  if (
    (!Array.isArray(raw.images) || raw.images.length === 0) &&
    Array.isArray(raw.files) &&
    raw.files.length > 0 &&
    typeof raw.rows === 'number' &&
    raw.rows > 0 &&
    typeof rawCols === 'number' &&
    rawCols > 0
  ) {
    const fileTemplate =
      typeof raw.template === 'string' ? raw.template : template;
    if (fileTemplate) {
      const sheets: StoryboardSheet[] = [];
      for (let i = 0; i < raw.files.length; i++) {
        const item = raw.files[i] as RawStoryboardFileObject;
        if (!item || typeof item !== 'object' || item.id === undefined) {
          continue;
        }
        const idStr = String(item.id);
        const candidate = fileTemplate
          .replace(/\{id\}|%\{id\}/g, encodeURIComponent(idStr))
          .replace(/\{index\}|%\{index\}/g, String(i));
        const url = resolveSheetUrl(candidate, infoUrl);
        if (!url) {
          continue;
        }
        sheets.push({
          url,
          rows: raw.rows,
          cols: rawCols,
          count: raw.rows * rawCols,
        });
      }
      if (sheets.length > 0) {
        const summedCount = sheets.reduce((acc, s) => acc + s.count, 0);
        const totalCount =
          typeof raw.count === 'number' && raw.count > 0
            ? Math.min(raw.count, summedCount)
            : summedCount;
        const intervalSeconds =
          typeof raw.interval === 'number' && raw.interval > 0
            ? normalizeIntervalSeconds(raw.interval)
            : typeof vodDurationSeconds === 'number' &&
                vodDurationSeconds > 0 &&
                totalCount > 0
              ? vodDurationSeconds / totalCount
              : 0;
        if (intervalSeconds > 0) {
          return {
            quality: qualityStr.toLowerCase(),
            spec: {
              width: raw.width,
              height: raw.height,
              intervalSeconds,
              totalCount,
              sheets,
            },
          };
        }
      }
    }
  }

  if (!Array.isArray(raw.images) || raw.images.length === 0) {
    return null;
  }

  const firstObj = raw.images[0];
  if (
    firstObj &&
    typeof firstObj === 'object' &&
    typeof (firstObj as RawStoryboardImageObject).path === 'string' &&
    typeof (firstObj as RawStoryboardImageObject).start === 'number' &&
    typeof (firstObj as RawStoryboardImageObject).duration === 'number'
  ) {
    const firstDuration = (firstObj as RawStoryboardImageObject).duration as number;
    const isMilliseconds = firstDuration >= 1000;
    const scale = isMilliseconds ? 1 / 1000 : 1;
    const timedImages: TimedStoryboardImage[] = [];
    for (const item of raw.images) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const obj = item as RawStoryboardImageObject;
      if (
        typeof obj.path !== 'string' ||
        typeof obj.start !== 'number' ||
        typeof obj.duration !== 'number' ||
        obj.duration <= 0
      ) {
        continue;
      }
      const url = resolveTemplatedUrl(obj.path, infoUrl, template, qualityStr);
      if (!url) {
        continue;
      }
      timedImages.push({
        url,
        startSeconds: Math.max(0, obj.start * scale),
        durationSeconds: Math.max(0.1, obj.duration * scale),
      });
    }
    if (timedImages.length > 0) {
      return {
        quality: qualityStr.toLowerCase(),
        spec: {
          width: raw.width,
          height: raw.height,
          intervalSeconds: timedImages[0].durationSeconds,
          totalCount: timedImages.length,
          sheets: [],
          timedImages,
        },
      };
    }
  }

  const sheets: StoryboardSheet[] = [];

  for (const item of raw.images) {
    if (typeof item === 'string') {
      if (
        typeof raw.rows !== 'number' ||
        raw.rows <= 0 ||
        typeof rawCols !== 'number' ||
        rawCols <= 0
      ) {
        continue;
      }
      const url = resolveSheetUrl(item, infoUrl);
      if (!url) {
        continue;
      }
      sheets.push({
        url,
        rows: raw.rows,
        cols: rawCols,
        count: raw.rows * rawCols,
      });
    } else if (item && typeof item === 'object') {
      const obj = item as RawStoryboardImageObject;
      const path =
        typeof obj.file === 'string'
          ? obj.file
          : typeof obj.url === 'string'
            ? obj.url
            : typeof obj.path === 'string'
              ? obj.path
              : '';
      const rows = typeof obj.rows === 'number' && obj.rows > 0 ? obj.rows : raw.rows;
      const cols =
        typeof obj.cols === 'number' && obj.cols > 0
          ? obj.cols
          : typeof obj.columns === 'number' && obj.columns > 0
            ? obj.columns
            : rawCols;
      if (!path || typeof rows !== 'number' || rows <= 0 || typeof cols !== 'number' || cols <= 0) {
        continue;
      }
      const url = resolveSheetUrl(path, infoUrl);
      if (!url) {
        continue;
      }
      const count =
        typeof obj.count === 'number' && obj.count > 0 ? obj.count : rows * cols;
      sheets.push({ url, rows, cols, count });
    }
  }

  if (sheets.length === 0) {
    return null;
  }

  const summedCount = sheets.reduce((acc, s) => acc + s.count, 0);
  const totalCount =
    typeof raw.count === 'number' && raw.count > 0
      ? Math.min(raw.count, summedCount)
      : summedCount;

  const intervalSeconds =
    typeof raw.interval === 'number' && raw.interval > 0
      ? normalizeIntervalSeconds(raw.interval)
      : typeof vodDurationSeconds === 'number' &&
          vodDurationSeconds > 0 &&
          totalCount > 0
        ? vodDurationSeconds / totalCount
        : 0;

  if (intervalSeconds <= 0) {
    return null;
  }

  return {
    quality: qualityStr.toLowerCase(),
    spec: {
      width: raw.width,
      height: raw.height,
      intervalSeconds,
      totalCount,
      sheets,
    },
  };
}

/**
 * Parses a Twitch VOD storyboard `-info.json` payload (array-of-qualities,
 * object sheet-list, or `{ qualities: [...] }` timed-images formats) and selects
 * a default/medium/high/low quality specification with resolved absolute URLs.
 */
export function parseTwitchStoryboardInfo(
  jsonText: string,
  infoUrl: string,
  vodDurationSeconds?: number
): StoryboardSpec | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  let template: string | undefined;
  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as RawQualitiesStoryboard).qualities)
  ) {
    const obj = parsed as RawQualitiesStoryboard;
    template = typeof obj.template === 'string' ? obj.template : undefined;
    list = obj.qualities as unknown[];
  } else {
    list = [parsed];
  }

  const validSpecs: Array<{ quality: string; spec: StoryboardSpec }> = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const entry = parseSingleStoryboardEntry(
      item as RawStoryboardEntry,
      infoUrl,
      template,
      vodDurationSeconds
    );
    if (entry) {
      validSpecs.push(entry);
    }
  }

  if (validSpecs.length === 0) {
    return null;
  }

  const preferred =
    validSpecs.find((entry) => entry.quality === 'default') ??
    validSpecs.find((entry) => entry.quality === 'medium') ??
    validSpecs.find((entry) => entry.quality === 'high') ??
    validSpecs.find((entry) => entry.quality === 'low') ??
    validSpecs[0];

  return preferred.spec;
}

/**
 * Resolves a VOD storyboard frame (sprite sheet or direct timed image) for a given offset in seconds.
 */
export function resolveStoryboardFrame(
  spec: StoryboardSpec,
  offsetSeconds: number
): TimelinePreviewFrame | null {
  const safeOffset = Math.max(0, Number.isFinite(offsetSeconds) ? offsetSeconds : 0);

  if (spec.timedImages && spec.timedImages.length > 0) {
    for (const img of spec.timedImages) {
      if (
        safeOffset >= img.startSeconds &&
        safeOffset < img.startSeconds + img.durationSeconds
      ) {
        return { kind: 'image', url: img.url };
      }
    }
    const last = spec.timedImages[spec.timedImages.length - 1];
    return { kind: 'image', url: last.url };
  }

  if (
    spec.totalCount <= 0 ||
    spec.intervalSeconds <= 0 ||
    spec.sheets.length === 0
  ) {
    return null;
  }

  const frameIndex = Math.max(
    0,
    Math.min(spec.totalCount - 1, Math.floor(safeOffset / spec.intervalSeconds))
  );

  let remaining = frameIndex;
  for (const sheet of spec.sheets) {
    if (remaining < sheet.count) {
      const row = Math.floor(remaining / sheet.cols);
      const col = remaining % sheet.cols;
      return {
        kind: 'sprite',
        url: sheet.url,
        cols: sheet.cols,
        rows: sheet.rows,
        col,
        row,
      };
    }
    remaining -= sheet.count;
  }

  return null;
}

/**
 * Picks the lowest-resolution video variant URL from an HLS master playlist
 * (skipping `audio_only` entries when video variants exist) for fast preview scrubbing.
 */
export function pickLowestVideoVariantUrl(masterM3u8: string): string | null {
  if (!masterM3u8) {
    return null;
  }

  const lines = masterM3u8.split(/\r?\n/);
  interface Candidate {
    url: string;
    pixels: number;
    bandwidth: number;
    isAudioOnly: boolean;
  }
  const candidates: Candidate[] = [];

  let pendingMeta: {
    pixels: number;
    bandwidth: number;
    isAudioOnly: boolean;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const isAudioOnly =
        /VIDEO="audio_only"/i.test(line) || /NAME="audio_only"/i.test(line);
      const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      const pixels = resMatch
        ? Number.parseInt(resMatch[1], 10) * Number.parseInt(resMatch[2], 10)
        : Number.MAX_SAFE_INTEGER;
      const bwMatch = /(?:^|[,:\s])BANDWIDTH=(\d+)/i.exec(line);
      const bandwidth = bwMatch
        ? Number.parseInt(bwMatch[1], 10)
        : Number.MAX_SAFE_INTEGER;
      pendingMeta = { pixels, bandwidth, isAudioOnly };
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (pendingMeta) {
      candidates.push({ url: line, ...pendingMeta });
      pendingMeta = null;
    }
  }

  const videoCandidates = candidates.filter(
    (c) => !c.isAudioOnly && c.pixels < Number.MAX_SAFE_INTEGER
  );
  const pool =
    videoCandidates.length > 0
      ? videoCandidates
      : candidates.filter((c) => !c.isAudioOnly);

  if (pool.length === 0) {
    return null;
  }

  pool.sort((a, b) => a.pixels - b.pixels || a.bandwidth - b.bandwidth);
  return pool[0].url;
}

/**
 * Lazily extracts 160x90 hover frame thumbnails from the lowest-resolution HLS
 * variant of a VOD or VOD-Live stream, independent of Twitch storyboards.
 */
export class VodFrameScrubber {
  private readonly variantUrl: string;
  private readonly cache = new Map<number, string>();
  private video: HTMLVideoElement | null = null;
  private hls: Hls | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private prewarmTimer: ReturnType<typeof setTimeout> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private idleStopTimer: ReturnType<typeof setTimeout> | null = null;
  private timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private manifestReady = false;
  private loadingActive = false;
  private pendingBucket: number | null = null;
  private inFlightBucket: number | null = null;
  private inFlightTargetSec = 0;
  private lastLoadAtMs = 0;
  private reseekAttempted = false;
  private pendingOnReady: (() => void) | null = null;
  private destroyed = false;

  constructor(variantUrl: string) {
    this.variantUrl = variantUrl;
  }

  /**
   * Pre-loads only the lightweight media playlist (no video segments) after a
   * short delay so the first hover preview skips manifest fetch/parse latency.
   */
  public prewarm(delayMs = VOD_SCRUB_PREWARM_DELAY_MS): void {
    if (
      this.destroyed ||
      this.hls ||
      this.prewarmTimer !== null ||
      typeof document === 'undefined' ||
      typeof Hls === 'undefined' ||
      !Hls.isSupported()
    ) {
      return;
    }
    this.prewarmTimer = setTimeout(() => {
      this.prewarmTimer = null;
      if (!this.destroyed && !this.hls) {
        this.ensureHlsInitialized();
      }
    }, Math.max(0, delayMs));
  }

  public getCached(offsetSeconds: number): string | null {
    const bucket = Math.max(0, Math.floor(offsetSeconds / VOD_SCRUB_BUCKET_SECONDS));
    const exact = this.cache.get(bucket);
    if (exact) {
      return exact;
    }
    return null;
  }

  public getNearestCached(offsetSeconds: number, maxBucketDelta = 2): string | null {
    const targetBucket = Math.max(
      0,
      Math.floor(offsetSeconds / VOD_SCRUB_BUCKET_SECONDS)
    );
    let bestUrl: string | null = null;
    let bestDist = maxBucketDelta + 1;
    for (const [bucket, url] of this.cache.entries()) {
      const dist = Math.abs(bucket - targetBucket);
      if (dist < bestDist) {
        bestDist = dist;
        bestUrl = url;
      }
    }
    return bestUrl;
  }

  public requestFrame(offsetSeconds: number, onReady: () => void): boolean {
    if (
      this.destroyed ||
      typeof document === 'undefined' ||
      typeof Hls === 'undefined' ||
      !Hls.isSupported()
    ) {
      return false;
    }

    const bucket = Math.max(0, Math.floor(offsetSeconds / VOD_SCRUB_BUCKET_SECONDS));
    if (this.cache.has(bucket)) {
      return true;
    }

    this.pendingOnReady = onReady;
    if (this.inFlightBucket === bucket) {
      return true;
    }

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    // Leading-edge trigger: when idle, start immediately on the first hover
    // instead of waiting for the debounce window.
    const now = Date.now();
    if (
      this.inFlightBucket === null &&
      now - this.lastLoadAtMs >= VOD_SCRUB_LEADING_COOLDOWN_MS
    ) {
      this.loadBucketFrame(bucket);
      return true;
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.destroyed) {
        this.loadBucketFrame(bucket);
      }
    }, VOD_SCRUB_DEBOUNCE_MS);
    return true;
  }

  private ensureHlsInitialized(): void {
    if (this.hls || this.destroyed) {
      return;
    }

    if (this.prewarmTimer !== null) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    // Keep attached offscreen (not display:none) so Chromium always decodes
    // and updates video frames on seeks.
    video.style.position = 'fixed';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.style.width = `${SNAPSHOT_WIDTH}px`;
    video.style.height = `${SNAPSHOT_HEIGHT}px`;
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    video.setAttribute('aria-hidden', 'true');
    (document.body ?? document.documentElement)?.appendChild(video);

    const hls = new Hls({
      enableWorker: true,
      workerPath: getHlsWorkerPath(),
      autoStartLoad: false,
      lowLatencyMode: false,
      ...(toProxiedMediaUrl(this.variantUrl) === this.variantUrl
        ? { progressive: true }
        : { loader: createMediaProxyLoader() }),
      maxBufferLength: 2,
      maxMaxBufferLength: 4,
      // Keep a small 160p back-buffer (~1.5 MB) so scrubbing across nearby
      // timestamps hits the already-buffered range without re-downloading.
      backBufferLength: 60,
    });

    hls.on(Hls.Events.MANIFEST_PARSED, this.handleManifestParsed);
    video.addEventListener('loadedmetadata', this.handleLoadedMetadata);
    video.addEventListener('seeked', this.handleSeeked);
    video.addEventListener('loadeddata', this.handleSeeked);
    hls.attachMedia(video);
    hls.loadSource(this.variantUrl);

    this.video = video;
    this.hls = hls;
  }

  private readonly handleManifestParsed = (): void => {
    if (this.destroyed) {
      return;
    }
    this.manifestReady = true;
    if (this.pendingBucket !== null) {
      const nextBucket = this.pendingBucket;
      this.pendingBucket = null;
      this.loadBucketFrame(nextBucket);
    }
  };

  private readonly handleLoadedMetadata = (): void => {
    if (this.destroyed || this.inFlightBucket === null || !this.video) {
      return;
    }
    const clampedTarget = this.clampTargetSeconds(this.inFlightTargetSec);
    this.inFlightTargetSec = clampedTarget;
    if (Math.abs(this.video.currentTime - clampedTarget) > 0.5) {
      try {
        this.video.currentTime = clampedTarget;
      } catch {
        // Ignore seek errors while media is initializing.
      }
    }
  };

  private clampTargetSeconds(targetSec: number): number {
    if (
      this.video &&
      Number.isFinite(this.video.duration) &&
      this.video.duration > 0
    ) {
      return Math.max(0, Math.min(this.video.duration - 0.5, targetSec));
    }
    return Math.max(0, targetSec);
  }

  private isTimeBuffered(seconds: number): boolean {
    if (!this.video) {
      return false;
    }
    const buffered = this.video.buffered;
    for (let i = 0; i < buffered.length; i++) {
      if (seconds >= buffered.start(i) - 0.25 && seconds <= buffered.end(i) + 0.25) {
        return true;
      }
    }
    return false;
  }

  private scheduleIdleStopLoad(): void {
    if (this.idleStopTimer !== null) {
      clearTimeout(this.idleStopTimer);
    }
    this.idleStopTimer = setTimeout(() => {
      this.idleStopTimer = null;
      if (!this.destroyed && this.inFlightBucket === null) {
        this.loadingActive = false;
        try {
          this.hls?.stopLoad();
        } catch {
          // Ignore stopLoad errors.
        }
      }
    }, VOD_SCRUB_IDLE_STOP_MS);
  }

  private loadBucketFrame(bucket: number): void {
    if (this.destroyed || this.cache.has(bucket)) {
      return;
    }

    this.ensureHlsInitialized();
    if (!this.video || !this.hls) {
      return;
    }

    // Do not call hls.startLoad() before MANIFEST_PARSED: hls.js ignores the
    // startPosition argument prior to manifest parsing and defaults to t=0.
    if (!this.manifestReady) {
      this.pendingBucket = bucket;
      return;
    }

    if (this.idleStopTimer !== null) {
      clearTimeout(this.idleStopTimer);
      this.idleStopTimer = null;
    }
    if (this.timeoutTimer !== null) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }

    const targetSec = this.clampTargetSeconds(bucket * VOD_SCRUB_BUCKET_SECONDS);
    this.inFlightBucket = bucket;
    this.inFlightTargetSec = targetSec;
    this.lastLoadAtMs = Date.now();
    this.reseekAttempted = false;
    try {
      const alreadyBuffered =
        this.video.readyState >= 1 && this.isTimeBuffered(targetSec);
      if (alreadyBuffered) {
        this.video.currentTime = targetSec;
      } else if (this.loadingActive && this.video.readyState >= 1) {
        // When the loader is already warm, seeking directly lets hls.js's
        // onMediaSeeking redirect the fragment load without resetting the transmuxer.
        this.video.currentTime = targetSec;
      } else {
        this.loadingActive = true;
        this.hls.startLoad(targetSec);
        if (this.video.readyState >= 1) {
          this.video.currentTime = targetSec;
        }
      }
    } catch {
      this.inFlightBucket = null;
      return;
    }

    this.timeoutTimer = setTimeout(() => {
      this.timeoutTimer = null;
      if (this.inFlightBucket === bucket) {
        this.inFlightBucket = null;
        this.scheduleIdleStopLoad();
        if (this.pendingBucket !== null && !this.destroyed) {
          const nextBucket = this.pendingBucket;
          this.pendingBucket = null;
          this.loadBucketFrame(nextBucket);
        }
      }
    }, VOD_SCRUB_TIMEOUT_MS);
  }

  private readonly handleSeeked = (): void => {
    if (
      this.destroyed ||
      this.inFlightBucket === null ||
      !this.video ||
      this.video.seeking ||
      this.video.readyState < 2 ||
      this.video.videoWidth <= 0
    ) {
      return;
    }

    const expectedSec = this.clampTargetSeconds(this.inFlightTargetSec);
    this.inFlightTargetSec = expectedSec;
    const drift = Math.abs(this.video.currentTime - expectedSec);
    if (drift > VOD_SCRUB_BUCKET_SECONDS) {
      // Never cache a stale frame (such as t=0 on initial loadeddata) under a
      // different timestamp bucket; re-seek once to the intended target.
      if (!this.reseekAttempted) {
        this.reseekAttempted = true;
        try {
          this.video.currentTime = expectedSec;
        } catch {
          // Ignore seek errors.
        }
      }
      return;
    }

    const bucket = this.inFlightBucket;
    try {
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.canvas.width = SNAPSHOT_WIDTH;
        this.canvas.height = SNAPSHOT_HEIGHT;
      }
      const ctx = this.canvas.getContext('2d');
      if (!ctx) {
        return;
      }
      ctx.drawImage(this.video, 0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
      this.inFlightBucket = null;
      if (this.timeoutTimer !== null) {
        clearTimeout(this.timeoutTimer);
        this.timeoutTimer = null;
      }
      void encodeCanvasSnapshotAsync(this.canvas, 0.65).then((url) => {
        if (this.destroyed || !url) {
          return;
        }
        const existing = this.cache.get(bucket);
        if (existing && existing !== url) {
          revokeObjectUrlIfBlob(existing);
        }
        this.cache.set(bucket, url);
        if (this.cache.size > VOD_SCRUB_CACHE_LIMIT) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey !== undefined) {
            revokeObjectUrlIfBlob(this.cache.get(oldestKey));
            this.cache.delete(oldestKey);
          }
        }
        this.pendingOnReady?.();
      });

      this.scheduleIdleStopLoad();

      if (this.pendingBucket !== null && !this.destroyed) {
        const nextBucket = this.pendingBucket;
        this.pendingBucket = null;
        this.loadBucketFrame(nextBucket);
      }
    } catch {
      this.inFlightBucket = null;
    }
  };

  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    if (this.prewarmTimer !== null) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.idleStopTimer !== null) {
      clearTimeout(this.idleStopTimer);
      this.idleStopTimer = null;
    }
    if (this.timeoutTimer !== null) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
    if (this.hls) {
      this.hls.off(Hls.Events.MANIFEST_PARSED, this.handleManifestParsed);
      this.hls.destroy();
      this.hls = null;
    }
    if (this.video) {
      this.video.removeEventListener('loadedmetadata', this.handleLoadedMetadata);
      this.video.removeEventListener('seeked', this.handleSeeked);
      this.video.removeEventListener('loadeddata', this.handleSeeked);
      this.video.removeAttribute('src');
      this.video.load();
      this.video.remove();
      this.video = null;
    }
    for (const url of this.cache.values()) {
      revokeObjectUrlIfBlob(url);
    }
    this.cache.clear();
    this.pendingOnReady = null;
    this.inFlightBucket = null;
    this.pendingBucket = null;
    this.manifestReady = false;
    this.loadingActive = false;
  }
}

/**
 * Provides hover thumbnail previews by combining live DVR canvas snapshots,
 * VOD storyboard sprites, and an independent low-bitrate HLS VOD frame scrubber.
 */
export class TimelinePreviewProvider {
  private storyboard: StoryboardSpec | null = null;
  private vodScrubber: VodFrameScrubber | null = null;
  private onFrameReady: (() => void) | null = null;
  private snapshots: Array<{ epochMs: number; url: string }> = [];
  private lastCaptureAtMs = Date.now();
  private captureInFlight = false;
  private generation = 0;
  private canvas: HTMLCanvasElement | null = null;

  public setStoryboard(spec: StoryboardSpec | null): void {
    this.storyboard = spec;
    if (spec) {
      this.vodScrubber?.destroy();
      this.vodScrubber = null;
      this.onFrameReady?.();
    }
  }

  public setOnFrameReady(cb: (() => void) | null): void {
    this.onFrameReady = cb;
  }

  public setVodMasterPlaylist(masterText: string | null): void {
    this.vodScrubber?.destroy();
    this.vodScrubber = null;

    if (!masterText || this.storyboard) {
      return;
    }
    const variantUrl = pickLowestVideoVariantUrl(masterText);
    if (variantUrl) {
      this.vodScrubber = new VodFrameScrubber(variantUrl);
      this.vodScrubber.prewarm();
    }
  }

  public captureLiveSnapshot(video: HTMLVideoElement, epochMs: number): void {
    if (
      typeof document === 'undefined' ||
      document.visibilityState === 'hidden' ||
      this.captureInFlight ||
      !Number.isFinite(epochMs) ||
      video.paused ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return;
    }

    const now = Date.now();
    if (now - this.lastCaptureAtMs < SNAPSHOT_INTERVAL_MS) {
      return;
    }

    try {
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.canvas.width = SNAPSHOT_WIDTH;
        this.canvas.height = SNAPSHOT_HEIGHT;
      }
      const ctx = this.canvas.getContext('2d');
      if (!ctx) {
        return;
      }
      ctx.drawImage(video, 0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
      this.lastCaptureAtMs = now;
      this.captureInFlight = true;
      const gen = this.generation;
      void encodeCanvasSnapshotAsync(this.canvas, 0.65)
        .then((url) => {
          if (gen !== this.generation || !url) {
            revokeObjectUrlIfBlob(url ?? undefined);
            return;
          }
          this.snapshots.push({ epochMs, url });
          if (this.snapshots.length > MAX_LIVE_SNAPSHOTS) {
            const removed = this.snapshots.splice(
              0,
              this.snapshots.length - MAX_LIVE_SNAPSHOTS
            );
            for (const item of removed) {
              revokeObjectUrlIfBlob(item.url);
            }
          }
        })
        .finally(() => {
          if (gen === this.generation) {
            this.captureInFlight = false;
          }
        });
    } catch {
      this.captureInFlight = false;
      // Ignore tainted canvas or decoding errors gracefully.
    }
  }

  public resolvePreview(
    hoverEpochMs: number,
    state: TimelineState
  ): TimelinePreviewFrame | null {
    if (!state.isStandaloneVod && this.snapshots.length > 0) {
      let best: { epochMs: number; url: string } | null = null;
      let bestDist = SNAPSHOT_MATCH_WINDOW_MS;
      for (const snap of this.snapshots) {
        const dist = Math.abs(snap.epochMs - hoverEpochMs);
        if (dist <= bestDist) {
          bestDist = dist;
          best = snap;
        }
      }
      if (best) {
        return { kind: 'image', url: best.url };
      }
    }

    if (state.vodAvailable && state.vodStartEpochMs !== null) {
      const offsetSeconds = Math.max(
        0,
        (hoverEpochMs - state.vodStartEpochMs) / 1000
      );

      if (this.storyboard) {
        const frame = resolveStoryboardFrame(this.storyboard, offsetSeconds);
        if (frame) {
          return frame;
        }
      }

      if (this.vodScrubber) {
        const cached = this.vodScrubber.getCached(offsetSeconds);
        if (cached) {
          return { kind: 'image', url: cached };
        }
        const requested = this.vodScrubber.requestFrame(offsetSeconds, () => {
          this.onFrameReady?.();
        });
        const neighbor = this.vodScrubber.getNearestCached(offsetSeconds, 2);
        if (neighbor) {
          return { kind: 'image', url: neighbor };
        }
        if (requested) {
          return { kind: 'loading' };
        }
      }
    }

    return null;
  }

  public clear(): void {
    this.generation++;
    this.captureInFlight = false;
    this.storyboard = null;
    this.vodScrubber?.destroy();
    this.vodScrubber = null;
    this.onFrameReady = null;
    for (const snap of this.snapshots) {
      revokeObjectUrlIfBlob(snap.url);
    }
    this.snapshots = [];
    this.lastCaptureAtMs = 0;
  }
}
