import { ChatHistorySync } from '../content/chat-history';
import { applyThirdPartyEmotes, buildEmoteMap } from '../content/emote-parser';
import type { TwitchRoute } from '../content/twitch-detector';
import { TwitchIrcChat } from '../content/twitch-irc-chat';
import { sendBackgroundRequest } from '../platform/bridge';
import { VideoAudioProcessor } from '../player/audio-processor';
import { HlsDvrEngine } from '../player/hls-dvr-engine';
import {
  parseTwitchStoryboardInfo,
  TimelinePreviewProvider,
} from '../player/storyboard-preview';
import { buildThemePalette, DEFAULT_SETTINGS } from '../shared/constants';
import {
  loadSettings,
  onSettingsChanged,
  saveSettings,
} from '../shared/settings';
import type {
  BackgroundRequest,
  BufferProfile,
  ChatMessage,
  ChatOverlayPosition,
  ChatOverlayStyle,
  LiveStreamInfo,
  PlayerSettings,
  ThemePreset,
  ThirdPartyEmote,
  VodChatComment,
  VodStreamInfo,
} from '../shared/types';
import {
  loadVodProgressRecord,
  resolveVodStartSeconds,
  saveVodProgress,
} from '../shared/vod-progress';
import { PlayerUI } from '../ui/player-ui';
import { formatDuration } from '../ui/timeline';
import {
  parseAppLocation,
  parseUserTargetInput,
  routeToPath,
} from './route-parser';

const RECENT_TARGETS_KEY = 'btp_recent_targets';
const MAX_RECENT_TARGETS = 10;
const ESTIMATED_MB_PER_MINUTE = 45;
const TOAST_DURATION_MS = 1800;

interface RecentTarget {
  key: string;
  kind: 'live' | 'vod';
  channel?: string;
  vodId?: string;
  label: string;
  subtitle?: string;
  updatedAtMs: number;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function getRouteKey(route: TwitchRoute): string {
  switch (route.kind) {
    case 'live':
      return `live:${route.channel}`;
    case 'vod':
      return `vod:${route.vodId}`;
    case 'none':
      return 'none';
  }
}

function detectSupportedCodecs(): string {
  const codecs: string[] = [];
  const win = window as Window & {
    ManagedMediaSource?: typeof MediaSource;
  };
  const mseApi =
    typeof MediaSource !== 'undefined' ? MediaSource : win.ManagedMediaSource;

  if (mseApi && typeof mseApi.isTypeSupported === 'function') {
    if (mseApi.isTypeSupported('video/mp4; codecs="av01.0.08M.08"')) {
      codecs.push('av1');
    }
    if (
      mseApi.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') ||
      mseApi.isTypeSupported('video/mp4; codecs="hev1.1.6.L120.90"')
    ) {
      codecs.push('h265');
    }
  } else {
    codecs.push('av1', 'h265');
  }
  codecs.push('h264');
  return codecs.join(',');
}

async function requestBackground<T>(request: BackgroundRequest): Promise<T> {
  const response = await sendBackgroundRequest<T>(request);
  if (!response.ok) {
    throw new Error(response.error || 'Errore sconosciuto');
  }
  return response.data;
}

function computeContrastForeground(hex: string): string {
  const clean = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!clean) {
    return '#ffffff';
  }
  const n = Number.parseInt(clean[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.62 ? '#0e0e10' : '#ffffff';
}

function loadRecentTargets(): RecentTarget[] {
  try {
    const raw = localStorage.getItem(RECENT_TARGETS_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item): item is RecentTarget => {
        if (!item || typeof item !== 'object') {
          return false;
        }
        const entry = item as Partial<RecentTarget>;
        return (
          typeof entry.key === 'string' &&
          (entry.kind === 'live' || entry.kind === 'vod') &&
          typeof entry.label === 'string' &&
          typeof entry.updatedAtMs === 'number'
        );
      })
      .slice(0, MAX_RECENT_TARGETS);
  } catch {
    return [];
  }
}

function saveRecentTargets(items: RecentTarget[]): void {
  try {
    localStorage.setItem(RECENT_TARGETS_KEY, JSON.stringify(items.slice(0, MAX_RECENT_TARGETS)));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function getDrawerElements() {
  return {
    profileRadios: Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="bufferProfile"]')
    ),
    dvrRadios: Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="localDvrMinutes"]')
    ),
    dvrRamBadge: document.getElementById('dvr-ram-badge'),
    preferredQualitySelect: document.getElementById(
      'preferred-quality-select'
    ) as HTMLSelectElement | null,
    volumeBoostRange: document.getElementById(
      'volume-boost-range'
    ) as HTMLInputElement | null,
    volumeBoostValue: document.getElementById('volume-boost-value'),
    audioCompressorToggle: document.getElementById(
      'audio-compressor-toggle'
    ) as HTMLInputElement | null,
    vodRewindToggle: document.getElementById(
      'vod-rewind-toggle'
    ) as HTMLInputElement | null,
    adSwapToggle: document.getElementById(
      'ad-swap-toggle'
    ) as HTMLInputElement | null,
    showStatsToggle: document.getElementById(
      'show-stats-toggle'
    ) as HTMLInputElement | null,
    chatStyleSelect: document.getElementById(
      'chat-style-select'
    ) as HTMLSelectElement | null,
    chatPositionSelect: document.getElementById(
      'chat-position-select'
    ) as HTMLSelectElement | null,
    chatOpacityRange: document.getElementById(
      'chat-opacity-range'
    ) as HTMLInputElement | null,
    chatOpacityValue: document.getElementById('chat-opacity-value'),
    chatFontSizeRange: document.getElementById(
      'chat-fontsize-range'
    ) as HTMLInputElement | null,
    chatFontSizeValue: document.getElementById('chat-fontsize-value'),
    chatWidthRange: document.getElementById(
      'chat-width-range'
    ) as HTMLInputElement | null,
    chatWidthValue: document.getElementById('chat-width-value'),
    chatHeightRange: document.getElementById(
      'chat-height-range'
    ) as HTMLInputElement | null,
    chatHeightValue: document.getElementById('chat-height-value'),
    chatFadeRange: document.getElementById(
      'chat-fade-range'
    ) as HTMLInputElement | null,
    chatFadeValue: document.getElementById('chat-fade-value'),
    chatMaxMsgRange: document.getElementById(
      'chat-maxmsg-range'
    ) as HTMLInputElement | null,
    chatMaxMsgValue: document.getElementById('chat-maxmsg-value'),
    chatFullscreenCheckbox: document.getElementById(
      'chat-fullscreen-checkbox'
    ) as HTMLInputElement | null,
    themeSwatches: Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-theme-preset]')
    ),
    customThemeDot: document.getElementById('custom-theme-dot'),
    customAccentColorInput: document.getElementById(
      'custom-accent-color'
    ) as HTMLInputElement | null,
    customAccentHex: document.getElementById('custom-accent-hex'),
    saveToast: document.getElementById('btp-save-toast'),
    resetSettingsBtn: document.getElementById(
      'btp-reset-settings-btn'
    ) as HTMLButtonElement | null,
  };
}

class BetterTwitchWebApp {
  private settings: PlayerSettings;
  private currentRoute: TwitchRoute = { kind: 'none' };
  private sessionGeneration = 0;

  private ui: PlayerUI | null = null;
  private engine: HlsDvrEngine | null = null;
  private audioProcessor: VideoAudioProcessor | null = null;
  private ircChat: TwitchIrcChat | null = null;
  private chatHistory: ChatHistorySync | null = null;
  private previewProvider: TimelinePreviewProvider | null = null;
  private docPipWindow: Window | null = null;
  private wantPersistentPip = false;
  private emoteMap = new Map<string, ThirdPartyEmote>();
  private emoteLoadSeq = 0;
  private appliedEmoteSeq = 0;
  private hasChannelEmotes = false;
  private channelEmotesPromise: Promise<void> | null = null;

  private activeVodId: string | null = null;
  private activeVodStartEpochMs = 0;
  private activeVodDurationSeconds = 0;
  private activeVodTwitchBookmarkSeconds: number | null = null;
  private lastVodProgressSaveAtMs = 0;
  private isStandaloneVodSession = false;

  private readonly seenChatIds = new Set<string>();
  private readonly recentChatSignatures = new Map<string, number>();
  private unsubEngine: Array<() => void> = [];
  private uiRefreshTimer: number | null = null;
  private unwatchSettings: (() => void) | null = null;
  private toastTimer: number | null = null;
  private drawerCloseTimer: number | null = null;
  private isCssFullscreen = false;
  private recentTargets: RecentTarget[] = loadRecentTargets();

  private readonly drawerEls = getDrawerElements();
  private readonly brandLinkEl = document.getElementById('btp-brand-link') as HTMLAnchorElement;
  private readonly searchFormEl = document.getElementById('btp-search-form') as HTMLFormElement;
  private readonly targetInputEl = document.getElementById('btp-target-input') as HTMLInputElement;
  private readonly searchErrorEl = document.getElementById('btp-search-error') as HTMLElement;
  private readonly landingFormEl = document.getElementById('btp-landing-form') as HTMLFormElement;
  private readonly landingInputEl = document.getElementById('btp-landing-input') as HTMLInputElement;
  private readonly landingErrorEl = document.getElementById('btp-landing-error') as HTMLElement;

  private readonly recentBarEl = document.getElementById('btp-recent-bar') as HTMLElement;
  private readonly recentListEl = document.getElementById('btp-recent-list') as HTMLElement;
  private readonly landingRecentsWrapEl = document.getElementById('btp-landing-recents-wrap') as HTMLElement;
  private readonly landingRecentsEl = document.getElementById('btp-landing-recents') as HTMLElement;
  private readonly clearRecentsBtn = document.getElementById('btp-clear-recents-btn') as HTMLButtonElement;

  private readonly stageEl = document.getElementById('btp-stage') as HTMLElement;
  private readonly playerMountEl = document.getElementById('btp-player-mount') as HTMLElement;
  private readonly emptyStateEl = document.getElementById('btp-empty-state') as HTMLElement;
  private readonly offlineStateEl = document.getElementById('btp-offline-state') as HTMLElement;
  private readonly offlineTitleEl = document.getElementById('btp-offline-title') as HTMLElement;
  private readonly offlineTwitchLinkEl = document.getElementById('btp-offline-twitch-link') as HTMLAnchorElement;
  private readonly offlineRetryBtn = document.getElementById('btp-offline-retry-btn') as HTMLButtonElement;
  private readonly offlineHomeBtn = document.getElementById('btp-offline-home-btn') as HTMLButtonElement;

  private readonly streamInfoEl = document.getElementById('btp-stream-info') as HTMLElement;
  private readonly infoBadgeEl = document.getElementById('btp-info-badge') as HTMLElement;
  private readonly infoBadgeTextEl = document.getElementById('btp-info-badge-text') as HTMLElement;
  private readonly infoChannelEl = document.getElementById('btp-info-channel') as HTMLElement;
  private readonly infoExtraEl = document.getElementById('btp-info-extra') as HTMLElement;
  private readonly infoTitleEl = document.getElementById('btp-info-title') as HTMLElement;
  private readonly reloadBtn = document.getElementById('btp-reload-btn') as HTMLButtonElement;
  private readonly twitchLinkEl = document.getElementById('btp-twitch-link') as HTMLAnchorElement;

  private readonly settingsBtn = document.getElementById('btp-settings-btn') as HTMLButtonElement;
  private readonly landingSettingsBtn = document.getElementById('btp-landing-settings-btn') as HTMLButtonElement;
  private readonly settingsBackdropEl = document.getElementById('btp-settings-backdrop') as HTMLElement;
  private readonly settingsDrawerEl = document.getElementById('btp-settings-drawer') as HTMLElement;
  private readonly settingsCloseBtn = document.getElementById('btp-settings-close-btn') as HTMLButtonElement;
  private readonly installPwaBtn = document.getElementById('btp-install-pwa-btn') as HTMLButtonElement;
  private readonly installPwaLabelEl = document.getElementById('btp-install-pwa-label') as HTMLElement;
  private readonly installExtBtn = document.getElementById('btp-install-ext-btn') as HTMLButtonElement;
  private readonly installModalBackdropEl = document.getElementById('btp-install-modal-backdrop') as HTMLElement;
  private readonly installModalTitleEl = document.getElementById('btp-install-modal-title') as HTMLElement;
  private readonly installModalCloseBtn = document.getElementById('btp-install-modal-close') as HTMLButtonElement;
  private readonly installModalDoneBtn = document.getElementById('btp-install-modal-done') as HTMLButtonElement;
  private readonly modalPwaContentEl = document.getElementById('btp-modal-pwa-content') as HTMLElement;
  private readonly modalExtContentEl = document.getElementById('btp-modal-ext-content') as HTMLElement;
  private readonly copyExtCmdBtn = document.getElementById('btp-copy-ext-cmd-btn') as HTMLButtonElement;
  private readonly extCmdCodeEl = document.getElementById('btp-ext-cmd-code') as HTMLElement;
  private readonly themeMetaEl = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');

  private deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
  private copyResetTimer: number | null = null;

  private readonly onPageUnload = (): void => {
    this.persistActiveVodProgress(true);
  };
  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.persistActiveVodProgress(true);
    }
  };
  private readonly onVodVideoCheckpoint = (): void => {
    this.persistActiveVodProgress(true);
  };
  private readonly onEnterNativePip = (): void => {
    this.wantPersistentPip = true;
    this.ui?.setPipActive(true, true);
  };
  private readonly onLeaveNativePip = (): void => {
    this.wantPersistentPip = false;
    this.ui?.setPipActive(false, false);
  };
  private readonly onPopState = (): void => {
    this.handleRouteChange(parseAppLocation(window.location.href));
  };
  private readonly onDocumentKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      if (!this.installModalBackdropEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        this.closeInstallModal();
        return;
      }
      if (!this.settingsDrawerEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        this.closeSettingsDrawer();
      }
    }
  };

  constructor(initialSettings: PlayerSettings) {
    this.settings = initialSettings;
  }

  public start(): void {
    this.applyWebTheme(this.settings.themePreset, this.settings.customAccentColor);
    this.applySettingsToDrawerDom(this.settings);
    this.bindChromeEvents();
    this.bindDrawerEvents();
    this.renderRecentTargets();

    window.addEventListener('pagehide', this.onPageUnload);
    window.addEventListener('beforeunload', this.onPageUnload);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('popstate', this.onPopState);
    document.addEventListener('keydown', this.onDocumentKeyDown, true);

    this.unwatchSettings = onSettingsChanged((nextSettings) => {
      this.handleSettingsChange(nextSettings);
    });

    const initialRoute = parseAppLocation(window.location.href);
    this.handleRouteChange(initialRoute);
  }

  private bindChromeEvents(): void {
    this.brandLinkEl.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      this.navigateToRoute({ kind: 'none' });
    });

    this.searchFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submitTargetInput(this.targetInputEl, this.searchErrorEl);
    });

    this.landingFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submitTargetInput(this.landingInputEl, this.landingErrorEl);
    });

    this.targetInputEl.addEventListener('input', () => {
      this.searchErrorEl.hidden = true;
    });

    this.landingInputEl.addEventListener('input', () => {
      this.landingErrorEl.hidden = true;
    });

    this.clearRecentsBtn.addEventListener('click', () => {
      this.recentTargets = [];
      saveRecentTargets([]);
      this.renderRecentTargets();
    });

    this.offlineRetryBtn.addEventListener('click', () => {
      if (this.currentRoute.kind !== 'none') {
        void this.startRouteSession(this.currentRoute);
      }
    });

    this.offlineHomeBtn.addEventListener('click', () => {
      this.navigateToRoute({ kind: 'none' });
    });

    this.reloadBtn.addEventListener('click', () => {
      if (this.currentRoute.kind !== 'none') {
        void this.startRouteSession(this.currentRoute);
      }
    });

    this.settingsBtn.addEventListener('click', () => this.openSettingsDrawer());
    this.landingSettingsBtn.addEventListener('click', () => this.openSettingsDrawer());
    this.settingsCloseBtn.addEventListener('click', () => this.closeSettingsDrawer());
    this.settingsBackdropEl.addEventListener('click', () => this.closeSettingsDrawer());

    this.bindInstallActions();
  }

  private isStandalonePwa(): boolean {
    const nav = navigator as Navigator & { standalone?: boolean };
    return (
      nav.standalone === true ||
      Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
    );
  }

  private refreshPwaInstallButtonState(): void {
    const installed = this.isStandalonePwa();
    this.installPwaBtn.classList.toggle('is-installed', installed);
    this.installPwaLabelEl.textContent = installed
      ? 'Web App attiva'
      : 'Aggiungi Web App';
  }

  private bindInstallActions(): void {
    this.refreshPwaInstallButtonState();

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      this.deferredInstallPrompt = event as BeforeInstallPromptEvent;
      this.refreshPwaInstallButtonState();
    });

    window.addEventListener('appinstalled', () => {
      this.deferredInstallPrompt = null;
      this.installPwaBtn.classList.add('is-installed');
      this.installPwaLabelEl.textContent = 'Web App attiva';
    });

    this.installPwaBtn.addEventListener('click', async () => {
      if (this.deferredInstallPrompt) {
        const promptEvent = this.deferredInstallPrompt;
        this.deferredInstallPrompt = null;
        try {
          await promptEvent.prompt();
          await promptEvent.userChoice;
        } catch {
          this.openInstallModal('pwa');
        }
        return;
      }
      this.openInstallModal('pwa');
    });

    this.installExtBtn.addEventListener('click', () => {
      this.openInstallModal('extension');
    });

    this.installModalCloseBtn.addEventListener('click', () => {
      this.closeInstallModal();
    });
    this.installModalDoneBtn.addEventListener('click', () => {
      this.closeInstallModal();
    });
    this.installModalBackdropEl.addEventListener('click', (event) => {
      if (event.target === this.installModalBackdropEl) {
        this.closeInstallModal();
      }
    });

    this.copyExtCmdBtn.addEventListener('click', async () => {
      const cmd = this.extCmdCodeEl.textContent?.trim() ?? '';
      if (!cmd) {
        return;
      }
      try {
        await navigator.clipboard.writeText(cmd);
        this.copyExtCmdBtn.textContent = 'Copiato';
        if (this.copyResetTimer !== null) {
          window.clearTimeout(this.copyResetTimer);
        }
        this.copyResetTimer = window.setTimeout(() => {
          this.copyExtCmdBtn.textContent = 'Copia';
          this.copyResetTimer = null;
        }, 1600);
      } catch {
        this.copyExtCmdBtn.textContent = 'Seleziona';
      }
    });
  }

  private openInstallModal(mode: 'pwa' | 'extension'): void {
    const isPwa = mode === 'pwa';
    this.installModalTitleEl.textContent = isPwa
      ? 'Aggiungi Web App'
      : 'Aggiungi Estensione Chrome / Opera GX';
    this.modalPwaContentEl.hidden = !isPwa;
    this.modalExtContentEl.hidden = isPwa;
    this.installModalBackdropEl.hidden = false;
  }

  private closeInstallModal(): void {
    this.installModalBackdropEl.hidden = true;
    this.modalPwaContentEl.hidden = true;
    this.modalExtContentEl.hidden = true;
  }

  private bindDrawerEvents(): void {
    const els = this.drawerEls;

    const persistUpdate = async (partial: Partial<PlayerSettings>): Promise<void> => {
      const updated = await saveSettings(partial);
      this.settings = updated;
      this.applyWebTheme(updated.themePreset, updated.customAccentColor);
      this.applySettingsToDrawerDom(updated);
      this.applySettingsToActiveSession(updated);
      this.showSavedToast();
    };

    const bindRange = (
      rangeEl: HTMLInputElement | null,
      valueEl: HTMLElement | null,
      formatValue: (raw: number) => string,
      toPatch: (raw: number) => Partial<PlayerSettings>
    ): void => {
      if (!rangeEl) {
        return;
      }
      rangeEl.addEventListener('input', () => {
        const num = Number(rangeEl.value);
        if (Number.isFinite(num) && valueEl) {
          valueEl.textContent = formatValue(num);
        }
      });
      rangeEl.addEventListener('change', () => {
        const num = Number(rangeEl.value);
        if (Number.isFinite(num)) {
          void persistUpdate(toPatch(num));
        }
      });
    };

    for (const radio of els.profileRadios) {
      radio.addEventListener('change', (event) => {
        const target = event.currentTarget as HTMLInputElement;
        if (target.checked) {
          void persistUpdate({ bufferProfile: target.value as BufferProfile });
        }
      });
    }

    for (const radio of els.dvrRadios) {
      radio.addEventListener('change', (event) => {
        const target = event.currentTarget as HTMLInputElement;
        if (target.checked) {
          const minutes = Number(target.value);
          if (Number.isFinite(minutes)) {
            void persistUpdate({ localDvrMinutes: minutes });
          }
        }
      });
    }

    els.preferredQualitySelect?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLSelectElement;
      const val = target.value;
      if (val === 'auto') {
        void persistUpdate({ autoQuality: true });
      } else {
        void persistUpdate({ autoQuality: false, preferredQuality: val });
      }
    });

    bindRange(
      els.volumeBoostRange,
      els.volumeBoostValue,
      (v) => `${Math.round(v)}%`,
      (v) => ({ volumeBoost: Math.round(v) / 100 })
    );

    els.audioCompressorToggle?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      void persistUpdate({ audioCompressor: target.checked });
    });

    els.vodRewindToggle?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      void persistUpdate({ enableVodRewind: target.checked });
    });

    els.adSwapToggle?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      void persistUpdate({ adSwapEnabled: target.checked });
    });

    els.showStatsToggle?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      void persistUpdate({ showStats: target.checked });
    });

    els.chatStyleSelect?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLSelectElement;
      void persistUpdate({ chatOverlayStyle: target.value as ChatOverlayStyle });
    });

    els.chatPositionSelect?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLSelectElement;
      void persistUpdate({
        chatOverlayPosition: target.value as ChatOverlayPosition,
      });
    });

    bindRange(
      els.chatOpacityRange,
      els.chatOpacityValue,
      (v) => `${Math.round(v)}%`,
      (v) => ({ chatOverlayOpacity: v / 100 })
    );

    bindRange(
      els.chatFontSizeRange,
      els.chatFontSizeValue,
      (v) => `${Math.round(v)}px`,
      (v) => ({ chatOverlayFontSize: Math.round(v) })
    );

    bindRange(
      els.chatWidthRange,
      els.chatWidthValue,
      (v) => `${Math.round(v)}px`,
      (v) => ({ chatOverlayWidth: Math.round(v) })
    );

    bindRange(
      els.chatHeightRange,
      els.chatHeightValue,
      (v) => `${Math.round(v)}px`,
      (v) => ({ chatOverlayHeight: Math.round(v) })
    );

    bindRange(
      els.chatFadeRange,
      els.chatFadeValue,
      (v) => `${Math.round(v)}s`,
      (v) => ({ chatOverlayFadeSeconds: Math.round(v) })
    );

    bindRange(
      els.chatMaxMsgRange,
      els.chatMaxMsgValue,
      (v) => String(Math.round(v)),
      (v) => ({ chatOverlayMaxMessages: Math.round(v) })
    );

    els.chatFullscreenCheckbox?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      void persistUpdate({ chatOverlayFullscreenOnly: target.checked });
    });

    for (const swatch of els.themeSwatches) {
      swatch.addEventListener('click', () => {
        const preset = swatch.dataset.themePreset as ThemePreset | undefined;
        if (preset) {
          void persistUpdate({ themePreset: preset });
        }
      });
    }

    els.customAccentColorInput?.addEventListener('input', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      const hex = target.value;
      this.applyWebTheme('custom', hex);
      if (els.customThemeDot) {
        els.customThemeDot.style.backgroundColor = hex;
      }
      if (els.customAccentHex) {
        els.customAccentHex.textContent = hex.toUpperCase();
      }
      for (const swatch of els.themeSwatches) {
        const active = swatch.dataset.themePreset === 'custom';
        swatch.classList.toggle('is-active', active);
        swatch.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    });

    els.customAccentColorInput?.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      void persistUpdate({
        themePreset: 'custom',
        customAccentColor: target.value,
      });
    });

    els.resetSettingsBtn?.addEventListener('click', () => {
      void persistUpdate({ ...DEFAULT_SETTINGS });
    });
  }

  private applyWebTheme(preset: ThemePreset, customAccentColor: string): void {
    const palette = buildThemePalette(preset, customAccentColor);
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--btp-accent', palette.accent);
    rootStyle.setProperty('--btp-accent-hover', palette.accentHover);
    rootStyle.setProperty('--btp-accent-soft', palette.accentSoft);
    rootStyle.setProperty('--btp-accent-glow', palette.accentGlow);
    rootStyle.setProperty('--btp-accent-contrast', computeContrastForeground(palette.accent));
    rootStyle.setProperty('--btp-bg', palette.surface);
    rootStyle.setProperty('--btp-surface', palette.card);
    if (this.themeMetaEl) {
      this.themeMetaEl.content = this.isCssFullscreen ? '#000000' : palette.surface;
    }
  }

  private applySettingsToDrawerDom(settings: PlayerSettings): void {
    const els = this.drawerEls;

    for (const radio of els.profileRadios) {
      radio.checked = radio.value === settings.bufferProfile;
    }

    for (const radio of els.dvrRadios) {
      radio.checked = Number(radio.value) === settings.localDvrMinutes;
    }

    if (els.dvrRamBadge) {
      els.dvrRamBadge.textContent = `~${Math.round(settings.localDvrMinutes * ESTIMATED_MB_PER_MINUTE)} MB RAM`;
    }

    if (els.preferredQualitySelect) {
      const targetVal = settings.autoQuality
        ? 'auto'
        : settings.preferredQuality.toLowerCase();
      const hasOption = Array.from(els.preferredQualitySelect.options).some(
        (opt) => opt.value === targetVal
      );
      els.preferredQualitySelect.value = hasOption ? targetVal : 'source';
    }

    const boostPct = Math.round((settings.volumeBoost ?? 1) * 100);
    if (els.volumeBoostRange) {
      els.volumeBoostRange.value = String(boostPct);
    }
    if (els.volumeBoostValue) {
      els.volumeBoostValue.textContent = `${boostPct}%`;
    }

    if (els.audioCompressorToggle) {
      els.audioCompressorToggle.checked = Boolean(settings.audioCompressor);
    }

    if (els.vodRewindToggle) {
      els.vodRewindToggle.checked = settings.enableVodRewind;
    }

    if (els.adSwapToggle) {
      els.adSwapToggle.checked = settings.adSwapEnabled;
    }

    if (els.showStatsToggle) {
      els.showStatsToggle.checked = settings.showStats;
    }

    if (els.chatStyleSelect) {
      els.chatStyleSelect.value = settings.chatOverlayStyle;
    }

    if (els.chatPositionSelect) {
      els.chatPositionSelect.value = settings.chatOverlayPosition;
    }

    const opacityPct = Math.round(settings.chatOverlayOpacity * 100);
    if (els.chatOpacityRange) {
      els.chatOpacityRange.value = String(opacityPct);
    }
    if (els.chatOpacityValue) {
      els.chatOpacityValue.textContent = `${opacityPct}%`;
    }

    if (els.chatFontSizeRange) {
      els.chatFontSizeRange.value = String(settings.chatOverlayFontSize);
    }
    if (els.chatFontSizeValue) {
      els.chatFontSizeValue.textContent = `${settings.chatOverlayFontSize}px`;
    }

    if (els.chatWidthRange) {
      els.chatWidthRange.value = String(settings.chatOverlayWidth);
    }
    if (els.chatWidthValue) {
      els.chatWidthValue.textContent = `${settings.chatOverlayWidth}px`;
    }

    if (els.chatHeightRange) {
      els.chatHeightRange.value = String(settings.chatOverlayHeight);
    }
    if (els.chatHeightValue) {
      els.chatHeightValue.textContent = `${settings.chatOverlayHeight}px`;
    }

    if (els.chatFadeRange) {
      els.chatFadeRange.value = String(settings.chatOverlayFadeSeconds);
    }
    if (els.chatFadeValue) {
      els.chatFadeValue.textContent = `${settings.chatOverlayFadeSeconds}s`;
    }

    if (els.chatMaxMsgRange) {
      els.chatMaxMsgRange.value = String(settings.chatOverlayMaxMessages);
    }
    if (els.chatMaxMsgValue) {
      els.chatMaxMsgValue.textContent = String(settings.chatOverlayMaxMessages);
    }

    if (els.chatFullscreenCheckbox) {
      els.chatFullscreenCheckbox.checked = settings.chatOverlayFullscreenOnly;
    }

    for (const swatch of els.themeSwatches) {
      const active = swatch.dataset.themePreset === settings.themePreset;
      swatch.classList.toggle('is-active', active);
      swatch.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (els.customAccentColorInput) {
      els.customAccentColorInput.value = settings.customAccentColor;
    }
    if (els.customThemeDot) {
      els.customThemeDot.style.backgroundColor = settings.customAccentColor;
    }
    if (els.customAccentHex) {
      els.customAccentHex.textContent = settings.customAccentColor.toUpperCase();
    }
  }

  private showSavedToast(): void {
    const toast = this.drawerEls.saveToast;
    if (!toast) {
      return;
    }
    toast.classList.add('is-visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
      this.toastTimer = null;
    }, TOAST_DURATION_MS);
  }

  private openSettingsDrawer(): void {
    if (this.drawerCloseTimer !== null) {
      window.clearTimeout(this.drawerCloseTimer);
      this.drawerCloseTimer = null;
    }
    this.settingsBackdropEl.hidden = false;
    this.settingsDrawerEl.hidden = false;
    this.settingsBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      this.settingsBackdropEl.classList.add('is-open');
      this.settingsDrawerEl.classList.add('is-open');
    });
  }

  private closeSettingsDrawer(): void {
    this.settingsBackdropEl.classList.remove('is-open');
    this.settingsDrawerEl.classList.remove('is-open');
    this.settingsBtn.setAttribute('aria-expanded', 'false');
    if (this.drawerCloseTimer !== null) {
      window.clearTimeout(this.drawerCloseTimer);
    }
    this.drawerCloseTimer = window.setTimeout(() => {
      this.drawerCloseTimer = null;
      this.settingsBackdropEl.hidden = true;
      this.settingsDrawerEl.hidden = true;
    }, 200);
  }

  private setWebCssFullscreen(active: boolean): void {
    this.isCssFullscreen = active;
    document.body.classList.toggle('btp-web-fullscreen', active);
    this.stageEl.classList.toggle('btp-web-fullscreen', active);
    if (active && !this.settingsDrawerEl.hidden) {
      this.closeSettingsDrawer();
    }
    const palette = buildThemePalette(
      this.settings.themePreset,
      this.settings.customAccentColor
    );
    if (this.themeMetaEl) {
      this.themeMetaEl.content = active ? '#000000' : palette.surface;
    }
  }

  private submitTargetInput(inputEl: HTMLInputElement, errorEl: HTMLElement): void {
    const parsed = parseUserTargetInput(inputEl.value);
    if (!parsed || parsed.kind === 'none') {
      errorEl.textContent =
        'Inserisci un nome canale valido (es. dario_moccia) o un link Twitch/VOD.';
      errorEl.hidden = false;
      inputEl.focus();
      return;
    }

    errorEl.hidden = true;
    this.navigateToRoute(parsed);
  }

  private navigateToRoute(route: TwitchRoute): void {
    const nextPath = routeToPath(route);
    const currentPath = `${window.location.pathname}${window.location.search}`;
    if (currentPath !== nextPath) {
      history.pushState(null, '', nextPath);
    }
    this.handleRouteChange(route, true);
  }

  private recordRecentTarget(entry: Omit<RecentTarget, 'updatedAtMs'>): void {
    const nextEntry: RecentTarget = {
      ...entry,
      updatedAtMs: Date.now(),
    };
    const filtered = this.recentTargets.filter((item) => item.key !== entry.key);
    this.recentTargets = [nextEntry, ...filtered].slice(0, MAX_RECENT_TARGETS);
    saveRecentTargets(this.recentTargets);
    this.renderRecentTargets();
  }

  private removeRecentTarget(key: string): void {
    this.recentTargets = this.recentTargets.filter((item) => item.key !== key);
    saveRecentTargets(this.recentTargets);
    this.renderRecentTargets();
  }

  private renderRecentChipList(container: HTMLElement): void {
    container.replaceChildren();
    const activeKey = getRouteKey(this.currentRoute);

    for (const item of this.recentTargets) {
      const chip = document.createElement('div');
      chip.className = item.key === activeKey ? 'btp-recent-chip is-active' : 'btp-recent-chip';

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'btp-recent-chip-main';
      if (item.subtitle) {
        mainBtn.title = item.subtitle;
      }

      const kindBadge = document.createElement('span');
      kindBadge.className =
        item.kind === 'live'
          ? 'btp-recent-chip-kind is-live'
          : 'btp-recent-chip-kind is-vod';
      kindBadge.textContent = item.kind === 'live' ? 'LIVE' : 'VOD';

      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;

      mainBtn.append(kindBadge, labelSpan);
      mainBtn.addEventListener('click', () => {
        if (item.kind === 'live' && item.channel) {
          this.navigateToRoute({ kind: 'live', channel: item.channel });
        } else if (item.kind === 'vod' && item.vodId) {
          this.navigateToRoute({ kind: 'vod', vodId: item.vodId, startSeconds: 0 });
        }
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btp-recent-chip-remove';
      removeBtn.title = `Rimuovi ${item.label}`;
      removeBtn.setAttribute('aria-label', `Rimuovi ${item.label}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.removeRecentTarget(item.key);
      });

      chip.append(mainBtn, removeBtn);
      container.appendChild(chip);
    }
  }

  private renderRecentTargets(): void {
    const hasRecents = this.recentTargets.length > 0;
    this.recentBarEl.hidden = !hasRecents;
    this.landingRecentsWrapEl.hidden = !hasRecents;
    if (!hasRecents) {
      this.recentListEl.replaceChildren();
      this.landingRecentsEl.replaceChildren();
      return;
    }
    this.renderRecentChipList(this.recentListEl);
    this.renderRecentChipList(this.landingRecentsEl);
  }

  private persistActiveVodProgress(force = false): void {
    if (!this.isStandaloneVodSession || !this.activeVodId || !this.engine) {
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastVodProgressSaveAtMs < 4000) {
      return;
    }
    const video = this.ui?.getVideoElement();
    const seconds =
      video && Number.isFinite(video.currentTime) && video.currentTime > 0
        ? video.currentTime
        : this.engine.getTimelineState().currentEpochMs / 1000;
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return;
    }
    const duration =
      video && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : this.activeVodDurationSeconds;
    this.lastVodProgressSaveAtMs = now;
    saveVodProgress(
      this.activeVodId,
      seconds,
      duration,
      this.activeVodTwitchBookmarkSeconds
    );
  }

  private applySettingsToActiveSession(nextSettings: PlayerSettings): void {
    this.engine?.updateSettings(nextSettings);
    this.ui?.updateSettings(nextSettings);
    this.audioProcessor?.update({
      volumeBoost: nextSettings.volumeBoost,
      compressorEnabled: nextSettings.audioCompressor,
    });
  }

  private handleSettingsChange(nextSettings: PlayerSettings): void {
    this.settings = nextSettings;
    this.applyWebTheme(nextSettings.themePreset, nextSettings.customAccentColor);
    this.applySettingsToDrawerDom(nextSettings);
    this.applySettingsToActiveSession(nextSettings);
  }

  private handleRouteChange(route: TwitchRoute, forceReload = false): void {
    const nextKey = getRouteKey(route);
    if (!forceReload && nextKey === getRouteKey(this.currentRoute)) {
      return;
    }

    const keepPipAcrossNavigation =
      route.kind !== 'none' && this.isPipCurrentlyOpen();
    if (!keepPipAcrossNavigation) {
      this.wantPersistentPip = false;
      this.closeActivePip(false);
    } else {
      this.wantPersistentPip = true;
    }

    this.currentRoute = route;
    this.searchErrorEl.hidden = true;
    this.landingErrorEl.hidden = true;
    this.teardownSession();
    this.renderRecentTargets();

    if (route.kind === 'none') {
      this.showEmptyState();
      return;
    }

    if (route.kind === 'live') {
      this.targetInputEl.value = route.channel;
      document.title = `${route.channel} — BetterTwitchPlayer`;
    } else {
      this.targetInputEl.value = `videos/${route.vodId}`;
      document.title = `VOD ${route.vodId} — BetterTwitchPlayer`;
    }

    void this.startRouteSession(route);
  }

  private showEmptyState(): void {
    document.body.classList.remove('btp-web-theater');
    this.setWebCssFullscreen(false);
    this.playerMountEl.hidden = true;
    this.offlineStateEl.hidden = true;
    this.emptyStateEl.hidden = false;
    this.streamInfoEl.hidden = true;
    this.targetInputEl.value = '';
    document.title = 'BetterTwitchPlayer';
  }

  private showOfflineState(channel: string): void {
    this.teardownSession();
    this.setWebCssFullscreen(false);
    this.playerMountEl.hidden = true;
    this.emptyStateEl.hidden = true;
    this.offlineStateEl.hidden = false;
    this.offlineTitleEl.textContent = `${channel} è attualmente offline`;
    this.offlineTwitchLinkEl.href = `https://www.twitch.tv/${encodeURIComponent(channel)}`;

    this.streamInfoEl.hidden = false;
    this.infoBadgeEl.className = 'btp-status-badge';
    this.infoBadgeTextEl.textContent = 'OFFLINE';
    this.infoChannelEl.textContent = channel;
    this.infoExtraEl.hidden = true;
    this.infoTitleEl.textContent = 'Nessuna diretta attiva su questo canale.';
    this.twitchLinkEl.href = `https://www.twitch.tv/${encodeURIComponent(channel)}`;
    document.title = `${channel} (Offline) — BetterTwitchPlayer`;
  }

  private updateStreamInfoLoading(route: Exclude<TwitchRoute, { kind: 'none' }>): void {
    this.emptyStateEl.hidden = true;
    this.offlineStateEl.hidden = true;
    this.playerMountEl.hidden = false;
    this.streamInfoEl.hidden = false;

    this.infoBadgeEl.className = 'btp-status-badge';
    this.infoBadgeTextEl.textContent = 'CARICAMENTO';
    if (route.kind === 'live') {
      this.infoChannelEl.textContent = route.channel;
      this.infoTitleEl.textContent = 'Connessione allo stream in corso...';
      this.twitchLinkEl.href = `https://www.twitch.tv/${encodeURIComponent(route.channel)}`;
    } else {
      this.infoChannelEl.textContent = `VOD ${route.vodId}`;
      this.infoTitleEl.textContent = 'Caricamento metadati VOD...';
      this.twitchLinkEl.href = `https://www.twitch.tv/videos/${encodeURIComponent(route.vodId)}`;
    }
    this.infoExtraEl.hidden = true;
  }

  private updateStreamInfoLive(info: LiveStreamInfo): void {
    this.streamInfoEl.hidden = false;
    this.infoBadgeEl.className = 'btp-status-badge is-live';
    this.infoBadgeTextEl.textContent = 'LIVE';
    this.infoChannelEl.textContent = info.channel;
    this.infoTitleEl.textContent = info.title || 'Diretta live';
    this.infoExtraEl.hidden = false;
    this.infoExtraEl.textContent = info.vodAvailable
      ? 'Live-to-VOD attivo'
      : 'DVR locale in RAM';
    this.twitchLinkEl.href = `https://www.twitch.tv/${encodeURIComponent(info.channel)}`;
    document.title = `${info.channel} — BetterTwitchPlayer`;
  }

  private updateStreamInfoVod(info: VodStreamInfo): void {
    this.streamInfoEl.hidden = false;
    this.infoBadgeEl.className = 'btp-status-badge is-vod';
    this.infoBadgeTextEl.textContent = 'VOD';
    this.infoChannelEl.textContent = info.channel || `VOD ${info.vodId}`;
    this.infoTitleEl.textContent = info.title || `VOD ${info.vodId}`;
    if (info.lengthSeconds > 0) {
      this.infoExtraEl.hidden = false;
      this.infoExtraEl.textContent = formatDuration(info.lengthSeconds);
    } else {
      this.infoExtraEl.hidden = true;
    }
    this.twitchLinkEl.href = `https://www.twitch.tv/videos/${encodeURIComponent(info.vodId)}`;
    document.title = `${info.title || `VOD ${info.vodId}`} — BetterTwitchPlayer`;
  }

  private isPipCurrentlyOpen(): boolean {
    if (this.docPipWindow && !this.docPipWindow.closed) {
      return true;
    }
    return Boolean(
      typeof document !== 'undefined' && document.pictureInPictureElement
    );
  }

  private closeActivePip(preserveIntent: boolean): void {
    if (!preserveIntent) {
      this.wantPersistentPip = false;
    }
    if (this.docPipWindow) {
      const win = this.docPipWindow;
      this.docPipWindow = null;
      this.ui?.mountIntoExternalContainer(null);
      try {
        if (!win.closed) {
          win.close();
        }
      } catch {
        // Ignore window close errors.
      }
    }
    if (typeof document !== 'undefined' && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    }
    this.ui?.setPipActive(false, false);
  }

  private async togglePersistentPip(): Promise<void> {
    if (!this.ui) {
      return;
    }

    if (this.isPipCurrentlyOpen()) {
      this.closeActivePip(false);
      return;
    }

    await this.openPersistentPip();
  }

  private async openPersistentPip(): Promise<void> {
    if (!this.ui) {
      return;
    }

    const docPipApi = (
      window as Window & {
        documentPictureInPicture?: {
          window?: Window | null;
          requestWindow: (opts?: {
            width?: number;
            height?: number;
          }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;

    if (docPipApi && typeof docPipApi.requestWindow === 'function') {
      try {
        let pipWin =
          docPipApi.window && !docPipApi.window.closed ? docPipApi.window : null;
        if (!pipWin) {
          pipWin = await docPipApi.requestWindow({ width: 640, height: 360 });
        }
        if (!this.ui) {
          pipWin.close();
          return;
        }
        pipWin.document.body.replaceChildren();
        this.docPipWindow = pipWin;
        this.wantPersistentPip = true;
        this.ui.mountIntoExternalContainer(pipWin.document.body);

        pipWin.addEventListener('pagehide', () => {
          if (this.docPipWindow === pipWin) {
            this.docPipWindow = null;
            this.wantPersistentPip = false;
            this.ui?.mountIntoExternalContainer(null);
          }
        });
        return;
      } catch {
        // Fall through to standard HTMLVideoElement Picture-in-Picture API.
      }
    }

    const video = this.ui.getVideoElement();
    if (typeof video.requestPictureInPicture === 'function') {
      try {
        await video.requestPictureInPicture();
        this.wantPersistentPip = true;
        this.ui.setPipActive(true, true);
      } catch {
        // Browser blocked PiP without user gesture; wait for user click.
      }
    }
  }

  private teardownSession(): void {
    this.persistActiveVodProgress(true);
    this.sessionGeneration++;

    if (this.docPipWindow && !this.wantPersistentPip) {
      this.closeActivePip(false);
    } else if (this.ui && this.docPipWindow) {
      this.ui.mountIntoExternalContainer(null);
    }

    const activeVideo = this.ui?.getVideoElement();
    if (activeVideo) {
      activeVideo.removeEventListener('pause', this.onVodVideoCheckpoint);
      activeVideo.removeEventListener('seeked', this.onVodVideoCheckpoint);
      activeVideo.removeEventListener('enterpictureinpicture', this.onEnterNativePip);
      activeVideo.removeEventListener('leavepictureinpicture', this.onLeaveNativePip);
    }

    if (this.uiRefreshTimer !== null) {
      window.clearInterval(this.uiRefreshTimer);
      this.uiRefreshTimer = null;
    }

    for (const unsub of this.unsubEngine) {
      unsub();
    }
    this.unsubEngine = [];

    this.ircChat?.destroy();
    this.ircChat = null;

    this.chatHistory?.destroy();
    this.chatHistory = null;

    this.previewProvider?.clear();
    this.previewProvider = null;

    this.audioProcessor?.destroy();
    this.audioProcessor = null;

    this.emoteMap.clear();
    this.emoteLoadSeq++;
    this.appliedEmoteSeq = 0;
    this.hasChannelEmotes = false;
    this.channelEmotesPromise = null;
    this.seenChatIds.clear();
    this.recentChatSignatures.clear();
    this.activeVodId = null;
    this.activeVodStartEpochMs = 0;
    this.isStandaloneVodSession = false;

    this.engine?.destroy();
    this.engine = null;

    this.ui?.destroy();
    this.ui = null;
  }

  private enrichChatMessage(msg: ChatMessage): ChatMessage {
    if (this.emoteMap.size === 0) {
      return msg;
    }
    return {
      ...msg,
      fragments: applyThirdPartyEmotes(msg.fragments, this.emoteMap),
    };
  }

  private load7TvEmotes(
    twitchUserId: string | null | undefined,
    gen: number
  ): Promise<void> {
    const normalizedUserId = twitchUserId?.trim() || null;
    const isChannelRequest = normalizedUserId !== null;
    const seq = ++this.emoteLoadSeq;

    const promise = requestBackground<ThirdPartyEmote[]>({
      type: 'FETCH_7TV_EMOTES',
      twitchUserId: normalizedUserId,
    })
      .then((emotes) => {
        if (
          gen !== this.sessionGeneration ||
          !Array.isArray(emotes) ||
          emotes.length === 0
        ) {
          return;
        }
        if (!isChannelRequest && this.hasChannelEmotes) {
          return;
        }
        if (
          seq < this.appliedEmoteSeq &&
          !(isChannelRequest && !this.hasChannelEmotes)
        ) {
          return;
        }

        const nextMap = new Map(this.emoteMap);
        for (const [code, emote] of buildEmoteMap(emotes)) {
          nextMap.set(code, emote);
        }
        this.emoteMap = nextMap;
        this.appliedEmoteSeq = seq;

        if (isChannelRequest) {
          const wasChannelLoaded = this.hasChannelEmotes;
          this.hasChannelEmotes = true;
          if (!wasChannelLoaded && this.chatHistory && this.engine) {
            const timelineState = this.engine.getTimelineState();
            if (timelineState.isStandaloneVod || !timelineState.isLiveEdge) {
              this.chatHistory.reseed(
                timelineState,
                this.settings.chatOverlayMaxMessages
              );
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (isChannelRequest && this.channelEmotesPromise === promise) {
          this.channelEmotesPromise = null;
        }
      });

    if (isChannelRequest) {
      this.channelEmotesPromise = promise;
    }

    return promise;
  }

  private async startRouteSession(
    route: Exclude<TwitchRoute, { kind: 'none' }>
  ): Promise<void> {
    this.teardownSession();
    const gen = this.sessionGeneration;
    const expectedKey = getRouteKey(route);
    const supportedCodecs = detectSupportedCodecs();
    this.isStandaloneVodSession = route.kind === 'vod';

    this.updateStreamInfoLoading(route);

    // Preload global 7TV emotes immediately; channel emotes merge once channelUserId resolves
    this.load7TvEmotes(null, gen);

    const fetchStream = (): Promise<LiveStreamInfo | VodStreamInfo> => {
      if (route.kind === 'live') {
        return requestBackground<LiveStreamInfo>({
          type: 'FETCH_LIVE_STREAM',
          channel: route.channel,
          supportedCodecs,
        });
      }
      return requestBackground<VodStreamInfo>({
        type: 'FETCH_VOD_STREAM',
        vodId: route.vodId,
        supportedCodecs,
      });
    };

    const streamPromise = fetchStream();
    void streamPromise.catch(() => {});

    const ui = new PlayerUI(
      this.playerMountEl,
      {
        onTogglePlay: () => {
          this.engine?.togglePlay();
        },
        onSeekEpoch: (epochMs) => {
          this.engine?.seekToEpochMs(epochMs);
        },
        onSeekRelative: (deltaSeconds) => {
          this.engine?.seekRelative(deltaSeconds);
        },
        onGoLive: () => {
          this.engine?.goLive();
        },
        onVolumeChange: (volume) => {
          const muted = volume <= 0;
          this.engine?.setVolume(volume);
          this.engine?.setMuted(muted);
          this.settings = { ...this.settings, volume, muted };
          void saveSettings({ volume, muted });
        },
        onMuteToggle: () => {
          const video = this.ui?.getVideoElement();
          const nextMuted = !(video?.muted ?? this.settings.muted);
          this.engine?.setMuted(nextMuted);
          this.settings = { ...this.settings, muted: nextMuted };
          void saveSettings({ muted: nextMuted });
        },
        onSpeedChange: (rate) => {
          this.engine?.setPlaybackRate(rate);
        },
        onQualityChange: (levelIndex) => {
          this.engine?.setQuality(levelIndex);
        },
        onBufferProfileChange: (profile) => {
          this.engine?.setBufferProfile(profile);
          this.settings = { ...this.settings, bufferProfile: profile };
          this.applySettingsToDrawerDom(this.settings);
          void saveSettings({ bufferProfile: profile });
        },
        onStatsToggle: (showStats) => {
          this.settings = { ...this.settings, showStats };
          this.applySettingsToDrawerDom(this.settings);
          void saveSettings({ showStats });
        },
        onPipToggle: () => {
          void this.togglePersistentPip();
        },
        onSettingsPatch: (partial) => {
          const merged = { ...this.settings, ...partial };
          this.settings = merged;
          this.applySettingsToDrawerDom(merged);
          this.applySettingsToActiveSession(merged);
          void saveSettings(partial);
        },
        onTheaterToggle: () => {
          if (this.isCssFullscreen) {
            this.ui?.setCssFullscreen(false);
          }
          document.body.classList.toggle('btp-web-theater');
        },
        onCssFullscreenChange: (active) => {
          this.setWebCssFullscreen(active);
        },
        onRetry: () => {
          if (getRouteKey(this.currentRoute) === expectedKey) {
            void this.startRouteSession(route);
          }
        },
      },
      this.settings
    );

    const videoElement = ui.getVideoElement();
    videoElement.addEventListener('enterpictureinpicture', this.onEnterNativePip);
    videoElement.addEventListener('leavepictureinpicture', this.onLeaveNativePip);
    if ('autoPictureInPicture' in videoElement) {
      (videoElement as HTMLVideoElement & { autoPictureInPicture?: boolean }).autoPictureInPicture = true;
    }

    const audioProcessor = new VideoAudioProcessor(videoElement, {
      volumeBoost: this.settings.volumeBoost,
      compressorEnabled: this.settings.audioCompressor,
    });

    const engine = new HlsDvrEngine(videoElement, this.settings);
    engine.setStreamContext(undefined, supportedCodecs);

    const chatHistory = new ChatHistorySync({
      onEmit: (msg) => {
        if (gen !== this.sessionGeneration || !this.ui) {
          return;
        }
        this.ui.pushChatMessage(this.enrichChatMessage(msg));
      },
      onClear: () => {
        if (gen !== this.sessionGeneration || !this.ui) {
          return;
        }
        this.ui.clearChat();
      },
      onRequestVodComments: (offsetSeconds) => {
        if (
          gen !== this.sessionGeneration ||
          !this.activeVodId ||
          !this.chatHistory
        ) {
          return;
        }
        const requestedVodId = this.activeVodId;
        const baseEpochMs = this.activeVodStartEpochMs;
        void requestBackground<VodChatComment[]>({
          type: 'FETCH_VOD_COMMENTS',
          vodId: requestedVodId,
          offsetSeconds,
        })
          .then(async (comments) => {
            if (this.channelEmotesPromise) {
              await Promise.race([
                this.channelEmotesPromise,
                new Promise<void>((resolve) => {
                  window.setTimeout(resolve, 1500);
                }),
              ]);
            }
            if (
              gen !== this.sessionGeneration ||
              this.activeVodId !== requestedVodId ||
              !this.chatHistory ||
              !this.engine
            ) {
              return;
            }
            const converted: ChatMessage[] = comments.map((c) => ({
              id: `vod-${c.id}`,
              timestampMs: baseEpochMs + c.contentOffsetSeconds * 1000,
              author: c.author,
              authorColor: c.authorColor,
              badges: [],
              fragments: applyThirdPartyEmotes(c.fragments, this.emoteMap),
            }));
            this.chatHistory.mergeHistoricalMessages(converted);
            this.chatHistory.syncToTimeline(
              this.engine.getTimelineState(),
              this.settings.chatOverlayMaxMessages
            );
          })
          .catch(() => {});
      },
    });

    this.ui = ui;
    this.engine = engine;
    this.audioProcessor = audioProcessor;
    this.chatHistory = chatHistory;

    if (this.wantPersistentPip && this.docPipWindow && !this.docPipWindow.closed) {
      this.docPipWindow.document.body.replaceChildren();
      ui.mountIntoExternalContainer(this.docPipWindow.document.body);
    } else if (this.wantPersistentPip) {
      videoElement.addEventListener(
        'loadedmetadata',
        () => {
          if (
            gen === this.sessionGeneration &&
            this.wantPersistentPip &&
            !this.isPipCurrentlyOpen()
          ) {
            void this.openPersistentPip();
          }
        },
        { once: true }
      );
    }

    this.previewProvider = new TimelinePreviewProvider();
    this.previewProvider.setOnFrameReady(() => {
      this.ui?.refreshTimelinePreview();
    });
    ui.setTimelinePreviewResolver((hoverEpochMs, state) =>
      this.previewProvider?.resolvePreview(hoverEpochMs, state) ?? null
    );

    const recordIncomingChat = (rawMsg: ChatMessage): void => {
      if (gen !== this.sessionGeneration || !this.chatHistory) {
        return;
      }
      if (this.seenChatIds.has(rawMsg.id)) {
        return;
      }

      const plainText = rawMsg.fragments
        .map((f) => (f.type === 'text' ? f.text : f.alt))
        .join('')
        .trim();
      const sig = `${rawMsg.author.toLowerCase()}:${plainText}`;
      const now = Date.now();
      const prevTs = this.recentChatSignatures.get(sig);
      if (prevTs !== undefined && now - prevTs < 3000) {
        this.seenChatIds.add(rawMsg.id);
        return;
      }

      this.seenChatIds.add(rawMsg.id);
      if (this.seenChatIds.size > 500) {
        const firstId = this.seenChatIds.values().next().value;
        if (firstId !== undefined) {
          this.seenChatIds.delete(firstId);
        }
      }

      this.recentChatSignatures.set(sig, now);
      if (this.recentChatSignatures.size > 200) {
        const oldestKey = this.recentChatSignatures.keys().next().value;
        if (oldestKey !== undefined) {
          this.recentChatSignatures.delete(oldestKey);
        }
      }

      this.chatHistory.recordLiveMessage(this.enrichChatMessage(rawMsg));
    };

    if (route.kind === 'live') {
      this.ircChat = new TwitchIrcChat(route.channel, recordIncomingChat);
    }

    const syncTimelineAndChat = () => {
      if (gen !== this.sessionGeneration || !this.engine || !this.ui) {
        return null;
      }
      const timelineState = this.engine.getTimelineState();
      this.ui.updateTimeline(timelineState);
      this.chatHistory?.syncToTimeline(
        timelineState,
        this.settings.chatOverlayMaxMessages
      );
      return timelineState;
    };

    this.unsubEngine = [
      engine.on('loading', (loading) => {
        ui.setLoading(Boolean(loading));
      }),
      engine.on('error', (err) => {
        if (typeof err === 'string' && err.trim().length > 0) {
          ui.setError(err);
          return;
        }
        if (err && typeof err === 'object') {
          const obj = err as { message?: unknown; details?: unknown };
          const detail =
            (typeof obj.message === 'string' && obj.message.trim()) ||
            (typeof obj.details === 'string' && obj.details.trim()) ||
            '';
          if (detail) {
            ui.setError(`Errore di riproduzione dello stream (${detail})`);
            return;
          }
        }
        ui.setError('Errore di riproduzione dello stream');
      }),
      engine.on('levels', () => {
        ui.updateLevels(engine.getLevels(), engine.getCurrentLevel());
      }),
      engine.on('levelSwitched', () => {
        ui.updateLevels(engine.getLevels(), engine.getCurrentLevel());
      }),
      engine.on('timeline', () => {
        syncTimelineAndChat();
      }),
      engine.on('adSwap', (active) => {
        ui.setAdSwapActive(Boolean(active));
      }),
    ];

    this.uiRefreshTimer = window.setInterval(() => {
      if (gen !== this.sessionGeneration || !this.engine || !this.ui) {
        return;
      }
      const isDocHidden =
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden' &&
        !this.isPipCurrentlyOpen();
      if (isDocHidden) {
        if (this.isStandaloneVodSession) {
          this.persistActiveVodProgress(false);
        }
        return;
      }
      const timelineState = syncTimelineAndChat();
      if (timelineState) {
        if (this.isStandaloneVodSession) {
          this.persistActiveVodProgress(false);
        } else {
          this.previewProvider?.captureLiveSnapshot(
            this.ui.getVideoElement(),
            timelineState.currentEpochMs
          );
        }
      }
      if (this.settings.showStats) {
        this.ui.updateStats(this.engine.getStats());
      }
    }, 500);

    ui.setLoading(true);
    ui.setError(null);

    try {
      const info = await streamPromise;
      if (
        gen !== this.sessionGeneration ||
        getRouteKey(this.currentRoute) !== expectedKey
      ) {
        return;
      }

      if (info.channelUserId) {
        this.load7TvEmotes(info.channelUserId, gen);
      }

      const storyboardUrl =
        route.kind === 'vod'
          ? (info as VodStreamInfo).seekPreviewsURL
          : (info as LiveStreamInfo).vodSeekPreviewsUrl;
      if (storyboardUrl) {
        void requestBackground<string>({
          type: 'FETCH_TEXT',
          url: storyboardUrl,
        })
          .then((text) => {
            if (gen !== this.sessionGeneration || !this.previewProvider) {
              return;
            }
            const vodLengthSeconds =
              route.kind === 'vod'
                ? (info as VodStreamInfo).lengthSeconds
                : undefined;
            const spec = parseTwitchStoryboardInfo(
              text,
              storyboardUrl,
              vodLengthSeconds
            );
            if (spec) {
              this.previewProvider.setStoryboard(spec);
            }
          })
          .catch(() => {});
      }

      if (route.kind === 'live') {
        const liveInfo = info as LiveStreamInfo;
        if (!liveInfo.isLive || !liveInfo.liveMasterPlaylistUrl) {
          this.recordRecentTarget({
            key: expectedKey,
            kind: 'live',
            channel: route.channel,
            label: route.channel,
          });
          this.showOfflineState(route.channel);
          return;
        }

        this.activeVodId = liveInfo.vodAvailable ? liveInfo.vodId : null;
        this.activeVodStartEpochMs = liveInfo.vodStartedAtMs ?? 0;
        this.previewProvider?.setVodMasterPlaylist(
          liveInfo.vodAvailable ? liveInfo.vodMasterPlaylistText : null
        );
        this.updateStreamInfoLive(liveInfo);
        this.recordRecentTarget({
          key: expectedKey,
          kind: 'live',
          channel: liveInfo.channel,
          label: liveInfo.channel,
          subtitle: liveInfo.title,
        });
        engine.load(liveInfo);
      } else {
        const vodInfo = info as VodStreamInfo;
        this.activeVodId = vodInfo.vodId;
        this.activeVodStartEpochMs = 0;
        this.activeVodDurationSeconds = vodInfo.lengthSeconds;
        this.activeVodTwitchBookmarkSeconds = vodInfo.resumePositionSeconds ?? null;
        this.lastVodProgressSaveAtMs = 0;

        const videoEl = ui.getVideoElement();
        videoEl.addEventListener('pause', this.onVodVideoCheckpoint);
        videoEl.addEventListener('seeked', this.onVodVideoCheckpoint);
        this.previewProvider?.setVodMasterPlaylist(vodInfo.vodMasterPlaylistText);
        this.updateStreamInfoVod(vodInfo);
        this.recordRecentTarget({
          key: expectedKey,
          kind: 'vod',
          vodId: vodInfo.vodId,
          channel: vodInfo.channel || undefined,
          label: vodInfo.channel
            ? `${vodInfo.channel} • VOD`
            : `VOD ${vodInfo.vodId}`,
          subtitle: vodInfo.title,
        });

        const localRecord = await loadVodProgressRecord(vodInfo.vodId);
        if (
          gen !== this.sessionGeneration ||
          getRouteKey(this.currentRoute) !== expectedKey
        ) {
          return;
        }
        const startSeconds = resolveVodStartSeconds({
          urlStartSeconds: route.startSeconds,
          localSavedSeconds: localRecord?.seconds ?? 0,
          lastKnownTwitchBookmarkSeconds:
            localRecord?.lastTwitchBookmarkSeconds ?? null,
          twitchBookmarkSeconds: vodInfo.resumePositionSeconds ?? null,
          vodLengthSeconds: vodInfo.lengthSeconds,
        });
        engine.loadVod(vodInfo, startSeconds);
      }
    } catch (err) {
      if (
        gen !== this.sessionGeneration ||
        getRouteKey(this.currentRoute) !== expectedKey
      ) {
        return;
      }
      ui.setLoading(false);
      const message =
        err instanceof Error
          ? err.message
          : 'Impossibile caricare lo stream di Twitch.';
      ui.setError(message);
      this.infoBadgeEl.className = 'btp-status-badge';
      this.infoBadgeTextEl.textContent = 'ERRORE';
      this.infoTitleEl.textContent = message;
    }
  }
}

function registerServiceWorker(): void {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
}

async function bootstrap(): Promise<void> {
  registerServiceWorker();
  const settings = await loadSettings();
  const app = new BetterTwitchWebApp(settings);
  app.start();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void bootstrap();
  });
} else {
  void bootstrap();
}
