const PLAYER_CONTAINER_SELECTORS = [
  '[data-a-target="video-player"]',
  '.video-player__container',
  '.persistent-player',
] as const;

const HOST_ELEMENT_ID = 'btp-player-host';
const SUPPRESSED_ATTR = 'data-btp-suppressed';
const HIDDEN_OVERLAY_ATTR = 'data-btp-hidden-overlay';
const DEFAULT_SEARCH_TIMEOUT_MS = 15000;
const DEFAULT_RETRY_INTERVAL_MS = 300;

export interface PlayerReplacerOptions {
  onContainerReady: (hostEl: HTMLElement) => void;
  timeoutMs?: number;
  retryIntervalMs?: number;
}

interface SuppressedVideoState {
  wasMuted: boolean;
  previousVolume: number;
  previousOpacity: string;
  previousPointerEvents: string;
  onPlay: () => void;
}

interface HiddenOverlayState {
  previousOpacity: string;
  previousPointerEvents: string;
}

export function findTwitchPlayerContainer(): HTMLElement | null {
  for (const selector of PLAYER_CONTAINER_SELECTORS) {
    const candidate = document.querySelector<HTMLElement>(selector);
    if (candidate && candidate.isConnected) {
      return candidate;
    }
  }
  return null;
}

/**
 * Locates Twitch's native player container, suppresses native video/overlay elements,
 * mounts the `#btp-player-host` container, and supports clean restoration of the native player.
 */
export class PlayerReplacer {
  private readonly onContainerReady: (hostEl: HTMLElement) => void;
  private readonly timeoutMs: number;
  private readonly retryIntervalMs: number;

  private started = false;
  private destroyed = false;
  private containerEl: HTMLElement | null = null;
  private originalContainerPosition: string | null = null;
  private hostEl: HTMLDivElement | null = null;

  private findObserver: MutationObserver | null = null;
  private containerObserver: MutationObserver | null = null;
  private retryTimer: number | null = null;
  private timeoutTimer: number | null = null;

  private readonly suppressedVideos = new Map<HTMLVideoElement, SuppressedVideoState>();
  private readonly hiddenOverlays = new Map<HTMLElement, HiddenOverlayState>();

  constructor(
    optionsOrCallback: PlayerReplacerOptions | ((hostEl: HTMLElement) => void)
  ) {
    if (typeof optionsOrCallback === 'function') {
      this.onContainerReady = optionsOrCallback;
      this.timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS;
      this.retryIntervalMs = DEFAULT_RETRY_INTERVAL_MS;
    } else {
      this.onContainerReady = optionsOrCallback.onContainerReady;
      this.timeoutMs = optionsOrCallback.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
      this.retryIntervalMs =
        optionsOrCallback.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    }

    queueMicrotask(() => {
      if (!this.destroyed && !this.started) {
        this.start();
      }
    });
  }

  /**
   * Begins observing the DOM for Twitch's video player container.
   */
  public start(): void {
    if (this.destroyed || this.started) {
      return;
    }
    this.started = true;

    if (this.tryAttach()) {
      return;
    }

    const root = document.body ?? document.documentElement;
    if (!root) {
      return;
    }

    this.findObserver = new MutationObserver(() => {
      if (this.tryAttach()) {
        this.stopSearchTimers();
      }
    });
    this.findObserver.observe(root, { childList: true, subtree: true });

    this.retryTimer = window.setInterval(() => {
      if (this.tryAttach()) {
        this.stopSearchTimers();
      }
    }, this.retryIntervalMs);

    this.timeoutTimer = window.setTimeout(() => {
      this.stopSearch();
    }, this.timeoutMs);
  }

  /**
   * Toggles Twitch's native theater mode button if available in the DOM.
   */
  public triggerTwitchTheaterMode(): void {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-a-target="player-theatre-mode-button"]'
    );
    button?.click();
  }

  /**
   * Disconnects observers, removes `#btp-player-host`, and restores native
   * Twitch `<video>` elements and overlays so playback can resume seamlessly.
   */
  public restoreNativePlayer(): void {
    this.stopSearch();

    if (this.containerObserver) {
      this.containerObserver.disconnect();
      this.containerObserver = null;
    }

    if (this.hostEl) {
      this.hostEl.remove();
      this.hostEl = null;
    }

    for (const [video, state] of this.suppressedVideos.entries()) {
      video.removeEventListener('play', state.onPlay);
      video.muted = state.wasMuted;
      video.volume = state.previousVolume;
      video.style.opacity = state.previousOpacity;
      video.style.pointerEvents = state.previousPointerEvents;
      video.removeAttribute(SUPPRESSED_ATTR);
      video.play().catch(() => {});
    }
    this.suppressedVideos.clear();

    for (const [overlay, state] of this.hiddenOverlays.entries()) {
      overlay.style.opacity = state.previousOpacity;
      overlay.style.pointerEvents = state.previousPointerEvents;
      overlay.removeAttribute(HIDDEN_OVERLAY_ATTR);
    }
    this.hiddenOverlays.clear();

    if (this.containerEl && this.originalContainerPosition !== null) {
      this.containerEl.style.position = this.originalContainerPosition;
    }
    this.containerEl = null;
    this.originalContainerPosition = null;
    this.started = false;
  }

  /**
   * Permanently tears down the replacer and restores the native player.
   */
  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.restoreNativePlayer();
  }

  private stopSearchTimers(): void {
    if (this.retryTimer !== null) {
      window.clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.timeoutTimer !== null) {
      window.clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  private stopSearch(): void {
    this.stopSearchTimers();
    if (this.findObserver) {
      this.findObserver.disconnect();
      this.findObserver = null;
    }
  }

  private tryAttach(): boolean {
    if (this.destroyed || this.containerEl) {
      return Boolean(this.containerEl);
    }

    const container = findTwitchPlayerContainer();
    if (!container) {
      return false;
    }

    this.stopSearch();
    this.containerEl = container;

    const computedPosition = window.getComputedStyle(container).position;
    if (computedPosition === 'static') {
      this.originalContainerPosition = container.style.position;
      container.style.position = 'relative';
    }

    const staleHost = container.querySelector<HTMLElement>(`#${HOST_ELEMENT_ID}`);
    if (staleHost) {
      staleHost.remove();
    }

    const hostEl = document.createElement('div');
    hostEl.id = HOST_ELEMENT_ID;
    hostEl.style.position = 'absolute';
    hostEl.style.inset = '0';
    hostEl.style.width = '100%';
    hostEl.style.height = '100%';
    hostEl.style.zIndex = '9999';
    hostEl.style.background = '#000';

    this.hostEl = hostEl;
    container.appendChild(hostEl);

    this.neutralizeContainerContents(container);

    this.containerObserver = new MutationObserver(() => {
      if (!this.destroyed && this.containerEl) {
        this.neutralizeContainerContents(this.containerEl);
      }
    });
    this.containerObserver.observe(container, { childList: true, subtree: true });

    this.onContainerReady(hostEl);
    return true;
  }

  private neutralizeContainerContents(container: HTMLElement): void {
    const videos = container.querySelectorAll('video');
    for (const video of videos) {
      if (this.hostEl && this.hostEl.contains(video)) {
        continue;
      }
      this.suppressVideo(video);
    }

    for (const child of Array.from(container.children)) {
      if (!(child instanceof HTMLElement)) {
        continue;
      }
      if (child === this.hostEl || child.id === HOST_ELEMENT_ID) {
        continue;
      }
      if (child.tagName.toLowerCase() === 'video') {
        continue;
      }
      this.hideOverlayElement(child);
    }
  }

  private suppressVideo(video: HTMLVideoElement): void {
    if (!this.suppressedVideos.has(video)) {
      const onPlay = (): void => {
        try {
          video.pause();
        } catch {
          // Ignore pause failures on detached media elements.
        }
      };

      this.suppressedVideos.set(video, {
        wasMuted: video.muted,
        previousVolume: video.volume,
        previousOpacity: video.style.opacity,
        previousPointerEvents: video.style.pointerEvents,
        onPlay,
      });

      video.addEventListener('play', onPlay);
    }

    try {
      video.pause();
    } catch {
      // Ignore pause errors if media element is not ready.
    }
    video.muted = true;
    video.volume = 0;
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    video.setAttribute(SUPPRESSED_ATTR, 'true');
  }

  private hideOverlayElement(element: HTMLElement): void {
    if (!this.hiddenOverlays.has(element)) {
      this.hiddenOverlays.set(element, {
        previousOpacity: element.style.opacity,
        previousPointerEvents: element.style.pointerEvents,
      });
    }
    element.style.opacity = '0';
    element.style.pointerEvents = 'none';
    element.setAttribute(HIDDEN_OVERLAY_ATTR, 'true');
  }
}
