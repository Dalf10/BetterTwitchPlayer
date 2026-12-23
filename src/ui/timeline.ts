import { LIVE_EDGE_SNAP_THRESHOLD_MS } from '../shared/constants';
import type { TimelinePreviewFrame, TimelineState } from '../shared/types';

export interface TimelineGeometry {
  totalMs: number;
  playheadRatio: number;
  localBufferStartRatio: number;
  localBufferEndRatio: number;
}

const DEFAULT_TIMELINE_STATE: TimelineState = {
  mode: 'live',
  isLiveEdge: true,
  paused: false,
  currentEpochMs: 0,
  liveEdgeEpochMs: 0,
  timelineStartEpochMs: 0,
  localBufferStartEpochMs: 0,
  localBufferEndEpochMs: 0,
  vodStartEpochMs: null,
  vodAvailable: false,
  latencySeconds: 0,
  playbackRate: 1,
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

/**
 * Formats a duration in seconds as MM:SS or H:MM:SS.
 * Negative or non-finite values safely return "00:00".
 */
export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '00:00';
  }

  const wholeSeconds = Math.floor(totalSeconds);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const seconds = wholeSeconds % 60;

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Formats an offset behind the live edge in milliseconds.
 * Returns "LIVE" when within the live-edge snap threshold (<= 4000ms),
 * otherwise returns "-MM:SS" or "-H:MM:SS".
 */
export function formatRelativeOffset(offsetMsFromLive: number): string {
  if (!Number.isFinite(offsetMsFromLive) || offsetMsFromLive <= LIVE_EDGE_SNAP_THRESHOLD_MS) {
    return 'LIVE';
  }
  const secondsBehind = Math.floor(offsetMsFromLive / 1000);
  return `-${formatDuration(secondsBehind)}`;
}

/**
 * Computes normalized [0, 1] ratios for the playhead and local DVR buffer zone.
 */
export function computeTimelineGeometry(state: TimelineState): TimelineGeometry {
  const rawTotal = state.liveEdgeEpochMs - state.timelineStartEpochMs;
  if (!Number.isFinite(rawTotal) || rawTotal <= 0) {
    return {
      totalMs: 0,
      playheadRatio: 0,
      localBufferStartRatio: 0,
      localBufferEndRatio: 0,
    };
  }

  const totalMs = rawTotal;
  const playheadRatio = state.isLiveEdge
    ? 1
    : clamp01((state.currentEpochMs - state.timelineStartEpochMs) / totalMs);
  const localBufferStartRatio = clamp01(
    (state.localBufferStartEpochMs - state.timelineStartEpochMs) / totalMs
  );
  const rawBufferEndRatio = clamp01(
    (state.localBufferEndEpochMs - state.timelineStartEpochMs) / totalMs
  );
  const localBufferEndRatio = Math.max(localBufferStartRatio, rawBufferEndRatio);

  return {
    totalMs,
    playheadRatio,
    localBufferStartRatio,
    localBufferEndRatio,
  };
}

/**
 * Converts a normalized [0, 1] timeline ratio back to an epoch timestamp in ms.
 */
export function ratioToEpochMs(ratio: number, state: TimelineState): number {
  const totalMs = Math.max(0, state.liveEdgeEpochMs - state.timelineStartEpochMs);
  const safeRatio = clamp01(ratio);
  return Math.round(state.timelineStartEpochMs + safeRatio * totalMs);
}

/**
 * Interactive YouTube-style hybrid scrubber supporting VOD + local instant DVR zones,
 * click seeking, pointer drag scrubbing, and hover tooltip preview.
 */
export class HybridTimeline {
  private readonly container: HTMLElement;
  private readonly onSeekEpoch: (epochMs: number) => void;

  private readonly rootEl: HTMLDivElement;
  private readonly trackEl: HTMLDivElement;
  private readonly localDvrEl: HTMLDivElement;
  private readonly playedEl: HTMLDivElement;
  private readonly thumbEl: HTMLDivElement;
  private readonly tooltipEl: HTMLDivElement;
  private readonly tooltipPreviewEl: HTMLDivElement;
  private readonly tooltipOffsetEl: HTMLSpanElement;
  private readonly tooltipElapsedEl: HTMLSpanElement;
  private readonly tooltipBadgeEl: HTMLSpanElement;

  private previewResolver:
    | ((hoverEpochMs: number, state: TimelineState) => TimelinePreviewFrame | null)
    | null = null;

  private state: TimelineState = { ...DEFAULT_TIMELINE_STATE };
  private isDragging = false;
  private activePointerId: number | null = null;
  private dragWindow: Window | null = null;
  private suppressNextClick = false;
  private lastHoverRatio: number | null = null;
  private lastPlayheadPct = '';
  private lastPlayheadVal = '';
  private lastBufDisplay = '';
  private lastBufLeft = '';
  private lastBufWidth = '';
  private destroyed = false;

  constructor(container: HTMLElement, onSeekEpoch: (epochMs: number) => void) {
    this.container = container;
    this.onSeekEpoch = onSeekEpoch;

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'btp-timeline';
    this.rootEl.setAttribute('role', 'slider');
    this.rootEl.setAttribute('aria-label', 'Barra di scorrimento temporale');
    this.rootEl.setAttribute('aria-valuemin', '0');
    this.rootEl.setAttribute('aria-valuemax', '100');
    this.rootEl.setAttribute('aria-valuenow', '100');

    this.trackEl = document.createElement('div');
    this.trackEl.className = 'btp-timeline-track';

    const vodRangeEl = document.createElement('div');
    vodRangeEl.className = 'btp-timeline-vod-range';

    this.localDvrEl = document.createElement('div');
    this.localDvrEl.className = 'btp-timeline-local-dvr';

    this.playedEl = document.createElement('div');
    this.playedEl.className = 'btp-timeline-played';

    this.thumbEl = document.createElement('div');
    this.thumbEl.className = 'btp-timeline-thumb';

    this.trackEl.append(vodRangeEl, this.localDvrEl, this.playedEl, this.thumbEl);

    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'btp-timeline-tooltip';

    this.tooltipPreviewEl = document.createElement('div');
    this.tooltipPreviewEl.className = 'btp-tooltip-preview';

    const tooltipRowEl = document.createElement('div');
    tooltipRowEl.className = 'btp-tooltip-row';

    this.tooltipOffsetEl = document.createElement('span');
    this.tooltipOffsetEl.className = 'btp-tooltip-offset';

    this.tooltipElapsedEl = document.createElement('span');
    this.tooltipElapsedEl.className = 'btp-tooltip-elapsed';

    tooltipRowEl.append(this.tooltipOffsetEl, this.tooltipElapsedEl);

    this.tooltipBadgeEl = document.createElement('span');
    this.tooltipBadgeEl.className = 'btp-tooltip-badge btp-badge-live';

    this.tooltipEl.append(this.tooltipPreviewEl, tooltipRowEl, this.tooltipBadgeEl);
    this.rootEl.append(this.tooltipEl, this.trackEl);
    this.container.appendChild(this.rootEl);

    this.bindEvents();
  }

  private bindEvents(): void {
    this.rootEl.addEventListener('pointerdown', this.handlePointerDown);
    this.rootEl.addEventListener('pointermove', this.handleHoverMove);
    this.rootEl.addEventListener('pointerleave', this.handlePointerLeave);
    this.rootEl.addEventListener('mousemove', this.handleHoverMove);
    this.rootEl.addEventListener('mouseleave', this.handlePointerLeave);
    this.rootEl.addEventListener('click', this.handleClick);
  }

  private getRatioFromClientX(clientX: number): number {
    const rect = this.trackEl.getBoundingClientRect();
    if (!rect || rect.width <= 0) {
      return 0;
    }
    return clamp01((clientX - rect.left) / rect.width);
  }

  private applyPlayheadRatio(ratio: number): void {
    const clamped = clamp01(ratio);
    const pct = `${clamped * 100}%`;
    const val = String(Math.round(clamped * 100));
    if (pct !== this.lastPlayheadPct) {
      this.lastPlayheadPct = pct;
      this.playedEl.style.width = pct;
      this.thumbEl.style.left = pct;
    }
    if (val !== this.lastPlayheadVal) {
      this.lastPlayheadVal = val;
      this.rootEl.setAttribute('aria-valuenow', val);
    }
  }

  /**
   * Registers an optional resolver that provides thumbnail preview frames while hovering.
   */
  public setPreviewResolver(
    resolver:
      | ((hoverEpochMs: number, state: TimelineState) => TimelinePreviewFrame | null)
      | null
  ): void {
    this.previewResolver = resolver;
    if (!resolver) {
      this.tooltipPreviewEl.classList.remove('btp-visible', 'btp-loading');
      this.tooltipPreviewEl.style.backgroundImage = '';
    }
  }

  /**
   * Re-renders the hover thumbnail preview if the tooltip is currently visible.
   */
  public refreshHoverPreview(): void {
    if (
      this.destroyed ||
      this.lastHoverRatio === null ||
      !this.tooltipEl.classList.contains('btp-visible')
    ) {
      return;
    }
    this.updateTooltipPreview(ratioToEpochMs(this.lastHoverRatio, this.state));
  }

  private updateTooltipPreview(hoverEpochMs: number): void {
    const frame = this.previewResolver?.(hoverEpochMs, this.state) ?? null;
    if (!frame) {
      this.tooltipPreviewEl.classList.remove('btp-visible', 'btp-loading');
      this.tooltipPreviewEl.style.backgroundImage = '';
      return;
    }

    if (frame.kind === 'loading') {
      this.tooltipPreviewEl.style.backgroundImage = '';
      this.tooltipPreviewEl.classList.add('btp-visible', 'btp-loading');
      return;
    }

    this.tooltipPreviewEl.classList.remove('btp-loading');
    this.tooltipPreviewEl.style.backgroundImage = `url("${frame.url.replace(/"/g, '\\"')}")`;
    if (frame.kind === 'image') {
      this.tooltipPreviewEl.style.backgroundSize = 'cover';
      this.tooltipPreviewEl.style.backgroundPosition = 'center';
    } else {
      const xPct = frame.cols > 1 ? (frame.col / (frame.cols - 1)) * 100 : 0;
      const yPct = frame.rows > 1 ? (frame.row / (frame.rows - 1)) * 100 : 0;
      this.tooltipPreviewEl.style.backgroundSize = `${frame.cols * 100}% ${frame.rows * 100}%`;
      this.tooltipPreviewEl.style.backgroundPosition = `${xPct}% ${yPct}%`;
    }
    this.tooltipPreviewEl.classList.add('btp-visible');
  }

  private updateTooltipAtRatio(ratio: number): void {
    const clamped = clamp01(ratio);
    this.lastHoverRatio = clamped;
    const hoverEpochMs = ratioToEpochMs(clamped, this.state);
    const originEpochMs = this.state.vodStartEpochMs ?? this.state.timelineStartEpochMs;
    const elapsedSeconds = Math.max(0, (hoverEpochMs - originEpochMs) / 1000);
    this.updateTooltipPreview(hoverEpochMs);

    if (this.state.isStandaloneVod) {
      const totalSeconds = Math.max(0, (this.state.liveEdgeEpochMs - originEpochMs) / 1000);
      this.tooltipOffsetEl.textContent = `${formatDuration(elapsedSeconds)} / ${formatDuration(totalSeconds)}`;
      this.tooltipElapsedEl.textContent = '';
      this.tooltipBadgeEl.textContent = 'VOD';
      this.tooltipBadgeEl.className = 'btp-tooltip-badge btp-badge-vod';
    } else {
      const offsetMs = Math.max(0, this.state.liveEdgeEpochMs - hoverEpochMs);
      this.tooltipOffsetEl.textContent = formatRelativeOffset(offsetMs);
      this.tooltipElapsedEl.textContent = formatDuration(elapsedSeconds);

      if (offsetMs <= LIVE_EDGE_SNAP_THRESHOLD_MS) {
        this.tooltipBadgeEl.textContent = 'LIVE';
        this.tooltipBadgeEl.className = 'btp-tooltip-badge btp-badge-live';
      } else if (
        hoverEpochMs >= this.state.localBufferStartEpochMs &&
        hoverEpochMs <= this.state.localBufferEndEpochMs
      ) {
        this.tooltipBadgeEl.textContent = 'Buffer locale';
        this.tooltipBadgeEl.className = 'btp-tooltip-badge btp-badge-local';
      } else if (this.state.vodAvailable) {
        this.tooltipBadgeEl.textContent = 'VOD Live';
        this.tooltipBadgeEl.className = 'btp-tooltip-badge btp-badge-vod';
      } else {
        this.tooltipBadgeEl.textContent = 'Buffer locale';
        this.tooltipBadgeEl.className = 'btp-tooltip-badge btp-badge-local';
      }
    }

    const clampedLeftPct = Math.max(6, Math.min(94, clamped * 100));
    this.tooltipEl.style.left = `${clampedLeftPct}%`;
    this.tooltipEl.classList.add('btp-visible');
  }

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (this.destroyed || this.isDragging) {
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    this.isDragging = true;
    this.activePointerId = e.pointerId ?? null;
    this.rootEl.classList.add('btp-dragging');

    if (typeof this.rootEl.setPointerCapture === 'function' && e.pointerId !== undefined) {
      try {
        this.rootEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore in environments without active pointer tracking.
      }
    }

    const ratio = this.getRatioFromClientX(e.clientX);
    this.applyPlayheadRatio(ratio);
    this.updateTooltipAtRatio(ratio);

    this.dragWindow = this.rootEl.ownerDocument.defaultView ?? window;
    this.dragWindow.addEventListener('pointermove', this.handleDragMove);
    this.dragWindow.addEventListener('pointerup', this.handleDragEnd);
    this.dragWindow.addEventListener('pointercancel', this.handleDragEnd);
  };

  private removeDragListeners(): void {
    this.dragWindow?.removeEventListener('pointermove', this.handleDragMove);
    this.dragWindow?.removeEventListener('pointerup', this.handleDragEnd);
    this.dragWindow?.removeEventListener('pointercancel', this.handleDragEnd);
    this.dragWindow = null;
  }

  private readonly handleDragMove = (e: PointerEvent): void => {
    if (!this.isDragging || this.destroyed || (this.activePointerId !== null && e.pointerId !== this.activePointerId)) {
      return;
    }
    const ratio = this.getRatioFromClientX(e.clientX);
    this.applyPlayheadRatio(ratio);
    this.updateTooltipAtRatio(ratio);
  };

  private readonly handleDragEnd = (e: PointerEvent): void => {
    if (!this.isDragging || (this.activePointerId !== null && e.pointerId !== this.activePointerId)) {
      return;
    }
    this.isDragging = false;
    this.rootEl.classList.remove('btp-dragging');

    this.removeDragListeners();

    if (
      typeof this.rootEl.releasePointerCapture === 'function' &&
      this.activePointerId !== null
    ) {
      try {
        this.rootEl.releasePointerCapture(this.activePointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    this.activePointerId = null;

    if (e.type === 'pointercancel') {
      this.handlePointerLeave();
      this.update(this.state);
      return;
    }
    if (this.destroyed) {
      return;
    }

    const ratio = this.getRatioFromClientX(e.clientX);
    this.applyPlayheadRatio(ratio);
    this.suppressNextClick = true;

    const targetEpochMs = ratioToEpochMs(ratio, this.state);
    this.onSeekEpoch(targetEpochMs);
  };

  private readonly handleHoverMove = (e: MouseEvent): void => {
    if (this.destroyed || this.isDragging) {
      return;
    }
    const ratio = this.getRatioFromClientX(e.clientX);
    this.updateTooltipAtRatio(ratio);
  };

  private readonly handlePointerLeave = (): void => {
    if (this.isDragging) {
      return;
    }
    this.lastHoverRatio = null;
    this.tooltipEl.classList.remove('btp-visible');
  };

  private readonly handleClick = (e: MouseEvent): void => {
    if (this.destroyed) {
      return;
    }
    e.stopPropagation();
    if (this.suppressNextClick && e.detail > 0) {
      this.suppressNextClick = false;
      return;
    }
    const ratio = this.getRatioFromClientX(e.clientX);
    this.applyPlayheadRatio(ratio);
    const targetEpochMs = ratioToEpochMs(ratio, this.state);
    this.onSeekEpoch(targetEpochMs);
  };

  /**
   * Updates the scrubber geometry and visual zones from the latest TimelineState.
   */
  public update(state: TimelineState): void {
    if (this.destroyed) {
      return;
    }
    this.state = { ...state };
    const geo = computeTimelineGeometry(this.state);

    if (this.state.isStandaloneVod) {
      if (this.lastBufDisplay !== 'none') {
        this.lastBufDisplay = 'none';
        this.localDvrEl.style.display = 'none';
      }
      if (this.lastBufLeft !== '0%') {
        this.lastBufLeft = '0%';
        this.localDvrEl.style.left = '0%';
      }
      if (this.lastBufWidth !== '0%') {
        this.lastBufWidth = '0%';
        this.localDvrEl.style.width = '0%';
      }
    } else {
      if (this.lastBufDisplay !== '') {
        this.lastBufDisplay = '';
        this.localDvrEl.style.display = '';
      }
      const bufStartPct = `${geo.localBufferStartRatio * 100}%`;
      const bufWidthPct = `${Math.max(0, (geo.localBufferEndRatio - geo.localBufferStartRatio) * 100)}%`;
      if (this.lastBufLeft !== bufStartPct) {
        this.lastBufLeft = bufStartPct;
        this.localDvrEl.style.left = bufStartPct;
      }
      if (this.lastBufWidth !== bufWidthPct) {
        this.lastBufWidth = bufWidthPct;
        this.localDvrEl.style.width = bufWidthPct;
      }
    }

    if (!this.isDragging) {
      this.applyPlayheadRatio(geo.playheadRatio);
    }
  }

  /**
   * Removes all listeners and clears rendered timeline DOM.
   */
  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.isDragging = false;
    this.lastHoverRatio = null;

    this.rootEl.removeEventListener('pointerdown', this.handlePointerDown);
    this.rootEl.removeEventListener('pointermove', this.handleHoverMove);
    this.rootEl.removeEventListener('pointerleave', this.handlePointerLeave);
    this.rootEl.removeEventListener('mousemove', this.handleHoverMove);
    this.rootEl.removeEventListener('mouseleave', this.handlePointerLeave);
    this.rootEl.removeEventListener('click', this.handleClick);

    this.removeDragListeners();

    this.rootEl.remove();
  }
}
