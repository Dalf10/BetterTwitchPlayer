import type { ChatMessage, PlayerSettings } from '../shared/types';

const DEFAULT_AUTHOR_COLOR = '#bf94ff';
const FADE_OUT_TRANSITION_MS = 450;
const MARQUEE_LANE_COUNT = 6;
const MARQUEE_LANE_TOP_OFFSET_PX = 16;
const MARQUEE_LANE_HEIGHT_PX = 34;
const MARQUEE_FALLBACK_TIMEOUT_MS = 9000;
const RECENT_BUFFER_LIMIT = 15;

function isAllowedImageUrl(raw: string): boolean {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Renders and manages the customizable in-player chat overlay across
 * `off`, `fade`, `transparent`, `glass`, and `marquee` display modes.
 */
export class ChatOverlay {
  private readonly root: HTMLDivElement;
  private settings: PlayerSettings;
  private isFullscreen = false;
  private destroyed = false;

  private readonly activeTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly elementCleanups = new Map<Element, () => void>();
  private readonly laneLastUsed = new Array<number>(MARQUEE_LANE_COUNT).fill(0);
  private readonly recentMessages: ChatMessage[] = [];
  private marqueeSeq = 0;

  constructor(container: HTMLElement, initialSettings: PlayerSettings) {
    this.settings = { ...initialSettings };
    this.root = document.createElement('div');
    this.applyAppearance();
    container.appendChild(this.root);
  }

  private isHidden(): boolean {
    return (
      this.settings.chatOverlayStyle === 'off' ||
      (this.settings.chatOverlayFullscreenOnly && !this.isFullscreen)
    );
  }

  private applyAppearance(): void {
    const hidden = this.isHidden();
    this.root.className = [
      'btp-chat-overlay',
      `btp-chat-style-${this.settings.chatOverlayStyle}`,
      `btp-chat-pos-${this.settings.chatOverlayPosition}`,
      hidden ? 'btp-chat-hidden' : '',
    ]
      .filter(Boolean)
      .join(' ');

    this.root.style.setProperty(
      '--btp-chat-opacity',
      String(this.settings.chatOverlayOpacity)
    );
    this.root.style.setProperty(
      '--btp-chat-font-size',
      `${this.settings.chatOverlayFontSize}px`
    );
    this.root.style.setProperty(
      '--btp-chat-width',
      `${this.settings.chatOverlayWidth}px`
    );
  }

  private buildMessageElement(msg: ChatMessage): HTMLDivElement {
    const msgEl = document.createElement('div');
    msgEl.className = msg.isAction
      ? 'btp-chat-msg btp-chat-action'
      : 'btp-chat-msg';

    for (const badge of msg.badges) {
      if (!isAllowedImageUrl(badge.src)) {
        continue;
      }
      const badgeImg = document.createElement('img');
      badgeImg.className = 'btp-chat-badge';
      badgeImg.src = badge.src;
      badgeImg.alt = badge.alt;
      msgEl.appendChild(badgeImg);
    }

    const authorEl = document.createElement('span');
    authorEl.className = 'btp-chat-author';
    authorEl.textContent = msg.author;
    authorEl.style.color = msg.authorColor || DEFAULT_AUTHOR_COLOR;
    msgEl.appendChild(authorEl);

    msgEl.appendChild(document.createTextNode(msg.isAction ? ' ' : ': '));

    for (const fragment of msg.fragments) {
      if (fragment.type === 'text') {
        const textSpan = document.createElement('span');
        textSpan.className = 'btp-chat-text';
        textSpan.textContent = fragment.text;
        msgEl.appendChild(textSpan);
      } else if (isAllowedImageUrl(fragment.src)) {
        const emoteImg = document.createElement('img');
        emoteImg.className = 'btp-chat-emote';
        emoteImg.src = fragment.src;
        emoteImg.alt = fragment.alt || 'emote';
        msgEl.appendChild(emoteImg);
      }
    }

    return msgEl;
  }

  private trimOldestMessages(maxCount: number): void {
    const limit = Math.max(1, maxCount);
    while (this.root.children.length > limit) {
      const oldest = this.root.firstElementChild;
      if (!oldest) {
        break;
      }
      this.cleanupElement(oldest);
      oldest.remove();
    }
  }

  private cleanupElement(el: Element): void {
    const cleanup = this.elementCleanups.get(el);
    if (cleanup) {
      this.elementCleanups.delete(el);
      cleanup();
    }
  }

  private scheduleTimer(fn: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.activeTimers.delete(timer);
      fn();
    }, delayMs);
    this.activeTimers.add(timer);
    return timer;
  }

  private cancelTimer(timer: ReturnType<typeof setTimeout> | null): void {
    if (timer !== null) {
      clearTimeout(timer);
      this.activeTimers.delete(timer);
    }
  }

  private handleFadeMessage(msgEl: HTMLDivElement): void {
    this.root.appendChild(msgEl);
    this.trimOldestMessages(this.settings.chatOverlayMaxMessages);

    let fadeTimer: ReturnType<typeof setTimeout> | null = null;
    let removeTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      this.cancelTimer(fadeTimer);
      this.cancelTimer(removeTimer);
      fadeTimer = null;
      removeTimer = null;
    };

    this.elementCleanups.set(msgEl, cleanup);

    const fadeDelayMs = Math.max(0, this.settings.chatOverlayFadeSeconds * 1000);
    fadeTimer = this.scheduleTimer(() => {
      fadeTimer = null;
      if (this.destroyed || msgEl.parentElement !== this.root) {
        return;
      }
      msgEl.classList.add('btp-chat-msg-fading');
      removeTimer = this.scheduleTimer(() => {
        removeTimer = null;
        this.elementCleanups.delete(msgEl);
        msgEl.remove();
      }, FADE_OUT_TRANSITION_MS);
    }, fadeDelayMs);
  }

  private pickMarqueeLane(): number {
    let bestLane = 0;
    let oldestSeq = this.laneLastUsed[0];

    for (let i = 1; i < MARQUEE_LANE_COUNT; i++) {
      if (this.laneLastUsed[i] < oldestSeq) {
        oldestSeq = this.laneLastUsed[i];
        bestLane = i;
      }
    }

    this.marqueeSeq += 1;
    this.laneLastUsed[bestLane] = this.marqueeSeq;
    return bestLane;
  }

  private handleMarqueeMessage(msgEl: HTMLDivElement): void {
    const lane = this.pickMarqueeLane();
    msgEl.style.top = `${MARQUEE_LANE_TOP_OFFSET_PX + lane * MARQUEE_LANE_HEIGHT_PX}px`;
    msgEl.classList.add('btp-chat-msg-marquee');

    this.root.appendChild(msgEl);
    this.trimOldestMessages(this.settings.chatOverlayMaxMessages * 2);

    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const onAnimationEnd = () => {
      this.cleanupElement(msgEl);
      msgEl.remove();
    };

    const cleanup = () => {
      msgEl.removeEventListener('animationend', onAnimationEnd);
      this.cancelTimer(fallbackTimer);
      fallbackTimer = null;
    };

    this.elementCleanups.set(msgEl, cleanup);
    msgEl.addEventListener('animationend', onAnimationEnd);

    fallbackTimer = this.scheduleTimer(() => {
      fallbackTimer = null;
      this.cleanupElement(msgEl);
      msgEl.remove();
    }, MARQUEE_FALLBACK_TIMEOUT_MS);
  }

  private renderMessageToActiveStyle(msg: ChatMessage): void {
    const msgEl = this.buildMessageElement(msg);
    const style = this.settings.chatOverlayStyle;

    switch (style) {
      case 'off':
        return;
      case 'fade':
        this.handleFadeMessage(msgEl);
        return;
      case 'marquee':
        this.handleMarqueeMessage(msgEl);
        return;
      case 'transparent':
      case 'glass':
        this.root.appendChild(msgEl);
        this.trimOldestMessages(this.settings.chatOverlayMaxMessages);
        this.root.scrollTop = this.root.scrollHeight;
        return;
    }
  }

  private replayRecentMessages(): void {
    if (
      this.destroyed ||
      this.isHidden() ||
      this.settings.chatOverlayStyle === 'marquee' ||
      this.root.children.length > 0 ||
      this.recentMessages.length === 0
    ) {
      return;
    }

    const slice = this.recentMessages.slice(-this.settings.chatOverlayMaxMessages);
    for (const msg of slice) {
      this.renderMessageToActiveStyle(msg);
    }
  }

  /**
   * Appends a chat message to the overlay according to the active style and visibility.
   */
  pushMessage(msg: ChatMessage): void {
    if (this.destroyed) {
      return;
    }

    this.recentMessages.push(msg);
    if (this.recentMessages.length > RECENT_BUFFER_LIMIT) {
      this.recentMessages.splice(0, this.recentMessages.length - RECENT_BUFFER_LIMIT);
    }

    if (this.isHidden()) {
      return;
    }

    this.renderMessageToActiveStyle(msg);
  }

  /**
   * Updates overlay settings, appearance classes, CSS variables, and message caps.
   */
  updateSettings(settings: PlayerSettings): void {
    if (this.destroyed) {
      return;
    }

    const prevStyle = this.settings.chatOverlayStyle;
    this.settings = { ...settings };

    if (
      this.settings.chatOverlayStyle === 'off' ||
      (prevStyle !== this.settings.chatOverlayStyle &&
        (prevStyle === 'marquee' || this.settings.chatOverlayStyle === 'marquee'))
    ) {
      this.clear();
    } else if (prevStyle === 'fade' && this.settings.chatOverlayStyle !== 'fade') {
      for (const cleanup of this.elementCleanups.values()) {
        cleanup();
      }
      this.elementCleanups.clear();
    }

    if (this.settings.chatOverlayStyle !== 'off') {
      const cap =
        this.settings.chatOverlayStyle === 'marquee'
          ? this.settings.chatOverlayMaxMessages * 2
          : this.settings.chatOverlayMaxMessages;
      this.trimOldestMessages(cap);
    }

    this.applyAppearance();
    if (prevStyle === 'off' && !this.isHidden()) {
      this.replayRecentMessages();
    }
  }

  /**
   * Updates fullscreen state, affecting visibility when `chatOverlayFullscreenOnly` is enabled.
   */
  setFullscreen(isFullscreen: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.isFullscreen = isFullscreen;
    this.applyAppearance();
  }

  /**
   * Clears all rendered messages and cancels all pending timers.
   */
  clear(): void {
    for (const cleanup of this.elementCleanups.values()) {
      cleanup();
    }
    this.elementCleanups.clear();

    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();

    this.laneLastUsed.fill(0);
    this.marqueeSeq = 0;
    this.root.replaceChildren();
  }

  /**
   * Cleans up timers and removes the overlay DOM element.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.clear();
    this.root.remove();
  }
}
