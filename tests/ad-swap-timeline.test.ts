// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import Hls, { LoadStats, M3U8Parser, PlaylistLevelType, type Level, type LevelDetails,
  type PlaylistLoaderContext } from 'hls.js';
import { PrefetchHls } from '../src/player/prefetch-hls';

function session() {
  const hls = new PrefetchHls({ autoStartLoad: false });
  const levelInfo = { fragmentError: 0 } as Level;
  const controller = (hls as any).streamController;
  controller.levels = [levelInfo];
  Object.defineProperty(hls, 'levels', { get: () => controller.levels });
  const log = vi.fn();
  hls.adTimeline.log = log;
  const errors: string[] = [];
  hls.on(Hls.Events.ERROR, (_, data) => errors.push(data.error?.stack || data.details));
  const media = document.createElement('video');
  media.currentTime = 42.57;
  Object.defineProperty(media, 'buffered', { value: {
    length: 2, start: (i: number) => [16, 50][i], end: (i: number) => [44, 60][i],
  } });
  Object.defineProperty(hls, 'media', { get: () => media });

  function load(backup: boolean, start: number, count: number, prefetch = 0) {
    const raw = ['#EXTM3U', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:' + start,
      ...Array.from({ length: count }, (_, i) =>
        '#EXTINF:' + (i === 0 && !backup ? 1.22 : 2) + ',live\nseg-' + (start + i) + '.ts')].join('\n');
    const details = M3U8Parser.parseLevelPlaylist(raw, 'https://example.com/live.m3u8',
      0, PlaylistLevelType.MAIN, 0, null);
    const context = {} as PlaylistLoaderContext;
    if (backup) hls.adTimeline.markBackup(context);
    if (prefetch) hls.markPromoted(context, details.fragments.slice(-prefetch).map(f => f.relurl!));
    hls.trigger(Hls.Events.LEVEL_LOADED, { context, levelInfo, level: 0, id: 0, details,
      withoutMultiVariant: true, stats: new LoadStats(), networkDetails: null, deliveryDirectives: null });
    expect(errors).toEqual([]);
    expect(levelInfo.details).toBe(details);
    return details;
  }
  function next(details: LevelDetails, at: number) {
    return controller.getFragmentAtPosition(at, details.edge, details);
  }
  return { hls, log, media, load, next };
}

describe('ad swap timeline', () => {
  it('bridges backup 8312 to original 0–10 without waiting for segment 14', () => {
    const { hls, log, media, load, next } = session();
    try {
      const backup = load(true, 8299, 14);
      for (const frag of backup.fragments) frag.addStart(16);
      const live = load(false, 0, 11);
      expect(live.startSN).toBe(0);
      expect(live.fragmentEnd).toBeCloseTo(46);
      expect(next(live, 44)).toMatchObject({ sn: 10, start: 44, cc: 1 });
      expect(media.currentTime).toBe(42.57);
      expect(hls.adTimeline.isBackup(backup.fragments[13])).toBe(true);
      hls.adTimeline.buffered(backup.fragments[13]);
      hls.adTimeline.buffered(live.fragments[10]);
      expect(log).toHaveBeenCalledWith('ad-return-buffered', expect.objectContaining({ sn: 10 }));
      const update = load(false, 0, 12);
      expect(next(update, 46)).toMatchObject({ sn: 11, start: 46, cc: 1 });
      expect(log).toHaveBeenCalledTimes(2);
    } finally { hls.destroy(); }
  });

  it('uses the last confirmed segment ahead of two prefetch entries', () => {
    const { hls, load, next } = session();
    try {
      load(true, 8299, 14);
      const live = load(false, 0, 13, 2);
      expect(next(live, 44).sn).toBe(10);
      expect(live.fragmentEnd).toBeCloseTo(50);
    } finally { hls.destroy(); }
  });

  it('prefers the matching live timestamp and keeps the backup in its own timeline', () => {
    const { hls, load, next, log } = session();
    try {
      const backup = load(true, 8299, 14);
      for (const frag of backup.fragments) frag.addStart(16);
      backup.fragments[13].programDateTime = 100000;
      const prepare = hls.adTimeline.prepare.bind(hls.adTimeline);
      vi.spyOn(hls.adTimeline, 'prepare').mockImplementationOnce((data, media, promoted) => {
        data.details.fragments[9].programDateTime = 102000;
        prepare(data, media, promoted);
      });
      const live = load(false, 0, 11);
      expect(next(live, 44).sn).toBe(9);
      expect(log).toHaveBeenCalledWith('ad-return-align', expect.objectContaining({ matchedPdt: true, pdtGapMs: 0 }));
      expect(backup.fragments[13].cc).toBe(0);
    } finally { hls.destroy(); }
  });
});
