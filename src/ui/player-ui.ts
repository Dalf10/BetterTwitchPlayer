import {
  BUFFER_PROFILES,
  buildThemePalette,
  CHAT_POSITION_LABELS,
  CHAT_STYLE_LABELS,
  LIVE_EDGE_SNAP_THRESHOLD_MS,
} from '../shared/constants';
import type {
  BufferProfile,
  ChatMessage,
  ChatOverlayPosition,
  ChatOverlayStyle,
  PlaybackMode,
  PlayerSettings,
  PlayerStats,
  QualityLevel,
  TimelinePreviewFrame,
  TimelineState,
} from '../shared/types';
import { ChatOverlay } from './chat-overlay';
import { PLAYER_STYLES } from './styles';
import { formatDuration, formatRelativeOffset, HybridTimeline } from './timeline';

export interface PlayerUICallbacks {
  onTogglePlay: () => void;
  onSeekEpoch: (epochMs: number) => void;
  onSeekRelative: (deltaSeconds: number) => void;
  onGoLive: () => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
  onSpeedChange: (rate: number) => void;
  onQualityChange: (levelIndex: number) => void;
  onBufferProfileChange: (profile: BufferProfile) => void;
  onStatsToggle: (showStats: boolean) => void;
  onPipToggle?: () => void;
  onSettingsPatch?: (partial: Partial<PlayerSettings>) => void;
  onBoostPreview?: (volumeBoost: number) => void;
  onTheaterToggle: () => void;
  onRestoreNative?: () => void;
  onCssFullscreenChange?: (active: boolean) => void;
  onRetry: () => void;
}

type PopoverKind = 'quality' | 'gear';
type GearPanelView = 'main' | 'speed' | 'profile' | 'audio' | 'chat' | 'quality';

const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const BUFFER_PROFILE_ORDER: BufferProfile[] = ['ultra-low', 'balanced', 'smooth'];
const IDLE_HIDE_DELAY_MS = 2500;
const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_PATHS = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
  volumeHigh:
    'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z',
  volumeMuted:
    'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z',
  speed:
    'M20.38 8.57l-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83z',
  quality:
    'M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h5v2h8v-2h5c1.1 0 1.99-.9 1.99-2L23 5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z',
  gear:
    'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
  profile:
    'M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3zm-1 14l-3.5-3.5 1.41-1.41L11 13.17l4.59-4.59L17 10l-6 6z',
  audio:
    'M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z',
  chat:
    'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z',
  stats:
    'M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z',
  pip:
    'M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z',
  theater:
    'M19 6H5c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 10H5V8h14v8z',
  fullscreenEnter:
    'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z',
  fullscreenExit:
    'M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z',
  restoreNative:
    'M12 5V2L8 6l4 4V7c3.31 0 6 2.69 6 6 0 2.97-2.17 5.43-5 5.91v2.02c3.95-.49 7-3.85 7-7.93 0-4.42-3.58-8-8-8zm-6 8c0-1.65.67-3.15 1.76-4.24L6.34 7.34A7.963 7.963 0 0 0 4 13c0 4.08 3.05 7.44 7 7.93v-2.02c-2.83-.48-5-2.94-5-5.91z',
  chevronRight: 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
  chevronLeft: 'M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z',
} as const;

function createSvgIcon(pathData: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

function setSvgPath(svg: SVGSVGElement, pathData: string): void {
  const path = svg.querySelector('path');
  if (path) {
    path.setAttribute('d', pathData);
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as HTMLElement;
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
  }
  if (el.isContentEditable) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const editable = el.getAttribute('contenteditable');
    if (editable === '' || editable === 'true' || editable === 'plaintext-only') {
      return true;
    }
  }
  return false;
}

function formatModeLabel(mode: PlaybackMode): string {
  switch (mode) {
    case 'live':
      return 'LIVE';
    case 'local-dvr':
      return 'Buffer locale';
    case 'vod-dvr':
      return 'VOD Live';
  }
}

/**
 * Shadow DOM player UI controller with hybrid scrubber, clean essential bar,
 * unified gear context menu, persistent PiP toggle, stats overlay, and keyboard shortcuts.
 */
export class PlayerUI {
  private readonly hostElement: HTMLElement;
  private readonly callbacks: PlayerUICallbacks;
  private readonly shadow: ShadowRoot;

  private readonly rootEl: HTMLDivElement;
  private readonly videoEl: HTMLVideoElement;
  private readonly videoSlotEl: HTMLSlotElement;
  private readonly clickSurfaceEl: HTMLDivElement;
  private readonly pipBannerEl: HTMLDivElement;
  private readonly chatLayerEl: HTMLDivElement;
  private readonly chatOverlay: ChatOverlay;
  private readonly centerHudEl: HTMLDivElement;
  private readonly centerHudIcon: SVGSVGElement;
  private readonly spinnerEl: HTMLDivElement;
  private readonly errorOverlayEl: HTMLDivElement;
  private readonly errorMessageEl: HTMLDivElement;
  private readonly controlsBarEl: HTMLDivElement;

  private readonly playPauseBtn: HTMLButtonElement;
  private readonly playPauseIcon: SVGSVGElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly muteIcon: SVGSVGElement;
  private readonly volumeSlider: HTMLInputElement;
  private readonly livePillBtn: HTMLButtonElement;
  private readonly livePillText: HTMLSpanElement;
  private readonly timeDisplayEl: HTMLSpanElement;

  private readonly qualityBtn: HTMLButtonElement;
  private readonly qualityBtnLabel: HTMLSpanElement;
  private readonly qualityPopover: HTMLDivElement;

  private readonly gearBtn: HTMLButtonElement;
  private readonly gearPopover: HTMLDivElement;
  private gearView: GearPanelView = 'main';
  /** Web App only: the extension never enables it, so its UI is unchanged. */
  private webMode = false;

  private readonly pipBtn: HTMLButtonElement;
  private readonly theaterBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly fullscreenIcon: SVGSVGElement;

  private readonly statsPanelEl: HTMLDivElement;
  private readonly adSwapToastEl: HTMLDivElement;
  private readonly adSwapCountdownEl: HTMLSpanElement;
  private adSwapEndsAtMs: number | null = null;
  private adSwapCountdownTimer: ReturnType<typeof setInterval> | null = null;
  private readonly statsValueEls: {
    mode: HTMLSpanElement;
    buffer: HTMLSpanElement;
    latency: HTMLSpanElement;
    sync: HTMLSpanElement;
    seek: HTMLSpanElement;
    stalls: HTMLSpanElement;
    dvrMemory: HTMLSpanElement;
    droppedFrames: HTMLSpanElement;
    bandwidth: HTMLSpanElement;
    resolutionFps: HTMLSpanElement;
  };

  private readonly timeline: HybridTimeline;

  private settings: PlayerSettings;
  private lastActiveChatOverlayStyle: Exclude<ChatOverlayStyle, 'off'> = 'glass';
  private levels: QualityLevel[] = [];
  private currentLevel = -1;
  private currentRate = 1;
  private isPaused = false;
  private isStandaloneVod = false;
  private pendingVodTimeline: TimelineState | null = null;
  private isPipActive = false;
  private isCssFullscreen = false;
  private touchOpenedIdleControls = false;
  private hasError = false;
  private isHoveringControls = false;
  private openPopover: PopoverKind | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private hudTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(
    hostElement: HTMLElement,
    callbacks: PlayerUICallbacks,
    initialSettings: PlayerSettings,
    separateVideo = false
  ) {
    this.hostElement = hostElement;
    this.callbacks = callbacks;
    this.settings = { ...initialSettings };
    if (this.settings.chatOverlayStyle !== 'off') {
      this.lastActiveChatOverlayStyle = this.settings.chatOverlayStyle;
    }

    // Keep the extension video in the normal document tree. Only the controls
    // need style isolation. Both layers share the fullscreen host.
    const controlsHost = separateVideo ? document.createElement('div') : hostElement;
    if (separateVideo) {
      controlsHost.style.cssText = 'position:absolute;inset:0;z-index:1';
    }
    this.shadow = controlsHost.shadowRoot ?? controlsHost.attachShadow({ mode: 'open' });
    this.shadow.replaceChildren();

    const styleEl = document.createElement('style');
    styleEl.textContent = PLAYER_STYLES;
    this.shadow.appendChild(styleEl);

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'btp-root';

    if (separateVideo) this.rootEl.classList.add('btp-overlay-controls');
    this.videoEl = document.createElement('video');
    this.videoEl.className = 'btp-video';
    if (!separateVideo) this.videoEl.setAttribute('slot', 'video');
    this.videoEl.playsInline = true;
    this.videoEl.autoplay = true;
    this.videoEl.volume = this.settings.volume;
    this.videoEl.muted = this.settings.muted;
    this.videoEl.style.position = 'absolute';
    this.videoEl.style.inset = '0';
    this.videoEl.style.width = '100%';
    this.videoEl.style.height = '100%';
    this.videoEl.style.maxWidth = '100%';
    this.videoEl.style.maxHeight = '100%';
    this.videoEl.style.objectFit = 'contain';
    this.videoEl.style.background = '#000';
    this.videoEl.style.display = 'block';
    this.hostElement.appendChild(this.videoEl);
    if (separateVideo) this.hostElement.appendChild(controlsHost);

    this.videoSlotEl = document.createElement('slot');
    this.videoSlotEl.name = 'video';
    this.videoSlotEl.className = 'btp-video-slot';

    this.clickSurfaceEl = document.createElement('div');
    this.clickSurfaceEl.className = 'btp-click-surface';

    // PiP active placeholder banner shown inside main tab while video is popped out
    this.pipBannerEl = document.createElement('div');
    this.pipBannerEl.className = 'btp-pip-banner';
    const pipBannerLabel = document.createElement('span');
    pipBannerLabel.textContent = 'Riproduzione in corso in Picture-in-Picture';
    const pipBannerBtn = document.createElement('button');
    pipBannerBtn.type = 'button';
    pipBannerBtn.className = 'btp-pip-banner-btn';
    pipBannerBtn.textContent = 'Riporta qui';
    pipBannerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handlePipButtonClick();
    });
    this.pipBannerEl.append(pipBannerLabel, pipBannerBtn);

    this.chatLayerEl = document.createElement('div');
    this.chatLayerEl.className = 'btp-chat-layer';
    this.chatOverlay = new ChatOverlay(
      this.chatLayerEl,
      this.settings,
      (partial) => this.applyLocalSettingsPatch(partial)
    );

    // Center HUD flash
    this.centerHudEl = document.createElement('div');
    this.centerHudEl.className = 'btp-center-hud';
    this.centerHudIcon = createSvgIcon(ICON_PATHS.play);
    this.centerHudEl.appendChild(this.centerHudIcon);

    // Loading spinner
    this.spinnerEl = document.createElement('div');
    this.spinnerEl.className = 'btp-spinner-wrap';
    const spinnerCircle = document.createElement('div');
    spinnerCircle.className = 'btp-spinner';
    this.spinnerEl.appendChild(spinnerCircle);

    // Error banner
    this.errorOverlayEl = document.createElement('div');
    this.errorOverlayEl.className = 'btp-error-overlay';
    const errorCard = document.createElement('div');
    errorCard.className = 'btp-error-card';

    const errorTitle = document.createElement('div');
    errorTitle.className = 'btp-error-title';
    errorTitle.textContent = 'Errore di riproduzione';

    this.errorMessageEl = document.createElement('div');
    this.errorMessageEl.className = 'btp-error-message';

    const errorActions = document.createElement('div');
    errorActions.className = 'btp-error-actions';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btp-btn-primary';
    retryBtn.textContent = 'Riprova';
    retryBtn.addEventListener('click', () => this.callbacks.onRetry());

    errorActions.appendChild(retryBtn);
    if (typeof this.callbacks.onRestoreNative === 'function') {
      const errorRestoreBtn = document.createElement('button');
      errorRestoreBtn.type = 'button';
      errorRestoreBtn.className = 'btp-btn-secondary';
      errorRestoreBtn.textContent = 'Player originale';
      errorRestoreBtn.addEventListener('click', () => this.callbacks.onRestoreNative?.());
      errorActions.appendChild(errorRestoreBtn);
    }
    errorCard.append(errorTitle, this.errorMessageEl, errorActions);
    this.errorOverlayEl.appendChild(errorCard);

    // Top-left stats panel
    this.statsPanelEl = document.createElement('div');
    this.statsPanelEl.className = 'btp-stats-panel';
    const statsHeader = document.createElement('div');
    statsHeader.className = 'btp-stats-header';
    statsHeader.textContent = 'Statistiche';
    const statsGrid = document.createElement('div');
    statsGrid.className = 'btp-stats-grid';

    const createStatRow = (label: string): HTMLSpanElement => {
      const labelEl = document.createElement('span');
      labelEl.className = 'btp-stats-label';
      labelEl.textContent = label;
      const valueEl = document.createElement('span');
      valueEl.className = 'btp-stats-value';
      valueEl.textContent = '—';
      statsGrid.append(labelEl, valueEl);
      return valueEl;
    };

    this.statsValueEls = {
      mode: createStatRow('Modalità'),
      buffer: createStatRow('Buffer video / HLS'),
      latency: createStatRow('Latenza PDT / HLS'),
      sync: createStatRow('Δ sync / velocità'),
      seek: createStatRow('Seek iniziale'),
      stalls: createStatRow('Waiting / stalled (30s)'),
      dvrMemory: createStatRow('Memoria DVR'),
      droppedFrames: createStatRow('Frame persi'),
      bandwidth: createStatRow('Banda'),
      resolutionFps: createStatRow('Risoluzione'),
    };
    this.statsPanelEl.append(statsHeader, statsGrid);

    // Top-right Ad-Swap active mini toast
    this.adSwapToastEl = document.createElement('div');
    this.adSwapToastEl.className = 'btp-adswap-toast';
    this.adSwapToastEl.setAttribute('role', 'status');
    this.adSwapToastEl.setAttribute('aria-live', 'polite');
    const adSwapDotEl = document.createElement('span');
    adSwapDotEl.className = 'btp-adswap-dot';
    const adSwapTextEl = document.createElement('span');
    adSwapTextEl.textContent = 'Ad-Swap attivo · Sostituzione pubblicità';
    this.adSwapCountdownEl = document.createElement('span');
    this.adSwapCountdownEl.className = 'btp-adswap-countdown';
    this.adSwapToastEl.append(adSwapDotEl, adSwapTextEl, this.adSwapCountdownEl);

    // Bottom controls bar
    this.controlsBarEl = document.createElement('div');
    this.controlsBarEl.className = 'btp-controls-bar';

    const timelineHost = document.createElement('div');
    timelineHost.className = 'btp-timeline-host';
    this.timeline = new HybridTimeline(timelineHost, (epochMs) => {
      this.callbacks.onSeekEpoch(epochMs);
    });

    const controlsRow = document.createElement('div');
    controlsRow.className = 'btp-controls-row';

    // Left controls (fundamental playback controls)
    const leftGroup = document.createElement('div');
    leftGroup.className = 'btp-controls-left';

    this.playPauseBtn = document.createElement('button');
    this.playPauseBtn.type = 'button';
    this.playPauseBtn.className = 'btp-icon-btn';
    this.playPauseBtn.title = 'Play / Pausa (Spazio)';
    this.playPauseBtn.setAttribute('aria-label', 'Play / Pausa');
    this.playPauseIcon = createSvgIcon(ICON_PATHS.pause);
    this.playPauseBtn.appendChild(this.playPauseIcon);
    this.playPauseBtn.addEventListener('click', () => {
      this.callbacks.onTogglePlay();
      this.flashCenterHud(this.isPaused ? 'play' : 'pause');
    });

    const back10Btn = document.createElement('button');
    back10Btn.type = 'button';
    back10Btn.className = 'btp-icon-btn btp-seek-btn';
    back10Btn.textContent = '-10s';
    back10Btn.title = 'Indietro 10s (J / Freccia sinistra)';
    back10Btn.setAttribute('aria-label', 'Indietro 10 secondi');
    back10Btn.addEventListener('click', () => this.callbacks.onSeekRelative(-10));

    const fwd10Btn = document.createElement('button');
    fwd10Btn.type = 'button';
    fwd10Btn.className = 'btp-icon-btn btp-seek-btn';
    fwd10Btn.textContent = '+10s';
    fwd10Btn.title = 'Avanti 10s (L / Freccia destra)';
    fwd10Btn.setAttribute('aria-label', 'Avanti 10 secondi');
    fwd10Btn.addEventListener('click', () => this.callbacks.onSeekRelative(10));

    // Volume cluster
    const volumeGroup = document.createElement('div');
    volumeGroup.className = 'btp-volume-group';

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'btp-icon-btn';
    this.muteBtn.title = 'Muto (M)';
    this.muteBtn.setAttribute('aria-label', 'Muto');
    this.muteIcon = createSvgIcon(ICON_PATHS.volumeHigh);
    this.muteBtn.appendChild(this.muteIcon);
    this.muteBtn.addEventListener('click', () => this.callbacks.onMuteToggle());

    this.volumeSlider = document.createElement('input');
    this.volumeSlider.type = 'range';
    this.volumeSlider.className = 'btp-volume-slider';
    this.volumeSlider.min = '0';
    this.volumeSlider.max = '1';
    this.volumeSlider.step = '0.01';
    this.volumeSlider.value = String(this.settings.muted ? 0 : this.settings.volume);
    this.volumeSlider.setAttribute('aria-label', 'Volume');
    this.volumeSlider.addEventListener('input', () => {
      const vol = Number(this.volumeSlider.value);
      this.videoEl.volume = vol;
      if (vol > 0 && this.videoEl.muted) {
        this.videoEl.muted = false;
      }
      this.syncVolumeUI(vol, this.videoEl.muted);
    });
    this.volumeSlider.addEventListener('change', () => {
      this.callbacks.onVolumeChange(Number(this.volumeSlider.value));
    });

    volumeGroup.append(this.muteBtn, this.volumeSlider);

    // Live / Torna Live status pill
    this.livePillBtn = document.createElement('button');
    this.livePillBtn.type = 'button';
    this.livePillBtn.className = 'btp-live-pill btp-is-live';
    this.livePillBtn.title = 'TORNA LIVE';
    const liveDot = document.createElement('span');
    liveDot.className = 'btp-live-dot';
    this.livePillText = document.createElement('span');
    this.livePillText.textContent = 'LIVE';
    this.livePillBtn.append(liveDot, this.livePillText);
    this.livePillBtn.addEventListener('click', () => {
      if (!this.isStandaloneVod) {
        this.callbacks.onGoLive();
      }
    });

    this.timeDisplayEl = document.createElement('span');
    this.timeDisplayEl.className = 'btp-time-display';
    this.timeDisplayEl.textContent = '00:00';

    leftGroup.append(
      this.playPauseBtn,
      back10Btn,
      fwd10Btn,
      volumeGroup,
      this.livePillBtn,
      this.timeDisplayEl
    );

    // Right controls (minimalist: Quality, Gear Settings, PiP, Theater, Fullscreen)
    const rightGroup = document.createElement('div');
    rightGroup.className = 'btp-controls-right';

    // Quality menu
    const qualityAnchor = document.createElement('div');
    qualityAnchor.className = 'btp-menu-anchor';
    this.qualityBtn = document.createElement('button');
    this.qualityBtn.type = 'button';
    this.qualityBtn.className = 'btp-text-btn';
    this.qualityBtn.title = 'Qualità';
    this.qualityBtn.setAttribute('aria-label', 'Qualità');
    this.qualityBtnLabel = document.createElement('span');
    this.qualityBtnLabel.className = 'btp-btn-label';
    this.qualityBtnLabel.textContent = 'Auto';
    this.qualityBtn.append(createSvgIcon(ICON_PATHS.quality), this.qualityBtnLabel);
    this.qualityBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePopover('quality');
    });
    this.qualityPopover = document.createElement('div');
    this.qualityPopover.className = 'btp-popover';
    this.renderQualityMenu();
    qualityAnchor.append(this.qualityBtn, this.qualityPopover);

    // Unified Gear context menu (Speed, Buffer Profile, Audio Boost/Compressor, Chat, Stats, Native Player)
    const gearAnchor = document.createElement('div');
    gearAnchor.className = 'btp-menu-anchor';
    this.gearBtn = document.createElement('button');
    this.gearBtn.type = 'button';
    this.gearBtn.className = 'btp-icon-btn';
    this.gearBtn.title = 'Impostazioni';
    this.gearBtn.setAttribute('aria-label', 'Impostazioni');
    this.gearBtn.appendChild(createSvgIcon(ICON_PATHS.gear));
    this.gearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.gearView = 'main';
      this.renderGearPopover();
      this.togglePopover('gear');
    });
    this.gearPopover = document.createElement('div');
    this.gearPopover.className = 'btp-popover btp-gear-popover';
    this.renderGearPopover();
    gearAnchor.append(this.gearBtn, this.gearPopover);

    // Persistent Picture-in-Picture toggle
    this.pipBtn = document.createElement('button');
    this.pipBtn.type = 'button';
    this.pipBtn.className = 'btp-icon-btn';
    this.pipBtn.title = 'Picture-in-Picture (P)';
    this.pipBtn.setAttribute('aria-label', 'Picture-in-Picture');
    this.pipBtn.appendChild(createSvgIcon(ICON_PATHS.pip));
    this.pipBtn.addEventListener('click', () => this.handlePipButtonClick());

    // Theater toggle
    this.theaterBtn = document.createElement('button');
    this.theaterBtn.type = 'button';
    this.theaterBtn.className = 'btp-icon-btn';
    this.theaterBtn.title = 'Modalità Teatro (T)';
    this.theaterBtn.setAttribute('aria-label', 'Modalità Teatro');
    this.theaterBtn.appendChild(createSvgIcon(ICON_PATHS.theater));
    this.theaterBtn.addEventListener('click', () => this.callbacks.onTheaterToggle());

    // Fullscreen toggle
    this.fullscreenBtn = document.createElement('button');
    this.fullscreenBtn.type = 'button';
    this.fullscreenBtn.className = 'btp-icon-btn';
    this.fullscreenBtn.title = 'Schermo intero (F)';
    this.fullscreenBtn.setAttribute('aria-label', 'Schermo intero');
    this.fullscreenIcon = createSvgIcon(ICON_PATHS.fullscreenEnter);
    this.fullscreenBtn.appendChild(this.fullscreenIcon);
    this.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());

    rightGroup.append(
      qualityAnchor,
      gearAnchor,
      this.pipBtn,
      this.theaterBtn,
      this.fullscreenBtn
    );

    controlsRow.append(leftGroup, rightGroup);
    this.controlsBarEl.append(timelineHost, controlsRow);

    this.rootEl.append(
      ...(separateVideo ? [] : [this.videoSlotEl]),
      this.clickSurfaceEl,
      this.pipBannerEl,
      this.chatLayerEl,
      this.centerHudEl,
      this.spinnerEl,
      this.statsPanelEl,
      this.adSwapToastEl,
      this.controlsBarEl,
      this.errorOverlayEl
    );

    this.shadow.appendChild(this.rootEl);

    this.applyThemePalette();
    this.applySettingsToUI();
    this.bindEvents();
    this.resetIdleTimer();
  }

  private bindEvents(): void {
    this.clickSurfaceEl.addEventListener('pointerdown', this.handleSurfacePointerDown);
    this.clickSurfaceEl.addEventListener('click', this.handleSurfaceClick);
    this.clickSurfaceEl.addEventListener('dblclick', this.handleSurfaceDoubleClick);

    this.controlsBarEl.addEventListener('pointerenter', this.handleControlsEnter);
    this.controlsBarEl.addEventListener('pointerleave', this.handleControlsLeave);

    this.rootEl.addEventListener('pointermove', this.handleUserActivity);
    this.rootEl.addEventListener('pointerdown', this.handleUserActivity);
    this.rootEl.addEventListener('click', this.handleRootClick);

    this.videoEl.addEventListener('play', this.handleVideoPlayState);
    this.videoEl.addEventListener('pause', this.handleVideoPlayState);
    this.videoEl.addEventListener('volumechange', this.handleVideoVolumeChange);

    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.handleFullscreenChange);
    document.addEventListener('click', this.handleDocumentClick);
    window.addEventListener('keydown', this.handleKeyDown, true);
  }

  private readonly handleSurfacePointerDown = (e: PointerEvent): void => {
    this.touchOpenedIdleControls =
      e.pointerType === 'touch' && this.rootEl.classList.contains('btp-idle');
  };

  private readonly handleSurfaceClick = (): void => {
    if (this.openPopover !== null) {
      this.closePopovers();
      this.touchOpenedIdleControls = false;
      return;
    }
    if (this.touchOpenedIdleControls) {
      this.touchOpenedIdleControls = false;
      this.handleUserActivity();
      return;
    }
    this.callbacks.onTogglePlay();
    this.flashCenterHud(this.isPaused ? 'play' : 'pause');
  };

  private readonly handleSurfaceDoubleClick = (): void => {
    this.toggleFullscreen();
  };

  private readonly handleControlsEnter = (): void => {
    this.isHoveringControls = true;
    this.showControls();
  };

  private readonly handleControlsLeave = (): void => {
    this.isHoveringControls = false;
    this.resetIdleTimer();
  };

  private readonly handleUserActivity = (): void => {
    this.showControls();
    this.resetIdleTimer();
  };

  private readonly handleRootClick = (e: MouseEvent): void => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const insidePopover = path.some(
      (node) => node instanceof HTMLElement && node.classList.contains('btp-menu-anchor')
    );
    if (!insidePopover) {
      this.closePopovers();
    }
  };

  private readonly handleDocumentClick = (e: MouseEvent): void => {
    if (this.openPopover === null) {
      return;
    }
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (!path.includes(this.rootEl)) {
      this.closePopovers();
    }
  };

  private readonly handleVideoPlayState = (): void => {
    this.isPaused = this.videoEl.paused;
    this.updatePlayPauseButton();
    if (this.isPaused) {
      this.showControls();
      this.clearIdleTimer();
    } else {
      this.resetIdleTimer();
    }
  };

  private readonly handleVideoVolumeChange = (): void => {
    this.syncVolumeUI(this.videoEl.volume, this.videoEl.muted);
  };

  private isNativeFullscreen(): boolean {
    const fsEl =
      document.fullscreenElement ??
      (document as Document & { webkitFullscreenElement?: Element | null })
        .webkitFullscreenElement ??
      null;
    return Boolean(
      fsEl && (fsEl === this.hostElement || fsEl.contains(this.hostElement))
    );
  }

  private syncFullscreenState(): void {
    const isFs = this.isNativeFullscreen() || this.isCssFullscreen;
    this.rootEl.classList.toggle('btp-fullscreen', isFs);
    setSvgPath(
      this.fullscreenIcon,
      isFs ? ICON_PATHS.fullscreenExit : ICON_PATHS.fullscreenEnter
    );
    this.chatOverlay.setFullscreen(isFs || this.isPipActive);
  }

  private readonly handleFullscreenChange = (): void => {
    this.syncFullscreenState();
  };

  private handlePipButtonClick(): void {
    if (this.callbacks.onPipToggle) {
      this.callbacks.onPipToggle();
      return;
    }
    // Fallback to standard video Picture-in-Picture API if no custom callback provided
    if (typeof document !== 'undefined' && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    } else if (typeof this.videoEl.requestPictureInPicture === 'function') {
      void this.videoEl.requestPictureInPicture().catch(() => {});
    }
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (this.destroyed) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }

    const composedFirst = typeof e.composedPath === 'function' ? e.composedPath()[0] : null;
    if (
      isEditableElement(e.target) ||
      isEditableElement(document.activeElement) ||
      isEditableElement(composedFirst)
    ) {
      return;
    }

    const key = e.key;
    if (key === 'Escape') {
      if (this.openPopover !== null) {
        this.closePopovers();
        return;
      }
      if (this.isCssFullscreen) {
        e.preventDefault();
        this.setCssFullscreen(false);
        return;
      }
    }

    if (key === ' ' || e.code === 'Space' || key === 'k' || key === 'K') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.callbacks.onTogglePlay();
      this.flashCenterHud(this.isPaused ? 'play' : 'pause');
      this.handleUserActivity();
    } else if (key === 'ArrowLeft' || key === 'j' || key === 'J') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.callbacks.onSeekRelative(-10);
      this.handleUserActivity();
    } else if (key === 'ArrowRight' || key === 'l' || key === 'L') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.callbacks.onSeekRelative(10);
      this.handleUserActivity();
    } else if (key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const base = this.videoEl.muted ? 0 : this.settings.volume;
      const nextVol = Math.round(Math.min(1, Math.max(0, base + 0.05)) * 100) / 100;
      this.settings.volume = nextVol;
      this.settings.muted = false;
      this.videoEl.volume = nextVol;
      this.videoEl.muted = false;
      this.syncVolumeUI(nextVol, false);
      this.callbacks.onVolumeChange(nextVol);
      this.handleUserActivity();
    } else if (key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const base = this.videoEl.muted ? 0 : this.settings.volume;
      const nextVol = Math.round(Math.min(1, Math.max(0, base - 0.05)) * 100) / 100;
      this.settings.volume = nextVol;
      this.videoEl.volume = nextVol;
      this.syncVolumeUI(nextVol, this.settings.muted);
      this.callbacks.onVolumeChange(nextVol);
      this.handleUserActivity();
    } else if (key === 'm' || key === 'M') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.callbacks.onMuteToggle();
      this.handleUserActivity();
    } else if (key === 'f' || key === 'F') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.toggleFullscreen();
      this.handleUserActivity();
    } else if (key === 't' || key === 'T') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.callbacks.onTheaterToggle();
      this.handleUserActivity();
    } else if (key === 'p' || key === 'P') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.handlePipButtonClick();
      this.handleUserActivity();
    } else if (key === 's' || key === 'S') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.toggleStats();
      this.handleUserActivity();
    } else if (key === 'c' || key === 'C') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.toggleChatOverlay();
      this.handleUserActivity();
    } else if (key === '.') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.stepPlaybackSpeed(1);
      this.handleUserActivity();
    } else if (key === ',') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.stepPlaybackSpeed(-1);
      this.handleUserActivity();
    }
  };

  private stepPlaybackSpeed(direction: 1 | -1): void {
    let nextRate: number = this.currentRate;
    if (direction > 0) {
      const found = PLAYBACK_SPEEDS.find((rate) => rate > this.currentRate + 0.001);
      nextRate = found ?? PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1];
    } else {
      let found: number | undefined;
      for (let i = PLAYBACK_SPEEDS.length - 1; i >= 0; i--) {
        if (PLAYBACK_SPEEDS[i] < this.currentRate - 0.001) {
          found = PLAYBACK_SPEEDS[i];
          break;
        }
      }
      nextRate = found ?? PLAYBACK_SPEEDS[0];
    }

    if (Math.abs(nextRate - this.currentRate) < 0.001) {
      return;
    }

    this.currentRate = nextRate;
    if (this.openPopover === 'gear') {
      this.renderGearPopover();
    }
    this.callbacks.onSpeedChange(nextRate);
  }

  private toggleChatOverlay(): void {
    if (this.settings.chatOverlayStyle !== 'off') {
      this.lastActiveChatOverlayStyle = this.settings.chatOverlayStyle;
      this.applyLocalSettingsPatch({ chatOverlayStyle: 'off' });
    } else {
      this.applyLocalSettingsPatch({
        chatOverlayStyle: this.lastActiveChatOverlayStyle,
      });
    }
  }

  private toggleStats(): void {
    const next = !this.settings.showStats;
    this.settings.showStats = next;
    this.applyStatsVisibility();
    if (this.openPopover === 'gear') {
      this.renderGearPopover();
    }
    this.callbacks.onStatsToggle(next);
  }

  /**
   * Toggles CSS fallback fullscreen mode (used when native Element.requestFullscreen is unavailable, e.g. iOS Safari).
   */
  public setCssFullscreen(active: boolean): void {
    if (this.destroyed || this.isCssFullscreen === active) {
      return;
    }
    this.isCssFullscreen = active;
    this.syncFullscreenState();
    this.callbacks.onCssFullscreenChange?.(active);
  }

  public isCssFullscreenActive(): boolean {
    return this.isCssFullscreen;
  }

  private toggleFullscreen(): void {
    if (this.isCssFullscreen) {
      this.setCssFullscreen(false);
      return;
    }

    const docAny = document as Document & {
      fullscreenEnabled?: boolean;
      webkitFullscreenEnabled?: boolean;
      webkitExitFullscreen?: () => Promise<void> | void;
    };

    if (this.isNativeFullscreen()) {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void Promise.resolve(document.exitFullscreen()).catch(() => {});
      } else if (typeof docAny.webkitExitFullscreen === 'function') {
        void Promise.resolve(docAny.webkitExitFullscreen()).catch(() => {});
      }
      return;
    }

    const hostAny = this.hostElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };

    if (
      docAny.fullscreenEnabled !== false &&
      typeof this.hostElement.requestFullscreen === 'function'
    ) {
      void Promise.resolve(this.hostElement.requestFullscreen()).catch(() => {
        if (!this.destroyed) {
          this.setCssFullscreen(true);
        }
      });
      return;
    }

    if (
      docAny.webkitFullscreenEnabled !== false &&
      typeof hostAny.webkitRequestFullscreen === 'function'
    ) {
      void Promise.resolve(hostAny.webkitRequestFullscreen()).catch(() => {
        if (!this.destroyed) {
          this.setCssFullscreen(true);
        }
      });
      return;
    }

    this.setCssFullscreen(true);
  }

  private togglePopover(kind: PopoverKind): void {
    if (this.openPopover === kind) {
      this.closePopovers();
      return;
    }
    this.openPopover = kind;
    this.qualityPopover.classList.toggle('btp-open', kind === 'quality');
    this.gearPopover.classList.toggle('btp-open', kind === 'gear');

    this.qualityBtn.classList.toggle('btp-active', kind === 'quality');
    this.gearBtn.classList.toggle('btp-active', kind === 'gear');

    this.showControls();
    this.clearIdleTimer();
  }

  private closePopovers(): void {
    this.openPopover = null;
    this.gearView = 'main';
    this.qualityPopover.classList.remove('btp-open');
    this.gearPopover.classList.remove('btp-open');
    this.qualityBtn.classList.remove('btp-active');
    this.gearBtn.classList.remove('btp-active');
    this.resetIdleTimer();
  }

  /** Enables Web App-only UI (quality entry in the gear menu). */
  public enableWebMode(): void {
    this.webMode = true;
    this.rootEl.classList.add('btp-web');
  }

  private renderQualityMenu(): void {
    this.qualityPopover.replaceChildren();
    const title = document.createElement('div');
    title.className = 'btp-popover-title';
    title.textContent = 'Qualità';
    this.qualityPopover.appendChild(title);
    this.appendQualityItems(this.qualityPopover);
  }

  private appendQualityItems(container: HTMLElement): void {
    const createQualityItem = (label: string, levelIndex: number, detail?: string): void => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'btp-menu-item';
      if (this.currentLevel === levelIndex) {
        item.classList.add('btp-selected');
      }
      const row = document.createElement('span');
      row.className = 'btp-menu-item-row';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = label;
      row.appendChild(nameSpan);
      if (detail) {
        const detailSpan = document.createElement('span');
        detailSpan.className = 'btp-menu-item-desc';
        detailSpan.textContent = detail;
        row.appendChild(detailSpan);
      }
      item.appendChild(row);

      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.currentLevel = levelIndex;
        this.updateQualityButtonLabel();
        this.renderQualityMenu();
        this.closePopovers();
        this.callbacks.onQualityChange(levelIndex);
      });

      container.appendChild(item);
    };

    createQualityItem('Auto', -1);
    for (const level of this.levels) {
      const fpsPart = level.fps ? `${Math.round(level.fps)}fps` : '';
      const kbpsPart = level.bitrate > 0 ? `${Math.round(level.bitrate / 1000)} kbps` : '';
      const detail = [fpsPart, kbpsPart].filter(Boolean).join(' • ');
      createQualityItem(level.name, level.index, detail || undefined);
    }
  }

  private createGearHeader(titleText: string, showBack: boolean): HTMLDivElement {
    const header = document.createElement('div');
    header.className = 'btp-gear-header';
    if (showBack) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btp-gear-back-btn';
      backBtn.title = 'Indietro';
      backBtn.setAttribute('aria-label', 'Indietro');
      backBtn.appendChild(createSvgIcon(ICON_PATHS.chevronLeft));
      backBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.gearView = 'main';
        this.renderGearPopover();
      });
      header.appendChild(backBtn);
    }
    const label = document.createElement('span');
    label.textContent = titleText;
    header.appendChild(label);
    return header;
  }

  private renderGearPopover(): void {
    this.gearPopover.replaceChildren();

    if (this.gearView === 'speed') {
      this.renderGearSpeedSubmenu();
      return;
    }
    if (this.gearView === 'profile') {
      this.renderGearProfileSubmenu();
      return;
    }
    if (this.gearView === 'audio') {
      this.renderGearAudioSubmenu();
      return;
    }
    if (this.gearView === 'chat') {
      this.renderGearChatSubmenu();
      return;
    }
    if (this.gearView === 'quality') {
      this.gearPopover.appendChild(this.createGearHeader('Qualità', true));
      this.appendQualityItems(this.gearPopover);
      return;
    }

    this.gearPopover.appendChild(this.createGearHeader('Impostazioni', false));

    const makeNavRow = (
      iconPath: string,
      label: string,
      valueText: string,
      highlightValue: boolean,
      onClick: () => void,
      hasSubmenu = true
    ): HTMLButtonElement => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'btp-gear-row';

      const left = document.createElement('span');
      left.className = 'btp-gear-row-left';
      left.append(createSvgIcon(iconPath), document.createTextNode(label));

      const right = document.createElement('span');
      right.className = highlightValue
        ? 'btp-gear-row-right btp-accent-val'
        : 'btp-gear-row-right';
      if (valueText) {
        right.appendChild(document.createTextNode(valueText));
      }
      if (hasSubmenu) {
        right.appendChild(createSvgIcon(ICON_PATHS.chevronRight));
      }

      row.append(left, right);
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return row;
    };

    const boostPct = Math.round((this.settings.volumeBoost ?? 1) * 100);
    const compOn = Boolean(this.settings.audioCompressor);
    const audioSummary =
      compOn && boostPct > 100
        ? `${boostPct}% • Norm.`
        : compOn
          ? 'Normalizz.'
          : boostPct > 100
            ? `${boostPct}%`
            : 'Normale';

    const chatSummary = CHAT_STYLE_LABELS[this.settings.chatOverlayStyle].label;
    const profileSummary = BUFFER_PROFILES[this.settings.bufferProfile].label;

    if (this.webMode) {
      this.gearPopover.appendChild(
        makeNavRow(ICON_PATHS.quality, 'Qualità', this.qualityBtnLabel.textContent ?? '', false, () => {
          this.gearView = 'quality';
          this.renderGearPopover();
        })
      );
    }

    this.gearPopover.append(
      makeNavRow(
        ICON_PATHS.speed,
        'Velocità',
        `${this.currentRate}x`,
        Math.abs(this.currentRate - 1) >= 0.01,
        () => {
          this.gearView = 'speed';
          this.renderGearPopover();
        }
      ),
      makeNavRow(
        ICON_PATHS.profile,
        'Profilo Anti-Lag',
        profileSummary,
        false,
        () => {
          this.gearView = 'profile';
          this.renderGearPopover();
        }
      ),
      makeNavRow(
        ICON_PATHS.audio,
        'Audio & Boost',
        audioSummary,
        compOn || boostPct > 100,
        () => {
          this.gearView = 'audio';
          this.renderGearPopover();
        }
      ),
      makeNavRow(
        ICON_PATHS.chat,
        'Chat su schermo',
        chatSummary,
        this.settings.chatOverlayStyle !== 'off',
        () => {
          this.gearView = 'chat';
          this.renderGearPopover();
        }
      )
    );

    const divider = document.createElement('div');
    divider.className = 'btp-gear-divider';
    this.gearPopover.appendChild(divider);

    this.gearPopover.appendChild(
      makeNavRow(
        ICON_PATHS.stats,
        'Statistiche (S)',
        this.settings.showStats ? 'Attive' : 'Off',
        this.settings.showStats,
        () => {
          this.toggleStats();
        },
        false
      )
    );
    if (typeof this.callbacks.onRestoreNative === 'function') {
      this.gearPopover.appendChild(
        makeNavRow(
          ICON_PATHS.restoreNative,
          'Player originale',
          '',
          false,
          () => {
            this.closePopovers();
            this.callbacks.onRestoreNative?.();
          },
          false
        )
      );
    }
  }

  private renderGearSpeedSubmenu(): void {
    this.gearPopover.appendChild(this.createGearHeader('Velocità riproduzione', true));

    for (const rate of PLAYBACK_SPEEDS) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'btp-menu-item';
      if (Math.abs(this.currentRate - rate) < 0.01) {
        item.classList.add('btp-selected');
      }
      const row = document.createElement('span');
      row.className = 'btp-menu-item-row';
      row.textContent = rate === 1 ? 'Normale (1x)' : `${rate}x`;
      item.appendChild(row);

      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.currentRate = rate;
        this.closePopovers();
        this.callbacks.onSpeedChange(rate);
      });

      this.gearPopover.appendChild(item);
    }
  }

  private renderGearProfileSubmenu(): void {
    this.gearPopover.appendChild(this.createGearHeader('Profilo Anti-Lag', true));

    for (const profileKey of BUFFER_PROFILE_ORDER) {
      const cfg = BUFFER_PROFILES[profileKey];
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'btp-menu-item';
      if (this.settings.bufferProfile === profileKey) {
        item.classList.add('btp-selected');
      }

      const row = document.createElement('span');
      row.className = 'btp-menu-item-row';
      row.textContent = cfg.label;

      const desc = document.createElement('span');
      desc.className = 'btp-menu-item-desc';
      desc.textContent = cfg.description;

      item.append(row, desc);
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.settings.bufferProfile = profileKey;
        this.closePopovers();
        this.callbacks.onBufferProfileChange(profileKey);
      });

      this.gearPopover.appendChild(item);
    }
  }

  private renderGearAudioSubmenu(): void {
    this.gearPopover.appendChild(this.createGearHeader('Audio & Boost', true));

    const form = document.createElement('div');
    form.className = 'btp-popover-form';

    const boostRow = document.createElement('label');
    boostRow.className = 'btp-form-row';
    const boostHeader = document.createElement('span');
    boostHeader.className = 'btp-form-label-row';
    const boostLabel = document.createElement('span');
    boostLabel.className = 'btp-form-label';
    boostLabel.textContent = 'Volume Boost';
    const boostValue = document.createElement('span');
    boostValue.className = 'btp-form-value';
    const currentBoostPct = Math.round((this.settings.volumeBoost ?? 1) * 100);
    boostValue.textContent = `${currentBoostPct}%`;
    boostHeader.append(boostLabel, boostValue);

    const boostInput = document.createElement('input');
    boostInput.type = 'range';
    boostInput.className = 'btp-form-range';
    boostInput.min = '100';
    boostInput.max = '300';
    boostInput.step = '10';
    boostInput.value = String(currentBoostPct);
    boostInput.setAttribute('aria-label', 'Volume Boost');
    boostInput.addEventListener('input', () => {
      const pct = Number(boostInput.value);
      boostValue.textContent = `${pct}%`;
      this.callbacks.onBoostPreview?.(pct / 100);
    });
    boostInput.addEventListener('change', () => {
      this.applyLocalSettingsPatch({ volumeBoost: Number(boostInput.value) / 100 });
    });
    boostRow.append(boostHeader, boostInput);

    const compRow = document.createElement('label');
    compRow.className = 'btp-form-check-row';
    const compLabel = document.createElement('span');
    compLabel.textContent = 'Compressore / Normalizzatore';
    const compCheckbox = document.createElement('input');
    compCheckbox.type = 'checkbox';
    compCheckbox.className = 'btp-form-checkbox';
    compCheckbox.checked = Boolean(this.settings.audioCompressor);
    compCheckbox.addEventListener('change', () => {
      this.applyLocalSettingsPatch({
        audioCompressor: compCheckbox.checked,
      });
    });
    compRow.append(compLabel, compCheckbox);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btp-menu-item';
    resetBtn.textContent = 'Ripristina audio (100% • Off)';
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      boostInput.value = '100';
      boostValue.textContent = '100%';
      compCheckbox.checked = false;
      this.applyLocalSettingsPatch({
        volumeBoost: 1,
        audioCompressor: false,
      });
    });

    form.append(boostRow, compRow, resetBtn);
    this.gearPopover.appendChild(form);
  }

  private renderGearChatSubmenu(): void {
    this.gearPopover.appendChild(this.createGearHeader('Chat su schermo (C)', true));

    const form = document.createElement('div');
    form.className = 'btp-popover-form';

    const styleRow = document.createElement('label');
    styleRow.className = 'btp-form-row';
    const styleHeader = document.createElement('span');
    styleHeader.className = 'btp-form-label-row';
    const styleLabel = document.createElement('span');
    styleLabel.className = 'btp-form-label';
    styleLabel.textContent = 'Stile';
    styleHeader.appendChild(styleLabel);

    const styleSelect = document.createElement('select');
    styleSelect.className = 'btp-form-select';
    styleSelect.setAttribute('aria-label', 'Stile chat su schermo');
    for (const styleKey of Object.keys(CHAT_STYLE_LABELS) as ChatOverlayStyle[]) {
      const opt = document.createElement('option');
      opt.value = styleKey;
      opt.textContent = CHAT_STYLE_LABELS[styleKey].label;
      styleSelect.appendChild(opt);
    }
    styleSelect.value = this.settings.chatOverlayStyle;
    styleSelect.addEventListener('change', () => {
      this.applyLocalSettingsPatch({
        chatOverlayStyle: styleSelect.value as ChatOverlayStyle,
      });
    });
    styleRow.append(styleHeader, styleSelect);

    const posRow = document.createElement('label');
    posRow.className = 'btp-form-row';
    const posHeader = document.createElement('span');
    posHeader.className = 'btp-form-label-row';
    const posLabel = document.createElement('span');
    posLabel.className = 'btp-form-label';
    posLabel.textContent = 'Posizione';
    posHeader.appendChild(posLabel);

    const positionSelect = document.createElement('select');
    positionSelect.className = 'btp-form-select';
    positionSelect.setAttribute('aria-label', 'Posizione chat su schermo');
    for (const posKey of Object.keys(CHAT_POSITION_LABELS) as ChatOverlayPosition[]) {
      const opt = document.createElement('option');
      opt.value = posKey;
      opt.textContent = CHAT_POSITION_LABELS[posKey];
      positionSelect.appendChild(opt);
    }
    positionSelect.value = this.settings.chatOverlayPosition;
    positionSelect.addEventListener('change', () => {
      this.applyLocalSettingsPatch({
        chatOverlayPosition: positionSelect.value as ChatOverlayPosition,
      });
    });
    posRow.append(posHeader, positionSelect);

    const createRangeRow = (
      label: string,
      min: number,
      max: number,
      step: number,
      initialVal: number,
      formatVal: (v: number) => string,
      ariaLabel: string,
      patchFor: (v: number) => Partial<PlayerSettings>
    ) => {
      const row = document.createElement('label');
      row.className = 'btp-form-row';
      const header = document.createElement('span');
      header.className = 'btp-form-label-row';
      const labelSpan = document.createElement('span');
      labelSpan.className = 'btp-form-label';
      labelSpan.textContent = label;
      const valueSpan = document.createElement('span');
      valueSpan.className = 'btp-form-value';
      valueSpan.textContent = formatVal(initialVal);
      header.append(labelSpan, valueSpan);

      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'btp-form-range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(initialVal);
      input.setAttribute('aria-label', ariaLabel);
      input.addEventListener('input', () => {
        const num = Number(input.value);
        valueSpan.textContent = formatVal(num);
        this.chatOverlay.updateSettings({ ...this.settings, ...patchFor(num) });
      });
      input.addEventListener('change', () => {
        this.applyLocalSettingsPatch(patchFor(Number(input.value)));
      });

      row.append(header, input);
      return row;
    };

    const opacityPct = Math.round(this.settings.chatOverlayOpacity * 100);
    const opacityRow = createRangeRow(
      'Opacità',
      0,
      90,
      1,
      opacityPct,
      (v) => `${v}%`,
      'Opacità chat su schermo',
      (pct) => ({ chatOverlayOpacity: pct / 100 })
    );

    const fontSizeRow = createRangeRow(
      'Testo',
      12,
      22,
      1,
      this.settings.chatOverlayFontSize,
      (v) => `${v}px`,
      'Dimensione testo chat',
      (size) => ({ chatOverlayFontSize: size })
    );

    const heightRow = createRangeRow(
      'Altezza',
      140,
      1000,
      10,
      this.settings.chatOverlayHeight,
      (v) => `${v}px`,
      'Altezza chat su schermo',
      (height) => ({ chatOverlayHeight: height })
    );

    const maxMsgRow = createRangeRow(
      'Max messaggi',
      3,
      60,
      1,
      this.settings.chatOverlayMaxMessages,
      (v) => String(v),
      'Numero massimo di messaggi visibili',
      (count) => ({ chatOverlayMaxMessages: count })
    );

    const fadeRow = createRangeRow(
      'Dissolvenza',
      4,
      30,
      1,
      this.settings.chatOverlayFadeSeconds,
      (v) => `${v}s`,
      'Durata dissolvenza chat',
      (sec) => ({ chatOverlayFadeSeconds: sec })
    );

    const fullscreenRow = document.createElement('label');
    fullscreenRow.className = 'btp-form-check-row';
    const fullscreenLabel = document.createElement('span');
    fullscreenLabel.textContent = 'Solo a schermo intero / PiP';
    const fullscreenCheckbox = document.createElement('input');
    fullscreenCheckbox.type = 'checkbox';
    fullscreenCheckbox.className = 'btp-form-checkbox';
    fullscreenCheckbox.checked = this.settings.chatOverlayFullscreenOnly;
    fullscreenCheckbox.addEventListener('change', () => {
      this.applyLocalSettingsPatch({
        chatOverlayFullscreenOnly: fullscreenCheckbox.checked,
      });
    });
    fullscreenRow.append(fullscreenLabel, fullscreenCheckbox);

    form.append(
      styleRow,
      posRow,
      opacityRow,
      fontSizeRow,
      heightRow,
      maxMsgRow,
      fadeRow,
      fullscreenRow
    );
    this.gearPopover.appendChild(form);
  }

  private applyLocalSettingsPatch(partial: Partial<PlayerSettings>): void {
    this.settings = { ...this.settings, ...partial };
    if (this.settings.chatOverlayStyle !== 'off') {
      this.lastActiveChatOverlayStyle = this.settings.chatOverlayStyle;
    }
    this.chatOverlay.updateSettings(this.settings);
    if (this.openPopover === 'gear' && this.gearView === 'main') {
      this.renderGearPopover();
    }
    this.callbacks.onSettingsPatch?.(partial);
  }

  private updateQualityButtonLabel(): void {
    if (this.currentLevel < 0) {
      this.qualityBtnLabel.textContent = 'Auto';
      return;
    }
    const found = this.levels.find((lvl) => lvl.index === this.currentLevel);
    if (!found) {
      this.qualityBtnLabel.textContent = 'Qualità';
      return;
    }
    const shortName = found.name.split('•')[0].trim();
    this.qualityBtnLabel.textContent = shortName || found.name;
  }

  private updatePlayPauseButton(): void {
    setSvgPath(this.playPauseIcon, this.isPaused ? ICON_PATHS.play : ICON_PATHS.pause);
    this.playPauseBtn.setAttribute('aria-label', this.isPaused ? 'Riproduci' : 'Pausa');
  }

  private syncVolumeUI(volume: number, muted: boolean): void {
    const effective = muted ? 0 : volume;
    this.volumeSlider.value = String(effective);
    setSvgPath(
      this.muteIcon,
      muted || volume <= 0 ? ICON_PATHS.volumeMuted : ICON_PATHS.volumeHigh
    );
  }

  private applyStatsVisibility(): void {
    this.statsPanelEl.classList.toggle('btp-visible', this.settings.showStats);
  }

  private applyThemePalette(): void {
    const palette = buildThemePalette(
      this.settings.themePreset,
      this.settings.customAccentColor
    );
    this.rootEl.style.setProperty('--btp-accent', palette.accent);
    this.rootEl.style.setProperty('--btp-accent-hover', palette.accentHover);
    this.rootEl.style.setProperty('--btp-accent-soft', palette.accentSoft);
    this.rootEl.style.setProperty('--btp-accent-glow', palette.accentGlow);
    this.rootEl.style.setProperty('--btp-surface', palette.surface);
    this.rootEl.style.setProperty('--btp-card', palette.card);
  }

  private applySettingsToUI(): void {
    this.applyThemePalette();
    this.videoEl.volume = this.settings.volume;
    this.videoEl.muted = this.settings.muted;
    this.syncVolumeUI(this.settings.volume, this.settings.muted);
    this.applyStatsVisibility();
    if (this.openPopover === 'gear') {
      this.renderGearPopover();
    }
    this.chatOverlay.updateSettings(this.settings);
  }

  private flashCenterHud(icon: 'play' | 'pause'): void {
    setSvgPath(this.centerHudIcon, icon === 'play' ? ICON_PATHS.play : ICON_PATHS.pause);
    this.centerHudEl.classList.add('btp-visible');
    if (this.hudTimer !== null) {
      clearTimeout(this.hudTimer);
    }
    this.hudTimer = setTimeout(() => {
      this.centerHudEl.classList.remove('btp-visible');
      this.hudTimer = null;
    }, 450);
  }

  private showControls(): void {
    this.rootEl.classList.remove('btp-idle');
    if (this.pendingVodTimeline) {
      const state = this.pendingVodTimeline;
      this.pendingVodTimeline = null;
      this.renderTimeline(state);
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (
      this.destroyed ||
      this.isPaused ||
      this.isHoveringControls ||
      this.openPopover !== null ||
      this.hasError
    ) {
      this.showControls();
      return;
    }
    this.idleTimer = setTimeout(() => {
      if (!this.isPaused && !this.isHoveringControls && this.openPopover === null && !this.hasError) {
        this.rootEl.classList.add('btp-idle');
      }
      this.idleTimer = null;
    }, IDLE_HIDE_DELAY_MS);
  }

  /**
   * Returns the managed HTMLVideoElement inside the Light DOM.
   */
  public getVideoElement(): HTMLVideoElement {
    return this.videoEl;
  }

  /**
   * Updates the active Picture-in-Picture visual state (button highlight + placeholder banner).
   */
  public setPipActive(active: boolean, showPlaceholder = false): void {
    if (this.destroyed) {
      return;
    }
    this.isPipActive = active;
    this.pipBtn.classList.toggle('btp-active', active);
    this.pipBannerEl.classList.toggle('btp-visible', active && showPlaceholder);
    this.syncFullscreenState();
  }

  private boundPipWindow: Window | null = null;

  /**
   * Moves the full player UI root + video into an external Document PiP container,
   * or restores them back into the main page's Shadow DOM.
   */
  public mountIntoExternalContainer(targetBody: HTMLElement | null): void {
    if (this.destroyed) {
      return;
    }
    if (this.boundPipWindow) {
      this.boundPipWindow.removeEventListener('keydown', this.handleKeyDown, true);
      this.boundPipWindow = null;
    }
    if (targetBody) {
      const pipDoc = targetBody.ownerDocument;
      const pipWin = pipDoc.defaultView;
      if (pipWin) {
        pipWin.addEventListener('keydown', this.handleKeyDown, true);
        this.boundPipWindow = pipWin;
      }
      if (!pipDoc.getElementById('btp-pip-styles')) {
        const pipStyle = pipDoc.createElement('style');
        pipStyle.id = 'btp-pip-styles';
        pipStyle.textContent = `
          html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            background: #000;
            overflow: hidden;
          }
          ${PLAYER_STYLES}
        `;
        (pipDoc.head ?? pipDoc.documentElement).appendChild(pipStyle);
      }
      // Place video directly inside rootEl before clickSurfaceEl while inside Document PiP
      this.rootEl.insertBefore(this.videoEl, this.clickSurfaceEl);
      targetBody.appendChild(this.rootEl);
      this.setPipActive(true, false);

      // Keep main tab placeholder visible inside shadow root
      let hostPlaceholder = this.shadow.querySelector<HTMLDivElement>(
        '.btp-host-pip-placeholder'
      );
      if (!hostPlaceholder) {
        hostPlaceholder = document.createElement('div');
        hostPlaceholder.className = 'btp-pip-banner btp-visible btp-host-pip-placeholder';
        const label = document.createElement('span');
        label.textContent = 'Riproduzione attiva nella finestra Picture-in-Picture';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btp-pip-banner-btn';
        btn.textContent = 'Riporta nella scheda';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.handlePipButtonClick();
        });
        hostPlaceholder.append(label, btn);
        this.shadow.appendChild(hostPlaceholder);
      }
    } else {
      this.shadow.querySelector('.btp-host-pip-placeholder')?.remove();
      if (this.videoEl.parentElement !== this.hostElement) {
        this.hostElement.appendChild(this.videoEl);
      }
      if (this.rootEl.parentNode !== this.shadow) {
        this.shadow.appendChild(this.rootEl);
      }
      this.setPipActive(false, false);
    }
  }

  /**
   * Pushes a parsed chat message to the on-screen chat overlay.
   */
  public refreshChatBadges(msg: ChatMessage): void {
    if (!this.destroyed) this.chatOverlay.refreshBadges(msg);
  }

  public pushChatMessage(msg: ChatMessage): void {
    if (this.destroyed) {
      return;
    }
    this.chatOverlay.pushMessage(msg);
  }

  /**
   * Clears all rendered messages from the on-screen chat overlay.
   */
  public clearChat(): void {
    if (this.destroyed) {
      return;
    }
    this.chatOverlay.clear();
  }

  /**
   * Registers a resolver for hover thumbnail previews on the timeline scrubber.
   */
  public setTimelinePreviewResolver(
    resolver:
      | ((hoverEpochMs: number, state: TimelineState) => TimelinePreviewFrame | null)
      | null
  ): void {
    if (this.destroyed) {
      return;
    }
    this.timeline.setPreviewResolver(resolver);
  }

  /**
   * Refreshes the active hover preview on the timeline scrubber (e.g. after async frame capture).
   */
  public refreshTimelinePreview(): void {
    if (this.destroyed) {
      return;
    }
    this.timeline.refreshHoverPreview();
  }

  /**
   * Shows or hides the top-right Ad-Swap active mini toast.
   */
  public setAdSwapActive(active: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.adSwapToastEl.classList.toggle('btp-visible', active);
    if (!active) {
      this.setAdSwapEndsAt(null);
    }
  }

  /** Shows a countdown to the end of the current ad break. */
  public setAdSwapEndsAt(endsAtMs: number | null): void {
    if (this.destroyed) {
      return;
    }
    // A pod's later ads can only extend the break.
    this.adSwapEndsAtMs =
      endsAtMs === null ? null : Math.max(endsAtMs, this.adSwapEndsAtMs ?? 0);
    this.renderAdSwapCountdown();
    if (this.adSwapEndsAtMs !== null && this.adSwapCountdownTimer === null) {
      this.adSwapCountdownTimer = setInterval(() => this.renderAdSwapCountdown(), 500);
    } else if (this.adSwapEndsAtMs === null && this.adSwapCountdownTimer !== null) {
      clearInterval(this.adSwapCountdownTimer);
      this.adSwapCountdownTimer = null;
    }
  }

  private renderAdSwapCountdown(): void {
    const end = this.adSwapEndsAtMs;
    if (end === null) {
      this.adSwapCountdownEl.textContent = '';
      return;
    }
    const secs = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    this.adSwapCountdownEl.textContent =
      secs > 0 ? `· fine tra ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '· in chiusura';
  }

  /**
   * Updates the hybrid timeline, play/pause state, live pill, and playback rate indicator.
   */
  public updateTimeline(state: TimelineState): void {
    if (this.destroyed) {
      return;
    }
    this.pendingVodTimeline = null;

    if (this.isPaused !== state.paused) {
      this.isPaused = state.paused;
      this.updatePlayPauseButton();
      if (this.isPaused) {
        this.showControls();
        this.clearIdleTimer();
      } else {
        this.resetIdleTimer();
      }
    }

    if (Math.abs(this.currentRate - state.playbackRate) >= 0.01) {
      this.currentRate = state.playbackRate;
      if (this.openPopover === 'gear') {
        this.renderGearPopover();
      }
    }

    this.isStandaloneVod = Boolean(state.isStandaloneVod);
    if (this.isStandaloneVod && !state.paused && this.rootEl.classList.contains('btp-idle')) {
      this.pendingVodTimeline = state;
      return;
    }
    this.renderTimeline(state);
  }

  private renderTimeline(state: TimelineState): void {
    this.timeline.update(state);
    const originEpochMs = state.vodStartEpochMs ?? state.timelineStartEpochMs;
    const elapsedSeconds = Math.max(0, (state.currentEpochMs - originEpochMs) / 1000);

    if (this.isStandaloneVod) {
      const totalSeconds = Math.max(0, (state.liveEdgeEpochMs - originEpochMs) / 1000);
      this.livePillBtn.classList.remove('btp-is-live', 'btp-is-behind');
      this.livePillBtn.classList.add('btp-vod-pill');
      this.livePillBtn.title = 'VOD';
      this.livePillText.textContent = 'VOD';
      this.timeDisplayEl.textContent = `${formatDuration(elapsedSeconds)} / ${formatDuration(totalSeconds)}`;
      return;
    }

    this.livePillBtn.classList.remove('btp-vod-pill');
    this.livePillBtn.title = 'TORNA LIVE';

    const offsetMs = Math.max(0, state.liveEdgeEpochMs - state.currentEpochMs);
    const atLiveEdge = state.isLiveEdge || offsetMs <= LIVE_EDGE_SNAP_THRESHOLD_MS;

    if (atLiveEdge) {
      this.livePillBtn.classList.add('btp-is-live');
      this.livePillBtn.classList.remove('btp-is-behind');
      this.livePillText.textContent = 'LIVE';
    } else {
      this.livePillBtn.classList.remove('btp-is-live');
      this.livePillBtn.classList.add('btp-is-behind');
      this.livePillText.textContent = `${formatRelativeOffset(offsetMs)} • TORNA LIVE`;
    }

    this.timeDisplayEl.textContent = formatDuration(elapsedSeconds);
  }

  /**
   * Updates the top-left translucent stats overlay panel.
   */
  public updateStats(stats: PlayerStats): void {
    if (this.destroyed) {
      return;
    }
    this.statsValueEls.mode.textContent = stats.adSwapActive
      ? 'LIVE (Backup Ad)'
      : formatModeLabel(stats.mode);
    const seconds = (value: number | null) => value == null ? '—' : value.toFixed(3) + 's';
    this.statsValueEls.buffer.textContent = seconds(stats.videoBuffer) + ' / ' + seconds(stats.hlsBuffer);
    this.statsValueEls.latency.textContent = seconds(stats.pdtLatency) + ' / ' + seconds(stats.hlsLatency);
    this.statsValueEls.sync.textContent = seconds(stats.syncDelta) + ' / ' + stats.rate.toFixed(2) + '×';
    this.statsValueEls.seek.textContent = seconds(stats.startup?.seek ?? null);
    this.statsValueEls.stalls.textContent = stats.startup
      ? stats.startup.waiting + ' / ' + stats.startup.stalled : '—';

    const dvrMb = stats.dvrMemoryBytes / (1024 * 1024);
    this.statsValueEls.dvrMemory.textContent = `${dvrMb.toFixed(1)} MB (${Math.round(stats.dvrDurationSeconds)}s)`;
    this.statsValueEls.droppedFrames.textContent = `${stats.droppedFrames} / ${stats.totalFrames}`;
    this.statsValueEls.bandwidth.textContent =
      stats.bandwidthKbps >= 1000
        ? `${(stats.bandwidthKbps / 1000).toFixed(2)} Mbps`
        : `${Math.round(stats.bandwidthKbps)} kbps`;
    this.statsValueEls.resolutionFps.textContent = stats.fps > 0
      ? `${stats.resolution} @ ${Math.round(stats.fps)}fps`
      : stats.resolution;
  }

  /**
   * Updates available quality levels and the currently active level index (-1 = Auto).
   */
  public updateLevels(levels: QualityLevel[], currentLevel: number): void {
    if (this.destroyed) {
      return;
    }
    this.levels = [...levels];
    this.currentLevel = currentLevel;
    this.updateQualityButtonLabel();
    this.renderQualityMenu();
  }

  /**
   * Shows or hides the center loading spinner.
   */
  public setLoading(loading: boolean): void {
    if (this.destroyed) {
      return;
    }
    this.spinnerEl.classList.toggle('btp-visible', loading);
  }

  /**
   * Shows or clears the error banner overlay.
   */
  public setError(message: string | null): void {
    if (this.destroyed) {
      return;
    }
    this.hasError = message !== null && message.length > 0;
    this.errorMessageEl.textContent = message ?? '';
    this.errorOverlayEl.classList.toggle('btp-visible', this.hasError);
    if (this.hasError) {
      this.showControls();
      this.clearIdleTimer();
    } else {
      this.resetIdleTimer();
    }
  }

  /**
   * Applies updated user settings (volume, mute, stats visibility, buffer profile, audio, chat).
   */
  public updateSettings(settings: PlayerSettings): void {
    if (this.destroyed) {
      return;
    }
    // Local edits are echoed by the controller and storage. Keep the focused
    // control mounted when the values already match (including keyboard edits).
    if ((Object.keys(settings) as (keyof PlayerSettings)[]).every(
      key => settings[key] === this.settings[key]
    )) return;
    this.settings = { ...settings };
    if (this.settings.chatOverlayStyle !== 'off') {
      this.lastActiveChatOverlayStyle = this.settings.chatOverlayStyle;
    }
    this.applySettingsToUI();
  }

  /**
   * Cleans up all listeners, timers, child components, and Shadow DOM content.
   */
  public destroy(): void {
    if (this.adSwapCountdownTimer !== null) {
      clearInterval(this.adSwapCountdownTimer);
      this.adSwapCountdownTimer = null;
    }
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    if (this.isCssFullscreen) {
      this.isCssFullscreen = false;
      this.callbacks.onCssFullscreenChange?.(false);
    }

    this.clearIdleTimer();
    if (this.hudTimer !== null) {
      clearTimeout(this.hudTimer);
      this.hudTimer = null;
    }

    this.clickSurfaceEl.removeEventListener('pointerdown', this.handleSurfacePointerDown);
    this.clickSurfaceEl.removeEventListener('click', this.handleSurfaceClick);
    this.clickSurfaceEl.removeEventListener('dblclick', this.handleSurfaceDoubleClick);
    this.controlsBarEl.removeEventListener('pointerenter', this.handleControlsEnter);
    this.controlsBarEl.removeEventListener('pointerleave', this.handleControlsLeave);
    this.rootEl.removeEventListener('pointermove', this.handleUserActivity);
    this.rootEl.removeEventListener('pointerdown', this.handleUserActivity);
    this.rootEl.removeEventListener('click', this.handleRootClick);
    this.videoEl.removeEventListener('play', this.handleVideoPlayState);
    this.videoEl.removeEventListener('pause', this.handleVideoPlayState);
    this.videoEl.removeEventListener('volumechange', this.handleVideoVolumeChange);

    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('click', this.handleDocumentClick);
    window.removeEventListener('keydown', this.handleKeyDown, true);
    if (this.boundPipWindow) {
      this.boundPipWindow.removeEventListener('keydown', this.handleKeyDown, true);
      this.boundPipWindow = null;
    }

    this.chatOverlay.destroy();
    this.timeline.destroy();
    this.rootEl.remove();
    this.videoEl.remove();
    this.shadow.replaceChildren();
    if (this.shadow.host !== this.hostElement) this.shadow.host.remove();
  }
}
