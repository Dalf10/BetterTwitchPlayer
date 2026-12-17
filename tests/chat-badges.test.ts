import { expect, it } from 'vitest';
import { parseIrcPrivmsg } from '../src/content/twitch-irc-chat';
import { ChatBadgeFallback } from '../src/content/chat-badge-fallback';
import { withChatBadges } from '../src/shared/chat-badges';

it('keeps IRC badges across successive messages even when the Twitch DOM arrives later', async () => {
  const fallback = new ChatBadgeFallback();
  const badge = { src: 'https://example.test/mod', alt: 'Mod' };
  for (let i = 0; i < 20; i++) {
    const msg = parseIrcPrivmsg(`@id=${i};badges=moderator/1 :ada!ada@host PRIVMSG #demo :Ciao`)!;
    fallback.track(msg, 'ada:Ciao');
    const overlay = withChatBadges(msg, Promise.resolve({}));
    fallback.observe({ ...msg, id: 'dom-' + i, badges: [badge] }, 'ada:Ciao');
    expect(await overlay.pendingBadges).toEqual([badge]);
    expect(await withChatBadges(msg, Promise.resolve({ 'moderator/1': badge })).pendingBadges).toEqual([badge]);
  }
});
