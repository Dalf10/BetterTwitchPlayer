import { resolveTwitchUsernameColor } from '../shared/constants';
import type { ChatFragment, ChatMessage } from '../shared/types';

const TWITCH_IRC_WS_URL = 'wss://irc-ws.chat.twitch.tv:443';

function unescapeTagValue(raw: string): string {
  return raw
    .replace(/\\s/g, ' ')
    .replace(/\\:/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\\r/g, '\r')
    .replace(/\\n/g, '\n');
}

function parseIrcTags(tagSection: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const pair of tagSection.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1) {
      tags[pair] = '';
    } else {
      tags[pair.slice(0, eq)] = unescapeTagValue(pair.slice(eq + 1));
    }
  }
  return tags;
}

function parseTwitchEmotesFragments(
  text: string,
  emotesTag: string | undefined
): ChatFragment[] {
  if (!emotesTag || !text) {
    return text ? [{ type: 'text', text }] : [];
  }

  interface EmoteOccurrence {
    start: number;
    end: number;
    id: string;
  }

  const occurrences: EmoteOccurrence[] = [];
  for (const group of emotesTag.split('/')) {
    const colon = group.indexOf(':');
    if (colon <= 0) {
      continue;
    }
    const emoteId = group.slice(0, colon);
    const ranges = group.slice(colon + 1).split(',');
    for (const range of ranges) {
      const dash = range.indexOf('-');
      if (dash <= 0) {
        continue;
      }
      const start = Number.parseInt(range.slice(0, dash), 10);
      const end = Number.parseInt(range.slice(dash + 1), 10);
      if (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        start >= 0 &&
        end >= start
      ) {
        occurrences.push({ start, end, id: emoteId });
      }
    }
  }

  if (occurrences.length === 0) {
    return [{ type: 'text', text }];
  }

  occurrences.sort((a, b) => a.start - b.start);

  // Twitch emote indices count Unicode code points, not UTF-16 code units.
  const chars = Array.from(text);
  const fragments: ChatFragment[] = [];
  let cursor = 0;

  for (const occ of occurrences) {
    if (occ.start < cursor || occ.end >= chars.length) {
      continue;
    }
    if (occ.start > cursor) {
      fragments.push({
        type: 'text',
        text: chars.slice(cursor, occ.start).join(''),
      });
    }
    const alt = chars.slice(occ.start, occ.end + 1).join('');
    fragments.push({
      type: 'emote',
      src: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(occ.id)}/default/dark/1.0`,
      alt: alt || 'emote',
    });
    cursor = occ.end + 1;
  }

  if (cursor < chars.length) {
    fragments.push({
      type: 'text',
      text: chars.slice(cursor).join(''),
    });
  }

  return fragments.length > 0 ? fragments : [{ type: 'text', text }];
}

/**
 * Parses a raw Twitch IRCv3 `PRIVMSG` line into a `ChatMessage`.
 */
export function parseIrcPrivmsg(rawLine: string): ChatMessage | null {
  let line = rawLine.trim();
  if (!line) {
    return null;
  }

  let tags: Record<string, string> = {};
  if (line.startsWith('@')) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) {
      return null;
    }
    tags = parseIrcTags(line.slice(1, spaceIdx));
    line = line.slice(spaceIdx + 1).trimStart();
  }

  let prefixLogin = '';
  if (line.startsWith(':')) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) {
      return null;
    }
    const prefix = line.slice(1, spaceIdx);
    const bangIdx = prefix.indexOf('!');
    prefixLogin = bangIdx !== -1 ? prefix.slice(0, bangIdx) : prefix;
    line = line.slice(spaceIdx + 1).trimStart();
  }

  const privmsgMatch = /^PRIVMSG\s+#\S+\s+:(.*)$/.exec(line);
  if (!privmsgMatch) {
    return null;
  }

  let messageText = privmsgMatch[1];
  let isAction = false;
  if (messageText.startsWith('\u0001ACTION ') && messageText.endsWith('\u0001')) {
    isAction = true;
    messageText = messageText.slice(8, -1);
  }

  if (!messageText.trim()) {
    return null;
  }

  const author = tags['display-name']?.trim() || prefixLogin || 'Viewer';
  const authorColor = resolveTwitchUsernameColor(author, tags.color);
  const id =
    tags.id?.trim() || `irc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const parsedTs = tags['tmi-sent-ts'] ? Number.parseInt(tags['tmi-sent-ts'], 10) : NaN;
  const timestampMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();

  const fragments = parseTwitchEmotesFragments(messageText, tags.emotes);
  if (fragments.length === 0) {
    return null;
  }

  return {
    id,
    timestampMs,
    author,
    authorColor,
    badges: [],
    badgeKeys: tags.badges?.split(',').filter(Boolean) ?? [],
    fragments,
    isAction,
  };
}

/**
 * Anonymous read-only Twitch IRC WebSocket client for live channels.
 * Works even when the Twitch chat sidebar is collapsed or hidden in fullscreen.
 */
export class TwitchIrcChat {
  private readonly channel: string;
  private readonly onMessage: (msg: ChatMessage) => void;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private destroyed = false;

  constructor(
    channel: string,
    onMessage: (msg: ChatMessage) => void,
    private readonly onDisconnect?: () => void
  ) {
    this.channel = channel.trim().toLowerCase();
    this.onMessage = onMessage;
    this.connect();
  }

  private connect(): void {
    if (this.destroyed || typeof WebSocket === 'undefined' || !this.channel) {
      return;
    }

    try {
      const ws = new WebSocket(TWITCH_IRC_WS_URL);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.destroyed || this.ws !== ws) {
          return;
        }
        this.reconnectAttempt = 0;
        const anonId = Math.floor(10000 + Math.random() * 89999);
        ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
        ws.send('PASS SCHMOOPIIE');
        ws.send(`NICK justinfan${anonId}`);
        ws.send(`JOIN #${this.channel}`);
      });

      ws.addEventListener('message', (event) => {
        if (this.destroyed || this.ws !== ws || typeof event.data !== 'string') {
          return;
        }
        const lines = event.data.split(/\r?\n/);
        for (const rawLine of lines) {
          if (!rawLine) {
            continue;
          }
          if (rawLine.startsWith('PING')) {
            const payload = rawLine.slice(4).trim();
            ws.send(`PONG ${payload || ':tmi.twitch.tv'}`);
            continue;
          }
          const parsed = parseIrcPrivmsg(rawLine);
          if (parsed) {
            this.onMessage(parsed);
          }
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
          this.onDisconnect?.();
        }
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        // Close event will handle reconnection.
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) {
      return;
    }
    const delayMs = Math.min(15_000, 1000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
  }
}
