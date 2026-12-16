import { mountDirectory } from './categories';
import {
  createCategoryDetailSkeleton,
  createEmptyState,
  createHomeSkeleton,
  createSearchSkeleton,
  createStreamSkeletonGrid,
} from './skeletons';
import { ordered } from './search-order';
import { ChatComposer } from './chat-composer';
import { fetchProfiles, fetchBadges } from './twitch-client';
import { trackPlayback, loadChannelAvatar, showProfile, preferredChannels, favorites, clearWatchTime } from './personal';
import { setupShell, actionIcon, byId, button, appendMessage, showOnline, showRecommended, type View } from './shell';
import { enhanceControls } from './touch';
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
  directoryPath,
  parseDirectory,
  profilePath,
  parseProfilePath,
  parseUserTargetInput,
  routeToPath,
} from './route-parser';
import {
  fetchAuthMe,
  fetchGame,
  fetchChannelVideos,
  fetchFollowedStreams,
  fetchTopStreams,
  type HelixGameItem,
  type HelixSearchChannelItem,
  type HelixStreamItem,
  type HelixVideoItem,
  logoutTwitch,
  searchTwitch,
  type TwitchAuthState,
  TwitchClientError,
} from './twitch-client';

const RECENT_TARGETS_KEY = 'btp_recent_targets';
const MAX_RECENT_TARGETS = 10;
const ESTIMATED_MB_PER_MINUTE = 45;
const TOAST_DURATION_MS = 1800;

type BrowseTab = View;

interface RecentTarget {
  key: string;
  kind: 'live' | 'vod';
  channel?: string;
  vodId?: string;
  label: string;
  subtitle?: string;
  thumbnail?: string;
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

function isSafeHttpUrl(raw: string): boolean {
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

const AVATAR_TINTS = ['#FFB547', '#5BD3FF', '#FF7AA8', '#2BD48A', '#C9A7FF', '#FF9F5B', '#7EE0FF', '#B4F25C'];

function createChannelAvatar(name: string, imageUrl?: string): HTMLElement {
  const el = document.createElement('span');
  el.className = 'btp-card-avatar';
  el.textContent = name.slice(0, 1).toUpperCase();
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  el.style.background = AVATAR_TINTS[hash % AVATAR_TINTS.length];
  if (imageUrl?.startsWith('https://')) {
    const img = new Image();
    img.alt = '';
    // Not lazy: the image is detached until onload, and mobile Chrome never loads detached lazy images.
    img.onload = () => el.replaceChildren(img);
    img.src = imageUrl;
  }
  return el;
}

function formatUptime(startedAt: string): string {
  const ms = Date.now() - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const minutes = Math.floor(ms / 60_000);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

function formatViewerCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) {
    return '0';
  }
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (count >= 10_000) {
    return `${Math.round(count / 1000)}K`;
  }
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(Math.floor(count));
}

function formatHelixDuration(raw: string): string {
  if (!raw) {
    return '';
  }
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(raw.trim());
  if (!match) {
    return raw;
  }
  const hours = match[1] ? Number.parseInt(match[1], 10) : 0;
  const minutes = match[2] ? Number.parseInt(match[2], 10) : 0;
  const seconds = match[3] ? Number.parseInt(match[3], 10) : 0;
  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? formatDuration(total) : raw;
}

function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    return '';
  }
  const diffDays = Math.floor((Date.now() - ts) / 86_400_000);
  if (diffDays <= 0) {
    return 'Oggi';
  }
  if (diffDays === 1) {
    return 'Ieri';
  }
  if (diffDays < 7) {
    return `${diffDays} giorni fa`;
  }
  try {
    return new Date(ts).toLocaleDateString('it-IT', {
      day: 'numeric',
      month: 'short',
    });
  } catch {
    return '';
  }
}

function formatAuthErrorMessage(reason: string): string {
  switch (reason.trim().toLowerCase()) {
    case 'access_denied':
      return 'Accesso con Twitch annullato.';
    case 'state':
      return 'Sessione OAuth scaduta o non valida. Riprova ad accedere con Twitch.';
    case 'token':
      return 'Impossibile completare il login con Twitch. Riprova tra qualche istante.';
    case 'user':
      return 'Impossibile recuperare il profilo utente da Twitch.';
    case 'server':
      return 'Errore OAuth lato server. Verifica TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET e TWITCH_REDIRECT_URI su Vercel.';
    default:
      return `Accesso Twitch non riuscito (${reason}).`;
  }
}

function isMissingTwitchConfigError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return /Missing TWITCH_CLIENT_ID|TWITCH_CLIENT_SECRET/i.test(err.message);
}

function isDirectLaunchInput(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    /twitch\.tv\//i.test(trimmed) ||
    trimmed.startsWith('/') ||
    /^videos?\/\d+/i.test(trimmed) ||
    /^v?\d{6,}$/i.test(trimmed)
  );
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

  private authState: TwitchAuthState = { authenticated: false, user: null };
  private activeBrowseTab: BrowseTab = 'top-streams';
  private selectedCategory: HelixGameItem | null = null;
  private lastSearchQuery = '';
  private pendingSearchNavigation = false;
  private browseLoadSeq = 0;
  private channelVodsSeq = 0;
  private lastChannelVods: { channel: string; videos: HelixVideoItem[] } | null = null;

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

  private readonly loginBtn = document.getElementById('btp-login-btn') as HTMLAnchorElement;
  private readonly userPillEl = document.getElementById('btp-user-pill') as HTMLElement;
  private readonly userAvatarEl = document.getElementById('btp-user-avatar') as HTMLImageElement;
  private readonly userNameEl = document.getElementById('btp-user-name') as HTMLElement;
  private readonly logoutBtn = document.getElementById('btp-logout-btn') as HTMLButtonElement;
  private readonly authErrorBannerEl = document.getElementById('btp-auth-error-banner') as HTMLElement;
  private readonly authErrorTextEl = document.getElementById('btp-auth-error-text') as HTMLElement;
  private readonly authErrorCloseBtn = document.getElementById('btp-auth-error-close') as HTMLButtonElement;

  private readonly recentListEl = document.getElementById('btp-recent-list') as HTMLElement;
  private readonly landingRecentsWrapEl = document.getElementById('btp-landing-recents-wrap') as HTMLElement;
  private readonly landingRecentsEl = document.getElementById('btp-landing-recents') as HTMLElement;
  private readonly clearRecentsBtn = document.getElementById('btp-clear-recents-btn') as HTMLButtonElement;

  private readonly tabFollowedBtn = document.getElementById('btp-tab-followed') as HTMLButtonElement;
  private readonly tabTopStreamsBtn = document.getElementById('btp-tab-top-streams') as HTMLButtonElement;
  private readonly tabCategoriesBtn = document.getElementById('btp-tab-categories') as HTMLButtonElement;
  private readonly tabSearchBtn = document.getElementById('btp-tab-search') as HTMLButtonElement;
  private readonly categoryFilterEl = document.getElementById('btp-category-filter') as HTMLElement;
  private readonly categoryFilterNameEl = document.getElementById('btp-category-filter-name') as HTMLElement;
  private readonly categoryFilterClearBtn = document.getElementById('btp-category-filter-clear') as HTMLButtonElement;
  private readonly browseRefreshBtn = document.getElementById('btp-browse-refresh-btn') as HTMLButtonElement;
  private readonly followedLoginCtaEl = document.getElementById('btp-followed-login-cta') as HTMLElement;
  private readonly searchDirectRowEl = document.getElementById('btp-search-direct-row') as HTMLElement;
  private readonly searchDirectBtn = document.getElementById('btp-search-direct-btn') as HTMLButtonElement;
  private readonly browseStatusEl = document.getElementById('btp-browse-status') as HTMLElement;
  private readonly browseGridEl = document.getElementById('btp-browse-grid') as HTMLElement;

  private readonly stageEl = document.getElementById('btp-stage') as HTMLElement;
  private readonly playerMountEl = document.getElementById('btp-player-mount') as HTMLElement;
  private readonly emptyStateEl = document.getElementById('btp-empty-state') as HTMLElement;
  private readonly offlineStateEl = document.getElementById('btp-offline-state') as HTMLElement;
  private readonly offlineTitleEl = document.getElementById('btp-offline-title') as HTMLElement;
  private readonly offlineTwitchLinkEl = document.getElementById('btp-offline-twitch-link') as HTMLAnchorElement;
  private readonly offlineRetryBtn = document.getElementById('btp-offline-retry-btn') as HTMLButtonElement;
  private readonly offlineHomeBtn = document.getElementById('btp-offline-home-btn') as HTMLButtonElement;
  private readonly offlineVodsEl = document.getElementById('btp-offline-vods') as HTMLElement;

  private readonly streamInfoEl = document.getElementById('btp-stream-info') as HTMLElement;
  private readonly infoBadgeEl = document.getElementById('btp-info-badge') as HTMLElement;
  private readonly infoBadgeTextEl = document.getElementById('btp-info-badge-text') as HTMLElement;
  private readonly infoChannelEl = document.getElementById('btp-info-channel') as HTMLElement;
  private readonly infoExtraEl = document.getElementById('btp-info-extra') as HTMLElement;
  private readonly infoTitleEl = document.getElementById('btp-info-title') as HTMLElement;
  private readonly reloadBtn = document.getElementById('btp-reload-btn') as HTMLButtonElement;
  private readonly twitchLinkEl = document.getElementById('btp-twitch-link') as HTMLAnchorElement;
  private readonly channelVodsEl = document.getElementById('btp-channel-vods') as HTMLElement;
  private readonly channelVodsTitleEl = document.getElementById('btp-channel-vods-title') as HTMLElement;
  private readonly channelVodsGridEl = document.getElementById('btp-channel-vods-grid') as HTMLElement;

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
    const profileRoute = parseProfilePath(window.location.pathname);
    if (profileRoute) {
      this.openProfilePage(profileRoute.channel, { pushHistory: false });
      return;
    }
    this.clearProfilePage();
    const route = parseAppLocation(window.location.href);
    if (route.kind === 'none') {
      const state = history.state;
      this.activeBrowseTab = state?.view ?? 'top-streams';
      this.selectedCategory = state?.category ?? null;
      const directory = parseDirectory(location.pathname);
      if (directory) {
        const id = directory.gameId;
        this.activeBrowseTab = id ? 'top-streams' : 'categories';
        if (!id) this.selectedCategory = null;
        else if (this.selectedCategory?.id !== id) {
          this.selectedCategory = { id, name: '', boxArtUrl: '', igdbId: '' };
        }
      }
      this.lastSearchQuery = state?.query ?? '';
      this.targetInputEl.value = this.lastSearchQuery;
      this.pendingSearchNavigation = this.activeBrowseTab === 'search';
    }
    this.handleRouteChange(route);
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

  private readonly composer = new ChatComposer();
  private selectWatchPanel!: (name: string) => void;
  private minimized = false;
  private activeProfileChannel: string | null = null;
  private activePlayerChannel = '';
  private readonly vodImages = new Map<string,string>();
  private get browsing() {
    return !this.activeProfileChannel && (this.minimized || this.currentRoute.kind === 'none');
  }

  private initShell(): void {
    setupShell(view => {
      this.selectedCategory = null;
      this.activeBrowseTab = view;
      this.lastSearchQuery = '';
      this.navigateToRoute({ kind: 'none' });
    }, channel => this.navigateToRoute({ kind: 'live', channel }), game => this.openCategory(game));
    const restore = button('Espandi', () => {
      const current = this.currentRoute;
      this.navigateToRoute(current.kind === 'vod' ? {...current,startSeconds:0} : current);
    });
    const close = button('×', () => {
      this.setMini(false);
      this.teardownSession();
      this.handleRouteChange({ kind: 'none' }, true);
    });
    close.title = 'Chiudi player';
    const tools = document.createElement('div');
    tools.id = 'mini-tools';
    tools.append(restore,button('Ⅱ / ▶', () => this.engine?.togglePlay()),close);
    this.stageEl.append(tools);
    const tabs = document.createElement('div');
    tabs.id = 'watch-tabs';
    this.selectWatchPanel = (name: string) => {
      document.querySelector<HTMLElement>('.btp-main')!.dataset.panel = name;
      for (const child of tabs.children)
        child.setAttribute('aria-pressed',String(child.textContent === name));
      if (name === 'Chat') {
        byId('conversation').hidden = false;
        byId('messages').scrollTop = byId('messages').scrollHeight;
      }
    };
    for (const name of ['Chat','Info','Video']) tabs.append(button(name, () => this.selectWatchPanel(name)));
    this.streamInfoEl.after(tabs);
    window.matchMedia('(max-width:900px)').addEventListener('change', event => {
      if (event.matches && !this.playerMountEl.hidden) this.selectWatchPanel('Chat');
    });
    const chat = byId('conversation');
    const toggle = button('Chat', () => {
      chat.hidden = !chat.hidden;
      if (!chat.hidden) byId('messages').scrollTop = byId('messages').scrollHeight;
    });
    toggle.className = 'btp-info-btn';
    toggle.id = 'toggle-chat';
    byId('hide-chat').onclick = () => { chat.hidden = true; };
    // Theater hides the stream info bar, so reopening the chat needs its own button.
    const theaterChat = button('Chat', () => {
      chat.hidden = false;
      byId('messages').scrollTop = byId('messages').scrollHeight;
    });
    theaterChat.id = 'theater-chat-btn';
    theaterChat.setAttribute('aria-label', 'Mostra chat');
    byId('btp-stage').append(theaterChat);
    document.querySelector('.btp-stream-info-actions')!.prepend(toggle);
    const mini = button('', () => this.navigateToRoute({kind:'none'}));
    mini.className = 'btp-info-btn';
    toggle.before(mini);
    const profileBtn = button('', () => {
      if (this.activePlayerChannel) {
        this.openProfilePage(this.activePlayerChannel);
      }
    });
    profileBtn.className = 'btp-info-btn';
    profileBtn.id = 'btp-profile-btn';
    actionIcon(profileBtn, 'Profilo streamer', 'M20 21a8 8 0 1 0-16 0 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z');
    this.twitchLinkEl.before(profileBtn);
    actionIcon(mini,'Riduci a mini player','M3 4h18v16H3z M12 11h6v6h-6z');
    actionIcon(toggle,'Chat','M3 4h18v13H10l-5 4v-4H3z M8 9h8 M8 12h5');
    actionIcon(byId('btp-reload-btn'),'Ricarica stream','M20 10a8 8 0 1 0-1 7 M20 4v6h-6');
    actionIcon(this.twitchLinkEl,'Apri su Twitch','M14 3h7v7 M21 3 10 14 M10 5H4v15h15v-6');
    byId('channel-avatar').onclick = this.infoChannelEl.onclick = () => {
      if (this.activePlayerChannel) {
        this.openProfilePage(this.activePlayerChannel);
      }
    };
  }

  private setMini(enabled: boolean) {
    this.minimized = enabled;
    document.body.classList.toggle('mini', enabled);
    this.playerMountEl.classList.toggle('mini', enabled);
    this.emptyStateEl.hidden = !enabled || Boolean(this.activeProfileChannel);
    if (enabled) {
      this.persistActiveVodProgress(true);
      this.renderRecentTargets();
      this.setWebCssFullscreen(false);
      document.body.classList.remove('btp-web-theater');
      if (!this.activeProfileChannel) {
        if (!this.pendingSearchNavigation) this.targetInputEl.value = '';
        else this.targetInputEl.value = this.lastSearchQuery;
        this.pendingSearchNavigation = false;
        void this.loadActiveBrowseTab();
      }
    }
  }

  private async renderResume() {
    const row = byId('resume');
    row.replaceChildren();
    const entries = this.recentTargets.filter(r => r.kind === 'vod' && r.vodId);
    const heading = document.createElement('h2');
    heading.textContent = 'Continua a guardare';
    const cards = document.createElement('div');
    row.append(heading,cards);
    for (const item of entries) {
      const vodId = item.vodId!;
      const record = await loadVodProgressRecord(vodId);
      if (!record || record.seconds <= 0 || record.durationSeconds <= record.seconds) continue;
      const b = button(item.label, () => this.navigateToRoute({kind:'vod',vodId,startSeconds:0}));
      const title = document.createElement('span');
      title.textContent = item.subtitle || 'Video ' + vodId;
      const time = document.createElement('small');
      time.textContent = formatDuration(record.durationSeconds - record.seconds) + ' rimanenti';
      const progress = document.createElement('progress');
      progress.max = record.durationSeconds;
      progress.value = record.seconds;
      if (item.thumbnail && isSafeHttpUrl(item.thumbnail)) {
        const image = new Image();
        image.src = item.thumbnail;
        image.alt = '';
        image.loading = 'lazy';
        image.onerror = () => image.remove();
        b.prepend(image);
      }
      b.append(title,time,progress);
      cards.append(b);
    }
  }

  private online: HelixStreamItem[] = [];
  private onlineReady = false;
  private stopTracking?: () => void;
  private badges?: ReturnType<typeof fetchBadges>;

  private async loadHome(seq: number) {
    // Initial auth and follows are still loading. populateOnline triggers the first render.
    if (!this.onlineReady) return;
    const {logins,counts} = preferredChannels(this.recentTargets.flatMap(r =>
      r.channel ? [r.channel.toLowerCase()] : []));
    const profiles = await fetchProfiles(logins).catch(() => []);
    if (seq !== this.browseLoadSeq || !this.browsing) return;
    const followed = [...this.online].sort((a,b) =>
      (counts[b.userLogin] || 0) - (counts[a.userLogin] || 0));
    favorites(logins,counts,profiles,followed,channel => this.navigateToRoute({kind:'live',channel}));
    const row = byId('my-live');
    row.hidden = followed.length < 2;
    const rowStreams = followed.slice(1,9);
    const rowGrid = row.querySelector('.btp-browse-grid')!;
    const drawRow = (game: string) => rowGrid.replaceChildren(
      ...rowStreams.filter(s => !game || s.gameName === game).map(s => this.createStreamCard(s)));
    row.querySelector('.btp-chips')?.remove();
    const games = [...new Set(rowStreams.map(s => s.gameName).filter(Boolean))];
    if (games.length > 1) {
      const chips = document.createElement('div');
      chips.className = 'btp-chips';
      for (const game of ['', ...games.slice(0, 6)]) {
        const chip = button(game || 'Tutti', () => {
          chips.querySelectorAll('button').forEach(b => b.classList.toggle('is-active', b === chip));
          drawRow(game);
        });
        if (!game) chip.classList.add('is-active');
        chips.append(chip);
      }
      rowGrid.before(chips);
    }
    drawRow('');
    const category = logins.map(login => profiles.find(p => p.login === login)).find(p => p?.gameId);
    const gameId = category?.gameId || followed.find(s => s.gameId)?.gameId;
    const game = category?.game || followed.find(s => s.gameId)?.gameName;
    if (followed.length) this.feature(followed.slice(0,5));
    const exclude = new Set([...logins,...followed.map(s => s.userLogin)]);
    const discover = (list: HelixStreamItem[]) => list.filter(s => !exclude.has(s.userLogin));
    let matches = gameId ? discover(await fetchTopStreams({gameId,first:24}).catch(() => [])) : [];
    const targeted = matches.length > 0;
    if (!targeted) {
      const popular = await fetchTopStreams({language:'it',first:24});
      matches = discover(popular);
      if (!followed.length && !matches.length) matches = popular;
    }
    if (seq !== this.browseLoadSeq || !this.browsing) return;
    byId('view-title').textContent = targeted ? 'Potrebbero piacerti · ' + game : 'In diretta in italiano';
    if (!followed.length && matches.length) this.feature(matches.splice(0,1));
    this.setBrowseStatus(null);
    if (!matches.length && !followed.length && !byId('featured').childElementCount) {
      this.browseGridEl.replaceChildren(
        createEmptyState(
          'Nessuna diretta disponibile',
          'Prova a ricaricare tra qualche istante o esplora le categorie live.',
          'live'
        )
      );
      return;
    }
    this.browseGridEl.replaceChildren(...matches.slice(0,12).map(s => this.createStreamCard(s)));
  }

  private async populateOnline() {
    const auth = this.authState;
    const streams = auth.authenticated ? await fetchFollowedStreams().catch(() => []) : [];
    if (auth !== this.authState) return;
    this.onlineReady = true;
    this.online = streams;
    showOnline(streams, s => this.navigateToRoute({kind:'live', channel:s.userLogin}));
    if (this.browsing && this.activeBrowseTab === 'top-streams' && !this.selectedCategory)
      void this.loadActiveBrowseTab();
  }

  private feature(streams: HelixStreamItem[]) {
    const area = byId('featured');
    let index = 0;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
      const node = document.createElement(tag);
      node.className = cls;
      if (text) node.textContent = text;
      return node;
    };
    const draw = () => {
      const stream = streams[index];
      const name = stream.userName || stream.userLogin;
      const watch = () => this.navigateToRoute({ kind: 'live', channel: stream.userLogin });
      const hero = el('section', 'btp-hero');

      const media = el('button', 'btp-hero-media');
      media.type = 'button';
      media.setAttribute('aria-label', `Guarda ${name}`);
      media.onclick = watch;
      if (isSafeHttpUrl(stream.thumbnailUrl)) {
        const img = el('img', 'btp-hero-thumb');
        img.src = stream.thumbnailUrl.replace('440x248', '1280x720');
        img.alt = '';
        media.append(img);
      }
      const badges = el('div', 'btp-hero-badges');
      badges.append(el('span', 'btp-card-live-badge', 'LIVE'), el('span', 'btp-hero-chip', `${formatViewerCount(stream.viewerCount)} spettatori`));
      const play = el('span', 'btp-hero-play');
      play.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>';
      const eq = el('span', 'btp-hero-eq');
      eq.setAttribute('aria-hidden', 'true');
      eq.append(...[0, 1, 2, 3].map(() => document.createElement('i')));
      media.append(badges, play, eq);

      const info = el('div', 'btp-hero-info');
      info.append(el('span', 'btp-hero-kicker', `In evidenza · ${index + 1}/${streams.length}`));
      const who = el('div', 'btp-hero-who');
      const whoText = el('div', 'btp-hero-who-text');
      whoText.append(el('span', 'btp-hero-name', name), el('span', 'btp-hero-game', [stream.gameName, stream.language?.toUpperCase()].filter(Boolean).join(' · ')));
      who.append(createChannelAvatar(name, stream.profileImageUrl), whoText);
      const title = el('h2', 'btp-hero-title', stream.title || name);
      const actions = el('div', 'btp-hero-actions');
      const cta = el('button', 'btp-hero-cta');
      cta.type = 'button';
      cta.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg>';
      cta.append('Guarda ora');
      cta.onclick = watch;
      const profile = el('button', 'btp-hero-secondary', 'Profilo');
      profile.type = 'button';
      profile.onclick = () => this.openProfilePage(stream.userLogin);
      actions.append(cta, profile);
      info.append(who, title, actions);
      hero.append(media, info);
      area.replaceChildren(hero);
      if (streams.length > 1) {
        const dots = el('div', 'btp-hero-dots');
        streams.forEach((_, i) => {
          const dot = el('button', i === index ? 'is-active' : '');
          dot.type = 'button';
          dot.setAttribute('aria-label', `Slide ${i + 1}`);
          dot.onclick = () => { index = i; draw(); };
          dots.append(dot);
        });
        info.append(dots);
        // Advancing on animationend keeps autoplay in sync with the bar, which CSS pauses on hover and disables for reduced motion.
        const progress = document.createElement('div');
        progress.className = 'btp-hero-progress';
        progress.addEventListener('animationend', () => {
          index = (index + 1) % streams.length;
          draw();
        });
        dots.querySelector('.is-active')!.append(progress);
      }
    };
    draw();
  }


  public start(): void {
    this.initShell();
    void fetchTopStreams({language:'it',first:20})
      .then(list => showRecommended(list, s => this.navigateToRoute({kind:'live',channel:s.userLogin})))
      .catch(() => {});
    this.applyWebTheme(this.settings.themePreset, this.settings.customAccentColor);
    this.applySettingsToDrawerDom(this.settings);
    this.inspectAuthErrorQuery();
    this.bindChromeEvents();
    this.bindBrowseEvents();
    this.bindDrawerEvents();
    this.renderRecentTargets();
    this.renderAuthState();

    window.addEventListener('pagehide', this.onPageUnload);
    window.addEventListener('beforeunload', this.onPageUnload);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('popstate', this.onPopState);
    document.addEventListener('keydown', this.onDocumentKeyDown, true);

    this.unwatchSettings = onSettingsChanged((nextSettings) => {
      this.handleSettingsChange(nextSettings);
    });

    const initialRoute = parseAppLocation(window.location.href);
    const initialProfile = parseProfilePath(window.location.pathname);
    if (initialProfile) {
      this.openProfilePage(initialProfile.channel, { pushHistory: false });
    } else if (initialRoute.kind === 'none') {
      this.onPopState();
    } else {
      this.handleRouteChange(initialRoute, true);
    }
    void this.loadAuthState();
  }

  private inspectAuthErrorQuery(): void {
    try {
      const url = new URL(window.location.href);
      const authError = url.searchParams.get('auth_error');
      if (!authError) {
        return;
      }
      this.authErrorTextEl.textContent = formatAuthErrorMessage(authError);
      this.authErrorBannerEl.hidden = false;
      url.searchParams.delete('auth_error');
      const cleaned = `${url.pathname}${url.search}${url.hash}` || '/';
      history.replaceState(null, '', cleaned);
    } catch {
      // Ignore URL parsing errors.
    }
  }

  private async loadAuthState(): Promise<void> {
    const state = await fetchAuthMe();
    this.authState = state;
    this.renderAuthState();

    void this.populateOnline();
    if (state.authenticated && this.browsing && this.activeBrowseTab === 'followed') {
      void this.loadActiveBrowseTab();
    }
  }

  private renderAuthState(): void {
    this.composer.setAuth(this.authState);
    if (this.authState.authenticated && this.authState.user) {
      const displayName =
        this.authState.user.displayName || this.authState.user.login;
      this.loginBtn.hidden = true;
      this.userPillEl.hidden = false;
      this.userNameEl.textContent = displayName;
      this.userAvatarEl.alt = displayName;
      if (isSafeHttpUrl(this.authState.user.profileImageUrl)) {
        this.userAvatarEl.src = this.authState.user.profileImageUrl;
        this.userAvatarEl.hidden = false;
      } else {
        this.userAvatarEl.src = '';
        this.userAvatarEl.hidden = true;
      }
      return;
    }

    this.loginBtn.hidden = false;
    this.userPillEl.hidden = true;
    this.userAvatarEl.src = '';
    this.userNameEl.textContent = '';
  }

  private bindChromeEvents(): void {
    this.brandLinkEl.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      this.lastSearchQuery = '';
      this.selectedCategory = null;
      this.activeBrowseTab = 'top-streams';
      this.navigateToRoute({ kind: 'none' });
    });

    this.searchFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submitTargetInput(this.targetInputEl, this.searchErrorEl);
    });


    this.targetInputEl.addEventListener('input', () => {
      this.searchErrorEl.hidden = true;
    });


    this.authErrorCloseBtn.addEventListener('click', () => {
      this.authErrorBannerEl.hidden = true;
    });

    this.logoutBtn.addEventListener('click', async () => {
      this.logoutBtn.disabled = true;
      try {
        await logoutTwitch();
      } catch {
        // Ignore logout network failures and clear client auth state.
      } finally {
        this.logoutBtn.disabled = false;
      }
      this.authState = { authenticated: false, user: null };
      void this.populateOnline();
      this.renderAuthState();
      if (this.browsing && this.activeBrowseTab === 'followed') {
        void this.loadActiveBrowseTab();
      }
    });

    this.clearRecentsBtn.addEventListener('click', () => {
      clearWatchTime();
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

  private bindBrowseEvents(): void {
    const tabButtons: Array<[HTMLButtonElement, BrowseTab]> = [
      [this.tabFollowedBtn, 'followed'],
      [this.tabTopStreamsBtn, 'top-streams'],
      [this.tabCategoriesBtn, 'categories'],
      [this.tabSearchBtn, 'search'],
    ];

    for (const [btn, tab] of tabButtons) {
      btn.addEventListener('click', () => {
        if (tab === 'search' && !this.lastSearchQuery) {
          return;
        }
        this.activeBrowseTab = tab;
        void this.loadActiveBrowseTab();
      });
    }

    this.categoryFilterClearBtn.addEventListener('click', () => {
      this.selectedCategory = null;
      this.activeBrowseTab = 'categories';
      this.navigateToRoute({kind:'none'});
    });

    this.browseRefreshBtn.addEventListener('click', () => {
      if (this.activeBrowseTab !== 'followed') {
        void this.populateOnline();
        if (this.activeBrowseTab === 'top-streams' && !this.selectedCategory) return;
      }
      void this.loadActiveBrowseTab();
    });
  }

  private syncBrowseTabButtons(): void {
    this.tabSearchBtn.hidden = !this.lastSearchQuery;

    const tabs: Array<[HTMLButtonElement, BrowseTab]> = [
      [this.tabFollowedBtn, 'followed'],
      [this.tabTopStreamsBtn, 'top-streams'],
      [this.tabCategoriesBtn, 'categories'],
      [this.tabSearchBtn, 'search'],
    ];

    for (const [btn, tab] of tabs) {
      btn.setAttribute(
        'aria-selected',
        this.activeBrowseTab === tab ? 'true' : 'false'
      );
    }

    const showCatFilter =
      this.activeBrowseTab === 'top-streams' && this.selectedCategory !== null;
    this.categoryFilterEl.hidden = !showCatFilter;
    this.categoryFilterNameEl.textContent = this.selectedCategory?.name ?? '';
  }

  private setBrowseStatus(message: string | null, isError = false): void {
    if (!message) {
      this.browseStatusEl.hidden = true;
      this.browseStatusEl.textContent = '';
      this.browseStatusEl.classList.remove('is-error');
      return;
    }
    this.browseStatusEl.hidden = false;
    this.browseStatusEl.classList.toggle('loading',message.startsWith('Caricamento'));
    this.browseStatusEl.textContent = message;
    this.browseStatusEl.classList.toggle('is-error', isError);
  }

  private formatBrowseError(err: unknown): string {
    if (isMissingTwitchConfigError(err)) {
      return 'Esplorazione Twitch API non configurata: imposta TWITCH_CLIENT_ID e TWITCH_CLIENT_SECRET nelle variabili ambiente su Vercel. Puoi comunque aprire un canale o VOD direttamente dalla barra sopra.';
    }
    const detail = err instanceof Error ? err.message : String(err);
    return `Impossibile caricare i dati da Twitch (${detail}). Puoi comunque aprire direttamente un canale o VOD dalla barra sopra.`;
  }

  private closeDirectory?: () => void;

  private async loadActiveBrowseTab(): Promise<void> {
    if (!this.browsing) {
      return;
    }

    this.closeDirectory?.();
    this.closeDirectory = undefined;
    const seq = ++this.browseLoadSeq;
    const tab = this.activeBrowseTab;
    if (tab === 'top-streams' && this.selectedCategory && !this.selectedCategory.name) {
      this.setBrowseStatus(null);
      this.browseGridEl.replaceChildren(createCategoryDetailSkeleton());
      try {
        const game = await fetchGame(this.selectedCategory.id);
        if (!this.browsing || seq !== this.browseLoadSeq) return;
        if (!game) {
          this.selectedCategory = null;
          this.activeBrowseTab = 'categories';
          history.replaceState(null, '', directoryPath());
          return this.loadActiveBrowseTab();
        }
        this.selectedCategory = game;
      } catch (error) {
        if (this.browsing && seq === this.browseLoadSeq) {
          this.browseGridEl.replaceChildren();
          this.setBrowseStatus(this.formatBrowseError(error), true);
        }
        return;
      }
    }
    byId('result-tools').hidden = true;
    this.searchDirectRowEl.hidden = true;
    this.syncBrowseTabButtons();
    byId('featured').replaceChildren();
    byId('favorites').hidden = byId('my-live').hidden = true;
    byId('browse').classList.toggle('home', tab === 'top-streams' && !this.selectedCategory);
    byId('browse').dataset.view = tab;
    const titles = {
      'top-streams': 'In diretta', followed: 'Canali seguiti', categories: 'Categorie',
      history: 'Cronologia', search: 'Risultati per “' + this.lastSearchQuery + '”'
    };
    byId('view-title').textContent = titles[tab];
    const subtitles: Partial<Record<typeof tab, string>> = {
      categories: 'Esplora giochi e community. Spettatori aggiornati in tempo reale.',
      history: 'Salvata solo su questo dispositivo.',
    };
    byId('view-title').dataset.sub = subtitles[tab] ?? '';
    document.querySelectorAll<HTMLElement>('#rail [data-view]').forEach(el =>
      el.classList.toggle('selected',el.dataset.view === tab));
    if (tab === 'history') {
      this.setBrowseStatus(null);
      if (this.recentTargets.length === 0) {
        this.browseGridEl.replaceChildren(
          createEmptyState(
            'La cronologia è vuota',
            'I canali e i VOD che guardi appariranno qui automaticamente.',
            'history'
          )
        );
      } else {
        this.browseGridEl.replaceChildren();
      }
      return;
    }
    this.followedLoginCtaEl.hidden = true;
    this.searchDirectRowEl.hidden = true;
    this.browseGridEl.classList.toggle('is-categories', tab === 'categories');

    if (tab === 'followed') {
      if (!this.authState.authenticated) {
        this.browseGridEl.replaceChildren();
        this.setBrowseStatus(null);
        this.followedLoginCtaEl.hidden = false;
        return;
      }

      this.setBrowseStatus(null);
      this.browseGridEl.replaceChildren(createStreamSkeletonGrid(8));
      try {
        const streams = await fetchFollowedStreams();
        if (seq !== this.browseLoadSeq || !this.browsing) {
          return;
        }
        if (streams.length === 0) {
          void this.populateOnline();
          this.browseGridEl.replaceChildren(
            createEmptyState(
              'Nessun seguito in diretta',
              'Nessuno dei canali che segui sta trasmettendo al momento.',
              'live'
            )
          );
          return;
        }
        this.renderStreamCards(this.browseGridEl, streams);
      } catch (err) {
        if (seq !== this.browseLoadSeq || !this.browsing) {
          return;
        }
        if (err instanceof TwitchClientError && err.statusCode === 401) {
          this.authState = { authenticated: false, user: null };
          void this.populateOnline();
          this.renderAuthState();
          this.browseGridEl.replaceChildren();
          this.setBrowseStatus(null);
          this.followedLoginCtaEl.hidden = false;
          return;
        }
        this.browseGridEl.replaceChildren();
        this.setBrowseStatus(this.formatBrowseError(err), true);
      }
      return;
    }

    if (tab === 'categories' || (tab === 'top-streams' && this.selectedCategory)) {
      this.categoryFilterEl.hidden = true;
      byId('view-title').textContent = this.selectedCategory?.name || 'Categorie';
      byId('view-title').dataset.sub = this.selectedCategory ? '' : 'Esplora giochi e community. Spettatori aggiornati in tempo reale.';
      byId('browse').dataset.view = 'categories';
      document.querySelectorAll<HTMLElement>('#rail [data-view]').forEach(el =>
        el.classList.toggle('selected',el.dataset.view === 'categories'));
      this.closeDirectory = mountDirectory(this.selectedCategory, this.browseGridEl, {
        stream: stream => this.createStreamCard(stream),
        game: game => this.createCategoryCard(game),
        video: (video,clip) => this.createVodCard(video,clip),
        close: () => this.categoryFilterClearBtn.click(),
        status: (text,error) => this.setBrowseStatus(text,error),
      });
      return;
    }

    if (tab === 'top-streams') {
      this.setBrowseStatus(null);
      this.browseGridEl.replaceChildren(createHomeSkeleton());
      try {
        await this.loadHome(seq);
      } catch (err) {
        if (seq === this.browseLoadSeq && this.browsing) {
          this.browseGridEl.replaceChildren();
          this.setBrowseStatus(this.formatBrowseError(err), true);
        }
      }
      return;
    }

    // tab === 'search'
    const query = this.lastSearchQuery.trim();
    if (!query) {
      this.setBrowseStatus(null);
      this.browseGridEl.replaceChildren(
        createEmptyState(
          'Cerca su Twitch',
          'Inserisci il nome di uno streamer, una categoria o incolla un link Twitch.',
          'search'
        )
      );
      return;
    }

    this.updateDirectChannelAction(query);
    this.setBrowseStatus(null);
    this.browseGridEl.replaceChildren(createSearchSkeleton());
    try {
      const results = await searchTwitch(query);
      if (seq !== this.browseLoadSeq || !this.browsing) {
        return;
      }
      if (results.channels.length === 0 && results.categories.length === 0) {
        this.browseGridEl.replaceChildren(
          createEmptyState(
            `Nessun risultato per "${query}"`,
            'Controlla eventuali errori di battitura o prova un altro termine.',
            'search'
          )
        );
        return;
      }
      this.resultTools(true, (kind,order) => {
        this.searchDirectRowEl.hidden = kind === 'games' || kind === 'live' || !this.searchDirectBtn.onclick;
        const channels = kind === 'games' ? [] : results.channels.filter(ch => kind !== 'live' || ch.isLive);
        const games = kind === 'all' || kind === 'games' ? [...results.categories] : [];
        if (order === 'name') games.sort((a,b) => a.name.localeCompare(b.name,'it'));
        if (!channels.length && !games.length) {
          this.browseGridEl.replaceChildren(
            createEmptyState(
              'Nessun risultato con questi filtri',
              'Modifica il filtro o il criterio di ordinamento.',
              'search'
            )
          );
          return;
        }
        this.renderSearchResults(ordered(channels,order),games);
      });
    } catch (err) {
      if (seq !== this.browseLoadSeq || !this.browsing) {
        return;
      }
      this.browseGridEl.replaceChildren();
      this.setBrowseStatus(this.formatBrowseError(err), true);
    }
  }

  private updateDirectChannelAction(query: string): void {
    const candidate = parseUserTargetInput(query);
    if (candidate && candidate.kind === 'live') {
      this.searchDirectRowEl.hidden = false;
      this.searchDirectBtn.textContent = `Apri direttamente il canale ${candidate.channel}`;
      this.searchDirectBtn.onclick = () => {
        this.navigateToRoute(candidate);
      };
      return;
    }
    this.searchDirectRowEl.hidden = true;
    this.searchDirectBtn.onclick = null;
  }

  private createStreamCard(stream: HelixStreamItem): HTMLButtonElement {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'btp-stream-card';
    card.addEventListener('click', () => {
      this.navigateToRoute({ kind: 'live', channel: stream.userLogin });
    });

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'btp-card-thumb-wrap';

    if (isSafeHttpUrl(stream.thumbnailUrl)) {
      const img = document.createElement('img');
      img.className = 'btp-card-thumb';
      img.src = stream.thumbnailUrl;
      img.alt = stream.title || stream.userName || stream.userLogin;
      img.loading = 'lazy';
      thumbWrap.appendChild(img);
    }

    const liveBadge = document.createElement('span');
    liveBadge.className = 'btp-card-live-badge';
    liveBadge.textContent = 'LIVE';

    const viewers = document.createElement('span');
    viewers.className = 'btp-card-viewers';
    viewers.textContent = `${formatViewerCount(stream.viewerCount)} spettatori`;

    thumbWrap.append(liveBadge, viewers);
    const uptime = formatUptime(stream.startedAt);
    if (uptime) {
      const uptimeBadge = document.createElement('span');
      uptimeBadge.className = 'btp-card-uptime';
      uptimeBadge.textContent = uptime;
      thumbWrap.append(uptimeBadge);
    }

    const body = document.createElement('div');
    body.className = 'btp-card-body';
    body.append(createChannelAvatar(stream.userName || stream.userLogin, stream.profileImageUrl));
    const text = document.createElement('div');
    text.className = 'btp-card-text';
    body.append(text);

    const title = document.createElement('span');
    title.className = 'btp-card-title';
    title.textContent = stream.title || stream.userName || stream.userLogin;
    title.title = stream.title || '';

    const channel = document.createElement('span');
    channel.className = 'btp-card-channel';
    channel.textContent = stream.userName || stream.userLogin;

    text.append(title, channel);
    if (stream.gameName) {
      const meta = document.createElement('span');
      meta.className = 'btp-card-meta';
      meta.textContent = stream.gameName;
      text.appendChild(meta);
    }

    card.append(thumbWrap, body);
    return card;
  }

  private resultTools(search: boolean, draw: (kind:string, order:string) => void) {
    const kind = byId('result-kind') as HTMLSelectElement;
    const order = byId('result-order') as HTMLSelectElement;
    byId('result-tools').hidden = false;
    kind.hidden = !search;
    kind.value = 'all';
    order.value = 'default';
    order.options[0].textContent = search ? 'Rilevanza' : 'Ordine Twitch';
    const refresh = () => {
      const categories = kind.value === 'games';
      for (const opt of order.options) opt.disabled = categories && !['default','name'].includes(opt.value);
      if (order.selectedOptions[0].disabled) order.value = 'default';
      draw(kind.value,order.value);
    };
    kind.onchange = order.onchange = refresh;
    refresh();
  }

  private renderStreamCards(container: HTMLElement, streams: HelixStreamItem[]): void {
    if (this.activeBrowseTab === 'followed') {
      byId('view-title').dataset.sub = streams.length === 1 ? '1 canale in diretta' : `${streams.length} canali in diretta`;
      this.online = streams;
      showOnline(streams, s => this.navigateToRoute({ kind:'live',channel:s.userLogin }));
    }
    this.resultTools(false, (_,order) =>
      container.replaceChildren(...ordered(streams,order).map(s => this.createStreamCard(s))));
  }

  private openCategory(game: HelixGameItem) {
    this.selectedCategory = game;
    this.activeBrowseTab = 'top-streams';
    this.lastSearchQuery = '';
    this.navigateToRoute({kind:'none'});
  }

  private createCategoryCard(game: HelixGameItem): HTMLButtonElement {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'btp-category-card';
    card.addEventListener('click', () => this.openCategory(game));

    const artWrap = document.createElement('div');
    artWrap.className = 'btp-category-art-wrap';

    if (isSafeHttpUrl(game.boxArtUrl)) {
      const img = document.createElement('img');
      img.className = 'btp-category-art';
      img.src = game.boxArtUrl;
      img.alt = game.name;
      img.loading = 'lazy';
      artWrap.appendChild(img);
    }

    const name = document.createElement('span');
    name.className = 'btp-category-name';
    name.textContent = game.name;
    name.title = game.name;

    card.append(artWrap, name);
    if (typeof game.viewerCount === 'number' && Number.isFinite(game.viewerCount)) {
      const viewers = document.createElement('span');
      viewers.className = 'btp-category-viewers';
      viewers.textContent = `${formatViewerCount(game.viewerCount)} spettatori`;
      card.append(viewers);
    }
    return card;
  }

  private createSearchChannelCard(ch: HelixSearchChannelItem): HTMLButtonElement {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'btp-search-channel-card';
    card.addEventListener('click', () => {
      if (!ch.isLive) {
        this.openProfilePage(ch.broadcasterLogin, { offline: true });
        return;
      }
      this.navigateToRoute({ kind: 'live', channel: ch.broadcasterLogin });
    });

    const avatarWrap = document.createElement('div');
    avatarWrap.className = 'btp-search-channel-avatar-wrap';

    if (isSafeHttpUrl(ch.thumbnailUrl)) {
      const avatar = document.createElement('img');
      avatar.className = 'btp-search-channel-avatar';
      avatar.src = ch.thumbnailUrl;
      avatar.alt = ch.displayName || ch.broadcasterLogin;
      avatar.loading = 'lazy';
      avatarWrap.appendChild(avatar);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'btp-search-channel-avatar';
      avatarWrap.appendChild(placeholder);
    }

    if (ch.isLive) {
      const liveDot = document.createElement('span');
      liveDot.className = 'btp-search-channel-live-dot';
      liveDot.textContent = 'LIVE';
      avatarWrap.appendChild(liveDot);
    }

    const info = document.createElement('div');
    info.className = 'btp-search-channel-info';

    const title = document.createElement('span');
    title.className = 'btp-card-title';
    title.textContent = ch.displayName || ch.broadcasterLogin;

    const loginMeta = document.createElement('span');
    loginMeta.className = 'btp-card-channel';
    loginMeta.textContent = ch.isLive
      ? `@${ch.broadcasterLogin}${ch.gameName ? ` · ${ch.gameName}` : ''}`
      : `@${ch.broadcasterLogin} · Offline`;

    if (ch.isLive && ch.viewerCount != null) {
      loginMeta.textContent += ' · ' + formatViewerCount(ch.viewerCount) + ' spettatori';
    }
    info.append(title, loginMeta);
    if (ch.title) {
      const desc = document.createElement('span');
      desc.className = 'btp-card-meta';
      desc.textContent = ch.title;
      desc.title = ch.title;
      info.appendChild(desc);
    }

    if (ch.isLive && ch.previewUrl?.startsWith('https://')) {
      const preview = new Image();
      preview.className = 'search-frame';
      preview.alt = '';
      preview.loading = 'lazy';
      preview.onerror = () => preview.remove();
      preview.src = ch.previewUrl;
      card.append(preview);
    } else if (!ch.isLive) {
      const offline = document.createElement('div');
      offline.className = 'search-offline';
      const portrait = avatarWrap.querySelector('img')?.cloneNode() as HTMLImageElement | undefined;
      if (portrait) {
        portrait.alt = '';
        offline.append(portrait);
      }
      card.append(offline);
    }
    card.append(avatarWrap, info);
    return card;
  }

  private renderSearchResults(
    channels: HelixSearchChannelItem[],
    categories: HelixGameItem[]
  ): void {
    const fragment = document.createDocumentFragment();

    if (channels.length > 0) {
      const label = document.createElement('div');
      label.className = 'btp-browse-section-label';
      label.textContent = 'Canali';
      fragment.appendChild(label);

      for (const ch of channels) {
        fragment.appendChild(this.createSearchChannelCard(ch));
      }
    }

    if (categories.length > 0) {
      const label = document.createElement('div');
      label.className = 'btp-browse-section-label';
      label.textContent = 'Categorie';
      fragment.appendChild(label);

      for (const cat of categories) {
        fragment.appendChild(this.createCategoryCard(cat));
      }
    }

    this.browseGridEl.replaceChildren(fragment);
  }

  private createVodCard(video: HelixVideoItem, isClip = false): HTMLButtonElement {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'btp-stream-card';
    card.addEventListener('click', () => {
      if (isClip && isSafeHttpUrl(video.url)) {
        window.open(video.url, '_blank', 'noopener,noreferrer');
        return;
      }
      this.navigateToRoute({ kind: 'vod', vodId: video.id, startSeconds: 0 });
    });

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'btp-card-thumb-wrap';

    if (isSafeHttpUrl(video.thumbnailUrl)) {
      const img = document.createElement('img');
      img.className = 'btp-card-thumb';
      img.src = video.thumbnailUrl;
      img.alt = video.title || (isClip ? `Clip ${video.id}` : `VOD ${video.id}`);
      img.loading = 'lazy';
      thumbWrap.appendChild(img);
    }

    if (isClip) {
      const clipBadge = document.createElement('span');
      clipBadge.className = 'btp-card-clip-badge';
      clipBadge.textContent = 'CLIP';
      thumbWrap.appendChild(clipBadge);
    }

    const durationLabel = formatHelixDuration(video.duration);
    if (durationLabel) {
      const durBadge = document.createElement('span');
      durBadge.className = 'btp-card-duration';
      durBadge.textContent = durationLabel;
      thumbWrap.appendChild(durBadge);
    }

    if (video.viewCount > 0) {
      const views = document.createElement('span');
      views.className = 'btp-card-viewers';
      views.textContent = `${formatViewerCount(video.viewCount)} visual.`;
      thumbWrap.appendChild(views);
    }

    const body = document.createElement('div');
    body.className = 'btp-card-body';

    const title = document.createElement('span');
    title.className = 'btp-card-title';
    title.textContent = video.title || `VOD ${video.id}`;
    title.title = video.title || '';

    const metaParts = [
      video.userName || video.userLogin,
      formatRelativeDate(video.createdAt),
    ].filter(Boolean);
    const meta = document.createElement('span');
    meta.className = 'btp-card-meta';
    meta.textContent = metaParts.join(' · ');

    body.append(title, meta);
    card.append(thumbWrap, body);
    return card;
  }

  private renderOfflineQuickVods(videos: HelixVideoItem[]): void {
    this.offlineVodsEl.replaceChildren();
    if (this.offlineStateEl.hidden || videos.length === 0) {
      this.offlineVodsEl.hidden = true;
      return;
    }
    const quickSlice = videos.slice(0, 3);
    for (const video of quickSlice) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btp-btn-secondary';
      const dur = formatHelixDuration(video.duration);
      const shortTitle =
        video.title.length > 26
          ? `${video.title.slice(0, 26).trimEnd()}…`
          : video.title || `VOD ${video.id}`;
      btn.textContent = dur ? `VOD: ${shortTitle} (${dur})` : `VOD: ${shortTitle}`;
      btn.title = video.title || `VOD ${video.id}`;
      btn.addEventListener('click', () => {
        this.navigateToRoute({ kind: 'vod', vodId: video.id, startSeconds: 0 });
      });
      this.offlineVodsEl.appendChild(btn);
    }
    this.offlineVodsEl.hidden = false;
  }

  private renderChannelVodsSection(channel: string, videos: HelixVideoItem[]): void {
    if (this.currentRoute.kind === 'none') {
      this.channelVodsEl.hidden = true;
      return;
    }

    const filtered =
      this.currentRoute.kind === 'vod'
        ? videos.filter((v) => v.id !== this.activeVodId)
        : videos;

    if (filtered.length === 0) {
      this.channelVodsEl.hidden = true;
      this.channelVodsGridEl.replaceChildren();
      return;
    }

    this.channelVodsTitleEl.textContent = `VOD recenti di ${channel}`;
    this.channelVodsGridEl.replaceChildren(
      ...filtered.map((video) => this.createVodCard(video))
    );
    this.channelVodsEl.hidden = false;
  }

  private async loadChannelRecentVods(channel: string): Promise<void> {
    const cleanChannel = channel.trim().toLowerCase();
    if (!cleanChannel) {
      return;
    }

    if (this.lastChannelVods && this.lastChannelVods.channel === cleanChannel) {
      this.renderChannelVodsSection(cleanChannel, this.lastChannelVods.videos);
      this.renderOfflineQuickVods(this.lastChannelVods.videos);
      return;
    }

    const seq = ++this.channelVodsSeq;
    try {
      const videos = await fetchChannelVideos(cleanChannel);
      if (seq !== this.channelVodsSeq || this.currentRoute.kind === 'none') {
        return;
      }
      this.vodImages.clear();
      for (const video of videos) this.vodImages.set(video.id, video.thumbnailUrl);
      this.lastChannelVods = { channel: cleanChannel, videos };
      this.renderChannelVodsSection(cleanChannel, videos);
      this.renderOfflineQuickVods(videos);
    } catch {
      if (seq === this.channelVodsSeq) {
        this.channelVodsEl.hidden = true;
        this.offlineVodsEl.hidden = true;
      }
    }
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
    rootStyle.setProperty('--btp-bg', preset === 'twitch' ? '#09090f' : palette.surface);
    rootStyle.setProperty('--btp-surface', preset === 'twitch' ? '#15151e' : palette.card);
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
    document.querySelector<HTMLElement>('.btp-app')!.inert = true;
    this.settingsBackdropEl.hidden = false;
    this.settingsDrawerEl.hidden = false;
    this.settingsBtn.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      this.settingsBackdropEl.classList.add('is-open');
      this.settingsDrawerEl.classList.add('is-open');
      byId('btp-settings-close-btn').focus();
    });
  }

  private closeSettingsDrawer(): void {
    document.querySelector<HTMLElement>('.btp-app')!.inert = false;
    this.settingsBtn.focus();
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
    const raw = inputEl.value.trim();
    if (!raw) {
      errorEl.textContent =
        'Inserisci una ricerca, un nome canale (es. dario_moccia) o un link Twitch/VOD.';
      errorEl.hidden = false;
      inputEl.focus();
      return;
    }

    errorEl.hidden = true;

    if (isDirectLaunchInput(raw)) {
      const parsed = parseUserTargetInput(raw);
      if (!parsed || parsed.kind === 'none') {
        errorEl.textContent = 'URL Twitch o ID VOD non valido.';
        errorEl.hidden = false;
        inputEl.focus();
        return;
      }
      this.navigateToRoute(parsed);
      return;
    }

    this.targetInputEl.value = raw;
    this.selectedCategory = null;
    this.lastSearchQuery = raw;
    this.activeBrowseTab = 'search';
    this.pendingSearchNavigation = true;
    this.navigateToRoute({ kind: 'none' });
  }

  private navigateToRoute(route: TwitchRoute): void {
    this.clearProfilePage();
    const nextPath = route.kind === 'none' && (this.activeBrowseTab === 'categories' || this.selectedCategory)
      ? directoryPath(this.selectedCategory?.id)
      : routeToPath(route);
    const currentPath = `${window.location.pathname}${window.location.search}`;
    const state = route.kind === 'none' ? {
      view: this.activeBrowseTab, category: this.selectedCategory, query: this.lastSearchQuery
    } : null;
    if (currentPath !== nextPath || (state && JSON.stringify(history.state) !== JSON.stringify(state))) {
      history.pushState(state, '', nextPath);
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

  private renderRecentChipList(container: HTMLElement, detailed = false): void {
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
      if (detailed) {
        const thumb = document.createElement('span');
        thumb.className = 'btp-recent-thumb';
        thumb.textContent = item.label.slice(0, 1).toUpperCase();
        if (item.thumbnail && isSafeHttpUrl(item.thumbnail)) {
          const img = new Image();
          img.alt = '';
          img.loading = 'lazy';
          img.onload = () => thumb.replaceChildren(img);
          img.src = item.thumbnail;
        }
        const sub = document.createElement('small');
        sub.className = 'btp-recent-sub';
        sub.textContent = [item.subtitle, item.kind === 'live' ? 'Diretta' : 'VOD'].filter(Boolean).join(' · ');
        const when = document.createElement('time');
        when.className = 'btp-recent-when';
        when.textContent = formatRelativeDate(new Date(item.updatedAtMs).toISOString());
        mainBtn.prepend(thumb);
        mainBtn.append(sub, when);
      }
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
    void this.renderResume();
    if (this.activeBrowseTab === 'history') this.setBrowseStatus(hasRecents ? null : 'La cronologia è vuota.');
    this.landingRecentsWrapEl.hidden = !hasRecents;
    if (!hasRecents) {
      this.recentListEl.replaceChildren();
      this.landingRecentsEl.replaceChildren();
      return;
    }
    this.renderRecentChipList(this.recentListEl);
    this.renderRecentChipList(this.landingRecentsEl, true);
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
    window.scrollTo(0,0);
    if (route.kind === 'none' && this.ui && this.engine && !this.playerMountEl.hidden &&
        !this.playerMountEl.shadowRoot?.querySelector('.btp-error-overlay.btp-visible')) {
      this.setMini(true);
      return;
    }
    if (this.minimized) {
      this.setMini(false);
      if (nextKey === getRouteKey(this.currentRoute) &&
          !(route.kind === 'vod' && route.startSeconds && this.currentRoute.kind === 'vod' &&
            this.currentRoute.startSeconds !== route.startSeconds)) {
        this.targetInputEl.value = route.kind === 'live' ? route.channel : routeToPath(route);
        return;
      }
    }
    if (route.kind === 'none' && this.currentRoute.kind === 'none' && !forceReload) {
      this.showEmptyState();
      return;
    }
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
    this.channelVodsSeq++;
    this.lastChannelVods = null;
    this.channelVodsEl.hidden = true;
    this.channelVodsGridEl.replaceChildren();
    this.offlineVodsEl.hidden = true;
    this.offlineVodsEl.replaceChildren();
    this.teardownSession();
    this.renderRecentTargets();

    if (route.kind === 'none') {
      this.showEmptyState();
      return;
    }

    this.pendingSearchNavigation = false;

    if (route.kind === 'live') {
      this.targetInputEl.value = route.channel;
      document.title = `${route.channel} — BetterTwitchPlayer`;
    } else {
      this.targetInputEl.value = `videos/${route.vodId}`;
      document.title = `VOD ${route.vodId} — BetterTwitchPlayer`;
    }

    void this.startRouteSession(route);
  }

  private clearProfilePage(): void {
    if (!this.activeProfileChannel) return;
    this.activeProfileChannel = null;
    document.body.classList.remove('viewing-profile');
    void showProfile();
  }

  private openProfilePage(
    channel: string,
    options?: { offline?: boolean; pushHistory?: boolean }
  ): void {
    const clean = channel.trim().toLowerCase();
    if (!clean) return;
    window.scrollTo(0, 0);
    this.activeProfileChannel = clean;
    document.body.classList.add('viewing-profile');
    document.body.classList.remove('btp-web-theater');
    this.setWebCssFullscreen(false);

    if (options?.pushHistory !== false) {
      const nextPath = profilePath(clean);
      if (window.location.pathname !== nextPath) {
        history.pushState({ profile: clean }, '', nextPath);
      }
    }

    const hasActivePlayer =
      Boolean(this.ui && this.engine && !this.playerMountEl.hidden) &&
      !this.playerMountEl.shadowRoot?.querySelector('.btp-error-overlay.btp-visible');
    if (hasActivePlayer) {
      this.setMini(true);
    } else {
      this.stageEl.classList.add('is-browsing');
      this.playerMountEl.hidden = true;
    }

    this.emptyStateEl.hidden = true;
    this.offlineStateEl.hidden = true;
    this.streamInfoEl.hidden = true;
    this.channelVodsEl.hidden = true;
    this.channelVodsGridEl.replaceChildren();
    byId('conversation').hidden = true;
    this.targetInputEl.value = clean;
    document.title = `${clean} — Profilo · BetterTwitchPlayer`;

    void showProfile(clean, this.online, {
      ...this.getProfileCallbacks(Boolean(options?.offline)),
      standalone: true,
    });
  }

  private showEmptyState(): void {
    this.clearProfilePage();
    const preserveSearch = this.pendingSearchNavigation;
    this.pendingSearchNavigation = false;

    document.body.classList.remove('btp-web-theater');
    this.setWebCssFullscreen(false);
    byId('conversation').hidden = true;
    this.stageEl.classList.add('is-browsing');
    this.playerMountEl.hidden = true;
    this.offlineStateEl.hidden = true;
    this.emptyStateEl.hidden = false;
    this.streamInfoEl.hidden = true;
    this.channelVodsEl.hidden = true;
    this.channelVodsGridEl.replaceChildren();
    this.offlineVodsEl.hidden = true;
    this.offlineVodsEl.replaceChildren();
    if (!preserveSearch) {
      this.targetInputEl.value = '';
    }
    document.title = 'BetterTwitchPlayer';
    void this.loadActiveBrowseTab();
  }

  private showOfflineState(channel: string): void {
    this.teardownSession();
    this.setWebCssFullscreen(false);
    byId('conversation').hidden = true;
    if (this.minimized) {
      this.setMini(false);
      this.currentRoute = {kind:'none'};
      this.showEmptyState();
      return;
    }
    this.openProfilePage(channel, { offline: true, pushHistory: false });
  }

  private updateStreamInfoLoading(route: Exclude<TwitchRoute, { kind: 'none' }>): void {
    this.stageEl.classList.remove('is-browsing');
    this.emptyStateEl.hidden = true;
    this.offlineStateEl.hidden = true;
    this.playerMountEl.hidden = false;
    this.selectWatchPanel('Chat');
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
    this.composer.setLive(info.channel, info.channelUserId || '');
    this.streamInfoEl.hidden = false;
    this.infoBadgeEl.className = 'btp-status-badge is-live';
    this.infoBadgeTextEl.textContent = 'LIVE';
    this.infoChannelEl.textContent = info.channel;
    this.attachChannel(info.channel);
    if (info.channelUserId) this.badges = fetchBadges(info.channelUserId).catch(() => ({}));
    this.infoTitleEl.textContent = info.title || 'Diretta live';
    this.infoExtraEl.hidden = false;
    this.infoExtraEl.textContent = info.vodAvailable
      ? 'Live-to-VOD attivo'
      : 'DVR locale in RAM';
    this.twitchLinkEl.href = `https://www.twitch.tv/${encodeURIComponent(info.channel)}`;
    document.title = `${info.channel} — BetterTwitchPlayer`;
  }

  private getProfileCallbacks(isOffline = false) {
    return {
      renderVideo: (video: HelixVideoItem, isClip = false) => this.createVodCard(video, isClip),
      onWatchLive: (ch: string) => this.navigateToRoute({ kind: 'live', channel: ch }),
      onSelectCategory: (game: HelixGameItem) => this.openCategory(game),
      onRetryLive: (ch: string) => this.navigateToRoute({ kind: 'live', channel: ch }),
      isOffline,
    };
  }

  private attachChannel(channel: string) {
    this.activePlayerChannel = channel.trim().toLowerCase();
    void loadChannelAvatar(channel, this.online);
    this.stopTracking?.();
    if (this.ui && channel) this.stopTracking = trackPlayback(this.ui.getVideoElement(),channel);
  }

  private updateStreamInfoVod(info: VodStreamInfo): void {
    this.attachChannel(info.channel || '');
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
    this.stopTracking?.();
    this.stopTracking = undefined;
    this.badges = undefined;
    this.activePlayerChannel = '';
    if (!this.activeProfileChannel) {
      void showProfile();
    }
    document.body.classList.remove('btp-web-theater');
    this.composer.setLive();
    byId('messages').replaceChildren();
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
    if (route.kind === 'live') {
      void this.loadChannelRecentVods(route.channel);
    }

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
          const theater = document.body.classList.toggle('btp-web-theater');
          if (theater && matchMedia('(max-width:900px)').matches) this.selectWatchPanel('Chat');
          this.playerMountEl.shadowRoot?.querySelector('[aria-label="Modalità Teatro"]')
            ?.setAttribute('aria-pressed',String(theater));
          window.scrollTo(0,0);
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
    engine.enableWebMode();
    ui.enableWebMode();
    engine.setStreamContext(undefined, supportedCodecs);

    const chatHistory = new ChatHistorySync({
      onEmit: (msg) => {
        if (gen !== this.sessionGeneration || !this.ui) {
          return;
        }
        const enriched = this.enrichChatMessage(msg);
        appendMessage(enriched,this.badges);
        this.ui.pushChatMessage(enriched);
      },
      onClear: () => {
        if (gen !== this.sessionGeneration || !this.ui) {
          return;
        }
        byId('messages').replaceChildren();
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
    enhanceControls(this.playerMountEl.shadowRoot!, engine, videoElement,
      () => this.navigateToRoute({kind:'none'}));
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
      byId('chat-footer').classList.toggle('behind', !timelineState.isLiveEdge);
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
      engine.on('adSwapEnd', (endsAtMs) => {
        ui.setAdSwapEndsAt(typeof endsAtMs === 'number' ? endsAtMs : null);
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
        if (vodInfo.channel) {
          void this.loadChannelRecentVods(vodInfo.channel);
        }
        this.recordRecentTarget({
          key: expectedKey,
          kind: 'vod',
          vodId: vodInfo.vodId,
          channel: vodInfo.channel || undefined,
          label: vodInfo.channel
            ? `${vodInfo.channel} • VOD`
            : `VOD ${vodInfo.vodId}`,
          subtitle: vodInfo.title,
          thumbnail: this.vodImages.get(vodInfo.vodId) ??
            this.recentTargets.find(item => item.vodId === vodInfo.vodId)?.thumbnail,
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
