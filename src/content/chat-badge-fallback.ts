import type { ChatMessage } from '../shared/types';

function authorKey(msg: ChatMessage): string {
  return msg.author.trim().toLowerCase();
}

// Only used across a source switch. Twitch can hide the reply prefix and emotes.
function body(msg: ChatMessage): string {
  return msg.fragments.map(f => f.type === 'text' ? f.text : ' ')
    .join('').trim().replace(/^@\S+\s+/, '').replace(/\s+/g, ' ');
}

type Entry = { message: ChatMessage; time: number; source: 'irc' | 'dom' };

function sameDuringHandover(a: ChatMessage, b: ChatMessage): boolean {
  const left = body(a);
  const right = body(b);
  if (left === right) return true;
  if (!left || !right) return false;
  return left.startsWith(right + ' ') || right.startsWith(left + ' ');
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > 500) map.delete(map.keys().next().value!);
}

export class ChatBadgeFallback {
  private ircActive = false;
  private byId = new Map<string, Entry>();
  private latest = new Map<string, Entry>();
  private badges = new Map<string, ChatMessage['badges']>();

  constructor(private refresh: (msg: ChatMessage) => void) {}

  disconnect(): void {
    this.ircActive = false;
  }

  accept(msg: ChatMessage, source: Entry['source']): boolean {
    const now = Date.now();
    const author = authorKey(msg);
    const previous = this.latest.get(author);
    const exact = this.byId.get(msg.id);
    if (source === 'irc') this.ircActive = true;

    // Never use text matching to decide whether to emit a second live feed.
    // The sidebar can omit emotes, mentions or entire parts of a reply.
    if (source === 'dom' && msg.badges.length) {
      remember(this.badges, author, msg.badges.slice());
      const target = exact ?? (previous?.source === 'irc' ? previous : undefined);
      if (target && authorKey(target.message) === author) {
        target.message.badges.splice(0, target.message.badges.length, ...msg.badges);
        this.refresh(target.message);
      }
    }
    if (exact || (source === 'dom' && this.ircActive)) return false;

    if (previous && previous.source !== source && now - previous.time < 2000 &&
        sameDuringHandover(previous.message, msg)) {
      const paired = { ...previous, source };
      remember(this.byId, msg.id, paired);
      remember(this.latest, author, paired);
      return false;
    }

    if (source === 'irc') {
      const cached = this.badges.get(author);
      if (cached) msg.badges = cached.slice();
    }
    const entry = { message: msg, time: now, source };
    remember(this.byId, msg.id, entry);
    remember(this.latest, author, entry);
    return true;
  }
}
