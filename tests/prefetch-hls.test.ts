// @vitest-environment jsdom
import Hls, { LoadStats, M3U8Parser, PlaylistLevelType, type Level,
  type PlaylistLoaderContext } from 'hls.js';
import { expect, it, vi } from 'vitest';
import { PrefetchHls } from '../src/player/prefetch-hls';
import { promoteTwitchPrefetch } from '../src/player/virtual-playlist';

function session() {
  const hls = new PrefetchHls({ autoStartLoad: false });
  const transition = vi.fn();
  hls.onTransition = transition;
  const errors: string[] = [];
  hls.on(Hls.Events.ERROR, (_, data) => errors.push(data.reason || data.details));
  const levelInfo = { fragmentError: 0 } as Level;
  const base = 'https://cdn.example.com/live.m3u8';
  function load(start: number, confirmed: string[], pending: string[]) {
    const raw = ['#EXTM3U', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:' + start,
      ...confirmed.map(uri => '#EXTINF:2,\n' + uri),
      ...pending.map(uri => '#EXT-X-TWITCH-PREFETCH:' + uri)].join('\n');
    const urls: string[] = [];
    const details = M3U8Parser.parseLevelPlaylist(promoteTwitchPrefetch(raw, urls), base,
      0, PlaylistLevelType.MAIN, 0, null);
    const context = {} as PlaylistLoaderContext;
    hls.markPromoted(context, urls);
    hls.trigger(Hls.Events.LEVEL_LOADED, { context, levelInfo, level: 0, id: 0, details,
      withoutMultiVariant: true, stats: new LoadStats(), networkDetails: null, deliveryDirectives: null });
    levelInfo.details = details;
    return details;
  }
  return { hls, load, transition, errors };
}

it('merges two successive prefetch replacements with hls.js and keeps real download URLs', () => {
  const { hls, load, transition, errors } = session();
  try {
    const first = load(1835, ['a', 'b'], ['early37', 'early38']);
    const second = load(1836, ['b', 'final37'], ['new38', 'early39']);
    const third = load(1837, ['final37', 'final38'], ['early39', 'early40']);
    expect(errors).toEqual([]);
    expect(transition).toHaveBeenCalledWith(expect.objectContaining({ sn: 1837, to: 'final', reconciled: true }));
    expect(transition).toHaveBeenCalledWith(expect.objectContaining({ sn: 1838, to: 'prefetch', reconciled: true }));
    expect(transition).toHaveBeenCalledWith(expect.objectContaining({ sn: 1838, to: 'final', reconciled: true }));
    expect(first.fragments[2].relurl).toBe('early37');
    expect(first.fragments[2].url).toBe('https://cdn.example.com/early37');
    expect(second.fragments[1].url).toBe('https://cdn.example.com/final37');
    expect(third.fragments[1].url).toBe('https://cdn.example.com/final38');
  } finally { hls.destroy(); }
});

it('does not equate unrelated segments without a confirmed overlap', () => {
  const { hls, load, errors } = session();
  try {
    load(6250, ['a'], ['early51', 'early52']);
    load(6251, ['other51'], ['other52']);
    expect(errors.some(reason => reason.startsWith('media sequence mismatch 6251'))).toBe(true);
  } finally { hls.destroy(); }
});

it.each([['changed', 'final37'], ['b', 'final37']])('keeps hls.js validation for confirmed segments (%s)', (b, c) => {
  const { hls, load, errors } = session();
  try {
    load(1835, ['a', 'b', 'c'], ['early38']);
    load(1836, [b, c], ['early38']);
    expect(errors.some(reason => reason.startsWith('media sequence mismatch'))).toBe(true);
  } finally { hls.destroy(); }
});
