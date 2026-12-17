import type { ChatBadge, ChatMessage } from './types';

export type BadgeCatalog = Record<string, ChatBadge>;

export function withChatBadges(msg: ChatMessage, catalog?: Promise<BadgeCatalog>): ChatMessage {
  const keys = msg.badgeKeys;
  if (!keys?.length || !catalog || msg.badges.length) return msg;
  const pendingBadges = catalog.then(map => {
    const badges = keys.map(key => map[key]).filter(b => b?.src.startsWith('https://'));
    return badges.length === keys.length ? badges : msg.pendingBadges?.then(dom => dom.length ? dom : badges) ?? badges;
  });
  return { ...msg, pendingBadges };
}
