import {
  extractRouteFromUrl,
  parseTwitchTimestampParam,
  type TwitchRoute,
} from '../content/twitch-detector';

const CHANNEL_LOGIN_REGEX = /^[a-z0-9_]{2,25}$/;
const VOD_ID_REGEX = /^\d+$/;
const WEB_RESERVED_SEGMENTS = new Set([
  'api',
  'icons',
  'videos',
  'directory',
  'clips',
  'settings',
  'search',
  'app.js',
  'web.css',
  'sw.js',
  'index.html',
  'manifest.webmanifest',
  'favicon.ico',
]);

/**
 * Serializes a TwitchRoute into a canonical Web App path + optional `?t=` offset.
 */
export function routeToPath(route: TwitchRoute): string {
  switch (route.kind) {
    case 'live':
      return `/${encodeURIComponent(route.channel)}`;
    case 'vod': {
      const base = `/videos/${encodeURIComponent(route.vodId)}`;
      return route.startSeconds > 0
        ? `${base}?t=${Math.floor(route.startSeconds)}s`
        : base;
    }
    case 'none':
      return '/';
  }
}

/**
 * Parses the Web App's own URL (`/<channel>`, `/videos/<vodId>`, `/<channel>/video/<vodId>`, `?t=...`)
 * into a structured TwitchRoute.
 */
export function parseAppLocation(href: string): TwitchRoute {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return { kind: 'none' };
  }

  const trimmedPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
  if (trimmedPath) {
    const segments = trimmedPath.split('/');
    if (
      segments.length === 2 &&
      segments[0].toLowerCase() === 'videos' &&
      VOD_ID_REGEX.test(segments[1])
    ) {
      return {
        kind: 'vod',
        vodId: segments[1],
        startSeconds: parseTwitchTimestampParam(parsed.searchParams.get('t')),
      };
    }

    if (
      segments.length === 3 &&
      segments[1].toLowerCase() === 'video' &&
      VOD_ID_REGEX.test(segments[2])
    ) {
      const channelCandidate = segments[0].toLowerCase();
      if (
        !WEB_RESERVED_SEGMENTS.has(channelCandidate) &&
        CHANNEL_LOGIN_REGEX.test(channelCandidate)
      ) {
        return {
          kind: 'vod',
          vodId: segments[2],
          startSeconds: parseTwitchTimestampParam(parsed.searchParams.get('t')),
        };
      }
    }

    if (segments.length === 1) {
      let decoded = segments[0];
      try {
        decoded = decodeURIComponent(segments[0]);
      } catch {
        decoded = segments[0];
      }
      const candidate = decoded.toLowerCase();
      if (
        !WEB_RESERVED_SEGMENTS.has(candidate) &&
        CHANNEL_LOGIN_REGEX.test(candidate)
      ) {
        return { kind: 'live', channel: candidate };
      }
    }
  }

  const vodParam = parsed.searchParams.get('vod') ?? parsed.searchParams.get('v');
  if (vodParam && VOD_ID_REGEX.test(vodParam.trim())) {
    return {
      kind: 'vod',
      vodId: vodParam.trim(),
      startSeconds: parseTwitchTimestampParam(parsed.searchParams.get('t')),
    };
  }

  const channelParam = parsed.searchParams.get('channel')?.trim().toLowerCase();
  if (
    channelParam &&
    !WEB_RESERVED_SEGMENTS.has(channelParam) &&
    CHANNEL_LOGIN_REGEX.test(channelParam)
  ) {
    return { kind: 'live', channel: channelParam };
  }

  return { kind: 'none' };
}

/**
 * Parses user-entered channel names, VOD IDs, or full Twitch URLs into a TwitchRoute.
 */
export function parseUserTargetInput(raw: string): TwitchRoute | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (/twitch\.tv\//i.test(trimmed)) {
    const normalizedUrl = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed.replace(/^\/+/, '')}`;
    const route = extractRouteFromUrl(normalizedUrl);
    if (route.kind !== 'none') {
      return route;
    }
  }

  if (trimmed.startsWith('/')) {
    const route = parseAppLocation(new URL(trimmed, 'https://btp.local').toString());
    if (route.kind !== 'none') {
      return route;
    }
  }

  const videoPathMatch = /^videos?\/(\d+)(?:\?(.*))?$/i.exec(trimmed);
  if (videoPathMatch) {
    const params = new URLSearchParams(videoPathMatch[2] ?? '');
    return {
      kind: 'vod',
      vodId: videoPathMatch[1],
      startSeconds: parseTwitchTimestampParam(params.get('t')),
    };
  }

  const vodIdMatch = /^v?(\d{6,})$/i.exec(trimmed);
  if (vodIdMatch) {
    return {
      kind: 'vod',
      vodId: vodIdMatch[1],
      startSeconds: 0,
    };
  }

  const candidate = trimmed.replace(/^@+/, '').toLowerCase();
  if (
    !WEB_RESERVED_SEGMENTS.has(candidate) &&
    CHANNEL_LOGIN_REGEX.test(candidate)
  ) {
    return { kind: 'live', channel: candidate };
  }

  return null;
}

/** A category link must work even outside the tab that created its history entry. */
export function directoryPath(id?: string): string {
  return id ? '/directory/category/' + encodeURIComponent(id) : '/directory';
}

export function parseDirectory(path: string) {
  const match = /^\/directory(?:\/category\/(\d{1,20}))?\/?$/i.exec(path);
  return match ? { gameId: match[1] || null } : null;
}

export function profilePath(channel: string): string {
  return `/${encodeURIComponent(channel.trim().toLowerCase())}/about`;
}

export function parseProfilePath(path: string): { channel: string } | null {
  const match = /^\/([a-z0-9_]{2,25})\/(?:about|videos|clips|profile)\/?$/i.exec(path);
  if (!match) return null;
  const candidate = match[1].toLowerCase();
  if (WEB_RESERVED_SEGMENTS.has(candidate)) return null;
  return { channel: candidate };
}
