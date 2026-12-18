import type { ChatMessage, TimelineState } from '../shared/types';

const MAX_HISTORY_MESSAGES = 5000;
const SEED_WINDOW_MS = 60_000;
const JUMP_THRESHOLD_MS = 3500;
const VOD_BUCKET_SECONDS = 60;
const VOD_COVERAGE_HALF_WINDOW_MS = 30_000;

export interface ChatHistorySyncCallbacks {
  onEmit: (msg: ChatMessage) => void;
  onClear: () => void;
  onRequestVodComments?: (offsetSeconds: number) => Promise<ChatMessage[] | void> | void;
}

/**
 * Maintains a bounded, deduplicated, time-ordered chat history and synchronizes
 * emitted chat overlay messages with the active DVR / VOD playback timeline.
 */
export class ChatHistorySync {
  private readonly callbacks: ChatHistorySyncCallbacks;
  private messages: ChatMessage[] = [];
  private seenIds = new Set<string>();
  private isAtLiveEdge = true;
  private lastCursorEpochMs = 0;
  private requestedVodBuckets = new Set<number>();
  private vodPage = { pending: false, end: -1, retryAt: 0 };
  private destroyed = false;

  constructor(callbacks: ChatHistorySyncCallbacks) {
    this.callbacks = callbacks;
  }

  /**
   * Records an incoming live chat message. Only emits immediately when the
   * player is at the live edge so live chat never leaks into rewound playback.
   */
  public recordLiveMessage(msg: ChatMessage): void {
    if (this.destroyed) {
      return;
    }
    const inserted = this.insertMessage(msg);
    if (inserted && this.isAtLiveEdge) {
      this.callbacks.onEmit(msg);
    }
  }

  /**
   * Merges historical (e.g. VOD) chat messages into the sorted history buffer,
   * deduplicating by message id.
   */
  public mergeHistoricalMessages(msgs: ChatMessage[]): void {
    if (this.destroyed || msgs.length === 0) {
      return;
    }
    for (const msg of msgs) {
      this.insertMessage(msg);
    }
  }

  /**
   * Synchronizes the visible chat stream to the current playback timeline state.
   */
  public syncToTimeline(state: TimelineState, maxSeed = 12): void {
    if (this.destroyed) {
      return;
    }

    // Case A: Live edge on a live stream
    if (state.isLiveEdge && !state.isStandaloneVod) {
      if (!this.isAtLiveEdge) {
        this.isAtLiveEdge = true;
        this.callbacks.onClear();
        this.emitSeedWindow(
          state.liveEdgeEpochMs - SEED_WINDOW_MS,
          state.liveEdgeEpochMs,
          maxSeed
        );
      }
      this.lastCursorEpochMs = Math.max(
        this.lastCursorEpochMs,
        state.currentEpochMs
      );
      return;
    }

    // Case B: Rewound (local-dvr / vod-dvr) or standalone VOD
    const wasLive = this.isAtLiveEdge;
    this.isAtLiveEdge = false;
    const jumped =
      Math.abs(state.currentEpochMs - this.lastCursorEpochMs) >
      JUMP_THRESHOLD_MS;

    if (wasLive || jumped) {
      this.callbacks.onClear();
      this.emitSeedWindow(
        state.currentEpochMs - SEED_WINDOW_MS,
        state.currentEpochMs,
        maxSeed
      );
      this.lastCursorEpochMs = state.currentEpochMs;
    } else if (!state.paused && state.currentEpochMs > this.lastCursorEpochMs) {
      const startIdx = this.upperBound(this.lastCursorEpochMs);
      const endIdx = this.upperBound(state.currentEpochMs);
      for (let i = startIdx; i < endIdx; i++) {
        this.callbacks.onEmit(this.messages[i]);
      }
      this.lastCursorEpochMs = state.currentEpochMs;
    }

    if (
      state.vodAvailable &&
      state.vodStartEpochMs !== null &&
      this.callbacks.onRequestVodComments
    ) {
      const offsetSec = Math.max(
        0,
        Math.floor((state.currentEpochMs - state.vodStartEpochMs) / 1000)
      );
      if (state.isStandaloneVod) {
        if (wasLive || jumped) {
          this.vodPage = { pending: false, end: -1, retryAt: 0 };
        }
        void this.prefetchVod(offsetSec, maxSeed);
        return;
      }

      const bucket = Math.floor(offsetSec / VOD_BUCKET_SECONDS);
      const hasCoverage = this.hasMessageInRange(
        state.currentEpochMs - VOD_COVERAGE_HALF_WINDOW_MS,
        state.currentEpochMs + VOD_COVERAGE_HALF_WINDOW_MS
      );
      if (!hasCoverage && !this.requestedVodBuckets.has(bucket)) {
        this.requestedVodBuckets.add(bucket);
        this.callbacks.onRequestVodComments(offsetSec)?.then(messages => {
          if (messages) this.mergeHistoricalMessages(messages);
        }).catch(() => this.requestedVodBuckets.delete(bucket));
      }
    }
  }

  private async prefetchVod(offset: number, maxSeed: number): Promise<void> {
    const page = this.vodPage;
    // Twitch limits pages by message count. Keep ten seconds ahead of playback.
    if (page.pending || page.end > offset + 10 || Date.now() < page.retryAt) return;
    page.pending = true;
    const start = Math.max(offset, page.end + 1);
    try {
      const messages = await this.callbacks.onRequestVodComments?.(start);
      if (this.destroyed || page !== this.vodPage || !messages) return;
      const late: ChatMessage[] = [];
      for (const msg of messages) {
        page.end = Math.max(page.end, Math.floor(msg.timestampMs / 1000));
        if (this.insertMessage(msg) && msg.timestampMs <= this.lastCursorEpochMs &&
            msg.timestampMs >= start * 1000) {
          late.push(msg);
        }
      }
      // Playback may have passed the first comments while the request was in flight.
      if (maxSeed > 0) {
        for (const msg of late.slice(-maxSeed)) this.callbacks.onEmit(msg);
      }
    } catch {
      page.retryAt = Date.now() + 5000;
    } finally {
      if (page.end < start) page.retryAt = Date.now() + 5000;
      page.pending = false;
    }
  }

  /**
   * Re-emits the active seed window for rewound/VOD timelines without resetting
   * stored history (e.g. after channel 7TV emotes resolve asynchronously).
   */
  public reseed(state: TimelineState, maxSeed = 12): void {
    if (this.destroyed || (state.isLiveEdge && !state.isStandaloneVod)) {
      return;
    }
    this.callbacks.onClear();
    this.emitSeedWindow(
      state.currentEpochMs - SEED_WINDOW_MS,
      state.currentEpochMs,
      maxSeed
    );
    this.lastCursorEpochMs = state.currentEpochMs;
  }

  /**
   * Returns the number of retained messages (useful for diagnostics/tests).
   */
  public size(): number {
    return this.messages.length;
  }

  /**
   * Clears stored history and resets cursor tracking.
   */
  public clear(): void {
    this.messages = [];
    this.seenIds.clear();
    this.requestedVodBuckets.clear();
    this.vodPage = { pending: false, end: -1, retryAt: 0 };
    this.isAtLiveEdge = true;
    this.lastCursorEpochMs = 0;
    if (!this.destroyed) {
      this.callbacks.onClear();
    }
  }

  /**
   * Releases all stored history and disables further emission.
   */
  public destroy(): void {
    this.destroyed = true;
    this.messages = [];
    this.seenIds.clear();
    this.requestedVodBuckets.clear();
    this.vodPage = { pending: false, end: -1, retryAt: 0 };
  }

  private insertMessage(msg: ChatMessage): boolean {
    if (this.seenIds.has(msg.id)) {
      return false;
    }
    this.seenIds.add(msg.id);

    const len = this.messages.length;
    if (len === 0 || this.messages[len - 1].timestampMs <= msg.timestampMs) {
      this.messages.push(msg);
    } else {
      const idx = this.upperBound(msg.timestampMs);
      this.messages.splice(idx, 0, msg);
    }

    while (this.messages.length > MAX_HISTORY_MESSAGES) {
      const evicted = this.messages.shift();
      if (evicted) {
        this.seenIds.delete(evicted.id);
      }
    }

    return true;
  }

  private emitSeedWindow(minMs: number, maxMs: number, maxSeed: number): void {
    if (maxSeed <= 0 || maxMs < minMs) {
      return;
    }
    const startIdx = this.lowerBound(minMs);
    const endIdx = this.upperBound(maxMs);
    const sliceStart = Math.max(startIdx, endIdx - maxSeed);
    for (let i = sliceStart; i < endIdx; i++) {
      this.callbacks.onEmit(this.messages[i]);
    }
  }

  private hasMessageInRange(minMs: number, maxMs: number): boolean {
    if (maxMs < minMs || this.messages.length === 0) {
      return false;
    }
    const idx = this.lowerBound(minMs);
    return idx < this.messages.length && this.messages[idx].timestampMs <= maxMs;
  }

  private lowerBound(targetMs: number): number {
    let lo = 0;
    let hi = this.messages.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.messages[mid].timestampMs < targetMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private upperBound(targetMs: number): number {
    let lo = 0;
    let hi = this.messages.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.messages[mid].timestampMs <= targetMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }
}
