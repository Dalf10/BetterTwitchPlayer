import type { BackgroundRequest, BackgroundResponse } from '../shared/types';

export type StorageAreaName = 'sync' | 'local';

const STORAGE_CHANGE_EVENT = 'btp-storage-changed';

interface BridgeStorageEventDetail {
  key: string;
  newValue: unknown;
}

/**
 * Rewrites Twitch / CloudFront HLS URLs lacking CORS headers through the HLS proxy
 * (Cloudflare Worker; HLS_PROXY_URL at build time overrides the default)
 * when running in the standalone Web App, while leaving Chrome extension requests untouched.
 */
declare const __HLS_PROXY_URL__: string | undefined;
const HLS_PROXY_URL =
  typeof __HLS_PROXY_URL__ === 'string' && __HLS_PROXY_URL__ ? __HLS_PROXY_URL__ : 'https://btp-hls-proxy.bettertwitchplayer.workers.dev';

export function toProxiedMediaUrl(url: string): string {
  if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)) {
    return url;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }

  if (parsed.protocol !== 'https:') {
    return url;
  }

  const host = parsed.hostname.toLowerCase();
  const isBlockedOrigin =
    host === 'usher.ttvnw.net' ||
    host.endsWith('.playlist.ttvnw.net') ||
    // Live segments on *.hls.ttvnw.net already send ACAO:*; only their playlists need the proxy.
    (host.endsWith('.hls.ttvnw.net') && host.length > '.hls.ttvnw.net'.length &&
      parsed.pathname.includes('/playlist/')) ||
    (host.endsWith('.cloudfront.net') && host.length > '.cloudfront.net'.length);

  if (!isBlockedOrigin) {
    return url;
  }

  return `${HLS_PROXY_URL}?url=${encodeURIComponent(url)}`;
}

function getChromeStorageArea(
  area: StorageAreaName = 'sync'
): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined' || !chrome.storage) {
    return null;
  }
  if (area === 'local') {
    return chrome.storage.local ?? null;
  }
  return chrome.storage.sync ?? chrome.storage.local ?? null;
}

function extractRpcErrorMessage(
  status: number,
  statusText: string,
  parsed: unknown,
  rawText: string
): string {
  if (
    parsed &&
    typeof parsed === 'object' &&
    'error' in parsed &&
    typeof (parsed as { error?: unknown }).error === 'string' &&
    (parsed as { error: string }).error.trim().length > 0
  ) {
    return (parsed as { error: string }).error;
  }
  const trimmed = rawText.trim();
  if (trimmed.length > 0 && !trimmed.startsWith('<')) {
    return trimmed;
  }
  const httpStatus = `HTTP ${status}${statusText ? ` ${statusText}` : ''}`.trim();
  return httpStatus || 'Request failed';
}

/**
 * Dispatches a BackgroundRequest either via the Chrome MV3 extension runtime
 * or via `/api/rpc` when running in the standalone Web App / PWA.
 */
export async function sendBackgroundRequest<T = unknown>(
  req: BackgroundRequest
): Promise<BackgroundResponse<T>> {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    return new Promise<BackgroundResponse<T>>((resolve) => {
      try {
        chrome.runtime.sendMessage(
          req,
          (reply: BackgroundResponse<T> | undefined) => {
            if (chrome.runtime?.lastError) {
              resolve({
                ok: false,
                error: chrome.runtime.lastError.message || 'Runtime error',
              });
              return;
            }
            if (!reply || typeof reply !== 'object') {
              resolve({
                ok: false,
                error: 'No response from runtime',
              });
              return;
            }
            resolve(reply);
          }
        );
      } catch (err) {
        resolve({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  if (typeof fetch !== 'function') {
    return { ok: false, error: 'Fetch API unavailable' };
  }

  try {
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });

    let rawText = '';
    let parsed: unknown = null;

    if (typeof response.text === 'function') {
      try {
        rawText = await response.text();
        if (rawText) {
          parsed = JSON.parse(rawText);
        }
      } catch {
        parsed = null;
      }
    } else if (typeof response.json === 'function') {
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      return {
        ok: false,
        error: extractRpcErrorMessage(
          response.status,
          response.statusText ?? '',
          parsed,
          rawText
        ),
      };
    }

    if (
      parsed &&
      typeof parsed === 'object' &&
      'ok' in parsed &&
      typeof (parsed as { ok?: unknown }).ok === 'boolean'
    ) {
      return parsed as BackgroundResponse<T>;
    }

    return {
      ok: false,
      error: 'Invalid response from /api/rpc',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Reads a persisted JSON value from `chrome.storage` (extension) or `localStorage` (Web App).
 */
export async function storageGet<T>(
  key: string,
  area: StorageAreaName = 'sync'
): Promise<T | undefined> {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    const storageArea = getChromeStorageArea(area);
    if (!storageArea) {
      return undefined;
    }
    return new Promise<T | undefined>((resolve) => {
      try {
        storageArea.get([key], (result) => {
          if (chrome.runtime?.lastError) {
            resolve(undefined);
            return;
          }
          resolve(result?.[key] as T | undefined);
        });
      } catch {
        resolve(undefined);
      }
    });
  }

  try {
    if (typeof localStorage === 'undefined') {
      return undefined;
    }
    const raw = localStorage.getItem(key);
    if (raw === null) {
      return undefined;
    }
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/**
 * Writes a JSON-serializable value to `chrome.storage` (extension) or `localStorage` (Web App),
 * notifying same-tab listeners via a custom event in the Web App.
 */
export async function storageSet(
  key: string,
  value: unknown,
  area: StorageAreaName = 'sync'
): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    const storageArea = getChromeStorageArea(area);
    if (!storageArea) {
      return;
    }
    return new Promise<void>((resolve) => {
      try {
        storageArea.set({ [key]: value }, () => {
          void chrome.runtime?.lastError;
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  let wrote = false;
  try {
    if (typeof localStorage !== 'undefined') {
      if (value === undefined) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(value));
      }
      wrote = true;
    }
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }

  if (
    wrote &&
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof CustomEvent === 'function'
  ) {
    try {
      window.dispatchEvent(
        new CustomEvent<BridgeStorageEventDetail>(STORAGE_CHANGE_EVENT, {
          detail: { key, newValue: value },
        })
      );
    } catch {
      // Ignore event dispatch errors in restricted environments.
    }
  }
}

/**
 * Subscribes to changes for a specific storage key across Chrome storage or Web App tabs.
 */
export function onStorageChanged(
  key: string,
  cb: (newValue: unknown) => void
): () => void {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    if (!chrome.storage.onChanged) {
      return () => {};
    }

    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      _areaName: string
    ) => {
      if (changes[key]) {
        cb(changes[key].newValue);
      }
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
      chrome.storage.onChanged.removeListener(listener);
    };
  }

  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }

  const onCustomStorage = (event: Event) => {
    const detail = (event as CustomEvent<Partial<BridgeStorageEventDetail>>).detail;
    if (detail && detail.key === key) {
      cb(detail.newValue);
    }
  };

  const onWindowStorage = (event: StorageEvent) => {
    if (event.key !== key) {
      return;
    }
    if (event.newValue === null) {
      cb(undefined);
      return;
    }
    try {
      cb(JSON.parse(event.newValue) as unknown);
    } catch {
      // Ignore malformed JSON from external writes.
    }
  };

  window.addEventListener(STORAGE_CHANGE_EVENT, onCustomStorage);
  window.addEventListener('storage', onWindowStorage);

  return () => {
    window.removeEventListener(STORAGE_CHANGE_EVENT, onCustomStorage);
    window.removeEventListener('storage', onWindowStorage);
  };
}
