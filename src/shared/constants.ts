import type {
  BufferProfile,
  ChatOverlayPosition,
  ChatOverlayStyle,
  PlayerSettings,
  ThemePreset,
} from './types';

export const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

export const TWITCH_GQL_ENDPOINT = 'https://gql.twitch.tv/gql';
export const TWITCH_USHER_BASE = 'https://usher.ttvnw.net';

export const DVR_VIRTUAL_PLAYLIST_URL = 'btp-dvr://playlist.m3u8';
export const DVR_SEGMENT_PREFIX = 'btp-dvr://segment/';
export const DVR_INIT_PREFIX = 'btp-dvr://init/';

export const LIVE_EDGE_SNAP_THRESHOLD_MS = 4000;
export const MAX_BYTES_PER_MINUTE_ESTIMATE = 55 * 1024 * 1024; // ~55 MB/min ceiling for 1080p60+

export interface BufferProfileHlsConfig {
  label: string;
  description: string;
  lowLatencyMode: boolean;
  liveSyncDuration?: number;
  liveMaxLatencyDuration?: number;
  liveSyncDurationCount: number;
  liveMaxLatencyDurationCount: number;
  maxLiveSyncPlaybackRate: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  backBufferLength: number;
  highBufferWatchdogPeriod: number;
}

export const BUFFER_PROFILES: Record<BufferProfile, BufferProfileHlsConfig> = {
  'ultra-low': {
    label: 'Ultra-Low Latency',
    description: 'Latenza minima (~2.5-3s), fluida e reattiva per la chat',
    lowLatencyMode: true,
    liveSyncDuration: 2.5,
    // Let the player's buffered safety snap handle drift, not playlist edge estimates.
    liveMaxLatencyDuration: Infinity,
    liveSyncDurationCount: 1,
    liveMaxLatencyDurationCount: 3,
    // Disable hls.js rate catch-up. The engine still snaps on sustained excess buffer.
    maxLiveSyncPlaybackRate: 1,
    maxBufferLength: 8,
    maxMaxBufferLength: 16,
    backBufferLength: 15,
    highBufferWatchdogPeriod: 2,
  },
  balanced: {
    label: 'Bilanciato',
    description: 'Buon compromesso tra latenza (~4s) e stabilità',
    lowLatencyMode: false,
    liveSyncDurationCount: 2,
    liveMaxLatencyDurationCount: 5,
    maxLiveSyncPlaybackRate: 1.05,
    maxBufferLength: 15,
    maxMaxBufferLength: 30,
    backBufferLength: 30,
    highBufferWatchdogPeriod: 2,
  },
  smooth: {
    label: 'Smooth Anti-Lag',
    description: 'Buffer ampio (~6-8s) per eliminare micro-stutter e lag',
    lowLatencyMode: false,
    liveSyncDurationCount: 3,
    liveMaxLatencyDurationCount: 8,
    maxLiveSyncPlaybackRate: 1,
    maxBufferLength: 30,
    maxMaxBufferLength: 60,
    backBufferLength: 45,
    highBufferWatchdogPeriod: 3,
  },
};

export const CHAT_STYLE_LABELS: Record<
  ChatOverlayStyle,
  { label: string; description: string }
> = {
  off: {
    label: 'Disattivata',
    description: 'Nessuna chat sovrapposta al video',
  },
  fade: {
    label: 'Dissolvenza',
    description: 'Messaggi nitidi che sfumano dopo alcuni secondi',
  },
  transparent: {
    label: 'Trasparente',
    description: 'Lista continua con testo nitido senza sfondo opaco',
  },
  glass: {
    label: 'Vetro / Glass',
    description: 'Pannello sfocato moderno in stile glassmorphism',
  },
  marquee: {
    label: 'Scorrimento (Danmaku)',
    description: 'Messaggi che scorrono orizzontalmente sullo schermo',
  },
};

export const CHAT_POSITION_LABELS: Record<ChatOverlayPosition, string> = {
  'bottom-right': 'In basso a destra',
  'bottom-left': 'In basso a sinistra',
  'top-right': 'In alto a destra',
  'top-left': 'In alto a sinistra',
  'right-column': 'Colonna destra (tutta altezza)',
  'left-column': 'Colonna sinistra (tutta altezza)',
  free: 'Posizione libera (trascina)',
};

export interface ThemePalette {
  label: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentGlow: string;
  surface: string;
  card: string;
}

export const THEME_PRESETS: Record<Exclude<ThemePreset, 'custom'>, ThemePalette> = {
  twitch: {
    label: 'Twitch Viola',
    accent: '#9147ff',
    accentHover: '#772ce8',
    accentSoft: 'rgba(145, 71, 255, 0.25)',
    accentGlow: 'rgba(145, 71, 255, 0.45)',
    surface: '#0e0e10',
    card: '#18181b',
  },
  cyberpunk: {
    label: 'Cyber Neon',
    accent: '#00d4ff',
    accentHover: '#00a8cc',
    accentSoft: 'rgba(0, 212, 255, 0.22)',
    accentGlow: 'rgba(0, 212, 255, 0.45)',
    surface: '#090e14',
    card: '#111924',
  },
  crimson: {
    label: 'Crimson',
    accent: '#ff3366',
    accentHover: '#d91e4f',
    accentSoft: 'rgba(255, 51, 102, 0.22)',
    accentGlow: 'rgba(255, 51, 102, 0.45)',
    surface: '#120b0e',
    card: '#1c1216',
  },
  emerald: {
    label: 'Emerald',
    accent: '#10b981',
    accentHover: '#059669',
    accentSoft: 'rgba(16, 185, 129, 0.22)',
    accentGlow: 'rgba(16, 185, 129, 0.45)',
    surface: '#09110e',
    card: '#111c17',
  },
  amber: {
    label: 'Amber Gold',
    accent: '#f59e0b',
    accentHover: '#d97706',
    accentSoft: 'rgba(245, 158, 11, 0.22)',
    accentGlow: 'rgba(245, 158, 11, 0.45)',
    surface: '#120f09',
    card: '#1d1810',
  },
  monochrome: {
    label: 'Minimal Mono',
    accent: '#e4e4e7',
    accentHover: '#a1a1aa',
    accentSoft: 'rgba(228, 228, 231, 0.2)',
    accentGlow: 'rgba(228, 228, 231, 0.4)',
    surface: '#09090b',
    card: '#18181b',
  },
};

function parseHexRgb(hex: string): [number, number, number] {
  const clean = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!clean) {
    return [145, 71, 255];
  }
  const n = Number.parseInt(clean[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function buildThemePalette(
  preset: ThemePreset,
  customAccentColor: string
): ThemePalette {
  if (preset !== 'custom') {
    return THEME_PRESETS[preset] ?? THEME_PRESETS.twitch;
  }

  const safeHex = /^#[0-9a-fA-F]{6}$/.test(customAccentColor.trim())
    ? customAccentColor.trim().toLowerCase()
    : '#9147ff';
  const [r, g, b] = parseHexRgb(safeHex);
  const darken = (v: number) => Math.max(0, Math.round(v * 0.8));
  const hoverHex = `#${[darken(r), darken(g), darken(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`;

  return {
    label: 'Personalizzato',
    accent: safeHex,
    accentHover: hoverHex,
    accentSoft: `rgba(${r}, ${g}, ${b}, 0.24)`,
    accentGlow: `rgba(${r}, ${g}, ${b}, 0.45)`,
    surface: '#0e0e10',
    card: '#18181b',
  };
}

export const DEFAULT_SETTINGS: PlayerSettings = {
  enabled: true,
  bufferProfile: 'smooth',
  localDvrMinutes: 5,
  enableVodRewind: true,
  adSwapEnabled: true,
  autoQuality: true,
  preferredQuality: 'source',
  volume: 0.8,
  volumeBoost: 1,
  audioCompressor: false,
  muted: false,
  showStats: false,
  chatOverlayStyle: 'off',
  chatOverlayPosition: 'bottom-right',
  chatOverlayOpacity: 0.45,
  chatOverlayFontSize: 14,
  chatOverlayWidth: 340,
  chatOverlayHeight: 320,
  chatOverlayX: 68,
  chatOverlayY: 28,
  chatOverlayFadeSeconds: 10,
  chatOverlayMaxMessages: 12,
  chatOverlayFullscreenOnly: false,
  themePreset: 'twitch',
  customAccentColor: '#9147ff',
};

export const SETTINGS_STORAGE_KEY = 'btp_settings_v1';

export const TWITCH_DEFAULT_CHAT_COLORS = [
  '#FF0000',
  '#5C7CFA',
  '#008000',
  '#B22222',
  '#FF7F50',
  '#9ACD32',
  '#FF4500',
  '#2E8B57',
  '#DAA520',
  '#D2691E',
  '#5F9EA0',
  '#1E90FF',
  '#FF69B4',
  '#8A2BE2',
  '#00FF7F',
] as const;

/**
 * Returns the explicit Twitch chat color when set, or deterministically selects
 * a color from Twitch's 15 default username colors so uncolored chatters stay distinct.
 */
export function resolveTwitchUsernameColor(
  author: string,
  rawColor?: string | null
): string {
  const trimmed = rawColor?.trim();
  if (trimmed) {
    return trimmed;
  }
  const key = author.trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return TWITCH_DEFAULT_CHAT_COLORS[hash % TWITCH_DEFAULT_CHAT_COLORS.length];
}
