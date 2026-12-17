import { resolveTwitchUsernameColor } from '../shared/constants';
import type { ChatMessage, PlayerSettings } from '../shared/types';

const FADE_OUT_TRANSITION_MS = 450;
const MARQUEE_LANE_COUNT = 6;
const MARQUEE_LANE_TOP_OFFSET_PX = 16;
const MARQUEE_LANE_HEIGHT_PX = 34;
const MARQUEE_FALLBACK_TIMEOUT_MS = 9000;
const RECENT_BUFFER_LIMIT = 60;
const MIN_CHAT_WIDTH = 220;
const MAX_CHAT_WIDTH = 640;
const MIN_CHAT_HEIGHT = 140;
const MAX_CHAT_HEIGHT = 1000;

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
interface DragInteractionState {
  mode: 'drag' | 'resize';
  startClientX: number;
  startClientY: number;
  startXPercent: number;
  startYPercent: number;
  startWidth: number;
  startHeight: number;
  hasMoved: boolean;
}

export class ChatOverlay {
  private readonly root: HTMLDivElement;
  private readonly resizeHandleEl: HTMLDivElement;
  private readonly onLayoutChange?: (partial: Partial<PlayerSettings>) => void;
  private settings: PlayerSettings;
  private isFullscreen = false;
  private destroyed = false;

  private readonly activeTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly elementCleanups = new Map<Element, () => void>();
  private readonly elementCreatedAtMs = new Map<Element, number>();
  private readonly laneLastUsed = new Array<number>(MARQUEE_LANE_COUNT).fill(0);
  private readonly recentMessages: ChatMessage[] = [];
  private marqueeSeq = 0;
  private interaction: DragInteractionState | null = null;
  private readonly boundRootPointerDown: (e: PointerEvent) => void;
  private readonly boundHandlePointerDown: (e: PointerEvent) => void;
  private readonly boundRootClick: (e: MouseEvent) => void;
  private readonly boundWindowPointerMove: (e: PointerEvent) => void;
  private readonly boundWindowPointerUp: (e: PointerEvent) => void;

  constructor(
    container: HTMLElement,
    initialSettings: PlayerSettings,
    onLayoutChange?: (partial: Partial<PlayerSettings>) => void
  ) {
    this.settings = { ...initialSettings };
    this.onLayoutChange = onLayoutChange;
    this.root = document.createElement('div');
    this.resizeHandleEl = document.createElement('div');
    this.resizeHandleEl.className = 'btp-chat-resize-handle';
    this.resizeHandleEl.title = 'Trascina per ridimensionare';

    this.boundRootPointerDown = (e) => this.handleRootPointerDown(e);
    this.boundHandlePointerDown = (e) => this.handleResizePointerDown(e);
    this.boundRootClick = (e) => {
      if (
        this.isFreeDraggable() ||
        e.target === this.resizeHandleEl ||
        (e.target instanceof Element && this.resizeHandleEl.contains(e.target))
      ) {
        e.stopPropagation();
      }
    };
    this.boundWindowPointerMove = (e) => this.handleWindowPointerMove(e);
    this.boundWindowPointerUp = () => this.finishInteraction();

    this.root.addEventListener('pointerdown', this.boundRootPointerDown);
    this.root.addEventListener('click', this.boundRootClick);
    this.resizeHandleEl.addEventListener(
      'pointerdown',
      this.boundHandlePointerDown
    );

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
    this.root.style.setProperty(
      '--btp-chat-height',
      `${this.settings.chatOverlayHeight}px`
    );
    this.root.style.setProperty(
      '--btp-chat-x',
      `${this.settings.chatOverlayX}%`
    );
    this.root.style.setProperty(
      '--btp-chat-y',
      `${this.settings.chatOverlayY}%`
    );
    this.syncResizeHandle();
  }

  private isResizable(): boolean {
    return (
      !this.destroyed &&
      this.settings.chatOverlayStyle !== 'off' &&
      this.settings.chatOverlayStyle !== 'marquee'
    );
  }

  private isFreeDraggable(): boolean {
    return (
      this.isResizable() &&
      this.settings.chatOverlayPosition === 'free'
    );
  }

  private syncResizeHandle(): void {
    if (this.isResizable()) {
      if (this.resizeHandleEl.parentElement !== this.root) {
        this.root.appendChild(this.resizeHandleEl);
      }
      return;
    }
    if (this.resizeHandleEl.parentElement) {
      this.resizeHandleEl.remove();
    }
  }

  private getResizeSpec(bounds: { width: number; height: number }): {
    horizontalSign: 1 | -1;
    verticalSign: 1 | -1 | 0;
    maxWidth: number;
    maxHeight: number;
  } {
    const pos = this.settings.chatOverlayPosition;
    const clampW = (avail: number): number =>
      Math.min(MAX_CHAT_WIDTH, Math.max(MIN_CHAT_WIDTH, Math.floor(avail)));
    const clampH = (avail: number): number =>
      Math.min(MAX_CHAT_HEIGHT, Math.max(MIN_CHAT_HEIGHT, Math.floor(avail)));

    const bottomInset = this.root.closest('.btp-root:is(.btp-idle, .locked)') ? 0 : 72;
    switch (pos) {
      case 'bottom-right':
        return {
          horizontalSign: -1,
          verticalSign: -1,
          maxWidth: clampW(bounds.width - 32),
          maxHeight: clampH(bounds.height - 16 - bottomInset),
        };
      case 'bottom-left':
        return {
          horizontalSign: 1,
          verticalSign: -1,
          maxWidth: clampW(bounds.width - 32),
          maxHeight: clampH(bounds.height - 16 - bottomInset),
        };
      case 'top-right':
        return {
          horizontalSign: -1,
          verticalSign: 1,
          maxWidth: clampW(bounds.width - 32),
          maxHeight: clampH(bounds.height - 88),
        };
      case 'top-left':
        return {
          horizontalSign: 1,
          verticalSign: 1,
          maxWidth: clampW(bounds.width - 32),
          maxHeight: clampH(bounds.height - 88),
        };
      case 'right-column':
        return {
          horizontalSign: -1,
          verticalSign: 0,
          maxWidth: clampW(bounds.width - 24),
          maxHeight: 0,
        };
      case 'left-column':
        return {
          horizontalSign: 1,
          verticalSign: 0,
          maxWidth: clampW(bounds.width - 24),
          maxHeight: 0,
        };
      case 'free':
      default: {
        const clampedW = Math.min(this.settings.chatOverlayWidth, Math.max(0, bounds.width - 24));
        const clampedH = Math.min(this.settings.chatOverlayHeight, bounds.height);
        const leftPx = Math.min(
          (this.settings.chatOverlayX / 100) * bounds.width,
          Math.max(12, bounds.width - clampedW - 12)
        );
        const topPx = Math.min(
          (this.settings.chatOverlayY / 100) * bounds.height,
          bounds.height - clampedH
        );
        return {
          horizontalSign: 1,
          verticalSign: 1,
          maxWidth: clampW(bounds.width - leftPx - 12),
          maxHeight: clampH(bounds.height - topPx),
        };
      }
    }
  }

  private getMessageChildren(): Element[] {
    return Array.from(this.root.children).filter(
      (child) => child !== this.resizeHandleEl
    );
  }

  private getContainerBounds(): { width: number; height: number } {
    const rect = this.root.parentElement?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    return { width: 1280, height: 720 };
  }

  private handleRootPointerDown(e: PointerEvent): void {
    if (!this.isFreeDraggable()) {
      return;
    }
    if (typeof e.button === 'number' && e.button !== 0) {
      return;
    }
    if (
      e.target === this.resizeHandleEl ||
      (e.target instanceof Element && this.resizeHandleEl.contains(e.target))
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.beginInteraction('drag', e);
  }

  private handleResizePointerDown(e: PointerEvent): void {
    if (!this.isResizable()) {
      return;
    }
    if (typeof e.button === 'number' && e.button !== 0) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.beginInteraction('resize', e);
  }

  private beginInteraction(mode: 'drag' | 'resize', e: PointerEvent): void {
    this.finishInteraction();
    let startWidth = this.settings.chatOverlayWidth;
    let startHeight = this.settings.chatOverlayHeight;
    let startYPercent = this.settings.chatOverlayY;
    if (mode === 'drag') {
      // Start from the visible position even when controls have lifted the chat.
      const parent = this.root.parentElement?.getBoundingClientRect();
      const rect = this.root.getBoundingClientRect();
      if (parent?.height && rect.height) {
        startYPercent = ((rect.top - parent.top) / parent.height) * 100;
      }
    }
    if (mode === 'resize') {
      const spec = this.getResizeSpec(this.getContainerBounds());
      startWidth = Math.min(startWidth, spec.maxWidth);
      if (spec.verticalSign !== 0) {
        startHeight = Math.min(startHeight, spec.maxHeight);
      }
    }
    this.interaction = {
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startXPercent: this.settings.chatOverlayX,
      startYPercent,
      startWidth,
      startHeight,
      hasMoved: false,
    };
    this.root.classList.add('btp-chat-dragging');
    window.addEventListener('pointermove', this.boundWindowPointerMove);
    window.addEventListener('pointerup', this.boundWindowPointerUp);
    window.addEventListener('pointercancel', this.boundWindowPointerUp);
  }

  private handleWindowPointerMove(e: PointerEvent): void {
    if (!this.interaction) {
      return;
    }
    const dx = e.clientX - this.interaction.startClientX;
    const dy = e.clientY - this.interaction.startClientY;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      this.interaction.hasMoved = true;
    }

    if (this.interaction.mode === 'drag') {
      if (!this.interaction.hasMoved) return;
      this.root.classList.add('btp-chat-moving');
      const bounds = this.getContainerBounds();
      const widthPct = (this.settings.chatOverlayWidth / bounds.width) * 100;
      const heightPct =
        (this.settings.chatOverlayHeight / bounds.height) * 100;
      const maxX = Math.min(95, Math.max(10, 100 - widthPct));
      const maxY = Math.max(0, 100 - heightPct);
      const nextX = Math.min(
        maxX,
        Math.max(
          0,
          this.interaction.startXPercent + (dx / bounds.width) * 100
        )
      );
      const nextY = Math.min(
        maxY,
        Math.max(
          0,
          this.interaction.startYPercent + (dy / bounds.height) * 100
        )
      );
      this.settings.chatOverlayX = Math.round(nextX * 10) / 10;
      // Round toward the edge when snapped. CSS clamps the final subpixel.
      this.settings.chatOverlayY = (nextY === maxY ? Math.ceil(nextY * 10) : Math.round(nextY * 10)) / 10;
      this.root.style.setProperty(
        '--btp-chat-x',
        `${this.settings.chatOverlayX}%`
      );
      this.root.style.setProperty(
        '--btp-chat-y',
        `${this.settings.chatOverlayY}%`
      );
      return;
    }

    const spec = this.getResizeSpec(this.getContainerBounds());
    const nextWidth = Math.round(
      Math.min(
        spec.maxWidth,
        Math.max(MIN_CHAT_WIDTH, this.interaction.startWidth + spec.horizontalSign * dx)
      )
    );
    this.settings.chatOverlayWidth = nextWidth;
    this.root.style.setProperty('--btp-chat-width', `${nextWidth}px`);

    if (spec.verticalSign !== 0) {
      const nextHeight = Math.round(
        Math.min(
          spec.maxHeight,
          Math.max(MIN_CHAT_HEIGHT, this.interaction.startHeight + spec.verticalSign * dy)
        )
      );
      this.settings.chatOverlayHeight = nextHeight;
      this.root.style.setProperty('--btp-chat-height', `${nextHeight}px`);
    }
  }

  private finishInteraction(): void {
    window.removeEventListener('pointermove', this.boundWindowPointerMove);
    window.removeEventListener('pointerup', this.boundWindowPointerUp);
    window.removeEventListener('pointercancel', this.boundWindowPointerUp);
    this.root.classList.remove('btp-chat-dragging', 'btp-chat-moving');

    const current = this.interaction;
    this.interaction = null;
    if (!current || !current.hasMoved || this.destroyed) {
      return;
    }

    if (current.mode === 'drag') {
      this.onLayoutChange?.({
        chatOverlayX: this.settings.chatOverlayX,
        chatOverlayY: this.settings.chatOverlayY,
      });
    } else if (
      this.settings.chatOverlayPosition === 'right-column' ||
      this.settings.chatOverlayPosition === 'left-column'
    ) {
      this.onLayoutChange?.({
        chatOverlayWidth: this.settings.chatOverlayWidth,
      });
    } else {
      this.onLayoutChange?.({
        chatOverlayWidth: this.settings.chatOverlayWidth,
        chatOverlayHeight: this.settings.chatOverlayHeight,
      });
    }
  }

  private readonly badgeRows = new WeakMap<Element, ChatMessage>();

  refreshBadges(msg: ChatMessage): void {
    for (const row of this.getMessageChildren()) {
      if (this.badgeRows.get(row)?.badges === msg.badges) {
        const author = row.querySelector('.btp-chat-author');
        if (author) this.renderBadges(author, msg.badges);
      }
    }
  }

  private renderBadges(authorEl: Element, badges: ChatMessage['badges']): void {
    authorEl.parentElement?.querySelectorAll('.btp-chat-badge').forEach(img => img.remove());
    for (const badge of badges) {
      if (!isAllowedImageUrl(badge.src)) {
        continue;
      }
      const badgeImg = document.createElement('img');
      badgeImg.className = 'btp-chat-badge';
      badgeImg.src = badge.src;
      badgeImg.alt = badge.alt;
      badgeImg.title = badge.alt;
      badgeImg.onerror = () => badgeImg.remove();
      authorEl.before(badgeImg);
    }
  }

  private buildMessageElement(msg: ChatMessage): HTMLDivElement {
    const msgEl = document.createElement('div');
    msgEl.className = msg.isAction
      ? 'btp-chat-msg btp-chat-action'
      : 'btp-chat-msg';

    const authorEl = document.createElement('span');
    msgEl.appendChild(authorEl);
    this.badgeRows.set(msgEl, msg);
    this.renderBadges(authorEl, msg.badges);
    void msg.pendingBadges?.then(badges => {
      if (!this.destroyed && msgEl.parentElement && !msg.badges.length) {
        this.renderBadges(authorEl, badges);
      }
    });
    authorEl.className = 'btp-chat-author';
    authorEl.textContent = msg.author;
    authorEl.style.color = resolveTwitchUsernameColor(msg.author, msg.authorColor);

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
    const messages = this.getMessageChildren();
    let overflow = messages.length - limit;
    let index = 0;
    while (overflow > 0 && index < messages.length) {
      const oldest = messages[index++];
      this.cleanupElement(oldest);
      oldest.remove();
      overflow -= 1;
    }
  }

  private cancelElementTimers(el: Element): void {
    const cleanup = this.elementCleanups.get(el);
    if (cleanup) {
      this.elementCleanups.delete(el);
      cleanup();
    }
  }

  private cleanupElement(el: Element): void {
    this.cancelElementTimers(el);
    this.elementCreatedAtMs.delete(el);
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

  private scheduleFadeForElement(msgEl: HTMLDivElement): void {
    if (this.destroyed || msgEl.parentElement !== this.root) {
      return;
    }
    if (msgEl.classList.contains('btp-chat-msg-fading')) {
      return;
    }

    this.cancelElementTimers(msgEl);

    let fadeTimer: ReturnType<typeof setTimeout> | null = null;
    let removeTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      this.cancelTimer(fadeTimer);
      this.cancelTimer(removeTimer);
      fadeTimer = null;
      removeTimer = null;
    };

    this.elementCleanups.set(msgEl, cleanup);

    const beginFadeOut = () => {
      fadeTimer = null;
      if (this.destroyed || msgEl.parentElement !== this.root) {
        return;
      }
      msgEl.classList.add('btp-chat-msg-fading');
      removeTimer = this.scheduleTimer(() => {
        removeTimer = null;
        this.elementCleanups.delete(msgEl);
        this.elementCreatedAtMs.delete(msgEl);
        msgEl.remove();
      }, FADE_OUT_TRANSITION_MS);
    };

    const createdAt = this.elementCreatedAtMs.get(msgEl) ?? Date.now();
    const elapsedMs = Math.max(0, Date.now() - createdAt);
    const remainingMs = Math.max(
      0,
      this.settings.chatOverlayFadeSeconds * 1000 - elapsedMs
    );

    if (remainingMs <= 0) {
      beginFadeOut();
    } else {
      fadeTimer = this.scheduleTimer(beginFadeOut, remainingMs);
    }
  }

  private handleFadeMessage(msgEl: HTMLDivElement): void {
    if (!this.elementCreatedAtMs.has(msgEl)) {
      this.elementCreatedAtMs.set(msgEl, Date.now());
    }
    this.root.appendChild(msgEl);
    this.trimOldestMessages(this.settings.chatOverlayMaxMessages);
    this.scheduleFadeForElement(msgEl);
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
    const style = this.settings.chatOverlayStyle;
    if (style === 'off') {
      return;
    }

    const msgEl = this.buildMessageElement(msg);
    this.elementCreatedAtMs.set(msgEl, Date.now());

    switch (style) {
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
      this.getMessageChildren().length > 0 ||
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
    const prevFadeSeconds = this.settings.chatOverlayFadeSeconds;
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
      for (const child of this.getMessageChildren()) {
        child.classList.remove('btp-chat-msg-fading');
      }
    }

    if (this.settings.chatOverlayStyle !== 'off') {
      const cap =
        this.settings.chatOverlayStyle === 'marquee'
          ? this.settings.chatOverlayMaxMessages * 2
          : this.settings.chatOverlayMaxMessages;
      this.trimOldestMessages(cap);

      if (
        this.settings.chatOverlayStyle === 'fade' &&
        (prevStyle !== 'fade' ||
          prevFadeSeconds !== this.settings.chatOverlayFadeSeconds)
      ) {
        for (const child of this.getMessageChildren()) {
          this.scheduleFadeForElement(child as HTMLDivElement);
        }
      }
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
    this.elementCreatedAtMs.clear();

    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();

    this.laneLastUsed.fill(0);
    this.marqueeSeq = 0;
    this.root.replaceChildren();
    this.syncResizeHandle();
  }

  /**
   * Cleans up timers and removes the overlay DOM element.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.finishInteraction();
    this.root.removeEventListener('pointerdown', this.boundRootPointerDown);
    this.root.removeEventListener('click', this.boundRootClick);
    this.resizeHandleEl.removeEventListener(
      'pointerdown',
      this.boundHandlePointerDown
    );
    this.clear();
    this.root.remove();
  }
}
