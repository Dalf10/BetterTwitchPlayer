import type { ThirdPartyEmote } from '../shared/types.js';

const SEVENTV_API_HOSTS = [
  'https://7tv.io/v3',
  'https://api.7tv.app/v3',
] as const;

const PREFERRED_EMOTE_FILES = [
  '2x.webp',
  '1x.webp',
  '2x.avif',
  '1x.avif',
] as const;

interface SevenTvHostFile {
  name?: string;
}

interface SevenTvEmoteData {
  flags?: number;
  host?: {
    url?: string;
    files?: SevenTvHostFile[];
  };
}

interface SevenTvActiveEmote {
  id?: string;
  name?: string;
  flags?: number;
  data?: SevenTvEmoteData;
}

interface SevenTvEmoteSetResponse {
  id?: string | null;
  emotes?: SevenTvActiveEmote[];
}

interface SevenTvConnection {
  id?: string;
  platform?: string;
  emote_set_id?: string | null;
}

interface SevenTvUserResponse {
  emote_set_id?: string | null;
  emote_set?: SevenTvEmoteSetResponse | null;
  user?: {
    connections?: SevenTvConnection[] | null;
  } | null;
}

async function fetchSevenTvEndpoint<T>(path: string): Promise<T | null> {
  for (const host of SEVENTV_API_HOSTS) {
    try {
      const response = await fetch(`${host}${path}`);
      if (response.ok) {
        return (await response.json()) as T;
      }
      if (response.status === 404) {
        return null;
      }
    } catch {
      // Try next fallback host on network error.
    }
  }
  return null;
}

function selectEmoteFileName(files?: SevenTvHostFile[]): string {
  if (!Array.isArray(files) || files.length === 0) {
    return '2x.webp';
  }

  const availableNames = new Set(
    files
      .map((file) => file?.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
  );

  for (const preferred of PREFERRED_EMOTE_FILES) {
    if (availableNames.has(preferred)) {
      return preferred;
    }
  }

  for (const file of files) {
    if (
      typeof file?.name === 'string' &&
      file.name.length > 0 &&
      !file.name.includes('static')
    ) {
      return file.name;
    }
  }

  return files[0]?.name || '2x.webp';
}

function normalizeHostUrl(rawUrl: string | undefined, emoteId: string): string {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    return `https://cdn.7tv.app/emote/${encodeURIComponent(emoteId)}`;
  }
  let withProtocol: string;
  if (trimmed.startsWith('//')) {
    withProtocol = `https:${trimmed}`;
  } else if (/^https?:\/\//i.test(trimmed)) {
    withProtocol = trimmed;
  } else {
    withProtocol = `https://${trimmed.replace(/^\/+/, '')}`;
  }
  return withProtocol.replace(/\/+$/, '');
}

function parseEmoteList(
  emotes: SevenTvActiveEmote[] | undefined
): ThirdPartyEmote[] {
  if (!Array.isArray(emotes)) {
    return [];
  }

  const parsed: ThirdPartyEmote[] = [];
  for (const item of emotes) {
    if (
      typeof item?.id !== 'string' ||
      !item.id ||
      typeof item?.name !== 'string' ||
      !item.name
    ) {
      continue;
    }

    const fileName = selectEmoteFileName(item.data?.host?.files);
    const hostUrl = normalizeHostUrl(item.data?.host?.url, item.id);
    const zeroWidth =
      Boolean((item.flags ?? 0) & 1) ||
      Boolean((item.data?.flags ?? 0) & 256);

    parsed.push({
      id: item.id,
      code: item.name,
      url: `${hostUrl}/${fileName}`,
      zeroWidth,
    });
  }

  return parsed;
}

function resolveChannelEmoteSetId(
  userResponse: SevenTvUserResponse,
  normalizedUserId: string
): string | null {
  const directId =
    userResponse.emote_set?.id?.trim() || userResponse.emote_set_id?.trim();
  if (directId) {
    return directId;
  }

  const connections = userResponse.user?.connections;
  if (!Array.isArray(connections)) {
    return null;
  }

  const matchingTwitch = connections.find(
    (conn) =>
      conn?.platform?.toLowerCase() === 'twitch' &&
      conn.id === normalizedUserId &&
      typeof conn.emote_set_id === 'string' &&
      conn.emote_set_id.trim().length > 0
  );
  if (matchingTwitch?.emote_set_id) {
    return matchingTwitch.emote_set_id.trim();
  }

  const fallbackTwitch = connections.find(
    (conn) =>
      conn?.platform?.toLowerCase() === 'twitch' &&
      typeof conn.emote_set_id === 'string' &&
      conn.emote_set_id.trim().length > 0
  );
  return fallbackTwitch?.emote_set_id?.trim() ?? null;
}

/**
 * Fetches global 7TV emotes and optional channel-specific 7TV emotes in parallel,
 * merging them by emote code with channel emotes overriding global emotes.
 * Never throws on network or HTTP errors; returns partial or empty results instead.
 */
export async function fetch7TvEmotes(
  twitchUserId?: string | null
): Promise<ThirdPartyEmote[]> {
  const normalizedUserId = twitchUserId?.trim() ?? '';

  const globalPromise = fetchSevenTvEndpoint<SevenTvEmoteSetResponse>(
    '/emote-sets/global'
  );
  const channelPromise = normalizedUserId
    ? fetchSevenTvEndpoint<SevenTvUserResponse>(
        `/users/twitch/${encodeURIComponent(normalizedUserId)}`
      )
    : Promise.resolve(null);

  const [globalResult, channelResult] = await Promise.allSettled([
    globalPromise,
    channelPromise,
  ]);

  const globalEmotes =
    globalResult.status === 'fulfilled'
      ? parseEmoteList(globalResult.value?.emotes)
      : [];

  let channelEmotes =
    channelResult.status === 'fulfilled'
      ? parseEmoteList(channelResult.value?.emote_set?.emotes)
      : [];

  if (
    channelEmotes.length === 0 &&
    channelResult.status === 'fulfilled' &&
    channelResult.value
  ) {
    const emoteSetId = resolveChannelEmoteSetId(
      channelResult.value,
      normalizedUserId
    );
    if (emoteSetId) {
      const emoteSet = await fetchSevenTvEndpoint<SevenTvEmoteSetResponse>(
        `/emote-sets/${encodeURIComponent(emoteSetId)}`
      );
      channelEmotes = parseEmoteList(emoteSet?.emotes);
    }
  }

  const merged = new Map<string, ThirdPartyEmote>();
  for (const emote of globalEmotes) {
    merged.set(emote.code, emote);
  }
  for (const emote of channelEmotes) {
    merged.set(emote.code, emote);
  }

  return Array.from(merged.values());
}
