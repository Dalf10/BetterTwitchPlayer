import type { ThirdPartyEmote } from '../shared/types';

const SEVENTV_GLOBAL_EMOTE_SET_URL = 'https://7tv.io/v3/emote-sets/global';
const SEVENTV_USER_BASE_URL = 'https://7tv.io/v3/users/twitch';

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
  emotes?: SevenTvActiveEmote[];
}

interface SevenTvUserResponse {
  emote_set?: SevenTvEmoteSetResponse | null;
}

async function fetchSevenTvJson<T>(url: string): Promise<T | null> {
  const response = await fetch(url);
  if (!response.ok) {
    return null;
  }
  return (await response.json()) as T;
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
  const withProtocol = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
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

/**
 * Fetches global 7TV emotes and optional channel-specific 7TV emotes in parallel,
 * merging them by emote code with channel emotes overriding global emotes.
 * Never throws on network or HTTP errors; returns partial or empty results instead.
 */
export async function fetch7TvEmotes(
  twitchUserId?: string | null
): Promise<ThirdPartyEmote[]> {
  const normalizedUserId = twitchUserId?.trim() ?? '';

  const globalPromise = fetchSevenTvJson<SevenTvEmoteSetResponse>(
    SEVENTV_GLOBAL_EMOTE_SET_URL
  );
  const channelPromise = normalizedUserId
    ? fetchSevenTvJson<SevenTvUserResponse>(
        `${SEVENTV_USER_BASE_URL}/${encodeURIComponent(normalizedUserId)}`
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

  const channelEmotes =
    channelResult.status === 'fulfilled'
      ? parseEmoteList(channelResult.value?.emote_set?.emotes)
      : [];

  const merged = new Map<string, ThirdPartyEmote>();
  for (const emote of globalEmotes) {
    merged.set(emote.code, emote);
  }
  for (const emote of channelEmotes) {
    merged.set(emote.code, emote);
  }

  return Array.from(merged.values());
}
