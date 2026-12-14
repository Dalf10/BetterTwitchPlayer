const TWITCH_HOSTNAMES = new Set(['twitch.tv', 'www.twitch.tv', 'm.twitch.tv']);

const RESERVED_SEGMENTS = new Set([
  'directory',
  'videos',
  'clips',
  'settings',
  'subscriptions',
  'inventory',
  'drops',
  'wallet',
  'search',
  'downloads',
  'jobs',
  'p',
  'u',
  'moderator',
  'popout',
  'embed',
  'turbo',
  'prime',
  'products',
  'store',
  'team',
  'following',
  'friends',
  'messages',
  'payments',
  'security',
  'activate',
  'login',
  'signup',
  'logout',
]);

const CHANNEL_LOGIN_REGEX = /^[a-z0-9_]{2,25}$/;
const VOD_ID_REGEX = /^\d+$/;
const NAVIGATION_POLL_INTERVAL_MS = 800;

export type TwitchRoute =
  | { kind: 'live'; channel: string }
  | { kind: 'vod'; vodId: string; startSeconds: number }
  | { kind: 'none' };

function parseTwitchUrl(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  if (!TWITCH_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return null;
  }

  return parsed;
}

/**
 * Extracts a lowercase Twitch channel login from a live channel URL.
 * Returns null for root, reserved routes, multi-segment channel tabs (VODs/clips/about),
 * invalid channel logins, or non-Twitch domains.
 */
export function extractChannelFromUrl(url: string): string | null {
  const parsed = parseTwitchUrl(url);
  if (!parsed) {
    return null;
  }

  const trimmedPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
  if (!trimmedPath) {
    return null;
  }

  const segments = trimmedPath.split('/');
  if (segments.length !== 1) {
    return null;
  }

  const candidate = segments[0].toLowerCase();
  if (RESERVED_SEGMENTS.has(candidate) || !CHANNEL_LOGIN_REGEX.test(candidate)) {
    return null;
  }

  return candidate;
}

/**
 * Parses a Twitch `?t=` query parameter (e.g. `1h2m3s`, `45m10s`, `90s`, `120`)
 * into non-negative integer seconds. Returns `0` for invalid or missing values.
 */
export function parseTwitchTimestampParam(raw: string | null): number {
  if (!raw) {
    return 0;
  }

  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return 0;
  }

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : 0;
  }

  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(trimmed);
  if (!match) {
    return 0;
  }

  const [, hoursStr, minutesStr, secondsStr] = match;
  if (!hoursStr && !minutesStr && !secondsStr) {
    return 0;
  }

  const hours = hoursStr ? Number.parseInt(hoursStr, 10) : 0;
  const minutes = minutesStr ? Number.parseInt(minutesStr, 10) : 0;
  const seconds = secondsStr ? Number.parseInt(secondsStr, 10) : 0;
  const total = hours * 3600 + minutes * 60 + seconds;

  return Number.isSafeInteger(total) && total >= 0 ? total : 0;
}

/**
 * Extracts a structured Twitch route (`live`, `vod`, or `none`) from a URL.
 */
export function extractRouteFromUrl(url: string): TwitchRoute {
  const parsed = parseTwitchUrl(url);
  if (!parsed) {
    return { kind: 'none' };
  }

  const trimmedPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
  if (trimmedPath) {
    const segments = trimmedPath.split('/');
    let vodId: string | null = null;

    if (
      segments.length === 2 &&
      segments[0].toLowerCase() === 'videos' &&
      VOD_ID_REGEX.test(segments[1])
    ) {
      vodId = segments[1];
    } else if (
      segments.length === 3 &&
      segments[1].toLowerCase() === 'video' &&
      VOD_ID_REGEX.test(segments[2])
    ) {
      const channelCandidate = segments[0].toLowerCase();
      if (
        !RESERVED_SEGMENTS.has(channelCandidate) &&
        CHANNEL_LOGIN_REGEX.test(channelCandidate)
      ) {
        vodId = segments[2];
      }
    }

    if (vodId !== null) {
      return {
        kind: 'vod',
        vodId,
        startSeconds: parseTwitchTimestampParam(parsed.searchParams.get('t')),
      };
    }
  }

  const channel = extractChannelFromUrl(url);
  if (channel) {
    return { kind: 'live', channel };
  }

  return { kind: 'none' };
}

/**
 * Reads and decodes the Twitch `auth-token` cookie if present and non-empty.
 */
export function getTwitchAuthTokenFromCookie(cookieStr?: string): string | undefined {
  const source =
    cookieStr ?? (typeof document !== 'undefined' ? document.cookie : '');
  if (!source) {
    return undefined;
  }

  const pairs = source.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) {
      continue;
    }

    const name = pair.slice(0, eqIndex).trim();
    if (name !== 'auth-token') {
      continue;
    }

    const rawValue = pair.slice(eqIndex + 1).trim();
    if (!rawValue) {
      return undefined;
    }

    try {
      const decoded = decodeURIComponent(rawValue).trim();
      return decoded.length > 0 ? decoded : undefined;
    } catch {
      return rawValue;
    }
  }

  return undefined;
}

function serializeRouteKey(route: TwitchRoute): string {
  switch (route.kind) {
    case 'live':
      return `live:${route.channel}`;
    case 'vod':
      return `vod:${route.vodId}`;
    case 'none':
      return 'none';
  }
}

function watchLocationState<T>(
  resolveValue: (href: string) => T,
  getKey: (value: T) => string,
  onChange: (value: T) => void
): () => void {
  if (typeof window === 'undefined' || typeof history === 'undefined') {
    return () => {};
  }

  let disposed = false;
  let lastValue = resolveValue(window.location.href);
  let lastKey = getKey(lastValue);

  const checkLocation = (): void => {
    if (disposed) {
      return;
    }
    const nextValue = resolveValue(window.location.href);
    const nextKey = getKey(nextValue);
    if (nextKey !== lastKey) {
      lastKey = nextKey;
      lastValue = nextValue;
      onChange(nextValue);
    }
  };

  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;

  history.pushState = function (
    this: History,
    ...args: Parameters<History['pushState']>
  ): void {
    originalPushState.apply(this, args);
    checkLocation();
  };

  history.replaceState = function (
    this: History,
    ...args: Parameters<History['replaceState']>
  ): void {
    originalReplaceState.apply(this, args);
    checkLocation();
  };

  window.addEventListener('popstate', checkLocation);
  const pollTimer = window.setInterval(checkLocation, NAVIGATION_POLL_INTERVAL_MS);

  // Emit initial state upon registration.
  onChange(lastValue);

  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    history.pushState = originalPushState;
    history.replaceState = originalReplaceState;
    window.removeEventListener('popstate', checkLocation);
    window.clearInterval(pollTimer);
  };
}

/**
 * Watches Twitch SPA navigation via history hooks, `popstate`, and a lightweight
 * polling fallback. Fires `onChannelChange` immediately with the current channel
 * and subsequently only when the extracted channel actually changes.
 */
export function watchTwitchNavigation(
  onChannelChange: (channel: string | null) => void
): () => void {
  return watchLocationState(
    extractChannelFromUrl,
    (channel) => channel ?? '',
    onChannelChange
  );
}

/**
 * Watches Twitch SPA navigation for live channels, VOD routes, and non-player routes.
 * Fires immediately with the current route and subsequently when the serialized route key
 * (`live:<channel>`, `vod:<vodId>`, or `none`) changes.
 */
export function watchTwitchRoute(
  onRouteChange: (route: TwitchRoute) => void
): () => void {
  return watchLocationState(
    extractRouteFromUrl,
    serializeRouteKey,
    onRouteChange
  );
}
