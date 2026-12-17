import { withChatBadges, type BadgeCatalog } from '../shared/chat-badges';
import { ChatBadgeFallback } from './chat-badge-fallback';
import { HlsDvrEngine } from '../player/hls-dvr-engine';
import { VideoAudioProcessor } from '../player/audio-processor';
import {
  parseTwitchStoryboardInfo,
  TimelinePreviewProvider,
} from '../player/storyboard-preview';
import { loadSettings, onSettingsChanged, saveSettings } from '../shared/settings';
import {
  loadVodProgressRecord,
  resolveVodStartSeconds,
  saveVodProgress,
} from '../shared/vod-progress';
import { sendBackgroundRequest } from '../platform/bridge';
import type {
  BackgroundRequest,
  ChatMessage,
  LiveStreamInfo,
  PlayerSettings,
  ThirdPartyEmote,
  VodChatComment,
  VodStreamInfo,
} from '../shared/types';
import { PlayerUI } from '../ui/player-ui';
import { ChatHistorySync } from './chat-history';
import { ChatObserver } from './chat-observer';
import { applyThirdPartyEmotes, buildEmoteMap } from './emote-parser';
import { findTwitchPlayerContainer, PlayerReplacer } from './player-replacer';
import {
  getTwitchAuthTokenFromCookie,
  type TwitchRoute,
  watchTwitchRoute,
} from './twitch-detector';
import { TwitchIrcChat } from './twitch-irc-chat';

function detectSupportedCodecs(): string {
  const codecs: string[] = [];
  if (
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function'
  ) {
    if (MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"')) {
      codecs.push('av1');
    }
    if (
      MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L120.90"')
    ) {
      codecs.push('h265');
    }
  } else {
    codecs.push('av1', 'h265');
  }
  codecs.push('h264');
  return codecs.join(',');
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

async function requestBackground<T>(request: BackgroundRequest): Promise<T> {
  const response = await sendBackgroundRequest<T>(request);
  if (!response.ok) {
    throw new Error(response.error || 'Errore sconosciuto');
  }
  return response.data;
}

class BetterTwitchController {
  private settings: PlayerSettings;
  private currentRoute: TwitchRoute = { kind: 'none' };
  private nativeFallbackForRoute = false;
  private sessionGeneration = 0;

  private replacer: PlayerReplacer | null = null;
  private ui: PlayerUI | null = null;
  private engine: HlsDvrEngine | null = null;
  private audioProcessor: VideoAudioProcessor | null = null;
  private chatObserver: ChatObserver | null = null;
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
  private activeAuthToken: string | undefined = undefined;
  private nativeRecoveryTimer: number | null = null;

  private readonly seenChatIds = new Set<string>();
  private readonly recentChatSignatures = new Map<string, number>();
  private returnPillEl: HTMLButtonElement | null = null;
  private unsubEngine: Array<() => void> = [];
  private uiRefreshTimer: number | null = null;
  private unwatchNavigation: (() => void) | null = null;
  private unwatchSettings: (() => void) | null = null;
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

  constructor(initialSettings: PlayerSettings) {
    this.settings = initialSettings;
  }

  public start(): void {
    window.addEventListener('pagehide', this.onPageUnload);
    window.addEventListener('beforeunload', this.onPageUnload);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.unwatchSettings = onSettingsChanged((nextSettings) => {
      this.handleSettingsChange(nextSettings);
    });

    this.unwatchNavigation = watchTwitchRoute((route) => {
      this.handleRouteChange(route);
    });
  }

  public destroy(): void {
    window.removeEventListener('pagehide', this.onPageUnload);
    window.removeEventListener('beforeunload', this.onPageUnload);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.clearNativeRecoveryTimer();
    this.removeReturnPill();
    this.teardownSession();
    this.unwatchNavigation?.();
    this.unwatchNavigation = null;
    this.unwatchSettings?.();
    this.unwatchSettings = null;
  }

  private clearNativeRecoveryTimer(): void {
    if (this.nativeRecoveryTimer !== null) {
      window.clearTimeout(this.nativeRecoveryTimer);
      this.nativeRecoveryTimer = null;
    }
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
    this.chatObserver?.setPaused(nextSettings.chatOverlayStyle === 'off');
  }

  private handleSettingsChange(nextSettings: PlayerSettings): void {
    const wasEnabled = this.settings.enabled;
    this.settings = nextSettings;

    if (!nextSettings.enabled) {
      this.wantPersistentPip = false;
      this.closeActivePip(false);
      this.removeReturnPill();
      this.teardownSession();
      return;
    }

    if (
      !wasEnabled &&
      nextSettings.enabled &&
      this.currentRoute.kind !== 'none' &&
      !this.nativeFallbackForRoute
    ) {
      void this.startRouteSession(this.currentRoute);
      return;
    }

    this.applySettingsToActiveSession(nextSettings);
  }

  private handleRouteChange(route: TwitchRoute): void {
    const nextKey = getRouteKey(route);
    if (nextKey === getRouteKey(this.currentRoute)) {
      return;
    }

    this.clearNativeRecoveryTimer();
    const keepPipAcrossNavigation =
      route.kind !== 'none' && this.settings.enabled && this.isPipCurrentlyOpen();
    if (!keepPipAcrossNavigation) {
      this.wantPersistentPip = false;
      this.closeActivePip(false);
    } else {
      this.wantPersistentPip = true;
    }
    this.currentRoute = route;
    this.nativeFallbackForRoute = false;
    this.removeReturnPill();
    this.teardownSession();

    if (route.kind !== 'none' && this.settings.enabled) {
      try {
        if (sessionStorage.getItem('btp_native_fallback_route') === nextKey) {
          sessionStorage.removeItem('btp_native_fallback_route');
          this.nativeFallbackForRoute = true;
          this.showReturnPill(route);
          return;
        }
      } catch {
        // Ignore sessionStorage restrictions.
      }
      void this.startRouteSession(route);
    }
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
        // Fall through to standard HTMLVideoElement Picture-in-Picture API
        // (for instance when triggered automatically without a fresh user gesture).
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
      // Detach current UI cleanly while keeping docPipWindow alive if wantPersistentPip is true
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

    this.chatObserver?.destroy();
    this.chatObserver = null;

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
    this.activeAuthToken = undefined;

    this.engine?.destroy();
    this.engine = null;

    this.ui?.destroy();
    this.ui = null;

    this.replacer?.destroy();
    this.replacer = null;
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

  private async startRouteSession(route: TwitchRoute): Promise<void> {
    if (route.kind === 'none') {
      return;
    }

    this.removeReturnPill();
    this.teardownSession();
    const gen = this.sessionGeneration;
    const expectedKey = getRouteKey(route);

    const authToken = getTwitchAuthTokenFromCookie();
    const supportedCodecs = detectSupportedCodecs();
    this.activeAuthToken = authToken;
    this.isStandaloneVodSession = route.kind === 'vod';

    // Preload global 7TV emotes immediately; channel emotes are merged once channelUserId resolves
    this.load7TvEmotes(null, gen);

    let livePromise: Promise<LiveStreamInfo> | null = null;
    let vodPromise: Promise<VodStreamInfo> | null = null;

    const ensureStreamFetch = (): Promise<LiveStreamInfo | VodStreamInfo> => {
      if (route.kind === 'live') {
        if (!livePromise) {
          livePromise = requestBackground<LiveStreamInfo>({
            type: 'FETCH_LIVE_STREAM',
            channel: route.channel,
            authToken,
            supportedCodecs,
          });
        }
        return livePromise;
      }

      if (!vodPromise) {
        vodPromise = requestBackground<VodStreamInfo>({
          type: 'FETCH_VOD_STREAM',
          vodId: route.vodId,
          authToken,
          supportedCodecs,
        });
      }
      return vodPromise;
    };

    // Start background metadata & playlist lookup immediately in parallel with DOM mounting
    void ensureStreamFetch().catch(() => {});

    this.replacer = new PlayerReplacer({
      onContainerReady: (hostEl) => {
        if (
          gen !== this.sessionGeneration ||
          getRouteKey(this.currentRoute) !== expectedKey
        ) {
          return;
        }
        void this.mountPlayer(
          hostEl,
          route,
          gen,
          authToken,
          supportedCodecs,
          ensureStreamFetch
        );
      },
    });
  }

  private async mountPlayer(
    hostEl: HTMLElement,
    route: Exclude<TwitchRoute, { kind: 'none' }>,
    gen: number,
    authToken: string | undefined,
    supportedCodecs: string,
    fetchStream: () => Promise<LiveStreamInfo | VodStreamInfo>
  ): Promise<void> {
    const expectedKey = getRouteKey(route);

    const ui = new PlayerUI(
      hostEl,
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
          void saveSettings({ bufferProfile: profile });
        },
        onStatsToggle: (showStats) => {
          this.settings = { ...this.settings, showStats };
          void saveSettings({ showStats });
        },
        onPipToggle: () => {
          void this.togglePersistentPip();
        },
        onSettingsPatch: (partial) => {
          const merged = { ...this.settings, ...partial };
          this.settings = merged;
          this.applySettingsToActiveSession(merged);
          void saveSettings(partial);
        },
        onTheaterToggle: () => {
          this.replacer?.triggerTwitchTheaterMode();
        },
        onRestoreNative: () => {
          const currentVodSeconds =
            this.isStandaloneVodSession && this.ui
              ? Math.floor(
                  Number.isFinite(this.ui.getVideoElement().currentTime) &&
                    this.ui.getVideoElement().currentTime > 0
                    ? this.ui.getVideoElement().currentTime
                    : (this.engine?.getTimelineState().currentEpochMs ?? 0) / 1000
                )
              : 0;
          this.persistActiveVodProgress(true);
          this.nativeFallbackForRoute = true;
          this.teardownSession();
          this.showReturnPill(route);
          this.clearNativeRecoveryTimer();
          this.nativeRecoveryTimer = window.setTimeout(() => {
            this.nativeRecoveryTimer = null;
            if (
              !this.nativeFallbackForRoute ||
              getRouteKey(this.currentRoute) !== expectedKey
            ) {
              return;
            }
            const container = findTwitchPlayerContainer();
            const nativeVideo = container?.querySelector<HTMLVideoElement>('video');
            if (
              nativeVideo &&
              !nativeVideo.currentSrc &&
              !nativeVideo.getAttribute('src') &&
              nativeVideo.readyState === 0
            ) {
              try {
                sessionStorage.setItem('btp_native_fallback_route', expectedKey);
              } catch {
                // Ignore sessionStorage errors.
              }
              if (route.kind === 'vod' && currentVodSeconds >= 5) {
                try {
                  const targetUrl = new URL(window.location.href);
                  targetUrl.searchParams.set('t', `${currentVodSeconds}s`);
                  window.location.replace(targetUrl.toString());
                  return;
                } catch {
                  // Fall through to plain reload.
                }
              }
              window.location.reload();
            } else if (
              nativeVideo &&
              route.kind === 'vod' &&
              currentVodSeconds >= 5 &&
              Math.abs(nativeVideo.currentTime - currentVodSeconds) >= 3
            ) {
              try {
                nativeVideo.currentTime = currentVodSeconds;
              } catch {
                // Ignore seek error on unready native video.
              }
            }
          }, 600);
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
    engine.setStreamContext(authToken, supportedCodecs);

    const badgeFallback = new ChatBadgeFallback();
    const loadBadges = (channel: string) =>
      requestBackground<BadgeCatalog>({ type: 'FETCH_CHAT_BADGES', channel }).catch(() => ({}));
    let catalog = route.kind === 'live' ? loadBadges(route.channel) : undefined;
    const chatHistory = new ChatHistorySync({
      onEmit: (msg) => {
        if (gen !== this.sessionGeneration || !this.ui) {
          return;
        }
        this.ui.pushChatMessage(withChatBadges(this.enrichChatMessage(msg), catalog));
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
          authToken: this.activeAuthToken,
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
              badgeKeys: c.badgeKeys,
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
          if (gen === this.sessionGeneration && this.wantPersistentPip && !this.isPipCurrentlyOpen()) {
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

      const plainText = rawMsg.fragments
        .map((f) => (f.type === 'text' ? f.text : f.alt))
        .join('')
        .trim();
      const sig = `${rawMsg.author.toLowerCase()}:${plainText}`;
      const now = Date.now();
      badgeFallback.observe(rawMsg, sig);
      if (this.seenChatIds.has(rawMsg.id)) return;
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

      badgeFallback.track(rawMsg, sig);
      const timestampedMsg: ChatMessage =
        this.isStandaloneVodSession && this.engine
          ? {
              ...rawMsg,
              timestampMs: this.engine.getTimelineState().currentEpochMs,
            }
          : rawMsg;

      this.chatHistory.recordLiveMessage(this.enrichChatMessage(timestampedMsg));
    };

    this.chatObserver = new ChatObserver(
      recordIncomingChat,
      this.settings.chatOverlayStyle === 'off'
    );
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
      if (this.isStandaloneVodSession) {
        this.replacer?.syncSuppressedVideoTime(timelineState.currentEpochMs / 1000);
      }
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
      const info = await fetchStream();
      if (
        gen !== this.sessionGeneration ||
        getRouteKey(this.currentRoute) !== expectedKey
      ) {
        return;
      }

      if (!catalog && info.channel) catalog = loadBadges(info.channel);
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
          // Channel is offline: restore native Twitch page cleanly (trailers/offline banner)
          this.teardownSession();
          return;
        }
        this.activeVodId = liveInfo.vodAvailable ? liveInfo.vodId : null;
        this.activeVodStartEpochMs = liveInfo.vodStartedAtMs ?? 0;
        this.previewProvider?.setVodMasterPlaylist(
          liveInfo.vodAvailable ? liveInfo.vodMasterPlaylistText : null
        );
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
    }
  }

  private showReturnPill(route: Exclude<TwitchRoute, { kind: 'none' }>): void {
    this.removeReturnPill();

    const stale = document.getElementById('btp-return-pill');
    stale?.remove();

    const btn = document.createElement('button');
    btn.id = 'btp-return-pill';
    btn.type = 'button';
    btn.title = 'Torna a Better Twitch Player';
    btn.textContent = '▶ Better Twitch Player';

    const container = findTwitchPlayerContainer();
    const mountTarget = container ?? document.body;
    if (!mountTarget) {
      return;
    }

    if (container) {
      if (window.getComputedStyle(container).position === 'static') {
        container.style.position = 'relative';
      }
      btn.style.setProperty('position', 'absolute', 'important');
      btn.style.setProperty('top', '12px', 'important');
      btn.style.setProperty('right', '12px', 'important');
      btn.style.setProperty('bottom', 'auto', 'important');
      btn.style.setProperty('left', 'auto', 'important');
      btn.style.setProperty('z-index', '99999', 'important');
    } else {
      btn.style.setProperty('position', 'fixed', 'important');
      btn.style.setProperty('top', 'auto', 'important');
      btn.style.setProperty('bottom', '20px', 'important');
      btn.style.setProperty('right', '20px', 'important');
      btn.style.setProperty('left', 'auto', 'important');
      btn.style.setProperty('z-index', '99999', 'important');
    }

    btn.style.setProperty('display', 'inline-flex', 'important');
    btn.style.setProperty('align-items', 'center', 'important');
    btn.style.setProperty('justify-content', 'center', 'important');
    btn.style.setProperty('align-self', 'flex-start', 'important');
    btn.style.setProperty('flex', '0 0 auto', 'important');
    btn.style.setProperty('width', 'auto', 'important');
    btn.style.setProperty('height', 'auto', 'important');
    btn.style.setProperty('min-width', '0', 'important');
    btn.style.setProperty('min-height', '0', 'important');
    btn.style.setProperty('max-width', 'none', 'important');
    btn.style.setProperty('max-height', '36px', 'important');
    btn.style.setProperty('margin', '0', 'important');
    btn.style.setProperty('padding', '6px 12px', 'important');
    btn.style.setProperty('line-height', '1.2', 'important');
    btn.style.setProperty('white-space', 'nowrap', 'important');
    btn.style.setProperty('box-sizing', 'border-box', 'important');
    btn.style.setProperty('background', 'rgba(18, 18, 22, 0.85)', 'important');
    btn.style.setProperty('color', '#efeff1', 'important');
    btn.style.setProperty('border', '1px solid rgba(145, 71, 255, 0.75)', 'important');
    btn.style.setProperty('border-radius', '999px', 'important');
    btn.style.setProperty('font-size', '12px', 'important');
    btn.style.setProperty('font-weight', '600', 'important');
    btn.style.setProperty(
      'font-family',
      'Inter, Roobert, "Helvetica Neue", Helvetica, Arial, sans-serif',
      'important'
    );
    btn.style.setProperty('cursor', 'pointer', 'important');
    btn.style.setProperty('backdrop-filter', 'blur(6px)', 'important');
    btn.style.setProperty('opacity', '0.75', 'important');
    btn.style.setProperty(
      'transition',
      'opacity 150ms ease, background 150ms ease',
      'important'
    );

    btn.addEventListener('mouseenter', () => {
      btn.style.setProperty('opacity', '1', 'important');
      btn.style.setProperty('background', '#9147ff', 'important');
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.setProperty('opacity', '0.75', 'important');
      btn.style.setProperty('background', 'rgba(18, 18, 22, 0.85)', 'important');
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.clearNativeRecoveryTimer();
      let nextRoute: Exclude<TwitchRoute, { kind: 'none' }> = route;
      if (route.kind === 'vod') {
        const nativeContainer = findTwitchPlayerContainer();
        const nativeVideo = nativeContainer?.querySelector<HTMLVideoElement>('video');
        if (
          nativeVideo &&
          Number.isFinite(nativeVideo.currentTime) &&
          nativeVideo.currentTime >= 5
        ) {
          const nativeSeconds = Math.floor(nativeVideo.currentTime);
          saveVodProgress(
            route.vodId,
            nativeSeconds,
            Number.isFinite(nativeVideo.duration) ? nativeVideo.duration : 0
          );
          nextRoute = { ...route, startSeconds: nativeSeconds };
        } else {
          // Clear any stale ?t= param so BTP uses fresh saved progress + Twitch bookmark
          nextRoute = { ...route, startSeconds: 0 };
        }
      }
      this.removeReturnPill();
      this.nativeFallbackForRoute = false;
      void this.startRouteSession(nextRoute);
    });

    mountTarget.appendChild(btn);
    this.returnPillEl = btn;
  }

  private removeReturnPill(): void {
    if (this.returnPillEl) {
      this.returnPillEl.remove();
      this.returnPillEl = null;
    }
  }
}

async function bootstrap(): Promise<void> {
  const settings = await loadSettings();
  const controller = new BetterTwitchController(settings);
  controller.start();
}

void bootstrap();
