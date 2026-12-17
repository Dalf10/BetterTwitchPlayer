// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { parseIrcPrivmsg } from '../src/content/twitch-irc-chat';
import { ChatBadgeFallback } from '../src/content/chat-badge-fallback';
import { ChatObserver } from '../src/content/chat-observer';
import { withChatBadges } from '../src/shared/chat-badges';
import { ChatOverlay } from '../src/ui/chat-overlay';
import { DEFAULT_SETTINGS } from '../src/shared/constants';

const sub = { src: 'https://static-cdn.jtvnw.net/badges/v1/sub/1', alt: 'Subscriber' };
const irc = (text: string, tags = '') => parseIrcPrivmsg(
  `@id=irc;display-name=Dalf__;${tags} :dalf__!dalf__@host PRIVMSG #demo :${text}`
)!;

it('updates an untagged IRC row when Twitch mounts the subscriber badge after the text', async () => {
  const host = document.createElement('div');
  const overlay = new ChatOverlay(host, { ...DEFAULT_SETTINGS, chatOverlayStyle: 'transparent' });
  const merge = new ChatBadgeFallback(msg => overlay.refreshBadges(msg));
  const msg = irc('this looks so good');
  expect(merge.accept(msg, 'irc')).toBe(true);
  overlay.pushMessage({ ...msg });
  const log = document.createElement('div');
  log.setAttribute('role', 'log');
  document.body.append(log);
  const observer = new ChatObserver(dom => {
    if (merge.accept(dom, 'dom')) overlay.pushMessage(dom);
  });
  try {
    const row = document.createElement('div');
    row.className = 'chat-line__message';
    row.innerHTML = '<span class="chat-author__display-name">Dalf__</span><span class="message">this looks so good</span>';
    log.append(row);
    await Promise.resolve();
    const img = document.createElement('img');
    img.dataset.aTarget = 'chat-badge';
    img.alt = sub.alt;
    row.prepend(img);
    await Promise.resolve();
    img.src = sub.src;
    await Promise.resolve();
    expect(host.querySelectorAll('.btp-chat-msg')).toHaveLength(1);
    expect(host.querySelector('img.btp-chat-badge')?.getAttribute('src')).toBe(sub.src);
    expect(msg.badges).toEqual([sub]);
  } finally {
    observer.destroy();
    log.remove();
    overlay.destroy();
  }
});

it.each(['irc', 'dom'] as const)('matches a hidden reply mention with %s first', first => {
  const merge = new ChatBadgeFallback(() => {});
  const raw = irc('@Anna hallo today', 'badges=subscriber/1');
  const dom = { ...irc('hallo today'), id: 'dom', badges: [sub] };
  const initial = first === 'irc' ? raw : dom;
  expect(merge.accept(initial, first)).toBe(true);
  expect(first === 'irc' ? merge.accept(dom, 'dom') : merge.accept(raw, 'irc')).toBe(false);
  expect(initial.badges).toEqual([sub]);
});

it('prefers the displayed Twitch badge even if the IRC catalog resolves later', async () => {
  const host = document.createElement('div');
  const overlay = new ChatOverlay(host, { ...DEFAULT_SETTINGS, chatOverlayStyle: 'transparent' });
  const merge = new ChatBadgeFallback(msg => overlay.refreshBadges(msg));
  const raw = irc('hi', 'badges=subscriber/1');
  merge.accept(raw, 'irc');
  const msg = withChatBadges(raw, Promise.resolve({'subscriber/1': {src:'https://example.test/other', alt:'Other'}}));
  overlay.pushMessage(msg);
  merge.accept({ ...raw, badges: [sub] }, 'dom');
  await msg.pendingBadges;
  expect([...host.querySelectorAll('img')].map(img => img.alt)).toEqual([sub.alt]);
  overlay.destroy();
});

it('uses only IRC rows when Twitch drops emotes, mentions and reply text', () => {
  const merge = new ChatBadgeFallback(() => {});
  const messages = [
    ['deadmau51981', 'pastori1988 Hey GoodVibes', 'pastori1988'],
    ['pastori1988', '@annaklura Cat', '@annaklura'],
    ['Suzunahara', '@shyppo glad to help Kappa', 'glad to help'],
    ['Holyshot_Holiday', '@burr_co good morning Cat', '@burr_co good morning'],
    ['Mrshilka', '@mikeyoung61 going down.. Mr Tyler NODDERS', '@mikeyoung61 going down.. Mr Tyler'],
  ];
  const rows = messages.map(([author, text], i) => ({ ...irc(text), author, id: 'irc-' + i }));
  for (const row of rows) expect(merge.accept(row, 'irc')).toBe(true);
  messages.forEach(([author, , text], i) => {
    expect(merge.accept({ ...irc(text), author, id: 'dom-' + i, badges: [sub] }, 'dom')).toBe(false);
    expect(rows[i].badges).toEqual([sub]);
  });
});

it('preserves repeated IRC messages and switches back to Twitch during disconnection', () => {
  const merge = new ChatBadgeFallback(() => {});
  expect(merge.accept(irc('hi'), 'irc')).toBe(true);
  const dom = { ...irc('different text'), id: 'dom', badges: [sub] };
  expect(merge.accept(dom, 'dom')).toBe(false);
  const repeat = { ...irc('hi'), id: 'next' };
  expect(merge.accept(repeat, 'irc')).toBe(true);
  expect(repeat.badges).toEqual([sub]);
  expect(merge.accept(repeat, 'irc')).toBe(false);
  merge.disconnect();
  expect(merge.accept({ ...dom, id: 'offline' }, 'dom')).toBe(true);
  expect(merge.accept({ ...irc('different text'), id: 'reconnected' }, 'irc')).toBe(false);
  expect(merge.accept({ ...dom, id: 'again' }, 'dom')).toBe(false);
});

it('avoids a second row when the sidebar shows the first reply before IRC connects', () => {
  const merge = new ChatBadgeFallback(() => {});
  expect(merge.accept({ ...irc('glad to help'), id: 'seed', badges: [sub] }, 'dom')).toBe(true);
  expect(merge.accept(irc('@shyppo glad to help Kappa'), 'irc')).toBe(false);
  expect(merge.accept({ ...irc('@shyppo glad to help Kappa'), id: 'second' }, 'irc')).toBe(true);
});
