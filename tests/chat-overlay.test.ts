// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChatObserver,
  parseTwitchChatMessageElement,
} from '../src/content/chat-observer';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { ChatMessage, PlayerSettings } from '../src/shared/types';
import { ChatOverlay } from '../src/ui/chat-overlay';

function makeSettings(overrides: Partial<PlayerSettings> = {}): PlayerSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
  };
}

function makeMessage(
  id: string,
  text = `Message ${id}`,
  overrides: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    id,
    timestampMs: 1_700_000_000_000,
    author: 'Tester',
    authorColor: '#1e90ff',
    badges: [],
    fragments: [{ type: 'text', text }],
    ...overrides,
  };
}

function buildLiveChatMessageNode(options: {
  id?: string;
  author?: string;
  color?: string;
  badges?: Array<{ src: string; alt: string }>;
  parts?: Array<{ kind: 'text'; text: string } | { kind: 'emote'; src: string; alt: string }>;
  isAction?: boolean;
}): HTMLDivElement {
  const root = document.createElement('div');
  root.className = options.isAction
    ? 'chat-line__message chat-line__message--action'
    : 'chat-line__message';
  root.setAttribute('data-a-target', 'chat-line-message');
  if (options.id) {
    root.setAttribute('data-id', options.id);
  }

  const header = document.createElement('span');
  for (const badge of options.badges ?? []) {
    const badgeWrap = document.createElement('span');
    badgeWrap.setAttribute('data-a-target', 'chat-badge');
    const img = document.createElement('img');
    img.className = 'chat-badge';
    img.src = badge.src;
    img.alt = badge.alt;
    badgeWrap.appendChild(img);
    header.appendChild(badgeWrap);
  }

  if (options.author !== undefined) {
    const userSpan = document.createElement('span');
    userSpan.className = 'chat-author__display-name';
    userSpan.setAttribute('data-a-target', 'chat-message-username');
    if (options.color) {
      userSpan.style.color = options.color;
    }
    userSpan.textContent = options.author;
    header.appendChild(userSpan);
  }

  root.appendChild(header);

  const colon = document.createElement('span');
  colon.setAttribute('aria-hidden', 'true');
  colon.textContent = ': ';
  root.appendChild(colon);

  if (options.parts) {
    const body = document.createElement('span');
    body.className = 'message';
    body.setAttribute('data-a-target', 'chat-line-message-body');

    for (const part of options.parts) {
      if (part.kind === 'text') {
        const span = document.createElement('span');
        span.textContent = part.text;
        body.appendChild(span);
      } else {
        const emoteWrap = document.createElement('span');
        const img = document.createElement('img');
        img.src = part.src;
        img.alt = part.alt;
        emoteWrap.appendChild(img);
        body.appendChild(emoteWrap);
      }
    }

    root.appendChild(body);
  }

  return root;
}

describe('parseTwitchChatMessageElement', () => {
  it('parses author, color, badges, text, and emote fragments from a live chat element', () => {
    const el = buildLiveChatMessageNode({
      id: 'msg-42',
      author: 'ShroudFan',
      color: '#ff4500',
      badges: [
        { src: 'https://static-cdn.jtvnw.net/badges/v1/mod.png', alt: 'Moderator' },
        { src: 'javascript:alert(1)', alt: 'BadBadge' },
      ],
      parts: [
        { kind: 'text', text: 'insane shot ' },
        { src: 'https://cdn.7tv.app/emote/abc/1x.webp', alt: 'KEKW', kind: 'emote' },
        { kind: 'text', text: ' gg' },
      ],
    });

    const parsed = parseTwitchChatMessageElement(el);
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe('msg-42');
    expect(parsed?.author).toBe('ShroudFan');
    expect(parsed?.authorColor).toBe('rgb(255, 69, 0)');
    expect(parsed?.isAction).toBe(false);
    expect(parsed?.badges).toEqual([
      { src: 'https://static-cdn.jtvnw.net/badges/v1/mod.png', alt: 'Moderator' },
    ]);
    expect(parsed?.fragments).toEqual([
      { type: 'text', text: 'insane shot ' },
      { type: 'emote', src: 'https://cdn.7tv.app/emote/abc/1x.webp', alt: 'KEKW' },
      { type: 'text', text: ' gg' },
    ]);
  });

  it('uses fallback author color and parses VOD replay elements without a .message wrapper', () => {
    const li = document.createElement('li');
    li.className = 'vod-message';

    const user = document.createElement('span');
    user.setAttribute('data-a-target', 'chat-message-username');
    user.textContent = 'VodViewer';
    li.appendChild(user);

    const sep = document.createElement('span');
    sep.textContent = ': ';
    li.appendChild(sep);

    const msgText = document.createElement('span');
    msgText.textContent = 'hello vod ';
    li.appendChild(msgText);

    const emote = document.createElement('img');
    emote.src = 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0';
    emote.alt = 'Kappa';
    li.appendChild(emote);

    const parsed = parseTwitchChatMessageElement(li);
    expect(parsed).not.toBeNull();
    expect(parsed?.author).toBe('VodViewer');
    expect(parsed?.authorColor).toBe('#bf94ff');
    expect(parsed?.fragments).toEqual([
      { type: 'text', text: 'hello vod ' },
      {
        type: 'emote',
        src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
        alt: 'Kappa',
      },
    ]);
  });

  it('detects action messages and returns null for malformed nodes', () => {
    const actionEl = buildLiveChatMessageNode({
      author: 'ActionUser',
      isAction: true,
      parts: [{ kind: 'text', text: 'waves' }],
    });
    const actionParsed = parseTwitchChatMessageElement(actionEl);
    expect(actionParsed?.isAction).toBe(true);

    const noAuthor = buildLiveChatMessageNode({
      parts: [{ kind: 'text', text: 'orphan text' }],
    });
    expect(parseTwitchChatMessageElement(noAuthor)).toBeNull();

    const noBody = buildLiveChatMessageNode({
      author: 'Ghost',
    });
    expect(parseTwitchChatMessageElement(noBody)).toBeNull();

    const whitespaceOnly = buildLiveChatMessageNode({
      author: 'Blank',
      parts: [{ kind: 'text', text: '   \n  ' }],
    });
    expect(parseTwitchChatMessageElement(whitespaceOnly)).toBeNull();
  });
});

describe('ChatObserver', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('observes newly added chat elements once and disconnects on destroy', async () => {
    const container = document.createElement('div');
    container.className = 'chat-scrollable-area__message-container';
    document.body.appendChild(container);

    const received: ChatMessage[] = [];
    const observer = new ChatObserver((msg) => {
      received.push(msg);
    });

    const msgEl = buildLiveChatMessageNode({
      id: 'obs-1',
      author: 'Watcher',
      parts: [{ kind: 'text', text: 'first message' }],
    });
    container.appendChild(msgEl);

    await Promise.resolve();
    expect(received).toHaveLength(1);
    expect(received[0].id).toBe('obs-1');

    // Re-appending the exact same DOM node should not emit twice
    container.appendChild(msgEl);
    await Promise.resolve();
    expect(received).toHaveLength(1);

    observer.destroy();

    container.appendChild(
      buildLiveChatMessageNode({
        id: 'obs-2',
        author: 'Watcher',
        parts: [{ kind: 'text', text: 'after destroy' }],
      })
    );
    await Promise.resolve();
    expect(received).toHaveLength(1);
  });
});

describe('ChatOverlay', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('handles off mode by hiding, ignoring messages, and clearing when switched to off', () => {
    const host = document.createElement('div');
    const overlay = new ChatOverlay(
      host,
      makeSettings({ chatOverlayStyle: 'transparent' })
    );

    const root = host.querySelector('.btp-chat-overlay') as HTMLDivElement;
    expect(root).not.toBeNull();
    expect(root.classList.contains('btp-chat-style-transparent')).toBe(true);
    expect(root.classList.contains('btp-chat-hidden')).toBe(false);

    overlay.pushMessage(makeMessage('1', 'visible'));
    expect(root.children).toHaveLength(1);

    overlay.updateSettings(makeSettings({ chatOverlayStyle: 'off' }));
    expect(root.classList.contains('btp-chat-style-off')).toBe(true);
    expect(root.classList.contains('btp-chat-hidden')).toBe(true);
    expect(root.children).toHaveLength(0);

    overlay.pushMessage(makeMessage('2', 'ignored'));
    expect(root.children).toHaveLength(0);

    overlay.destroy();
  });

  it('fades and removes messages using timers in fade style and enforces max messages', () => {
    vi.useFakeTimers();

    const host = document.createElement('div');
    const overlay = new ChatOverlay(
      host,
      makeSettings({
        chatOverlayStyle: 'fade',
        chatOverlayFadeSeconds: 5,
        chatOverlayMaxMessages: 2,
      })
    );

    const root = host.querySelector('.btp-chat-overlay') as HTMLDivElement;

    overlay.pushMessage(makeMessage('1', 'one'));
    overlay.pushMessage(makeMessage('2', 'two'));
    overlay.pushMessage(makeMessage('3', 'three'));

    // Capped at 2
    expect(root.children).toHaveLength(2);
    expect(root.children[0].textContent).toContain('two');
    expect(root.children[1].textContent).toContain('three');

    vi.advanceTimersByTime(4999);
    expect(root.children[0].classList.contains('btp-chat-msg-fading')).toBe(false);

    vi.advanceTimersByTime(1);
    expect(root.children[0].classList.contains('btp-chat-msg-fading')).toBe(true);
    expect(root.children).toHaveLength(2);

    vi.advanceTimersByTime(450);
    expect(root.children).toHaveLength(0);

    overlay.destroy();
  });

  it('renders transparent and glass styles with CSS custom properties and message cap', () => {
    const host = document.createElement('div');
    const overlay = new ChatOverlay(
      host,
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'top-left',
        chatOverlayOpacity: 0.6,
        chatOverlayFontSize: 16,
        chatOverlayWidth: 400,
        chatOverlayMaxMessages: 3,
      })
    );

    const root = host.querySelector('.btp-chat-overlay') as HTMLDivElement;
    expect(root.classList.contains('btp-chat-style-glass')).toBe(true);
    expect(root.classList.contains('btp-chat-pos-top-left')).toBe(true);
    expect(root.style.getPropertyValue('--btp-chat-opacity')).toBe('0.6');
    expect(root.style.getPropertyValue('--btp-chat-font-size')).toBe('16px');
    expect(root.style.getPropertyValue('--btp-chat-width')).toBe('400px');

    overlay.pushMessage(
      makeMessage('1', '<script>alert(1)</script>', {
        badges: [{ src: 'https://static-cdn.jtvnw.net/b.png', alt: 'VIP' }],
        fragments: [
          { type: 'text', text: '<script>alert(1)</script>' },
          { type: 'emote', src: 'https://cdn.7tv.app/e.webp', alt: 'Pog' },
          { type: 'emote', src: 'javascript:evil()', alt: 'Bad' },
        ],
      })
    );
    overlay.pushMessage(makeMessage('2', 'msg 2'));
    overlay.pushMessage(makeMessage('3', 'msg 3'));
    overlay.pushMessage(makeMessage('4', 'msg 4'));

    expect(root.children).toHaveLength(3);
    expect(root.children[0].textContent).toContain('msg 2');

    overlay.updateSettings(
      makeSettings({
        chatOverlayStyle: 'transparent',
        chatOverlayPosition: 'right-column',
        chatOverlayMaxMessages: 2,
      })
    );
    expect(root.classList.contains('btp-chat-style-transparent')).toBe(true);
    expect(root.classList.contains('btp-chat-pos-right-column')).toBe(true);
    expect(root.children).toHaveLength(2);

    overlay.destroy();
  });

  it('cycles marquee lanes 0..5, caps at 2x maxMessages, and removes on animationend or timeout', () => {
    vi.useFakeTimers();

    const host = document.createElement('div');
    const overlay = new ChatOverlay(
      host,
      makeSettings({
        chatOverlayStyle: 'marquee',
        chatOverlayMaxMessages: 4,
      })
    );

    const root = host.querySelector('.btp-chat-overlay') as HTMLDivElement;

    for (let i = 0; i < 7; i++) {
      overlay.pushMessage(makeMessage(String(i), `danmaku ${i}`));
    }

    expect(root.children).toHaveLength(7);
    const first = root.children[0] as HTMLElement;
    const second = root.children[1] as HTMLElement;
    const seventh = root.children[6] as HTMLElement;

    expect(first.classList.contains('btp-chat-msg-marquee')).toBe(true);
    expect(first.style.top).toBe('16px'); // lane 0
    expect(second.style.top).toBe('50px'); // lane 1 (16 + 34)
    expect(seventh.style.top).toBe('16px'); // wrapped back to lane 0

    // Trigger animationend on first node
    first.dispatchEvent(new Event('animationend'));
    expect(root.children).toHaveLength(6);

    // Push enough to verify 2x cap (maxMessages * 2 = 8)
    for (let i = 7; i < 12; i++) {
      overlay.pushMessage(makeMessage(String(i), `danmaku ${i}`));
    }
    expect(root.children).toHaveLength(8);

    // Fallback 9000ms timer cleans up remaining marquee messages
    vi.advanceTimersByTime(9000);
    expect(root.children).toHaveLength(0);

    overlay.destroy();
  });

  it('respects chatOverlayFullscreenOnly via setFullscreen', () => {
    const host = document.createElement('div');
    const overlay = new ChatOverlay(
      host,
      makeSettings({
        chatOverlayStyle: 'transparent',
        chatOverlayFullscreenOnly: true,
      })
    );

    const root = host.querySelector('.btp-chat-overlay') as HTMLDivElement;
    expect(root.classList.contains('btp-chat-hidden')).toBe(true);

    // Hidden -> ignores message
    overlay.pushMessage(makeMessage('1', 'should be ignored'));
    expect(root.children).toHaveLength(0);

    overlay.setFullscreen(true);
    expect(root.classList.contains('btp-chat-hidden')).toBe(false);

    overlay.pushMessage(makeMessage('2', 'fullscreen message'));
    expect(root.children).toHaveLength(1);

    overlay.setFullscreen(false);
    expect(root.classList.contains('btp-chat-hidden')).toBe(true);

    overlay.destroy();
  });

  it('parses 7TV message DOM elements and replays recent messages when toggled from off', () => {
    const sevenTvEl = document.createElement('div');
    sevenTvEl.className = 'seventv-message';

    const user = document.createElement('span');
    user.className = 'seventv-chat-user-username';
    user.style.color = '#00ff88';
    user.textContent = 'SevenTvUser';
    sevenTvEl.appendChild(user);

    const body = document.createElement('span');
    body.className = 'seventv-chat-message-body';
    body.appendChild(document.createTextNode('nice '));
    const emote = document.createElement('img');
    emote.src = 'https://cdn.7tv.app/emote/xyz/1x.webp';
    emote.alt = 'CatJam';
    body.appendChild(emote);
    sevenTvEl.appendChild(body);

    const parsed = parseTwitchChatMessageElement(sevenTvEl);
    expect(parsed).not.toBeNull();
    expect(parsed?.author).toBe('SevenTvUser');
    expect(parsed?.fragments).toEqual([
      { type: 'text', text: 'nice ' },
      { type: 'emote', src: 'https://cdn.7tv.app/emote/xyz/1x.webp', alt: 'CatJam' },
    ]);

    const host = document.createElement('div');
    const overlay = new ChatOverlay(host, makeSettings({ chatOverlayStyle: 'off' }));
    const root = host.querySelector('.btp-chat-overlay') as HTMLDivElement;

    overlay.pushMessage(parsed!);
    expect(root.children).toHaveLength(0);

    overlay.updateSettings(makeSettings({ chatOverlayStyle: 'transparent' }));
    expect(root.children).toHaveLength(1);
    expect(root.textContent).toContain('SevenTvUser');

    overlay.destroy();
  });
});
