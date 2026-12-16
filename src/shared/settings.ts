import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from './constants';
import type { PlayerSettings } from './types';

function getStorageArea(): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined' || !chrome.storage) {
    return null;
  }
  return chrome.storage.sync ?? chrome.storage.local ?? null;
}

const VALID_BUFFER_PROFILES = new Set(['ultra-low', 'balanced', 'smooth']);
const VALID_CHAT_STYLES = new Set([
  'off',
  'fade',
  'transparent',
  'glass',
  'marquee',
]);
const VALID_CHAT_POSITIONS = new Set([
  'bottom-left',
  'bottom-right',
  'top-left',
  'top-right',
  'right-column',
  'left-column',
  'free',
]);
const VALID_THEME_PRESETS = new Set([
  'twitch',
  'cyberpunk',
  'crimson',
  'emerald',
  'amber',
  'monochrome',
  'custom',
]);

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  round = false
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.max(min, Math.min(max, value));
  return round ? Math.round(clamped) : clamped;
}

export function sanitizeSettings(raw: unknown): PlayerSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<PlayerSettings>;

  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_SETTINGS.enabled,
    bufferProfile: VALID_BUFFER_PROFILES.has(input.bufferProfile as string)
      ? (input.bufferProfile as PlayerSettings['bufferProfile'])
      : DEFAULT_SETTINGS.bufferProfile,
    localDvrMinutes: clampNumber(
      input.localDvrMinutes,
      DEFAULT_SETTINGS.localDvrMinutes,
      1,
      60,
      true
    ),
    enableVodRewind:
      typeof input.enableVodRewind === 'boolean'
        ? input.enableVodRewind
        : DEFAULT_SETTINGS.enableVodRewind,
    adSwapEnabled:
      typeof input.adSwapEnabled === 'boolean'
        ? input.adSwapEnabled
        : DEFAULT_SETTINGS.adSwapEnabled,
    autoQuality:
      typeof input.autoQuality === 'boolean'
        ? input.autoQuality
        : DEFAULT_SETTINGS.autoQuality,
    preferredQuality:
      typeof input.preferredQuality === 'string' && input.preferredQuality.length > 0
        ? input.preferredQuality
        : DEFAULT_SETTINGS.preferredQuality,
    volume: clampNumber(input.volume, DEFAULT_SETTINGS.volume, 0, 1),
    volumeBoost: clampNumber(input.volumeBoost, DEFAULT_SETTINGS.volumeBoost, 1, 3),
    audioCompressor:
      typeof input.audioCompressor === 'boolean'
        ? input.audioCompressor
        : DEFAULT_SETTINGS.audioCompressor,
    muted: typeof input.muted === 'boolean' ? input.muted : DEFAULT_SETTINGS.muted,
    showStats:
      typeof input.showStats === 'boolean' ? input.showStats : DEFAULT_SETTINGS.showStats,
    chatOverlayStyle: VALID_CHAT_STYLES.has(input.chatOverlayStyle as string)
      ? (input.chatOverlayStyle as PlayerSettings['chatOverlayStyle'])
      : DEFAULT_SETTINGS.chatOverlayStyle,
    chatOverlayPosition: VALID_CHAT_POSITIONS.has(input.chatOverlayPosition as string)
      ? (input.chatOverlayPosition as PlayerSettings['chatOverlayPosition'])
      : DEFAULT_SETTINGS.chatOverlayPosition,
    chatOverlayOpacity: clampNumber(
      input.chatOverlayOpacity,
      DEFAULT_SETTINGS.chatOverlayOpacity,
      0,
      0.9
    ),
    chatOverlayFontSize: clampNumber(
      input.chatOverlayFontSize,
      DEFAULT_SETTINGS.chatOverlayFontSize,
      12,
      22,
      true
    ),
    chatOverlayWidth: clampNumber(
      input.chatOverlayWidth,
      DEFAULT_SETTINGS.chatOverlayWidth,
      220,
      640,
      true
    ),
    chatOverlayHeight: clampNumber(
      input.chatOverlayHeight,
      DEFAULT_SETTINGS.chatOverlayHeight,
      140,
      1000,
      true
    ),
    chatOverlayX: clampNumber(
      input.chatOverlayX,
      DEFAULT_SETTINGS.chatOverlayX,
      0,
      95,
      false
    ),
    chatOverlayY: clampNumber(
      input.chatOverlayY,
      DEFAULT_SETTINGS.chatOverlayY,
      0,
      90,
      false
    ),
    chatOverlayFadeSeconds: clampNumber(
      input.chatOverlayFadeSeconds,
      DEFAULT_SETTINGS.chatOverlayFadeSeconds,
      4,
      30,
      true
    ),
    chatOverlayMaxMessages: clampNumber(
      input.chatOverlayMaxMessages,
      DEFAULT_SETTINGS.chatOverlayMaxMessages,
      3,
      60,
      true
    ),
    chatOverlayFullscreenOnly:
      typeof input.chatOverlayFullscreenOnly === 'boolean'
        ? input.chatOverlayFullscreenOnly
        : DEFAULT_SETTINGS.chatOverlayFullscreenOnly,
    themePreset: VALID_THEME_PRESETS.has(input.themePreset as string)
      ? (input.themePreset as PlayerSettings['themePreset'])
      : DEFAULT_SETTINGS.themePreset,
    customAccentColor:
      typeof input.customAccentColor === 'string' &&
      /^#[0-9a-fA-F]{6}$/.test(input.customAccentColor.trim())
        ? input.customAccentColor.trim().toLowerCase()
        : DEFAULT_SETTINGS.customAccentColor,
  };
}

export async function loadSettings(): Promise<PlayerSettings> {
  const area = getStorageArea();
  if (!area) {
    return { ...DEFAULT_SETTINGS };
  }

  return new Promise((resolve) => {
    try {
      area.get([SETTINGS_STORAGE_KEY], (result) => {
        if (chrome.runtime?.lastError) {
          resolve({ ...DEFAULT_SETTINGS });
          return;
        }
        resolve(sanitizeSettings(result?.[SETTINGS_STORAGE_KEY]));
      });
    } catch {
      resolve({ ...DEFAULT_SETTINGS });
    }
  });
}

export async function saveSettings(
  partial: Partial<PlayerSettings>
): Promise<PlayerSettings> {
  const current = await loadSettings();
  const next = sanitizeSettings({ ...current, ...partial });
  const area = getStorageArea();
  if (!area) {
    return next;
  }

  return new Promise((resolve) => {
    try {
      area.set({ [SETTINGS_STORAGE_KEY]: next }, () => {
        resolve(next);
      });
    } catch {
      resolve(next);
    }
  });
}

export function onSettingsChanged(
  callback: (settings: PlayerSettings) => void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    _areaName: string
  ) => {
    if (changes[SETTINGS_STORAGE_KEY]) {
      callback(sanitizeSettings(changes[SETTINGS_STORAGE_KEY].newValue));
    }
  };

  chrome.storage.onChanged.addListener(listener);
  return () => {
    chrome.storage.onChanged.removeListener(listener);
  };
}
