import { MAX_BYTES_PER_MINUTE_ESTIMATE } from '../shared/constants';

/**
 * Single cached media segment stored in the local DVR ring buffer.
 */
export interface SegmentEntry {
  sn: number;
  url: string;
  duration: number;
  programDateTimeMs: number;
  data: ArrayBuffer;
  byteLength: number;
  discontinuity: boolean;
  initSegmentUrl?: string;
}

/**
 * Time span covered by currently cached segments.
 */
export interface DvrTimeRange {
  startMs: number;
  endMs: number;
}

/**
 * Aggregate metrics for the ring buffer.
 */
export interface DvrBufferStats {
  count: number;
  durationSeconds: number;
  totalBytes: number;
}

/**
 * Bounded FIFO ring buffer for HLS media segments and fMP4 init segments.
 * Enforces both duration and memory ceilings via oldest-first eviction.
 */
export class DvrRingBuffer {
  private segments: SegmentEntry[] = [];
  private segmentMap = new Map<number, SegmentEntry>();
  private initSegments = new Map<string, ArrayBuffer>();
  private totalDuration = 0;
  private totalBytes = 0;
  private maxDurationSeconds: number;
  private maxBytes: number;

  constructor(maxMinutes = 5) {
    const validMinutes = this.normalizeMinutes(maxMinutes);
    this.maxDurationSeconds = validMinutes * 60;
    this.maxBytes = validMinutes * MAX_BYTES_PER_MINUTE_ESTIMATE;
  }

  /**
   * Insert or replace a segment by sequence number, keeping sequence order
   * and evicting oldest entries when duration or byte limits are exceeded.
   */
  push(entry: SegmentEntry): void {
    const existing = this.segmentMap.get(entry.sn);
    if (existing) {
      this.totalDuration -= existing.duration;
      this.totalBytes -= existing.byteLength;
      const idx = this.segments.findIndex((s) => s.sn === entry.sn);
      if (idx !== -1) {
        this.segments[idx] = entry;
      } else {
        this.insertOrdered(entry);
      }
    } else {
      this.insertOrdered(entry);
    }

    this.segmentMap.set(entry.sn, entry);
    this.totalDuration += entry.duration;
    this.totalBytes += entry.byteLength;

    this.evict();
  }

  /**
   * Store an initialization segment (fMP4 EXT-X-MAP) by its source URL.
   */
  setInitSegment(url: string, data: ArrayBuffer): void {
    this.initSegments.set(url, data);
  }

  /**
   * Retrieve a cached initialization segment by its source URL.
   */
  getInitSegment(url: string): ArrayBuffer | undefined {
    return this.initSegments.get(url);
  }

  /**
   * Retrieve a cached media segment by sequence number.
   */
  get(sn: number): SegmentEntry | undefined {
    return this.segmentMap.get(sn);
  }

  /**
   * Return a shallow copy of all cached segments in sequence order.
   */
  getAll(): SegmentEntry[] {
    return [...this.segments];
  }

  /**
   * Return the number of cached segments in O(1) without cloning the array.
   */
  hasSegments(): boolean {
    return this.segments.length > 0;
  }

  /**
   * Return the latest cached segment in O(1) without cloning the array.
   */
  getLast(): SegmentEntry | null {
    return this.segments.length > 0
      ? this.segments[this.segments.length - 1]
      : null;
  }

  /**
   * Return the epoch millisecond range [startMs, endMs] covered by the buffer,
   * or null if no segments are cached.
   */
  getTimeRange(): DvrTimeRange | null {
    if (this.segments.length === 0) {
      return null;
    }
    const first = this.segments[0];
    const last = this.segments[this.segments.length - 1];
    return {
      startMs: first.programDateTimeMs,
      endMs: last.programDateTimeMs + last.duration * 1000,
    };
  }

  /**
   * Return current segment count, total duration, and total memory usage.
   */
  getStats(): DvrBufferStats {
    return {
      count: this.segments.length,
      durationSeconds: Math.max(0, this.totalDuration),
      totalBytes: Math.max(0, this.totalBytes),
    };
  }

  /**
   * Update the retention window in minutes and evict excess oldest segments.
   */
  setMaxMinutes(minutes: number): void {
    const validMinutes = this.normalizeMinutes(minutes);
    this.maxDurationSeconds = validMinutes * 60;
    this.maxBytes = validMinutes * MAX_BYTES_PER_MINUTE_ESTIMATE;
    this.evict();
  }

  /**
   * Remove all cached media and init segments.
   */
  clear(): void {
    this.segments = [];
    this.segmentMap.clear();
    this.initSegments.clear();
    this.totalDuration = 0;
    this.totalBytes = 0;
  }

  private normalizeMinutes(minutes: number): number {
    return Number.isFinite(minutes) && minutes > 0 ? minutes : 5;
  }

  private insertOrdered(entry: SegmentEntry): void {
    const len = this.segments.length;
    if (len === 0 || entry.sn > this.segments[len - 1].sn) {
      this.segments.push(entry);
      return;
    }

    let insertIdx = len;
    for (let i = len - 1; i >= 0; i--) {
      if (this.segments[i].sn < entry.sn) {
        insertIdx = i + 1;
        break;
      }
      if (i === 0) {
        insertIdx = 0;
      }
    }
    this.segments.splice(insertIdx, 0, entry);
  }

  private evict(): void {
    // Always preserve at least the latest segment so an oversized single chunk never empties the buffer.
    while (
      this.segments.length > 1 &&
      (this.totalDuration > this.maxDurationSeconds || this.totalBytes > this.maxBytes)
    ) {
      const oldest = this.segments.shift();
      if (!oldest) {
        break;
      }
      this.segmentMap.delete(oldest.sn);
      this.totalDuration -= oldest.duration;
      this.totalBytes -= oldest.byteLength;

      if (oldest.initSegmentUrl) {
        const stillReferenced = this.segments.some(
          (seg) => seg.initSegmentUrl === oldest.initSegmentUrl
        );
        if (!stillReferenced) {
          this.initSegments.delete(oldest.initSegmentUrl);
        }
      }
    }
  }
}
