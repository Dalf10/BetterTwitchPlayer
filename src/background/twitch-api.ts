import {
  resolveTwitchUsernameColor,
  TWITCH_CLIENT_ID,
  TWITCH_GQL_ENDPOINT,
  TWITCH_USHER_BASE,
} from '../shared/constants.js';
import type {
  ChatFragment,
  LiveStreamInfo,
  VodChatComment,
  VodStreamInfo,
} from '../shared/types.js';
import {
  BACKUP_PLAYER_TYPES,
  hasStitchedAd,
  pickBestVariantUrl,
} from '../player/ad-swap.js';

const VOD_MATCH_WINDOW_MS = 180_000;
const DEFAULT_SUPPORTED_CODECS = 'av1,h265,h264';

export interface GqlStreamNode {
  id: string;
  title: string;
  createdAt: string;
  type: string;
}

export interface GqlVideoNode {
  id: string;
  status: string;
  createdAt: string;
  lengthSeconds: number;
  seekPreviewsURL?: string | null;
}

export interface ChannelBroadcastAndVodResult {
  login: string;
  userId: string | null;
  stream: GqlStreamNode | null;
  latestVod: GqlVideoNode | null;
  matchingLiveVod: GqlVideoNode | null;
}

export interface PlaylistResult {
  url: string;
  text: string;
}

export interface BackupLivePlaylistResult {
  playerType: string;
  masterUrl: string;
  variantUrl: string;
  variantText: string;
}

interface PlaybackAccessToken {
  value: string;
  signature: string;
}

interface GqlResponse<T> {
  data?: T;
  errors?: Array<{ message?: string }>;
}

interface ChannelBroadcastVodQueryData {
  user: {
    id?: string | null;
    stream: GqlStreamNode | null;
    videos: {
      edges: Array<{
        node: GqlVideoNode | null;
      }>;
    } | null;
  } | null;
}

interface StreamAccessTokenQueryData {
  streamPlaybackAccessToken: PlaybackAccessToken | null;
}

interface VodAccessTokenQueryData {
  videoPlaybackAccessToken: PlaybackAccessToken | null;
}

interface VodInfoQueryData {
  video: {
    id: string;
    title: string | null;
    lengthSeconds: number | null;
    seekPreviewsURL?: string | null;
    owner: {
      id?: string | null;
      login: string;
    } | null;
  } | null;
}

interface VodViewingHistoryQueryData {
  video: {
    self?: {
      viewingHistory?: {
        position?: number | null;
      } | null;
    } | null;
  } | null;
}

interface VodCommentsQueryData {
  video: {
    comments: {
      edges: Array<{
        node: {
          id: string;
          contentOffsetSeconds: number;
          commenter: {
            displayName: string | null;
            login: string | null;
          } | null;
          message: {
            userColor: string | null;
            userBadges?: Array<{ setID: string | null; version: string | null } | null> | null;
            fragments: Array<{
              text: string | null;
              emote: {
                emoteID: string | null;
              } | null;
            } | null> | null;
          } | null;
        } | null;
      } | null> | null;
    } | null;
  } | null;
}

const CHANNEL_BROADCAST_AND_VOD_QUERY = `
  query BtpChannelBroadcastAndVod($login: String!) {
    user(login: $login) {
      id
      stream {
        id
        title
        createdAt
        type
      }
      videos(first: 1, type: ARCHIVE, sort: TIME) {
        edges {
          node {
            id
            status
            createdAt
            lengthSeconds
            seekPreviewsURL
          }
        }
      }
    }
  }
`;

const STREAM_ACCESS_TOKEN_QUERY = `
  query BtpStreamPlaybackAccessToken($login: String!, $playerType: String!) {
    streamPlaybackAccessToken(
      channelName: $login
      params: { platform: "web", playerBackend: "mediaplayer", playerType: $playerType }
    ) {
      value
      signature
    }
  }
`;

const VOD_ACCESS_TOKEN_QUERY = `
  query BtpVodPlaybackAccessToken($vodID: ID!) {
    videoPlaybackAccessToken(
      id: $vodID
      params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }
    ) {
      value
      signature
    }
  }
`;

const VOD_INFO_QUERY = `
  query BtpVodInfo($vodID: ID!) {
    video(id: $vodID) {
      id
      title
      lengthSeconds
      seekPreviewsURL
      owner {
        id
        login
      }
    }
  }
`;

const VOD_VIEWING_HISTORY_QUERY = `
  query BtpVodViewingHistory($vodID: ID!) {
    video(id: $vodID) {
      self {
        viewingHistory {
          position
        }
      }
    }
  }
`;

const VOD_COMMENTS_QUERY = `
  query BtpVodComments($vodID: ID!, $offset: Int!) {
    video(id: $vodID) {
      comments(contentOffsetSeconds: $offset) {
        edges {
          node {
            id
            contentOffsetSeconds
            commenter { displayName login }
            message {
              userColor
              userBadges { setID version }
              fragments {
                text
                emote { emoteID }
              }
            }
          }
        }
      }
    }
  }
`;

function normalizeChannelLogin(channel: string): string {
  const login = channel.trim().toLowerCase();
  if (!login) {
    throw new Error('Channel login must not be empty');
  }
  return login;
}

function buildGqlHeaders(authToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Client-ID': TWITCH_CLIENT_ID,
    'Content-Type': 'application/json',
  };
  const trimmedToken = authToken?.trim();
  if (trimmedToken) {
    headers.Authorization = `OAuth ${trimmedToken}`;
  }
  return headers;
}

async function queryTwitchGql<T>(
  query: string,
  variables: Record<string, unknown>,
  authToken?: string
): Promise<T> {
  const response = await fetch(TWITCH_GQL_ENDPOINT, {
    method: 'POST',
    headers: buildGqlHeaders(authToken),
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    throw new Error(
      `Twitch GQL request failed (${response.status} ${response.statusText})`
    );
  }

  const payload = (await response.json()) as GqlResponse<T>;
  if (payload.errors && payload.errors.length > 0) {
    const messages = payload.errors
      .map((err) => err.message || 'Unknown GraphQL error')
      .join('; ');
    throw new Error(`Twitch GQL error: ${messages}`);
  }

  if (!payload.data) {
    throw new Error('Twitch GQL response missing data');
  }

  return payload.data;
}

async function fetchPlaylistText(
  url: string,
  contextLabel: string
): Promise<PlaylistResult> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${contextLabel} (${response.status} ${response.statusText})`
    );
  }
  const text = await response.text();
  return { url, text };
}

function generateSixDigitCacheBuster(): string {
  return String(Math.floor(100_000 + Math.random() * 900_000));
}

function isVodMatchingStream(
  stream: GqlStreamNode,
  vod: GqlVideoNode
): boolean {
  if (vod.status === 'RECORDING') {
    return true;
  }
  const vodCreatedMs = Date.parse(vod.createdAt);
  const streamCreatedMs = Date.parse(stream.createdAt);
  return (
    Number.isFinite(vodCreatedMs) &&
    Number.isFinite(streamCreatedMs) &&
    Math.abs(vodCreatedMs - streamCreatedMs) < VOD_MATCH_WINDOW_MS
  );
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Fetches a channel's active live stream metadata and latest ARCHIVE VOD,
 * determining whether the latest VOD corresponds to the live broadcast.
 */
export async function fetchChannelBroadcastAndVod(
  channel: string,
  authToken?: string
): Promise<ChannelBroadcastAndVodResult> {
  const login = normalizeChannelLogin(channel);
  const data = await queryTwitchGql<ChannelBroadcastVodQueryData>(
    CHANNEL_BROADCAST_AND_VOD_QUERY,
    { login },
    authToken
  );

  const userId = data.user?.id ?? null;
  const stream = data.user?.stream ?? null;
  const latestVod = data.user?.videos?.edges?.[0]?.node ?? null;
  const matchingLiveVod =
    stream && latestVod && isVodMatchingStream(stream, latestVod)
      ? latestVod
      : null;

  return {
    login,
    userId,
    stream,
    latestVod,
    matchingLiveVod,
  };
}

/**
 * Acquires a live stream playback access token and fetches the Usher master M3U8 playlist.
 */
export async function fetchLiveMasterPlaylist(
  channel: string,
  authToken?: string,
  supportedCodecs?: string,
  playerType = 'site'
): Promise<PlaylistResult> {
  const login = normalizeChannelLogin(channel);
  const data = await queryTwitchGql<StreamAccessTokenQueryData>(
    STREAM_ACCESS_TOKEN_QUERY,
    { login, playerType },
    authToken
  );

  const token = data.streamPlaybackAccessToken;
  if (!token?.value || !token?.signature) {
    throw new Error(
      `No stream playback access token returned for channel "${login}"`
    );
  }

  const codecs = supportedCodecs?.trim() || DEFAULT_SUPPORTED_CODECS;
  const url = new URL(
    `${TWITCH_USHER_BASE}/api/channel/hls/${encodeURIComponent(login)}.m3u8`
  );
  url.searchParams.set('allow_source', 'true');
  url.searchParams.set('allow_audio_only', 'true');
  url.searchParams.set('fast_bread', 'true');
  url.searchParams.set('playlist_include_framerate', 'true');
  url.searchParams.set('reassignments_supported', 'true');
  url.searchParams.set('supported_codecs', codecs);
  url.searchParams.set('platform', 'web');
  url.searchParams.set('player_type', playerType);
  url.searchParams.set('player_backend', 'mediaplayer');
  url.searchParams.set('p', generateSixDigitCacheBuster());
  url.searchParams.set('sig', token.signature);
  url.searchParams.set('token', token.value);
  url.searchParams.set('client_id', TWITCH_CLIENT_ID);

  return fetchPlaylistText(
    url.toString(),
    `live master playlist for "${login}"`
  );
}

/**
 * Sequentially probes backup Twitch player types and returns the first clean
 * (ad-free) variant playlist, or null if all candidates contain ads or fail.
 */
export async function fetchBackupLivePlaylist(
  channel: string,
  authToken?: string,
  supportedCodecs?: string,
  playerTypes: readonly string[] = BACKUP_PLAYER_TYPES,
  targetHeight?: number
): Promise<BackupLivePlaylistResult | null> {
  for (const playerType of playerTypes) {
    try {
      const master = await fetchLiveMasterPlaylist(
        channel,
        authToken,
        supportedCodecs,
        playerType
      );
      const variantUrl = pickBestVariantUrl(master.text, targetHeight);
      if (!variantUrl) {
        continue;
      }
      const variant = await fetchPlaylistText(
        variantUrl,
        `backup live variant (${playerType}) for "${channel}"`
      );
      if (!hasStitchedAd(variant.text)) {
        return {
          playerType,
          masterUrl: master.url,
          variantUrl,
          variantText: variant.text,
        };
      }
    } catch {
      // Swallow per-playerType errors and continue to the next backup player type.
    }
  }

  return null;
}

/**
 * Acquires a VOD playback access token and fetches the Usher VOD master M3U8 playlist.
 */
export async function fetchVodMasterPlaylist(
  vodId: string,
  authToken?: string,
  supportedCodecs?: string
): Promise<PlaylistResult> {
  const normalizedVodId = vodId.trim();
  if (!normalizedVodId) {
    throw new Error('VOD ID must not be empty');
  }

  const data = await queryTwitchGql<VodAccessTokenQueryData>(
    VOD_ACCESS_TOKEN_QUERY,
    { vodID: normalizedVodId },
    authToken
  );

  const token = data.videoPlaybackAccessToken;
  if (!token?.value || !token?.signature) {
    throw new Error(
      `No video playback access token returned for VOD "${normalizedVodId}"`
    );
  }

  const codecs = supportedCodecs?.trim() || DEFAULT_SUPPORTED_CODECS;
  const url = new URL(
    `${TWITCH_USHER_BASE}/vod/${encodeURIComponent(normalizedVodId)}.m3u8`
  );
  url.searchParams.set('allow_source', 'true');
  url.searchParams.set('allow_audio_only', 'true');
  url.searchParams.set('playlist_include_framerate', 'true');
  url.searchParams.set('reassignments_supported', 'true');
  url.searchParams.set('supported_codecs', codecs);
  url.searchParams.set('platform', 'web');
  url.searchParams.set('player_type', 'site');
  url.searchParams.set('player_backend', 'mediaplayer');
  url.searchParams.set('nauthsig', token.signature);
  url.searchParams.set('nauth', token.value);
  url.searchParams.set('client_id', TWITCH_CLIENT_ID);

  return fetchPlaylistText(
    url.toString(),
    `VOD master playlist for "${normalizedVodId}"`
  );
}

/**
 * Fetches full live broadcast info including live playlist and optional matching live VOD playlist.
 * VOD failures (e.g. subscriber-only 403) degrade gracefully without failing live playback.
 */
export async function fetchFullLiveStreamInfo(
  channel: string,
  authToken?: string,
  supportedCodecs?: string
): Promise<LiveStreamInfo> {
  const { login, userId, stream, matchingLiveVod } =
    await fetchChannelBroadcastAndVod(channel, authToken);

  if (!stream) {
    const offlineInfo: LiveStreamInfo = {
      channel: login,
      isLive: false,
      title: '',
      broadcastId: null,
      streamStartedAtMs: 0,
      liveMasterPlaylistUrl: '',
      liveMasterPlaylistText: '',
      vodAvailable: false,
      vodId: null,
      vodStartedAtMs: null,
      vodMasterPlaylistUrl: null,
      vodMasterPlaylistText: null,
    };
    if (userId !== null) {
      offlineInfo.channelUserId = userId;
    }
    return offlineInfo;
  }

  const livePromise = fetchLiveMasterPlaylist(login, authToken, supportedCodecs);
  const vodPromise = matchingLiveVod
    ? fetchVodMasterPlaylist(matchingLiveVod.id, authToken, supportedCodecs)
    : null;

  const [liveResult, vodResult] = await Promise.allSettled([
    livePromise,
    vodPromise ?? Promise.resolve(null),
  ]);

  if (liveResult.status === 'rejected') {
    throw liveResult.reason;
  }

  const parsedStreamStart = Date.parse(stream.createdAt);
  const streamStartedAtMs = Number.isFinite(parsedStreamStart)
    ? parsedStreamStart
    : 0;

  const parsedVodStart = matchingLiveVod
    ? Date.parse(matchingLiveVod.createdAt)
    : NaN;
  const vodStartedAtMs = Number.isFinite(parsedVodStart)
    ? parsedVodStart
    : null;

  let vodAvailable = false;
  let vodMasterPlaylistUrl: string | null = null;
  let vodMasterPlaylistText: string | null = null;
  let vodError: string | undefined;

  if (matchingLiveVod) {
    if (vodResult.status === 'fulfilled' && vodResult.value) {
      vodAvailable = true;
      vodMasterPlaylistUrl = vodResult.value.url;
      vodMasterPlaylistText = vodResult.value.text;
    } else if (vodResult.status === 'rejected') {
      vodError = toErrorMessage(vodResult.reason);
    }
  }

  const info: LiveStreamInfo = {
    channel: login,
    channelUserId: userId,
    isLive: true,
    title: stream.title ?? '',
    broadcastId: stream.id,
    streamStartedAtMs,
    liveMasterPlaylistUrl: liveResult.value.url,
    liveMasterPlaylistText: liveResult.value.text,
    vodAvailable,
    vodId: matchingLiveVod ? matchingLiveVod.id : null,
    vodStartedAtMs,
    vodMasterPlaylistUrl,
    vodMasterPlaylistText,
    vodSeekPreviewsUrl: matchingLiveVod?.seekPreviewsURL ?? null,
  };

  if (vodError !== undefined) {
    info.vodError = vodError;
  }

  return info;
}

/**
 * Best-effort lookup of the signed-in user's server-side VOD resume position
 * on Twitch (`video.self.viewingHistory.position`). Returns `null` when
 * unauthenticated or unavailable, never failing VOD loading.
 */
export async function fetchVodViewingHistoryPosition(
  vodId: string,
  authToken?: string
): Promise<number | null> {
  const normalizedVodId = vodId.trim();
  if (!normalizedVodId || !authToken?.trim()) {
    return null;
  }

  try {
    const data = await queryTwitchGql<VodViewingHistoryQueryData>(
      VOD_VIEWING_HISTORY_QUERY,
      { vodID: normalizedVodId },
      authToken
    );
    const pos = data.video?.self?.viewingHistory?.position;
    if (typeof pos === 'number' && Number.isFinite(pos) && pos > 0) {
      return Math.floor(pos);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fetches standalone VOD metadata, server-side viewing history position,
 * and its Usher master playlist in parallel.
 */
export async function fetchFullVodStreamInfo(
  vodId: string,
  authToken?: string,
  supportedCodecs?: string
): Promise<VodStreamInfo> {
  const normalizedVodId = vodId.trim();
  if (!normalizedVodId) {
    throw new Error('VOD ID must not be empty');
  }

  const [gqlData, playlist, resumePositionSeconds] = await Promise.all([
    queryTwitchGql<VodInfoQueryData>(
      VOD_INFO_QUERY,
      { vodID: normalizedVodId },
      authToken
    ),
    fetchVodMasterPlaylist(normalizedVodId, authToken, supportedCodecs),
    fetchVodViewingHistoryPosition(normalizedVodId, authToken),
  ]);

  const video = gqlData.video;
  if (!video) {
    throw new Error(`VOD "${normalizedVodId}" not found`);
  }

  return {
    vodId: video.id || normalizedVodId,
    title: video.title ?? '',
    channel: video.owner?.login ?? '',
    channelUserId: video.owner?.id ?? null,
    lengthSeconds:
      typeof video.lengthSeconds === 'number' &&
      Number.isFinite(video.lengthSeconds)
        ? Math.max(0, video.lengthSeconds)
        : 0,
    seekPreviewsURL: video.seekPreviewsURL ?? null,
    resumePositionSeconds,
    vodMasterPlaylistUrl: playlist.url,
    vodMasterPlaylistText: playlist.text,
  };
}

/**
 * Fetches Twitch VOD chat comments starting near a given content offset in seconds.
 * Returns an empty array gracefully when the video or comments payload is null.
 */
export async function fetchVodCommentsAtOffset(
  vodId: string,
  offsetSeconds: number,
  authToken?: string
): Promise<VodChatComment[]> {
  const normalizedVodId = vodId.trim();
  if (!normalizedVodId) {
    return [];
  }

  const offset = Number.isFinite(offsetSeconds)
    ? Math.max(0, Math.floor(offsetSeconds))
    : 0;

  const data = await queryTwitchGql<VodCommentsQueryData>(
    VOD_COMMENTS_QUERY,
    { vodID: normalizedVodId, offset },
    authToken
  );

  const edges = data.video?.comments?.edges;
  if (!Array.isArray(edges)) {
    return [];
  }

  const comments: VodChatComment[] = [];
  for (const edge of edges) {
    const node = edge?.node;
    if (!node) {
      continue;
    }

    const fragments: ChatFragment[] = [];
    for (const frag of node.message?.fragments ?? []) {
      if (!frag) {
        continue;
      }
      if (frag.emote?.emoteID) {
        fragments.push({
          type: 'emote',
          src:
            'https://static-cdn.jtvnw.net/emoticons/v2/' +
            encodeURIComponent(frag.emote.emoteID) +
            '/default/dark/1.0',
          alt: frag.text || 'emote',
        });
      } else if (typeof frag.text === 'string' && frag.text.length > 0) {
        fragments.push({
          type: 'text',
          text: frag.text,
        });
      }
    }

    const author =
      node.commenter?.displayName || node.commenter?.login || 'Viewer';
    const badgeKeys = (node.message?.userBadges ?? [])
      .filter((b) => b?.setID && b.version)
      .map((b) => b!.setID + '/' + b!.version);
    comments.push({
      id: node.id,
      contentOffsetSeconds:
        typeof node.contentOffsetSeconds === 'number' &&
        Number.isFinite(node.contentOffsetSeconds)
          ? node.contentOffsetSeconds
          : 0,
      author,
      authorColor: resolveTwitchUsernameColor(author, node.message?.userColor),
      fragments,
      ...(badgeKeys.length ? { badgeKeys } : {}),
    });
  }

  return comments;
}

export async function fetchChatBadges(channel: string) {
  type Badge = { setID: string; version: string; title: string; imageURL: string };
  const fields = 'setID version title imageURL(size: DOUBLE)';
  const data = await queryTwitchGql<{
    badges?: Badge[];
    user?: { broadcastBadges?: Badge[] };
  }>(`query ChatBadges($login: String!) {
    badges { ${fields} }
    user(login: $login) { broadcastBadges { ${fields} } }
  }`, { login: normalizeChannelLogin(channel) });
  const result: import('../shared/chat-badges').BadgeCatalog = {};
  for (const badge of [...(data.badges ?? []), ...(data.user?.broadcastBadges ?? [])]) {
    if (badge?.imageURL?.startsWith('https://')) {
      result[badge.setID + '/' + badge.version] = { src: badge.imageURL, alt: badge.title || badge.setID };
    }
  }
  return result;
}
