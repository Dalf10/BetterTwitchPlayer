import type { Fragment, LevelDetails, LevelLoadedData, PlaylistLoaderContext } from 'hls.js';

type Log = (event: string, fields: object) => void;

// Scope the source to the actual parsed playlist, independently of the ad toast
// and its timeout. Metadata disappears with the HLS session or level details.
export class AdSwapTimeline {
  private readonly backups = new WeakSet<PlaylistLoaderContext>();
  private readonly backupDetails = new WeakSet<LevelDetails>();
  private readonly backupFragments = new WeakSet<Fragment>();
  private readonly offsets = new WeakMap<LevelDetails, number>();
  private pending?: { at: number; level: number; sn: number };
  log?: Log;

  markBackup(context: PlaylistLoaderContext) {
    this.backups.add(context);
  }

  isBackup(frag: Fragment) {
    return this.backupFragments.has(frag);
  }

  buffered(frag: Fragment) {
    if (!this.pending || typeof frag.sn !== 'number' || this.isBackup(frag) ||
        frag.level !== this.pending.level || frag.sn < this.pending.sn) return;
    this.log?.('ad-return-buffered', { sn: frag.sn, elapsedMs: performance.now() - this.pending.at });
    this.pending = undefined;
  }

  prepare(data: LevelLoadedData, media: HTMLMediaElement | null, promoted?: Set<string>) {
    const { levelInfo, context, details, level } = data;
    if (!details.live || !details.fragments.length || !levelInfo) return;
    const previous = levelInfo.details;
    const backup = !!context && this.backups.has(context);
    if (backup) {
      this.pending = undefined;
      this.backupDetails.add(details);
      for (const frag of details.fragments) {
        if (!frag) continue;
        this.backupFragments.add(frag);
        if (frag.initSegment) this.backupFragments.add(frag.initSegment);
      }
    }
    if (!previous || previous === details) return;
    const wasBackup = this.backupDetails.has(previous);
    let ccOffset = this.offsets.get(previous);
    if (wasBackup !== backup) {
      // Start a new timestamp domain. The backup and the primary can have
      // independent media sequences (e.g. 8312 -> 0) and MPEG timestamps.
      const confirmed = details.fragments.filter(f => f?.relurl && !f.gap && !promoted?.has(f.relurl));
      const last = confirmed.at(-1);
      if (!last || details.skippedSegments || details.partList?.length) {
        this.log?.('ad-handoff-skipped', { level, backup });
        return;
      }
      let boundary = previous.fragmentEnd;
      if (media) {
        const ranges = media.buffered;
        for (let i = 0; i < ranges.length; i++) {
          if (ranges.start(i) <= media.currentTime && media.currentTime <= ranges.end(i)) {
            boundary = ranges.end(i);
            break;
          }
        }
      }
      // Prefer a matching timestamp among the clean live tail. Older entries
      // can still contain stitched ads. Never wait for a speculative prefetch.
      const previousEnd = previous.fragments.at(-1)?.endProgramDateTime;
      const oldEnd = previousEnd == null ? null : previousEnd + (boundary - previous.fragmentEnd) * 1000;
      const match = oldEnd == null ? undefined : confirmed.slice(-3).find(f =>
        f.cc === last.cc && f.programDateTime !== null &&
        Math.abs(f.programDateTime - oldEnd) < 500);
      const target = match ?? last;
      const shift = boundary - target.start;
      ccOffset = previous.endCC + 1 - details.startCC;
      for (const frag of details.fragments) {
        frag.setStart(frag.start + shift);
        frag.playlistOffset += shift;
      }
      details.alignedSliding = true;
      // Skip only the cross-source merge. Subsequent refreshes use hls.js's
      // ordinary overlap and PTS handling with the original sequence numbers.
      levelInfo.details = undefined;
      if (!backup) this.pending = { at: performance.now(), level, sn: target.sn };
      this.log?.(backup ? 'ad-backup-align' : 'ad-return-align', {
        level, previousEndSN: previous.endSN, startSN: details.startSN, endSN: details.endSN,
        targetSN: target.sn, boundary, shift, ccOffset, matchedPdt: !!match,
        pdtGapMs: oldEnd == null || target.programDateTime == null ? null : target.programDateTime - oldEnd,
      });
    }
    if (ccOffset === undefined) return;
    this.offsets.set(details, ccOffset);
    details.startCC += ccOffset;
    details.endCC += ccOffset;
    const inits = new Set<Fragment>();
    for (const frag of details.fragments) {
      if (!frag) continue;
      frag.cc += ccOffset;
      if (frag.initSegment) inits.add(frag.initSegment);
    }
    for (const init of inits) init.cc += ccOffset;
  }
}
