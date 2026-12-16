import type { HelixSearchChannelItem, HelixStreamItem } from './twitch-client';

type Result = HelixSearchChannelItem | HelixStreamItem;
export function ordered<T extends Result>(rows: T[], order: string): T[] {
  const name = (row:Result) => 'displayName' in row ? row.displayName : row.userName;
  const live = (row:Result) => !('isLive' in row) || row.isLive;
  if (order === 'default') return rows;
  return [...rows].sort((a,b) => {
    if (order === 'name') return name(a).localeCompare(name(b),'it',{sensitivity:'base'});
    if (live(a) !== live(b)) return live(a) ? -1 : 1;
    const time = order === 'new' || order === 'old';
    const x = time ? Date.parse(a.startedAt) : a.viewerCount;
    const y = time ? Date.parse(b.startedAt) : b.viewerCount;
    if (x == null || !Number.isFinite(x)) return Number(y != null && Number.isFinite(y));
    if (y == null || !Number.isFinite(y)) return -1;
    return order === 'low' || order === 'old' ? x - y : y - x;
  });
}
