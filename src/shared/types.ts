export type BufferProfile = 'ultra-low' | 'balanced' | 'smooth';

export type PlaybackMode = 'live' | 'local-dvr' | 'vod-dvr';

export type ChatOverlayStyle =
  | 'off'
  | 'fade'
  | 'transparent'
  | 'glass'
  | 'marquee';

export type ChatOverlayPosition =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'
  | 'right-column'
  | 'left-column'
  | 'free';

export interface ChatBadge {
  src: string;
  alt: string;
}

export type ChatFragment =
  | { type: 'text'; text: string }
  | { type: 'emote'; src: string; alt: string };

export interface ChatMessage {
  id: string;
  timestampMs: number;
  author: string;
  authorColor: string;
  badges: ChatBadge[];
  badgeKeys?: string[];
  pendingBadges?: Promise<ChatBadge[]>;
  fragments: ChatFragment[];
  isAction?: boolean;
}

export type ThemePreset =
  | 'twitch'
  | 'cyberpunk'
  | 'crimson'
  | 'emerald'
  | 'amber'
  | 'monochrome'
  | 'custom';

export interface ThirdPartyEmote {
  id: string;
  code: string;
  url: string;
  zeroWidth?: boolean;
}

export interface VodChatComment {
  id: string;
  contentOffsetSeconds: number;
  author: string;
  authorColor: string;
  fragments: ChatFragment[];
  /** "setID/version" keys, resolved against the channel badge catalog by the web app. */
  badgeKeys?: string[];
}

export type TimelinePreviewFrame =
  | { kind: 'loading' }
  | { kind: 'image'; url: string }
  | {
      kind: 'sprite';
      url: string;
      cols: number;
      rows: number;
      col: number;
      row: number;
    };

export interface VodStreamInfo {
  vodId: string;
  title: string;
  channel: string;
  channelUserId?: string | null;
  lengthSeconds: number;
  seekPreviewsURL?: string | null;
  resumePositionSeconds?: number | null;
  vodMasterPlaylistUrl: string;
  vodMasterPlaylistText: string;
}

export interface PlayerSettings {
  enabled: boolean;
  bufferProfile: BufferProfile;
  localDvrMinutes: number;
  enableVodRewind: boolean;
  adSwapEnabled: boolean;
  autoQuality: boolean;
  preferredQuality: string;
  volume: number;
  volumeBoost: number;
  audioCompressor: boolean;
  muted: boolean;
  showStats: boolean;
  chatOverlayStyle: ChatOverlayStyle;
  chatOverlayPosition: ChatOverlayPosition;
  chatOverlayOpacity: number;
  chatOverlayFontSize: number;
  chatOverlayWidth: number;
  chatOverlayHeight: number;
  chatOverlayX: number;
  chatOverlayY: number;
  chatOverlayFadeSeconds: number;
  chatOverlayMaxMessages: number;
  chatOverlayFullscreenOnly: boolean;
  themePreset: ThemePreset;
  customAccentColor: string;
}

export interface LiveStreamInfo {
  channel: string;
  channelUserId?: string | null;
  isLive: boolean;
  title: string;
  broadcastId: string | null;
  streamStartedAtMs: number;
  liveMasterPlaylistUrl: string;
  liveMasterPlaylistText: string;
  vodAvailable: boolean;
  vodId: string | null;
  vodStartedAtMs: number | null;
  vodMasterPlaylistUrl: string | null;
  vodMasterPlaylistText: string | null;
  vodSeekPreviewsUrl?: string | null;
  vodError?: string;
}

export interface TimelineState {
  mode: PlaybackMode;
  isLiveEdge: boolean;
  paused: boolean;
  currentEpochMs: number;
  liveEdgeEpochMs: number;
  timelineStartEpochMs: number;
  localBufferStartEpochMs: number;
  localBufferEndEpochMs: number;
  vodStartEpochMs: number | null;
  vodAvailable: boolean;
  latencySeconds: number;
  playbackRate: number;
  isStandaloneVod?: boolean;
}

export interface QualityLevel {
  index: number;
  name: string;
  width: number;
  height: number;
  bitrate: number;
  fps?: number;
}

export interface PlayerStats {
  mode: PlaybackMode;
  bufferProfile: BufferProfile;
  videoBuffer: number;
  hlsBuffer: number | null;
  pdtLatency: number | null;
  hlsLatency: number | null;
  syncDelta: number | null;
  rate: number;
  startup: { waiting: number; stalled: number; seek: number | null } | null;
  dvrSegmentsCount: number;
  dvrDurationSeconds: number;
  dvrMemoryBytes: number;
  droppedFrames: number;
  totalFrames: number;
  bandwidthKbps: number;
  resolution: string;
  fps: number;
  adSwapActive?: boolean;
}

export type BackgroundRequest =
  | {
      type: 'FETCH_LIVE_STREAM';
      channel: string;
      authToken?: string;
      supportedCodecs?: string;
    }
  | {
      type: 'FETCH_VOD_PLAYLIST';
      vodId: string;
      authToken?: string;
      supportedCodecs?: string;
    }
  | {
      type: 'FETCH_VOD_STREAM';
      vodId: string;
      authToken?: string;
      supportedCodecs?: string;
    }
  | {
      type: 'FETCH_BACKUP_LIVE_PLAYLIST';
      channel: string;
      authToken?: string;
      supportedCodecs?: string;
      playerTypes?: string[];
      targetHeight?: number;
    }
  | {
      type: 'FETCH_CHAT_BADGES';
      channel: string;
    }
  | {
      type: 'FETCH_7TV_EMOTES';
      twitchUserId?: string | null;
    }
  | {
      type: 'FETCH_VOD_COMMENTS';
      vodId: string;
      offsetSeconds: number;
      authToken?: string;
    }
  | {
      type: 'FETCH_TEXT';
      url: string;
    };

export type BackgroundResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };
