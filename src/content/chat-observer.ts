import { resolveTwitchUsernameColor } from '../shared/constants';
import type { ChatBadge, ChatFragment, ChatMessage } from '../shared/types';

const CONTAINER_SELECTORS = [
  '.chat-scrollable-area__message-container',
  '[data-test-selector="chat-scrollable-area__message-container"]',
  '.chat-list--default',
  '.seventv-chat-list',
  '[class*="seventv-chat"]',
  '.video-chat__message-list-wrapper ul',
  '[role="log"]',
];

const MESSAGE_SELECTOR =
  '.chat-line__message, [data-a-target="chat-line-message"], .seventv-message, .seventv-user-message, .vod-message, .video-chat__message-list-wrapper li';

const USERNAME_SELECTOR =
  '[data-a-target="chat-message-username"], .chat-author__display-name, .chat-line__username, .seventv-chat-user-username';

const BODY_SELECTOR =
  '[data-a-target="chat-line-message-body"], [data-test-selector="chat-line-message-body"], .seventv-chat-message-body, .message';

const BADGE_IMG_SELECTOR =
  'img[data-a-target="chat-badge"], img.chat-badge, [data-a-target="chat-badge"] img, .chat-badge img, .seventv-chat-badge img, img[src*="static-cdn.jtvnw.net/badges/v1/"]';

const ACTION_SELECTOR =
  '.chat-line__message--action, [data-a-target="chat-message-action"]';

const INITIAL_SEED_LIMIT = 8;

const CONTAINER_RECHECK_INTERVAL_MS = 1500;

let fallbackIdCounter = 0;

function nextMessageId(): string {
  fallbackIdCounter += 1;
  return `btp-chat-${Date.now()}-${fallbackIdCounter}`;
}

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

function extractBadges(el: Element): ChatBadge[] {
  const badges: ChatBadge[] = [];
  const badgeImgs = el.querySelectorAll(BADGE_IMG_SELECTOR);
  for (const node of badgeImgs) {
    const src = node.getAttribute('src')?.trim() || (node as HTMLImageElement).currentSrc || '';
    if (!isAllowedImageUrl(src)) {
      continue;
    }
    const alt = node.getAttribute('alt')?.trim() ?? '';
    badges.push({ src, alt });
  }
  return badges;
}

function collectFragmentsFromNode(node: Node, out: ChatFragment[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    if (text.length === 0) {
      return;
    }
    if (text.trim().length === 0 && /[\r\n]/.test(text)) {
      return;
    }
    out.push({ type: 'text', text });
    return;
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return;
  }

  const elem = node as Element;
  if (elem.tagName.toLowerCase() === 'img') {
    const src = elem.getAttribute('src')?.trim() ?? '';
    if (isAllowedImageUrl(src)) {
      const alt = elem.getAttribute('alt')?.trim() || 'emote';
      out.push({ type: 'emote', src, alt });
    }
    return;
  }

  if (elem.matches('.chat-badge, [data-a-target="chat-badge"], .seventv-chat-badge')) {
    return;
  }

  for (const child of elem.childNodes) {
    collectFragmentsFromNode(child, out);
  }
}

function isWhitespaceTextFragment(fragment: ChatFragment): boolean {
  return fragment.type === 'text' && fragment.text.trim().length === 0;
}

function trimEdgeWhitespaceFragments(fragments: ChatFragment[]): ChatFragment[] {
  let start = 0;
  let end = fragments.length;

  while (start < end && isWhitespaceTextFragment(fragments[start])) {
    start += 1;
  }

  while (end > start && isWhitespaceTextFragment(fragments[end - 1])) {
    end -= 1;
  }

  return fragments.slice(start, end);
}

function extractFallbackFragments(root: Element, usernameEl: Element): ChatFragment[] {
  // Climb from usernameEl until we find a container that has siblings after the username branch.
  let branch: Element = usernameEl;
  let container: Element | null = usernameEl.parentElement;

  while (container && container !== root && !branch.nextSibling) {
    branch = container;
    container = container.parentElement;
  }

  if (!container) {
    return [];
  }

  const fragments: ChatFragment[] = [];
  let cursor: ChildNode | null = branch.nextSibling;
  let handledSeparator = false;

  while (cursor) {
    if (!handledSeparator) {
      if (cursor.nodeType === Node.TEXT_NODE) {
        const raw = cursor.textContent ?? '';
        if (/^\s*:\s*/.test(raw)) {
          handledSeparator = true;
          const rest = raw.replace(/^\s*:\s*/, '');
          if (rest.length > 0 && !(rest.trim().length === 0 && /[\r\n]/.test(rest))) {
            fragments.push({ type: 'text', text: rest });
          }
          cursor = cursor.nextSibling;
          continue;
        }
        if (raw.trim().length === 0) {
          cursor = cursor.nextSibling;
          continue;
        }
        handledSeparator = true;
      } else if (cursor.nodeType === Node.ELEMENT_NODE) {
        const text = (cursor.textContent ?? '').trim();
        const hasImg = (cursor as Element).querySelector('img') !== null;
        if (text === ':' && !hasImg) {
          handledSeparator = true;
          cursor = cursor.nextSibling;
          continue;
        }
        handledSeparator = true;
      }
    }

    collectFragmentsFromNode(cursor, fragments);
    cursor = cursor.nextSibling;
  }

  return fragments;
}

/**
 * Parses a Twitch live or VOD chat message DOM element into a `ChatMessage`.
 * Returns `null` if the element is missing an author or meaningful message content.
 * Never reads or writes `innerHTML`.
 */
export function parseTwitchChatMessageElement(el: Element): ChatMessage | null {
  const usernameEl = el.querySelector(USERNAME_SELECTOR);
  const author = usernameEl?.textContent?.trim() ?? '';
  if (!author || !usernameEl) {
    return null;
  }

  const inlineColor = (usernameEl as Partial<HTMLElement>).style?.color?.trim();
  let detectedColor = inlineColor;
  if (!detectedColor && el.isConnected && typeof window !== 'undefined') {
    const computed = window.getComputedStyle(usernameEl).color?.trim();
    if (
      computed &&
      computed !== 'rgb(239, 239, 241)' &&
      computed !== 'rgb(255, 255, 255)' &&
      computed !== 'rgb(0, 0, 0)' &&
      computed !== 'rgba(0, 0, 0, 0)'
    ) {
      detectedColor = computed;
    }
  }
  const authorColor = resolveTwitchUsernameColor(author, detectedColor);

  const badges = extractBadges(el);

  const bodyEl = el.querySelector(BODY_SELECTOR);
  const rawFragments: ChatFragment[] = [];
  if (bodyEl) {
    for (const child of bodyEl.childNodes) {
      collectFragmentsFromNode(child, rawFragments);
    }
  } else {
    rawFragments.push(...extractFallbackFragments(el, usernameEl));
  }

  const fragments = trimEdgeWhitespaceFragments(rawFragments);
  if (fragments.length === 0) {
    return null;
  }

  const isAction =
    el.matches(ACTION_SELECTOR) || el.querySelector(ACTION_SELECTOR) !== null;
  const id = el.getAttribute('data-id')?.trim() || nextMessageId();

  return {
    id,
    timestampMs: Date.now(),
    author,
    authorColor,
    badges,
    fragments,
    isAction,
  };
}

/**
 * Watches Twitch live and VOD chat containers via `MutationObserver` and a
 * periodic container re-check. Late badges reuse the original message ID.
 * Disconnects the broad `document.body` observer once a chat container is bound
 * and supports pausing observation when on-screen chat is not needed.
 */
export class ChatObserver {
  private readonly onMessage: (msg: ChatMessage) => void;
  private readonly seen = new WeakMap<Element, ChatMessage>();
  private readonly containerObservers = new Map<Element, MutationObserver>();
  private bodyObserver: MutationObserver | null = null;
  private recheckTimer: ReturnType<typeof setInterval> | null = null;
  private paused = false;
  private destroyed = false;

  constructor(onMessage: (msg: ChatMessage) => void, initiallyPaused = false) {
    this.onMessage = onMessage;
    this.paused = initiallyPaused;
    if (!this.paused) {
      this.start();
    }
  }

  public setPaused(paused: boolean): void {
    if (this.destroyed || this.paused === paused) {
      return;
    }
    this.paused = paused;
    if (paused) {
      this.stopActiveObservers();
    } else {
      this.start();
    }
  }

  private start(): void {
    if (
      this.destroyed ||
      this.paused ||
      typeof document === 'undefined' ||
      typeof MutationObserver === 'undefined' ||
      !document.body
    ) {
      return;
    }

    this.attachToContainers();
    this.syncBodyObserver();

    if (this.recheckTimer === null) {
      this.recheckTimer = setInterval(() => {
        if (!this.destroyed && !this.paused) {
          this.attachToContainers();
          this.syncBodyObserver();
        }
      }, CONTAINER_RECHECK_INTERVAL_MS);
    }
  }

  private syncBodyObserver(): void {
    if (this.destroyed || this.paused || typeof document === 'undefined' || !document.body) {
      return;
    }
    if (this.containerObservers.size > 0) {
      if (this.bodyObserver) {
        this.bodyObserver.disconnect();
        this.bodyObserver = null;
      }
      return;
    }
    if (!this.bodyObserver && typeof MutationObserver !== 'undefined') {
      const scope =
        document.querySelector(
          '.channel-root__right-column, [data-a-target="right-column-chat-bar"]'
        ) ?? document.body;
      this.bodyObserver = new MutationObserver((mutations) => {
        this.handleMutations(mutations, true);
      });
      this.bodyObserver.observe(scope, {
        childList: true,
        subtree: true,
      });
    }
  }

  private stopActiveObservers(): void {
    if (this.bodyObserver) {
      this.bodyObserver.disconnect();
      this.bodyObserver = null;
    }
    for (const observer of this.containerObservers.values()) {
      observer.disconnect();
    }
    this.containerObservers.clear();
    if (this.recheckTimer !== null) {
      clearInterval(this.recheckTimer);
      this.recheckTimer = null;
    }
  }

  private attachToContainers(): void {
    if (this.destroyed || this.paused || typeof document === 'undefined') {
      return;
    }

    for (const [container, observer] of this.containerObservers) {
      if (!container.isConnected) {
        observer.disconnect();
        this.containerObservers.delete(container);
      }
    }

    const containers = document.querySelectorAll(CONTAINER_SELECTORS.join(', '));
    for (const container of containers) {
      if (this.containerObservers.has(container)) {
        continue;
      }

      const observer = new MutationObserver((mutations) => {
        this.handleMutations(mutations, false);
      });
      observer.observe(container, {
        attributes: true,
        attributeFilter: ['src', 'srcset', 'alt'],
        childList: true,
        subtree: true,
      });
      this.containerObservers.set(container, observer);

      // Seed the latest messages already mounted when attaching to a container.
      const existing = Array.from(container.querySelectorAll(MESSAGE_SELECTOR));
      const seedSlice = existing.slice(-INITIAL_SEED_LIMIT);
      for (const msgEl of seedSlice) {
        this.tryEmitElement(msgEl);
      }
    }
  }

  private handleMutations(
    mutations: MutationRecord[],
    checkContainers: boolean
  ): void {
    if (this.destroyed || this.paused) {
      return;
    }

    let sawElementAddition = false;

    for (const mutation of mutations) {
      for (const added of mutation.addedNodes) {
        if (added.nodeType !== Node.ELEMENT_NODE) {
          continue;
        }
        sawElementAddition = true;
        this.processElementSubtree(added as Element);
      }

      if (mutation.target.nodeType === Node.ELEMENT_NODE) {
        const hostMessage = (mutation.target as Element).closest(MESSAGE_SELECTOR);
        if (hostMessage) {
          this.tryEmitElement(hostMessage);
        }
      }
    }

    if (checkContainers && sawElementAddition) {
      this.attachToContainers();
      this.syncBodyObserver();
    }
  }

  private processElementSubtree(root: Element): void {
    if (root.matches(MESSAGE_SELECTOR)) {
      this.tryEmitElement(root);
    }

    const nested = root.querySelectorAll(MESSAGE_SELECTOR);
    for (const candidate of nested) {
      this.tryEmitElement(candidate);
    }
  }

  private tryEmitElement(el: Element): void {
    if (this.destroyed) return;
    const previous = this.seen.get(el);
    if (previous) {
      const badges = extractBadges(el);
      if (badges.length && (badges.length !== previous.badges.length ||
          badges.some((b, i) => b.src !== previous.badges[i].src || b.alt !== previous.badges[i].alt))) {
        const updated = { ...previous, badges };
        this.seen.set(el, updated);
        this.onMessage(updated);
      }
      return;
    }

    // If an outer VOD <li> wraps a `.vod-message`, let the inner `.vod-message` emit.
    if (
      el.tagName.toLowerCase() === 'li' &&
      el.querySelector('.vod-message, .chat-line__message, [data-a-target="chat-line-message"]')
    ) {
      return;
    }

    const parsed = parseTwitchChatMessageElement(el);
    if (!parsed) {
      return;
    }

    this.seen.set(el, parsed);
    this.onMessage(parsed);
  }

  /**
   * Disconnects all `MutationObserver` instances and stops the container re-check timer.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.stopActiveObservers();
  }
}
