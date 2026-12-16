const PLAYER_CONTAINER_SELECTORS = [
  '.persistent-player',
  '[data-a-target="video-player"]',
  '.video-player__container',
] as const;

const HOST_ELEMENT_ID = 'btp-player-host';
const THEATER_CLASS = 'btp-theater-mode';
const THEATER_STYLE_ID = 'btp-theater-style';
const PBP_SUPPRESS_STYLE_ID = 'btp-pbp-suppress-style';
const SUPPRESSED_ATTR = 'data-btp-suppressed';
const HIDDEN_OVERLAY_ATTR = 'data-btp-hidden-overlay';
const DEFAULT_SEARCH_TIMEOUT_MS = 15000;
const DEFAULT_RETRY_INTERVAL_MS = 300;

const PBP_SUPPRESS_CSS = `
[class*="picture-by-picture"],
.pbyp-player-instance,
[data-test-selector*="picture-by-picture"],
[data-a-target*="picture-by-picture"],
[data-test-selector*="pbyp"] {
  display: none !important;
}
`;

const PBP_VIDEO_SELECTORS = [
  '[class*="picture-by-picture"] video',
  '.pbyp-player-instance video',
  '[data-test-selector*="picture-by-picture"] video',
  '[data-a-target*="picture-by-picture"] video',
  '[data-test-selector*="pbyp"] video',
  '.channel-root__right-column video',
  '[data-a-target="right-column-chat-bar"] video',
].join(', ');

const THEATER_BUTTON_SELECTORS = [
  '[data-a-target="player-theatre-mode-button"]',
  '[data-test-selector="theatre-mode-button"]',
  'button[aria-label*="Teatro" i]',
  'button[aria-label*="Theat" i]',
] as const;

const THEATER_FALLBACK_CSS = `
html.${THEATER_CLASS} nav[data-a-target="top-nav-container"],
html.${THEATER_CLASS} .top-nav,
html.${THEATER_CLASS} [data-a-target="side-nav-bar"],
html.${THEATER_CLASS} .side-nav {
  display: none !important;
}
html.${THEATER_CLASS} .persistent-player,
html.${THEATER_CLASS} [data-a-target="video-player"] {
  position: fixed !important;
  top: 0 !important;
  left: 0 !important;
  width: calc(100vw - var(--btp-theater-chat-w, 340px)) !important;
  height: 100vh !important;
  max-height: 100vh !important;
  z-index: 9998 !important;
}
html.${THEATER_CLASS} .channel-root__right-column,
html.${THEATER_CLASS} [data-a-target="right-column-chat-bar"] {
  position: fixed !important;
  top: 0 !important;
  right: 0 !important;
  width: 340px !important;
  height: 100vh !important;
  z-index: 9998 !important;
}
@media (max-width: 920px) {
  html.${THEATER_CLASS} .persistent-player,
  html.${THEATER_CLASS} [data-a-target="video-player"] {
    width: 100vw !important;
  }
}
`;

export interface PlayerReplacerOptions {
  onContainerReady: (hostEl: HTMLElement) => void;
  timeoutMs?: number;
  retryIntervalMs?: number;
}

interface SuppressedVideoState {
  wasMuted: boolean;
  previousVolume: number;
  previousPreload: HTMLVideoElement['preload'];
  previousOpacity: string;
  previousVisibility: string;
  previousPointerEvents: string;
  originalTimeDescriptor?: PropertyDescriptor;
  onPlay: () => void;
  onMediaActivity: () => void;
}

interface HiddenOverlayState {
  previousOpacity: string;
  previousVisibility: string;
  previousPointerEvents: string;
}

const NATIVE_PLAY_PAUSE_BUTTON_SELECTORS = [
  'button[data-a-target="player-play-pause-button"]',
  '[data-a-target="player-play-pause-button"]',
] as const;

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
  private pbpObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private retryTimer: number | null = null;
  private timeoutTimer: number | null = null;
  private theaterCheckTimer: number | null = null;
  private lastNativePauseClickAtMs = 0;

  private readonly onWindowResize = (): void => {
    this.syncHostBounds();
  };
  private readonly onFullscreenChange = (): void => {
    this.syncHostBounds();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        this.syncHostBounds();
      });
    }
  };

  private readonly suppressedVideos = new Map<HTMLVideoElement, SuppressedVideoState>();
  private readonly hiddenOverlays = new Map<HTMLElement, HiddenOverlayState>();
  private virtualSuppressedTimeSeconds: number | null = null;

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
   * Toggles Theater Mode: tries Twitch's native button, then Twitch's Alt+T shortcut,
   * and falls back to a clean CSS theater layout if Twitch didn't toggle natively.
   */
  public triggerTwitchTheaterMode(): void {
    const beforeNative = this.isNativeTheaterActive();

    let clickedNative = false;
    for (const selector of THEATER_BUTTON_SELECTORS) {
      const button = document.querySelector<HTMLButtonElement>(selector);
      if (button && !this.hostEl?.contains(button)) {
        button.click();
        clickedNative = true;
        break;
      }
    }

    if (!clickedNative) {
      const eventInit: KeyboardEventInit = {
        key: 't',
        code: 'KeyT',
        keyCode: 84,
        which: 84,
        altKey: true,
        bubbles: true,
        cancelable: true,
      };
      document.body?.dispatchEvent(new KeyboardEvent('keydown', eventInit));
      window.dispatchEvent(new KeyboardEvent('keydown', eventInit));
    }

    if (this.theaterCheckTimer !== null) {
      window.clearTimeout(this.theaterCheckTimer);
    }

    this.theaterCheckTimer = window.setTimeout(() => {
      this.theaterCheckTimer = null;
      if (this.destroyed) {
        return;
      }
      const afterNative = this.isNativeTheaterActive();
      if (afterNative !== beforeNative) {
        // Twitch handled it natively; ensure CSS fallback isn't conflicting.
        this.setCssTheaterFallback(false);
        this.syncHostBounds();
        return;
      }
      // Twitch didn't respond natively: toggle CSS Theater Mode fallback.
      const nextFallback = !document.documentElement.classList.contains(THEATER_CLASS);
      this.setCssTheaterFallback(nextFallback);
      this.syncHostBounds();
    }, 60);
  }

  private isNativeTheaterActive(): boolean {
    if (
      document.querySelector(
        '.persistent-player--theatre, .channel-root--theatre'
      ) !== null
    ) {
      return true;
    }
    const topNav = document.querySelector<HTMLElement>(
      'nav[data-a-target="top-nav-container"], .top-nav'
    );
    if (topNav && window.getComputedStyle(topNav).display === 'none') {
      return true;
    }
    return false;
  }

  private setCssTheaterFallback(enabled: boolean): void {
    if (enabled) {
      const chatCol = document.querySelector<HTMLElement>(
        '.channel-root__right-column, [data-a-target="right-column-chat-bar"]'
      );
      const chatVisible =
        chatCol !== null &&
        window.getComputedStyle(chatCol).display !== 'none' &&
        chatCol.getBoundingClientRect().width > 50;
      const chatWidth = chatVisible
        ? Math.round(chatCol.getBoundingClientRect().width)
        : 0;
      document.documentElement.style.setProperty(
        '--btp-theater-chat-w',
        `${chatWidth}px`
      );

      if (!document.getElementById(THEATER_STYLE_ID)) {
        const styleEl = document.createElement('style');
        styleEl.id = THEATER_STYLE_ID;
        styleEl.textContent = THEATER_FALLBACK_CSS;
        (document.head ?? document.documentElement).appendChild(styleEl);
      }
      document.documentElement.classList.add(THEATER_CLASS);
    } else {
      document.documentElement.classList.remove(THEATER_CLASS);
      document.documentElement.style.removeProperty('--btp-theater-chat-w');
      document.getElementById(THEATER_STYLE_ID)?.remove();
    }
  }

  /**
   * Disconnects observers, removes `#btp-player-host`, and restores native
   * Twitch `<video>` elements and overlays so playback can resume seamlessly.
   */
  public restoreNativePlayer(): void {
    this.stopSearch();
    if (this.theaterCheckTimer !== null) {
      window.clearTimeout(this.theaterCheckTimer);
      this.theaterCheckTimer = null;
    }
    this.setCssTheaterFallback(false);

    if (this.containerObserver) {
      this.containerObserver.disconnect();
      this.containerObserver = null;
    }

    if (this.pbpObserver) {
      this.pbpObserver.disconnect();
      this.pbpObserver = null;
    }
    document.getElementById(PBP_SUPPRESS_STYLE_ID)?.remove();

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    window.removeEventListener('resize', this.onWindowResize);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.onFullscreenChange);

    if (this.hostEl) {
      this.hostEl.remove();
      this.hostEl = null;
    }

    for (const [video, state] of this.suppressedVideos.entries()) {
      video.removeEventListener('play', state.onPlay);
      video.removeEventListener('loadstart', state.onMediaActivity);
      video.removeEventListener('loadedmetadata', state.onMediaActivity);
      if (state.originalTimeDescriptor) {
        try {
          Object.defineProperty(video, 'currentTime', state.originalTimeDescriptor);
        } catch {
          // Ignore descriptor restoration errors.
        }
      } else {
        try {
          delete (video as Partial<Record<'currentTime', unknown>>).currentTime;
        } catch {
          // Ignore delete errors on prototype properties.
        }
      }
      video.muted = state.wasMuted;
      video.volume = state.previousVolume;
      video.preload = state.previousPreload;
      video.style.opacity = state.previousOpacity;
      video.style.visibility = state.previousVisibility;
      video.style.pointerEvents = state.previousPointerEvents;
      video.removeAttribute(SUPPRESSED_ATTR);
      video.play().catch(() => {});
    }
    this.suppressedVideos.clear();
    this.virtualSuppressedTimeSeconds = null;

    for (const [overlay, state] of this.hiddenOverlays.entries()) {
      overlay.style.opacity = state.previousOpacity;
      overlay.style.visibility = state.previousVisibility;
      overlay.style.pointerEvents = state.previousPointerEvents;
      overlay.removeAttribute(HIDDEN_OVERLAY_ATTR);
    }
    this.hiddenOverlays.clear();

    this.resumeNativeTwitchController(this.containerEl);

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

  /**
   * Keeps suppressed native Twitch `<video>` elements aligned with our VOD
   * playback time (while keeping them paused, muted, and detached from network media)
   * and dispatches `timeupdate` so Twitch's native VOD chat sidebar advances alongside our player.
   */
  public syncSuppressedVideoTime(seconds: number): void {
    if (this.destroyed || !Number.isFinite(seconds) || seconds < 0) {
      return;
    }
    const prevVirtual = this.virtualSuppressedTimeSeconds;
    this.virtualSuppressedTimeSeconds = seconds;

    for (const [video, state] of this.suppressedVideos.entries()) {
      this.installVirtualTimeGetter(video, state);
      if (prevVirtual === null || Math.abs(prevVirtual - seconds) >= 0.8) {
        try {
          video.dispatchEvent(new Event('timeupdate'));
        } catch {
          // Ignore dispatch errors on detached video elements.
        }
      }
    }
  }

  private installVirtualTimeGetter(
    video: HTMLVideoElement,
    state: SuppressedVideoState
  ): void {
    if (Object.prototype.hasOwnProperty.call(video, 'currentTime')) {
      return;
    }
    const ownDesc = Object.getOwnPropertyDescriptor(video, 'currentTime');
    if (ownDesc) {
      state.originalTimeDescriptor = ownDesc;
    }
    const protoDesc = Object.getOwnPropertyDescriptor(
      HTMLMediaElement.prototype,
      'currentTime'
    );
    try {
      Object.defineProperty(video, 'currentTime', {
        configurable: true,
        get: () => {
          if (this.virtualSuppressedTimeSeconds !== null) {
            return this.virtualSuppressedTimeSeconds;
          }
          return protoDesc?.get ? protoDesc.get.call(video) : 0;
        },
        set: (val: number) => {
          if (Number.isFinite(val) && val >= 0) {
            this.virtualSuppressedTimeSeconds = val;
          }
          if (protoDesc?.set) {
            try {
              protoDesc.set.call(video, val);
            } catch {
              // Ignore native setter errors when media is detached.
            }
          }
        },
      });
    } catch {
      // Ignore environments where HTMLVideoElement properties are non-configurable.
    }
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
    hostEl.style.maxWidth = '100%';
    hostEl.style.maxHeight = '100%';
    hostEl.style.overflow = 'hidden';
    hostEl.style.boxSizing = 'border-box';
    hostEl.style.zIndex = '9999';
    hostEl.style.background = '#000';

    this.hostEl = hostEl;
    container.appendChild(hostEl);

    this.neutralizeContainerContents(container);
    this.setPbpSuppression(true);
    this.neutralizePbpVideos();

    this.containerObserver = new MutationObserver(() => {
      if (!this.destroyed && this.containerEl) {
        this.neutralizeContainerContents(this.containerEl);
      }
    });
    this.containerObserver.observe(container, { childList: true, subtree: true });

    const pbpTarget =
      document.querySelector<HTMLElement>(
        '.channel-root__right-column, [data-a-target="right-column-chat-bar"]'
      ) ?? document.body;
    if (pbpTarget) {
      this.pbpObserver = new MutationObserver((mutations) => {
        if (this.destroyed) {
          return;
        }
        for (const mutation of mutations) {
          for (const added of mutation.addedNodes) {
            if (added.nodeType !== Node.ELEMENT_NODE) {
              continue;
            }
            const elem = added as Element;
            if (
              elem.tagName.toLowerCase() === 'video' ||
              elem.matches(
                '[class*="picture-by-picture"], .pbyp-player-instance, [data-test-selector*="picture-by-picture"], [data-a-target*="picture-by-picture"], [data-test-selector*="pbyp"]'
              ) ||
              elem.querySelector('video') !== null
            ) {
              this.neutralizePbpVideos(pbpTarget);
              return;
            }
          }
        }
      });
      this.pbpObserver.observe(pbpTarget, { childList: true, subtree: true });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncHostBounds();
      });
      this.resizeObserver.observe(container);
      const outerWrapper = container.closest<HTMLElement>('.channel-root__player');
      if (outerWrapper && outerWrapper !== container) {
        this.resizeObserver.observe(outerWrapper);
      }
    }
    window.addEventListener('resize', this.onWindowResize);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.onFullscreenChange);
    this.syncHostBounds();

    this.onContainerReady(hostEl);
    return true;
  }

  private isHostFullscreen(): boolean {
    if (!this.hostEl) {
      return false;
    }
    const fsEl =
      document.fullscreenElement ??
      (document as Document & { webkitFullscreenElement?: Element | null })
        .webkitFullscreenElement ??
      null;
    if (fsEl && (fsEl === this.hostEl || fsEl.contains(this.hostEl))) {
      return true;
    }
    try {
      return this.hostEl.matches(':fullscreen');
    } catch {
      return false;
    }
  }

  /**
   * Clamps `#btp-player-host` to both horizontal and vertical visible bounds
   * in normal mode so the player never overflows vertically when the window is wide & short,
   * allowing `<video>` (`object-fit: contain`) to render clean pillarbox bars on the sides.
   */
  private syncHostBounds(): void {
    if (this.destroyed || !this.hostEl || !this.containerEl) {
      return;
    }

    const isFullscreen = this.isHostFullscreen();
    const isTheater =
      document.documentElement.classList.contains(THEATER_CLASS) ||
      this.isNativeTheaterActive();

    if (isFullscreen) {
      this.hostEl.style.width = '100vw';
      this.hostEl.style.height = '100vh';
      this.hostEl.style.maxWidth = 'none';
      this.hostEl.style.maxHeight = 'none';
      return;
    }

    if (isTheater) {
      this.hostEl.style.width = '100%';
      this.hostEl.style.height = '100%';
      this.hostEl.style.maxWidth = '100%';
      this.hostEl.style.maxHeight = '100%';
      return;
    }

    this.hostEl.style.maxWidth = '100%';
    this.hostEl.style.maxHeight = '100%';

    const candidates: number[] = [];
    if (this.containerEl.clientHeight > 0) {
      candidates.push(this.containerEl.clientHeight);
    }

    const persistentEl = this.containerEl.closest<HTMLElement>('.persistent-player');
    if (persistentEl && persistentEl.clientHeight > 0) {
      candidates.push(persistentEl.clientHeight);
    }

    const channelPlayerEl = this.containerEl.closest<HTMLElement>(
      '.channel-root__player'
    );
    if (channelPlayerEl && channelPlayerEl.clientHeight > 0) {
      candidates.push(channelPlayerEl.clientHeight);
    }

    const rect = this.containerEl.getBoundingClientRect();
    if (window.innerHeight > 0 && Number.isFinite(rect.top)) {
      const visibleViewportHeight = Math.max(
        200,
        Math.floor(window.innerHeight - Math.max(0, rect.top))
      );
      candidates.push(visibleViewportHeight);
    }

    this.hostEl.style.width = '100%';
    if (candidates.length > 0) {
      const clampedHeight = Math.max(180, Math.floor(Math.min(...candidates)));
      this.hostEl.style.height = `${clampedHeight}px`;
    } else {
      this.hostEl.style.height = '100%';
    }
  }

  private setPbpSuppression(enabled: boolean): void {
    if (enabled) {
      if (!document.getElementById(PBP_SUPPRESS_STYLE_ID)) {
        const styleEl = document.createElement('style');
        styleEl.id = PBP_SUPPRESS_STYLE_ID;
        styleEl.textContent = PBP_SUPPRESS_CSS;
        (document.head ?? document.documentElement).appendChild(styleEl);
      }
      return;
    }
    document.getElementById(PBP_SUPPRESS_STYLE_ID)?.remove();
  }

  private neutralizePbpVideos(root: ParentNode = document): void {
    const videos = root.querySelectorAll<HTMLVideoElement>(PBP_VIDEO_SELECTORS);
    for (const video of videos) {
      if (this.hostEl && this.hostEl.contains(video)) {
        continue;
      }
      this.suppressVideo(video);
    }
  }

  private neutralizeContainerContents(container: HTMLElement): void {
    this.pauseNativeTwitchController(container);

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

  private findNativePlayPauseButton(
    container: HTMLElement | null
  ): HTMLButtonElement | null {
    const scope: ParentNode = container ?? document;
    for (const selector of NATIVE_PLAY_PAUSE_BUTTON_SELECTORS) {
      const btn = scope.querySelector<HTMLButtonElement>(selector);
      if (btn && (!this.hostEl || !this.hostEl.contains(btn))) {
        return btn;
      }
    }
    return null;
  }

  private pauseNativeTwitchController(container: HTMLElement | null): void {
    const now = Date.now();
    if (now - this.lastNativePauseClickAtMs < 400) {
      return;
    }
    const btn = this.findNativePlayPauseButton(container);
    if (!btn) {
      return;
    }
    const playerState = btn.getAttribute('data-a-player-state')?.toLowerCase();
    const ariaLabel = btn.getAttribute('aria-label')?.toLowerCase() ?? '';
    const isPlaying =
      playerState === 'playing' ||
      (!playerState && (ariaLabel.includes('pausa') || ariaLabel.includes('pause')));
    if (isPlaying) {
      this.lastNativePauseClickAtMs = now;
      try {
        btn.click();
      } catch {
        // Ignore click failures on detached native controls.
      }
    }
  }

  private resumeNativeTwitchController(container: HTMLElement | null): void {
    const btn = this.findNativePlayPauseButton(container);
    if (!btn) {
      return;
    }
    const playerState = btn.getAttribute('data-a-player-state')?.toLowerCase();
    const ariaLabel = btn.getAttribute('aria-label')?.toLowerCase() ?? '';
    const isPaused =
      playerState === 'paused' ||
      (!playerState && (ariaLabel.includes('riproduci') || ariaLabel.includes('play')));
    if (isPaused) {
      try {
        btn.click();
      } catch {
        // Ignore click failures on detached native controls.
      }
    }
  }

  private detachVideoMedia(video: HTMLVideoElement): void {
    const hasSrc = Boolean(video.getAttribute('src'));
    const hasSrcObject =
      'srcObject' in video &&
      (video as HTMLVideoElement & { srcObject: MediaProvider | null }).srcObject !== null;
    if (!hasSrc && !hasSrcObject) {
      return;
    }
    try {
      video.pause();
    } catch {
      // Ignore pause errors if media element is not ready.
    }
    try {
      if (hasSrc) {
        video.removeAttribute('src');
      }
      if (hasSrcObject) {
        (video as HTMLVideoElement & { srcObject: MediaProvider | null }).srcObject = null;
      }
      if (typeof video.load === 'function') {
        video.load();
      }
    } catch {
      // Ignore load/detach errors in restricted or synthetic DOM environments.
    }
  }

  private suppressVideo(video: HTMLVideoElement): void {
    if (!this.suppressedVideos.has(video)) {
      const onPlay = (): void => {
        if (this.destroyed) {
          return;
        }
        this.pauseNativeTwitchController(this.containerEl);
        try {
          video.pause();
        } catch {
          // Ignore pause failures on detached media elements.
        }
        this.detachVideoMedia(video);
      };

      const onMediaActivity = (): void => {
        if (this.destroyed) {
          return;
        }
        this.pauseNativeTwitchController(this.containerEl);
        this.detachVideoMedia(video);
      };

      this.suppressedVideos.set(video, {
        wasMuted: video.muted,
        previousVolume: video.volume,
        previousPreload: video.preload,
        previousOpacity: video.style.opacity,
        previousVisibility: video.style.visibility,
        previousPointerEvents: video.style.pointerEvents,
        onPlay,
        onMediaActivity,
      });

      video.addEventListener('play', onPlay);
      video.addEventListener('loadstart', onMediaActivity);
      video.addEventListener('loadedmetadata', onMediaActivity);
    }

    try {
      video.pause();
    } catch {
      // Ignore pause errors if media element is not ready.
    }
    video.muted = true;
    video.volume = 0;
    video.preload = 'none';
    this.detachVideoMedia(video);
    video.style.opacity = '0';
    video.style.visibility = 'hidden';
    video.style.pointerEvents = 'none';
    video.setAttribute(SUPPRESSED_ATTR, 'true');
  }

  private hideOverlayElement(element: HTMLElement): void {
    if (!this.hiddenOverlays.has(element)) {
      this.hiddenOverlays.set(element, {
        previousOpacity: element.style.opacity,
        previousVisibility: element.style.visibility,
        previousPointerEvents: element.style.pointerEvents,
      });
    }
    element.style.opacity = '0';
    element.style.visibility = 'hidden';
    element.style.pointerEvents = 'none';
    element.setAttribute(HIDDEN_OVERLAY_ATTR, 'true');
  }
}
