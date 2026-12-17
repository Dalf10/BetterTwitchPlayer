// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChatObserver,
  parseTwitchChatMessageElement,
} from '../src/content/chat-observer';
import {
  DEFAULT_SETTINGS,
  resolveTwitchUsernameColor,
  TWITCH_DEFAULT_CHAT_COLORS,
} from '../src/shared/constants';
import { sanitizeSettings } from '../src/shared/settings';
import type { ChatMessage, PlayerSettings } from '../src/shared/types';
import { ChatOverlay } from '../src/ui/chat-overlay';
import { PlayerUI, type PlayerUICallbacks } from '../src/ui/player-ui';
import { PlayerReplacer } from '../src/content/player-replacer';
import { PLAYER_STYLES } from '../src/ui/styles';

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
    expect(parsed?.authorColor).toBe(resolveTwitchUsernameColor('VodViewer'));
    expect(TWITCH_DEFAULT_CHAT_COLORS).toContain(parsed?.authorColor);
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

  it('inserts delayed badges before the author without delaying the message', async () => {
    const host = document.createElement('div');
    const overlay = new ChatOverlay(host, makeSettings({ chatOverlayStyle: 'transparent' }));
    const pendingBadges = Promise.resolve([
      { src: 'https://example.test/mod', alt: 'Mod' },
      { src: 'https://example.test/sub', alt: 'Sub' },
    ]);
    overlay.pushMessage(makeMessage('1', 'Ciao', { pendingBadges }));
    expect(host.textContent).toContain('Tester: Ciao');
    await pendingBadges;
    expect([...host.querySelectorAll('img')].map(img => img.alt)).toEqual(['Mod', 'Sub']);
    expect(host.querySelector('img + img + .btp-chat-author')).toBeTruthy();
    overlay.destroy();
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
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(1);

    overlay.updateSettings(makeSettings({ chatOverlayStyle: 'off' }));
    expect(root.classList.contains('btp-chat-style-off')).toBe(true);
    expect(root.classList.contains('btp-chat-hidden')).toBe(true);
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);

    overlay.pushMessage(makeMessage('2', 'ignored'));
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);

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
    let msgs = root.querySelectorAll('.btp-chat-msg');
    expect(msgs).toHaveLength(2);
    expect(msgs[0].textContent).toContain('two');
    expect(msgs[1].textContent).toContain('three');

    vi.advanceTimersByTime(4999);
    expect(msgs[0].classList.contains('btp-chat-msg-fading')).toBe(false);

    vi.advanceTimersByTime(1);
    expect(msgs[0].classList.contains('btp-chat-msg-fading')).toBe(true);
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(2);

    vi.advanceTimersByTime(450);
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);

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

    const msgs = root.querySelectorAll('.btp-chat-msg');
    expect(msgs).toHaveLength(3);
    expect(msgs[0].textContent).toContain('msg 2');

    overlay.updateSettings(
      makeSettings({
        chatOverlayStyle: 'transparent',
        chatOverlayPosition: 'right-column',
        chatOverlayMaxMessages: 2,
      })
    );
    expect(root.classList.contains('btp-chat-style-transparent')).toBe(true);
    expect(root.classList.contains('btp-chat-pos-right-column')).toBe(true);
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(2);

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
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);

    overlay.setFullscreen(true);
    expect(root.classList.contains('btp-chat-hidden')).toBe(false);

    overlay.pushMessage(makeMessage('2', 'fullscreen message'));
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(1);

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
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);

    overlay.updateSettings(makeSettings({ chatOverlayStyle: 'transparent' }));
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(1);
    expect(root.textContent).toContain('SevenTvUser');

    overlay.destroy();
  });

  it('supports free position dragging, corner resizing, and handle preservation across clear', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    Object.defineProperty(container, 'getBoundingClientRect', {
      value: () =>
        ({
          width: 1000,
          height: 500,
          top: 0,
          left: 0,
          right: 1000,
          bottom: 500,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    });

    const layoutUpdates: Array<Record<string, unknown>> = [];
    const overlay = new ChatOverlay(
      container,
      makeSettings({
        chatOverlayStyle: 'transparent',
        chatOverlayPosition: 'free',
        chatOverlayX: 50,
        chatOverlayY: 20,
        chatOverlayWidth: 300,
        chatOverlayHeight: 250,
        chatOverlayMaxMessages: 2,
      }),
      (partial) => layoutUpdates.push(partial)
    );

    const root = container.firstElementChild as HTMLDivElement;
    expect(root.classList.contains('btp-chat-pos-free')).toBe(true);
    const handle = root.querySelector('.btp-chat-resize-handle') as HTMLDivElement;
    expect(handle).not.toBeNull();

    // Push messages beyond maxMessages and clear: resize handle must remain
    overlay.pushMessage({
      id: 'm1',
      author: 'User1',
      authorColor: '#ff0000',
      badges: [],
      fragments: [{ type: 'text', text: 'uno' }],
      timestampMs: 1000,
    });
    overlay.pushMessage({
      id: 'm2',
      author: 'User2',
      authorColor: '#00ff00',
      badges: [],
      fragments: [{ type: 'text', text: 'due' }],
      timestampMs: 2000,
    });
    overlay.pushMessage({
      id: 'm3',
      author: 'User3',
      authorColor: '#0000ff',
      badges: [],
      fragments: [{ type: 'text', text: 'tre' }],
      timestampMs: 3000,
    });

    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(2);
    expect(root.querySelector('.btp-chat-resize-handle')).toBe(handle);

    overlay.clear();
    expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);
    expect(root.querySelector('.btp-chat-resize-handle')).toBe(handle);

    // Drag overlay box to reposition (dx = -100 on 1000px => -10%, dy = +50 on 500px => +10%)
    root.dispatchEvent(
      new MouseEvent('pointerdown', {
        clientX: 200,
        clientY: 100,
        button: 0,
        bubbles: true,
      })
    );
    window.dispatchEvent(
      new MouseEvent('pointermove', {
        clientX: 100,
        clientY: 150,
        bubbles: true,
      })
    );
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

    expect(root.style.getPropertyValue('--btp-chat-x')).toBe('40%');
    expect(root.style.getPropertyValue('--btp-chat-y')).toBe('30%');
    expect(layoutUpdates[0]).toEqual({ chatOverlayX: 40, chatOverlayY: 30 });

    // Drag resize handle (dx = +120, dy = +80 => 420x330)
    handle.dispatchEvent(
      new MouseEvent('pointerdown', {
        clientX: 400,
        clientY: 300,
        button: 0,
        bubbles: true,
      })
    );
    window.dispatchEvent(
      new MouseEvent('pointermove', {
        clientX: 520,
        clientY: 380,
        bubbles: true,
      })
    );
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));

    expect(root.style.getPropertyValue('--btp-chat-width')).toBe('420px');
    expect(root.style.getPropertyValue('--btp-chat-height')).toBe('330px');
    expect(layoutUpdates[1]).toEqual({
      chatOverlayWidth: 420,
      chatOverlayHeight: 330,
    });

    // Switching to an anchored position keeps the resize handle when style is active,
    // and removes it when chat is off or marquee
    overlay.updateSettings(
      makeSettings({ chatOverlayStyle: 'glass', chatOverlayPosition: 'bottom-right' })
    );
    expect(root.querySelector('.btp-chat-resize-handle')).toBe(handle);
    overlay.updateSettings(
      makeSettings({ chatOverlayStyle: 'marquee', chatOverlayPosition: 'bottom-right' })
    );
    expect(root.querySelector('.btp-chat-resize-handle')).toBeNull();
    overlay.updateSettings(makeSettings({ chatOverlayPosition: 'bottom-right' }));
    expect(root.querySelector('.btp-chat-resize-handle')).toBeNull();

    overlay.destroy();
    container.remove();
  });

  it('sanitizes chatOverlayHeight up to 1000px and clamps out-of-range values', () => {
    expect(sanitizeSettings({ chatOverlayHeight: 900 }).chatOverlayHeight).toBe(900);
    expect(sanitizeSettings({ chatOverlayHeight: 1500 }).chatOverlayHeight).toBe(1000);
    expect(sanitizeSettings({ chatOverlayHeight: 50 }).chatOverlayHeight).toBe(140);
  });

  it('supports left-column position and sanitizes chatOverlayMaxMessages between 3 and 60', () => {
    const valid = sanitizeSettings({
      chatOverlayPosition: 'left-column',
      chatOverlayMaxMessages: 45,
    });
    expect(valid.chatOverlayPosition).toBe('left-column');
    expect(valid.chatOverlayMaxMessages).toBe(45);

    expect(sanitizeSettings({ chatOverlayMaxMessages: 100 }).chatOverlayMaxMessages).toBe(60);
    expect(sanitizeSettings({ chatOverlayMaxMessages: 1 }).chatOverlayMaxMessages).toBe(3);
  });

  it('immediately fades out expired messages and reschedules remaining ones when fade duration is lowered', () => {
    vi.useFakeTimers();
    try {
      const container = document.createElement('div');
      const overlay = new ChatOverlay(
        container,
        makeSettings({
          chatOverlayStyle: 'fade',
          chatOverlayFadeSeconds: 20,
        })
      );
      const root = container.firstElementChild as HTMLDivElement;

      // Push m1 at t = 0s
      overlay.pushMessage(makeMessage('m1', 'First message'));
      vi.advanceTimersByTime(4000);

      // Push m2 at t = 4s
      overlay.pushMessage(makeMessage('m2', 'Second message'));
      vi.advanceTimersByTime(2000);

      // At t = 6s: m1 is 6s old, m2 is 2s old
      const initialMsgs = root.querySelectorAll('.btp-chat-msg');
      expect(initialMsgs).toHaveLength(2);
      const firstEl = initialMsgs[0] as HTMLDivElement;
      const secondEl = initialMsgs[1] as HTMLDivElement;
      expect(firstEl.classList.contains('btp-chat-msg-fading')).toBe(false);
      expect(secondEl.classList.contains('btp-chat-msg-fading')).toBe(false);

      // Lower fade duration from 20s to 4s: m1 (6s old) must start fading immediately;
      // m2 (2s old) has 2s remaining before fading
      overlay.updateSettings(
        makeSettings({
          chatOverlayStyle: 'fade',
          chatOverlayFadeSeconds: 4,
        })
      );

      expect(firstEl.classList.contains('btp-chat-msg-fading')).toBe(true);
      expect(secondEl.classList.contains('btp-chat-msg-fading')).toBe(false);

      // After 450ms fade-out transition, m1 is removed while m2 remains visible
      vi.advanceTimersByTime(450);
      const remainingMsgs = root.querySelectorAll('.btp-chat-msg');
      expect(remainingMsgs).toHaveLength(1);
      expect(remainingMsgs[0]).toBe(secondEl);
      expect(secondEl.classList.contains('btp-chat-msg-fading')).toBe(false);

      // After remaining 1550ms (2000ms total since update), m2 reaches 4s and starts fading
      vi.advanceTimersByTime(1550);
      expect(secondEl.classList.contains('btp-chat-msg-fading')).toBe(true);

      vi.advanceTimersByTime(450);
      expect(root.querySelectorAll('.btp-chat-msg')).toHaveLength(0);

      overlay.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps #btp-player-host full viewport in fullscreen and native theater mode, and resets relative chat edges in CSS', async () => {
    const channelRoot = document.createElement('div');
    channelRoot.className = 'channel-root__player';
    Object.defineProperty(channelRoot, 'clientHeight', {
      value: 540,
      configurable: true,
    });

    const container = document.createElement('div');
    container.className = 'persistent-player';
    Object.defineProperty(container, 'clientHeight', {
      value: 540,
      configurable: true,
    });

    channelRoot.appendChild(container);
    document.body.appendChild(channelRoot);

    let hostEl: HTMLElement | null = null;
    const replacer = new PlayerReplacer({
      onContainerReady: (el) => {
        hostEl = el;
      },
    });
    await Promise.resolve();

    expect(hostEl).not.toBeNull();
    // Normal mode clamps height to container/channel-root (~540px)
    expect(hostEl!.style.height).toBe('540px');

    // Fullscreen mode must expand hostEl to 100vw x 100vh regardless of container height
    Object.defineProperty(document, 'fullscreenElement', {
      value: hostEl,
      configurable: true,
    });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(hostEl!.style.width).toBe('100vw');
    expect(hostEl!.style.height).toBe('100vh');
    expect(hostEl!.style.maxHeight).toBe('none');

    // Exit fullscreen -> returns to clamped height
    Object.defineProperty(document, 'fullscreenElement', {
      value: null,
      configurable: true,
    });
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(hostEl!.style.height).toBe('540px');

    // Native Twitch theater mode (.persistent-player--theatre) must use 100% x 100%
    container.classList.add('persistent-player--theatre');
    window.dispatchEvent(new Event('resize'));
    expect(hostEl!.style.width).toBe('100%');
    expect(hostEl!.style.height).toBe('100%');

    // Relative chat position CSS rules must reset opposite edges and support fullscreen root
    expect(PLAYER_STYLES).toContain('.btp-root.btp-fullscreen');
    expect(PLAYER_STYLES).toMatch(/\.btp-chat-pos-bottom-left\s*\{[^}]*top:\s*auto;/);
    expect(PLAYER_STYLES).toContain('--btp-chat-bottom: 0px;');
    expect(PLAYER_STYLES).toContain('bottom: var(--btp-chat-bottom, 72px);');
    expect(PLAYER_STYLES).toContain('max-height: calc(100% - 16px - var(--btp-chat-bottom, 72px));');
    expect(PLAYER_STYLES).toMatch(/\.btp-chat-pos-bottom-right\s*\{[^}]*top:\s*auto;/);
    expect(PLAYER_STYLES).toMatch(/\.btp-chat-pos-top-left\s*\{[^}]*bottom:\s*auto;/);
    expect(PLAYER_STYLES).toMatch(/\.btp-chat-pos-top-right\s*\{[^}]*bottom:\s*auto;/);

    replacer.destroy();
    channelRoot.remove();
  });

  it('injects #btp-pbp-suppress-style, mutes PbP ad videos in chat column, and cleans up on restore', async () => {
    const container = document.createElement('div');
    container.className = 'persistent-player';
    document.body.appendChild(container);

    const rightCol = document.createElement('div');
    rightCol.className = 'channel-root__right-column';
    const pbpBox = document.createElement('div');
    pbpBox.className = 'picture-by-picture-player';
    const pbpVideo = document.createElement('video');
    Object.defineProperty(pbpVideo, 'pause', { value: vi.fn(), configurable: true });
    Object.defineProperty(pbpVideo, 'play', { value: vi.fn().mockResolvedValue(undefined), configurable: true });
    pbpBox.appendChild(pbpVideo);
    rightCol.appendChild(pbpBox);
    document.body.appendChild(rightCol);

    const replacer = new PlayerReplacer({
      onContainerReady: () => {},
    });
    await Promise.resolve();

    expect(document.getElementById('btp-pbp-suppress-style')).not.toBeNull();
    expect(pbpVideo.muted).toBe(true);
    expect(pbpVideo.getAttribute('data-btp-suppressed')).toBe('true');

    replacer.destroy();
    expect(document.getElementById('btp-pbp-suppress-style')).toBeNull();
    expect(pbpVideo.getAttribute('data-btp-suppressed')).toBeNull();

    container.remove();
    rightCol.remove();
  });
});

function makePlayerCallbacks(
  overrides: Partial<PlayerUICallbacks> = {}
): PlayerUICallbacks {
  return {
    onTogglePlay: vi.fn(),
    onSeekEpoch: vi.fn(),
    onSeekRelative: vi.fn(),
    onGoLive: vi.fn(),
    onVolumeChange: vi.fn(),
    onMuteToggle: vi.fn(),
    onSpeedChange: vi.fn(),
    onQualityChange: vi.fn(),
    onBufferProfileChange: vi.fn(),
    onStatsToggle: vi.fn(),
    onSettingsPatch: vi.fn(),
    onTheaterToggle: vi.fn(),
    onRestoreNative: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

describe('PlayerUI chat overlay hotkey (C)', () => {
  it('toggles chat overlay off and restores the previous style on C', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onSettingsPatch = vi.fn();
    const ui = new PlayerUI(
      host,
      makePlayerCallbacks({ onSettingsPatch }),
      makeSettings({ chatOverlayStyle: 'fade' })
    );

    const overlayEl = host.shadowRoot?.querySelector('.btp-chat-overlay') as HTMLDivElement;
    expect(overlayEl.classList.contains('btp-chat-hidden')).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
    expect(onSettingsPatch).toHaveBeenLastCalledWith({ chatOverlayStyle: 'off' });
    expect(overlayEl.classList.contains('btp-chat-hidden')).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'C', bubbles: true, cancelable: true }));
    expect(onSettingsPatch).toHaveBeenLastCalledWith({ chatOverlayStyle: 'fade' });
    expect(overlayEl.classList.contains('btp-chat-hidden')).toBe(false);

    ui.destroy();
    host.remove();
  });

  it('enables glass style by default when starting from off and ignores editable targets or modifiers', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onSettingsPatch = vi.fn();
    const ui = new PlayerUI(
      host,
      makePlayerCallbacks({ onSettingsPatch }),
      makeSettings({ chatOverlayStyle: 'off' })
    );

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
    expect(onSettingsPatch).not.toHaveBeenCalled();
    input.blur();
    input.remove();

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(onSettingsPatch).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
    expect(onSettingsPatch).toHaveBeenLastCalledWith({ chatOverlayStyle: 'glass' });

    ui.destroy();
    host.remove();
  });

  it('steps playback speed up with . and down with , within bounds', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onSpeedChange = vi.fn();
    const ui = new PlayerUI(
      host,
      makePlayerCallbacks({ onSpeedChange }),
      makeSettings()
    );

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    expect(onSpeedChange).toHaveBeenLastCalledWith(1.25);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    expect(onSpeedChange).toHaveBeenLastCalledWith(2);
    expect(onSpeedChange).toHaveBeenCalledTimes(3);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true }));
    expect(onSpeedChange).toHaveBeenLastCalledWith(1.5);

    for (let i = 0; i < 6; i++) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true }));
    }
    expect(onSpeedChange).toHaveBeenLastCalledWith(0.5);

    // Ignored inside inputs
    const callsBeforeInput = onSpeedChange.mock.calls.length;
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }));
    expect(onSpeedChange).toHaveBeenCalledTimes(callsBeforeInput);
    input.remove();

    ui.destroy();
    host.remove();
  });
});

describe('ChatOverlay mouse resize in all positions and viewport bounds', () => {
  function mockContainerRect(container: HTMLElement, width: number, height: number): void {
    Object.defineProperty(container, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        ({
          width,
          height,
          top: 0,
          left: 0,
          right: width,
          bottom: height,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    });
  }

  function dragHandle(handle: Element, dx: number, dy: number): void {
    handle.dispatchEvent(
      new MouseEvent('pointerdown', {
        clientX: 300,
        clientY: 300,
        button: 0,
        bubbles: true,
      })
    );
    window.dispatchEvent(
      new MouseEvent('pointermove', {
        clientX: 300 + dx,
        clientY: 300 + dy,
        bubbles: true,
      })
    );
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
  }

  it('drags from the lifted row and restores the controls inset without overwriting the drop', () => {
    const container = document.createElement('div');
    container.className = 'btp-root';
    mockContainerRect(container, 900, 500);
    const updates: Array<Partial<PlayerSettings>> = [];
    const overlay = new ChatOverlay(container, makeSettings({
      chatOverlayStyle: 'glass', chatOverlayPosition: 'free',
      chatOverlayHeight: 200, chatOverlayY: 60,
    }), patch => updates.push(patch));
    const row = container.firstElementChild as HTMLElement;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 228, 300, 200));
    row.dispatchEvent(new MouseEvent('pointerdown', { clientY: 240, button: 0 }));
    expect(row.classList.contains('btp-chat-moving')).toBe(false);
    window.dispatchEvent(new MouseEvent('pointermove', { clientY: 262 }));
    expect(row.classList.contains('btp-chat-moving')).toBe(true);
    expect(row.style.getPropertyValue('--btp-chat-y')).toBe('50%');
    window.dispatchEvent(new MouseEvent('pointerup'));
    expect(row.classList.contains('btp-chat-moving')).toBe(false);
    expect(updates.at(-1)?.chatOverlayY).toBe(50);
    expect(PLAYER_STYLES).toContain('100% - var(--btp-chat-height, 320px) - var(--btp-chat-bottom, 72px)');
    overlay.destroy();
  });

  it('lets free chat reach the bottom behind visible controls on tall screens', () => {
    const container = document.createElement('div');
    container.className = 'btp-root';
    mockContainerRect(container, 1200, 2000);
    const updates: Array<Partial<PlayerSettings>> = [];
    const overlay = new ChatOverlay(container, makeSettings({
      chatOverlayStyle: 'glass',
      chatOverlayPosition: 'free',
      chatOverlayHeight: 140,
    }), patch => updates.push(patch));
    const row = container.firstElementChild as HTMLElement;
    dragHandle(row, 0, 2100);
    expect(sanitizeSettings(updates.at(-1)!).chatOverlayY).toBe(93);
    container.classList.add('btp-idle');
    expect(row.style.getPropertyValue('--btp-chat-y')).toBe('93%');
    overlay.destroy();
  });

  it('resizes anchored corner positions with correct directional signs and clamps to current view bounds', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    // Simulate a compact normal-mode player viewport (520x360)
    mockContainerRect(container, 520, 360);

    const layoutUpdates: Array<Partial<PlayerSettings>> = [];
    const overlay = new ChatOverlay(
      container,
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'bottom-right',
        chatOverlayWidth: 300,
        chatOverlayHeight: 200,
      }),
      (partial) => layoutUpdates.push(partial)
    );

    const root = container.firstElementChild as HTMLDivElement;
    const handle = root.querySelector('.btp-chat-resize-handle') as HTMLDivElement;
    expect(handle).not.toBeNull();

    // bottom-right: dragging top-left handle left (-60) and up (-50) grows to 360x250
    dragHandle(handle, -60, -50);
    expect(layoutUpdates.at(-1)).toEqual({
      chatOverlayWidth: 360,
      chatOverlayHeight: 250,
    });

    // Attempting to resize way beyond normal viewport (520x360) clamps to (520-32=488, 360-88=272)
    dragHandle(handle, -400, -400);
    expect(layoutUpdates.at(-1)).toEqual({
      chatOverlayWidth: 488,
      chatOverlayHeight: 272,
    });

    container.className = 'btp-root btp-idle';
    dragHandle(handle, 0, -400);
    expect(layoutUpdates.at(-1)?.chatOverlayHeight).toBe(344);
    container.classList.remove('btp-idle');

    // Expanding to fullscreen (1920x1080) allows resizing up to settings max (640x1000, height clamped to 1080-88=992)
    mockContainerRect(container, 1920, 1080);
    overlay.updateSettings(
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'bottom-left',
        chatOverlayWidth: 340,
        chatOverlayHeight: 320,
      })
    );
    // bottom-left: dragging top-right handle right (+500) and up (-800) clamps to 640x992
    dragHandle(handle, 500, -800);
    expect(layoutUpdates.at(-1)).toEqual({
      chatOverlayWidth: 640,
      chatOverlayHeight: 992,
    });

    // top-right: dragging bottom-left handle left (-40) and down (+50) grows width and height
    overlay.updateSettings(
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'top-right',
        chatOverlayWidth: 300,
        chatOverlayHeight: 250,
      })
    );
    dragHandle(handle, -40, 50);
    expect(layoutUpdates.at(-1)).toEqual({
      chatOverlayWidth: 340,
      chatOverlayHeight: 300,
    });

    overlay.destroy();
    container.remove();
  });

  it('resizes only width in column positions and clamps free position resize to remaining viewport bounds', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    mockContainerRect(container, 600, 400);

    const layoutUpdates: Array<Partial<PlayerSettings>> = [];
    const overlay = new ChatOverlay(
      container,
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'right-column',
        chatOverlayWidth: 300,
        chatOverlayHeight: 250,
      }),
      (partial) => layoutUpdates.push(partial)
    );

    const root = container.firstElementChild as HTMLDivElement;
    const handle = root.querySelector('.btp-chat-resize-handle') as HTMLDivElement;
    expect(handle).not.toBeNull();

    // right-column: drag left (-500) clamps to bounds.width - 24 = 576 and only emits chatOverlayWidth
    dragHandle(handle, -500, 100);
    expect(layoutUpdates.at(-1)).toEqual({ chatOverlayWidth: 576 });

    // left-column: drag right (+50) grows from 300 to 350 and only emits chatOverlayWidth
    overlay.updateSettings(
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'left-column',
        chatOverlayWidth: 300,
        chatOverlayHeight: 250,
      })
    );
    dragHandle(handle, 50, -80);
    expect(layoutUpdates.at(-1)).toEqual({ chatOverlayWidth: 350 });

    // free position at (50%, 50%) on 600x400 -> leftPx=300, topPx=200 => max 288x200
    overlay.updateSettings(
      makeSettings({
        chatOverlayStyle: 'glass',
        chatOverlayPosition: 'free',
        chatOverlayX: 50,
        chatOverlayY: 50,
        chatOverlayWidth: 240,
        chatOverlayHeight: 160,
      })
    );
    dragHandle(handle, 500, 500);
    expect(layoutUpdates.at(-1)).toEqual({
      chatOverlayWidth: 288,
      chatOverlayHeight: 200,
    });

    overlay.destroy();
    container.remove();
  });
});
