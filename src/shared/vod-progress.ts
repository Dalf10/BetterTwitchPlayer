const VOD_PROGRESS_STORAGE_KEY = 'btp_vod_progress_v1';
const MAX_STORED_VODS = 100;
const MIN_SAVE_SECONDS = 5;
const COMPLETION_THRESHOLD_SECONDS = 15;

export interface VodProgressEntry {
  seconds: number;
  durationSeconds: number;
  updatedAtMs: number;
  lastTwitchBookmarkSeconds?: number | null;
}

export interface ResolveVodStartParams {
  urlStartSeconds: number;
  localSavedSeconds: number;
  lastKnownTwitchBookmarkSeconds: number | null;
  twitchBookmarkSeconds: number | null;
  vodLengthSeconds: number;
}

type VodProgressMap = Record<string, VodProgressEntry>;

function hasChromeStorageLocal(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.storage) &&
    Boolean(chrome.storage.local)
  );
}

function readLocalMirror(): VodProgressMap {
  try {
    if (typeof localStorage === 'undefined') {
      return {};
    }
    const raw = localStorage.getItem(VOD_PROGRESS_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return {};
    }
    return sanitizeProgressMap(parsed as Record<string, unknown>);
  } catch {
    return {};
  }
}

function writeLocalMirror(map: VodProgressMap): void {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }
    localStorage.setItem(VOD_PROGRESS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function sanitizeProgressMap(raw: Record<string, unknown>): VodProgressMap {
  const result: VodProgressMap = {};
  for (const [vodId, value] of Object.entries(raw)) {
    if (!vodId || !value || typeof value !== 'object') {
      continue;
    }
    const entry = value as Record<string, unknown>;
    const seconds = Number(entry.seconds);
    const durationSeconds = Number(entry.durationSeconds);
    const updatedAtMs = Number(entry.updatedAtMs);
    if (
      !Number.isFinite(seconds) ||
      seconds < 0 ||
      !Number.isFinite(updatedAtMs) ||
      updatedAtMs <= 0
    ) {
      continue;
    }
    const lastTwitchRaw = entry.lastTwitchBookmarkSeconds;
    const lastTwitchBookmarkSeconds =
      typeof lastTwitchRaw === 'number' &&
      Number.isFinite(lastTwitchRaw) &&
      lastTwitchRaw >= 0
        ? Math.floor(lastTwitchRaw)
        : null;
    result[vodId] = {
      seconds: Math.floor(seconds),
      durationSeconds:
        Number.isFinite(durationSeconds) && durationSeconds > 0
          ? Math.floor(durationSeconds)
          : 0,
      updatedAtMs,
      lastTwitchBookmarkSeconds,
    };
  }
  return result;
}

function pruneProgressMap(map: VodProgressMap): VodProgressMap {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STORED_VODS) {
    return map;
  }
  entries.sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs);
  return Object.fromEntries(entries.slice(0, MAX_STORED_VODS));
}

function mergeMaps(a: VodProgressMap, b: VodProgressMap): VodProgressMap {
  const merged: VodProgressMap = { ...a };
  for (const [vodId, entry] of Object.entries(b)) {
    const existing = merged[vodId];
    if (!existing || entry.updatedAtMs >= existing.updatedAtMs) {
      merged[vodId] = entry;
    }
  }
  return pruneProgressMap(merged);
}

/**
 * Persists playback progress for a Twitch VOD synchronously to `localStorage`
 * (surviving tab closes/reloads) and asynchronously to `chrome.storage.local`.
 * Clears the saved entry if playback reached the end of the VOD.
 */
export function saveVodProgress(
  vodId: string,
  seconds: number,
  durationSeconds = 0,
  lastTwitchBookmarkSeconds?: number | null
): void {
  const cleanId = vodId.trim();
  if (!cleanId || !Number.isFinite(seconds) || seconds < 0) {
    return;
  }

  const safeDuration =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.floor(durationSeconds)
      : 0;
  const safeSeconds = Math.floor(seconds);

  const isCompleted =
    safeDuration > 30 && safeSeconds >= safeDuration - COMPLETION_THRESHOLD_SECONDS;

  if (!isCompleted && safeSeconds < MIN_SAVE_SECONDS) {
    return;
  }

  const localMap = readLocalMirror();
  if (isCompleted) {
    delete localMap[cleanId];
  } else {
    const existingBookmark = localMap[cleanId]?.lastTwitchBookmarkSeconds ?? null;
    const nextBookmark =
      lastTwitchBookmarkSeconds !== undefined
        ? lastTwitchBookmarkSeconds !== null &&
          Number.isFinite(lastTwitchBookmarkSeconds) &&
          lastTwitchBookmarkSeconds >= 0
          ? Math.floor(lastTwitchBookmarkSeconds)
          : null
        : existingBookmark;
    localMap[cleanId] = {
      seconds: safeSeconds,
      durationSeconds: safeDuration,
      updatedAtMs: Date.now(),
      lastTwitchBookmarkSeconds: nextBookmark,
    };
  }

  const pruned = pruneProgressMap(localMap);
  writeLocalMirror(pruned);

  if (hasChromeStorageLocal()) {
    try {
      chrome.storage.local.get(VOD_PROGRESS_STORAGE_KEY, (items) => {
        if (chrome.runtime?.lastError) {
          return;
        }
        const remoteRaw = items?.[VOD_PROGRESS_STORAGE_KEY];
        const remoteMap =
          remoteRaw && typeof remoteRaw === 'object'
            ? sanitizeProgressMap(remoteRaw as Record<string, unknown>)
            : {};
        const merged = mergeMaps(remoteMap, pruned);
        if (isCompleted) {
          delete merged[cleanId];
        }
        chrome.storage.local.set({ [VOD_PROGRESS_STORAGE_KEY]: merged }, () => {
          void chrome.runtime?.lastError;
        });
      });
    } catch {
      // Ignore extension context invalidation errors during unload.
    }
  }
}

/**
 * Loads the full saved progress record for a Twitch VOD, preferring the most
 * recently updated entry between `localStorage` and `chrome.storage.local`.
 */
export async function loadVodProgressRecord(
  vodId: string
): Promise<VodProgressEntry | null> {
  const cleanId = vodId.trim();
  if (!cleanId) {
    return null;
  }

  const localEntry = readLocalMirror()[cleanId] ?? null;

  if (!hasChromeStorageLocal()) {
    return localEntry;
  }

  const remoteEntry = await new Promise<VodProgressEntry | null>((resolve) => {
    try {
      chrome.storage.local.get(VOD_PROGRESS_STORAGE_KEY, (items) => {
        if (chrome.runtime?.lastError) {
          resolve(null);
          return;
        }
        const remoteRaw = items?.[VOD_PROGRESS_STORAGE_KEY];
        if (!remoteRaw || typeof remoteRaw !== 'object') {
          resolve(null);
          return;
        }
        const remoteMap = sanitizeProgressMap(remoteRaw as Record<string, unknown>);
        resolve(remoteMap[cleanId] ?? null);
      });
    } catch {
      resolve(null);
    }
  });

  if (localEntry && remoteEntry) {
    return localEntry.updatedAtMs >= remoteEntry.updatedAtMs
      ? localEntry
      : remoteEntry;
  }
  return localEntry ?? remoteEntry ?? null;
}

/**
 * Loads the last saved playback position (in seconds) for a Twitch VOD.
 */
export async function loadVodProgress(vodId: string): Promise<number> {
  const record = await loadVodProgressRecord(vodId);
  return record ? record.seconds : 0;
}

/**
 * Pure helper that reconciles URL `?t=...`, Twitch's server-side viewingHistory
 * bookmark (synced across devices), and our local saved progress.
 */
export function resolveVodStartSeconds(params: ResolveVodStartParams): number {
  const {
    urlStartSeconds,
    localSavedSeconds,
    lastKnownTwitchBookmarkSeconds,
    twitchBookmarkSeconds,
    vodLengthSeconds,
  } = params;

  if (Number.isFinite(urlStartSeconds) && urlStartSeconds > 0) {
    return Math.floor(urlStartSeconds);
  }

  const isUsable = (sec: number | null): number => {
    if (sec === null || !Number.isFinite(sec) || sec < MIN_SAVE_SECONDS) {
      return 0;
    }
    const floored = Math.floor(sec);
    if (
      vodLengthSeconds > 30 &&
      floored >= vodLengthSeconds - COMPLETION_THRESHOLD_SECONDS
    ) {
      return 0;
    }
    return floored;
  };

  const twitchPos = isUsable(twitchBookmarkSeconds);
  const localPos = isUsable(localSavedSeconds);

  if (twitchPos > 0) {
    if (localPos === 0) {
      return twitchPos;
    }
    if (
      lastKnownTwitchBookmarkSeconds !== null &&
      Math.abs(twitchPos - lastKnownTwitchBookmarkSeconds) >= MIN_SAVE_SECONDS
    ) {
      // Twitch's server-side bookmark moved (e.g. watched on another device or native player)
      return twitchPos;
    }
    if (lastKnownTwitchBookmarkSeconds === null) {
      return Math.max(localPos, twitchPos);
    }
    return localPos;
  }

  return localPos;
}
