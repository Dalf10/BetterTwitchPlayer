import { describe, expect, it } from 'vitest';
import { parseIrcPrivmsg } from '../src/content/twitch-irc-chat';
import {
  resolveTwitchUsernameColor,
  TWITCH_DEFAULT_CHAT_COLORS,
} from '../src/shared/constants';

describe('parseIrcPrivmsg', () => {
  it('parses IRCv3 tags, author color, and Twitch emotes into ChatMessage', () => {
    const raw =
      '@badge-info=;badges=broadcaster/1;color=#FF5500;display-name=StreamerOne;emotes=25:6-10,18-22;id=abc-123;tmi-sent-ts=1700000000000 :streamerone!streamerone@streamerone.tmi.twitch.tv PRIVMSG #streamerone :hello Kappa world Kappa!';

    const msg = parseIrcPrivmsg(raw);
    expect(msg).not.toBeNull();
    expect(msg?.id).toBe('abc-123');
    expect(msg?.author).toBe('StreamerOne');
    expect(msg?.authorColor).toBe('#FF5500');
    expect(msg?.timestampMs).toBe(1700000000000);
    expect(msg?.isAction).toBe(false);
    expect(msg?.fragments).toEqual([
      { type: 'text', text: 'hello ' },
      {
        type: 'emote',
        src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
        alt: 'Kappa',
      },
      { type: 'text', text: ' world ' },
      {
        type: 'emote',
        src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
        alt: 'Kappa',
      },
      { type: 'text', text: '!' },
    ]);
  });

  it('parses /me ACTION messages and falls back to prefix login and default color', () => {
    const raw =
      '@color=;display-name=;emotes=;id=act-1 :viewer99!viewer99@viewer99.tmi.twitch.tv PRIVMSG #chan :\u0001ACTION dances in chat\u0001';

    const msg = parseIrcPrivmsg(raw);
    expect(msg).not.toBeNull();
    expect(msg?.author).toBe('viewer99');
    expect(msg?.authorColor).toBe(resolveTwitchUsernameColor('viewer99'));
    expect(TWITCH_DEFAULT_CHAT_COLORS).toContain(msg?.authorColor);
    expect(msg?.isAction).toBe(true);
    expect(msg?.fragments).toEqual([{ type: 'text', text: 'dances in chat' }]);
  });

  it('handles Unicode characters properly when slicing Twitch emote indices', () => {
    const raw =
      '@display-name=Uni;emotes=25:2-6;id=uni-1 :uni!u@u.tmi.twitch.tv PRIVMSG #chan :🔥 Kappa gg';

    const msg = parseIrcPrivmsg(raw);
    expect(msg?.fragments).toEqual([
      { type: 'text', text: '🔥 ' },
      {
        type: 'emote',
        src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
        alt: 'Kappa',
      },
      { type: 'text', text: ' gg' },
    ]);
  });

  it('returns null for non-PRIVMSG IRC commands', () => {
    expect(parseIrcPrivmsg('PING :tmi.twitch.tv')).toBeNull();
    expect(
      parseIrcPrivmsg(':tmi.twitch.tv NOTICE #chan :Welcome')
    ).toBeNull();
  });
});
