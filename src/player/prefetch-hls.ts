import Hls, { type HlsListeners, type LevelLoadedData, type MediaFragment,
  type PlaylistLoaderContext } from 'hls.js';
import { AdSwapTimeline } from './ad-swap-timeline';

type Transition = { level: number; sn: number; to: 'prefetch' | 'final'; changed: boolean; reconciled: boolean };
const path = (uri?: string) => uri?.split('?')[0];

// hls.js merges LEVEL_LOADED synchronously, before ordinary application listeners.
// Compare the parsed fragments so we use its sequence numbers and discontinuities.
export class PrefetchHls extends Hls {
  readonly adTimeline = new AdSwapTimeline();
  private readonly promotions = new WeakMap<PlaylistLoaderContext, Set<string>>();
  private readonly provisional = new WeakSet<MediaFragment>();
  onTransition?: (event: Transition) => void;

  markPromoted(context: PlaylistLoaderContext, urls: string[]) {
    this.promotions.set(context, new Set(urls));
  }

  override trigger<E extends keyof HlsListeners>(event: E, data: Parameters<HlsListeners[E]>[1]): boolean {
    if (event !== Hls.Events.LEVEL_LOADED) return super.trigger(event, data);
    const loaded = data as LevelLoadedData;
    const urls = loaded.context && this.promotions.get(loaded.context);
    this.adTimeline.prepare(loaded, this.media, urls);
    if (!urls) return super.trigger(event, data);
    return this.mergePrefetch(loaded, urls, () => super.trigger(event, data));
  }

  private mergePrefetch({ details, levelInfo, level }: LevelLoadedData, urls: Set<string>, merge: () => boolean) {
    const previous = levelInfo?.details;
    const current = details.fragments;
    for (const frag of current) {
      if (frag?.relurl && urls.has(frag.relurl)) this.provisional.add(frag);
    }
    if (!previous || previous === details || previous.playlistParsingError ||
        details.startSN < previous.startSN || details.skippedSegments) return merge();

    const restore: Array<[MediaFragment, string]> = [];
    let anchor = false;
    try {
      for (const frag of current) {
        if (!frag?.relurl) continue;
        const old = previous.fragments[frag.sn - previous.startSN];
        if (!old?.relurl || old.sn !== frag.sn) continue;
        const changed = path(old.relurl) !== path(frag.relurl);
        const sameTimeline = old.cc === frag.cc &&
          path(old.initSegment?.relurl) === path(frag.initSegment?.relurl);
        if (!this.provisional.has(old)) {
          // Require a shared, confirmed segment immediately before the provisional tail.
          anchor = sameTimeline && !changed && !this.provisional.has(frag);
          continue;
        }
        anchor = anchor && sameTimeline;
        const reconciled = anchor && changed;
        this.onTransition?.({ level, sn: frag.sn, changed, reconciled,
          to: this.provisional.has(frag) ? 'prefetch' : 'final' });
        if (reconciled) {
          // Cache the old absolute URL before temporarily changing only the comparison
          // key. In-flight requests keep their URL. New loads use the fresh playlist.
          void old.url;
          restore.push([old, old.relurl]);
          old.relurl = frag.relurl;
        }
      }
      return merge();
    } finally {
      for (const [frag, uri] of restore) frag.relurl = uri;
    }
  }
}
