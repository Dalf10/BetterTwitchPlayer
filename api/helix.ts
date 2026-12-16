import {
  type ApiHttpRequest,
  type ApiHttpResponse,
  getAppAccessToken,
  getQueryParam,
  getUserSession,
  HelixApiError,
  helixGet,
} from './_lib/twitch-helix.js';

interface HelixStreamRaw {
  id: string;
  user_id: string;
  user_login: string;
  user_name: string;
  game_id: string;
  game_name: string;
  title: string;
  viewer_count: number;
  started_at: string;
  language: string;
  thumbnail_url: string;
}

interface HelixGameRaw {
  id: string;
  name: string;
  box_art_url: string;
  igdb_id?: string;
}

interface HelixSearchChannelRaw {
  id: string;
  broadcaster_login: string;
  display_name: string;
  game_id: string;
  game_name: string;
  is_live: boolean;
  title: string;
  thumbnail_url: string;
  started_at: string;
}

interface HelixVideoRaw {
  id: string;
  user_id: string;
  user_login: string;
  user_name: string;
  title: string;
  created_at: string;
  published_at: string;
  url: string;
  thumbnail_url: string;
  view_count: number;
  duration: string;
}

interface HelixListResponse<T> {
  data?: T[];
}

function formatThumbnailUrl(
  template: string | undefined,
  width: number,
  height: number
): string {
  if (!template) {
    return '';
  }
  return template
    .replace(/%\{width\}|\{width\}/g, String(width))
    .replace(/%\{height\}|\{height\}/g, String(height));
}

function normalizeStream(raw: HelixStreamRaw) {
  return {
    id: raw.id,
    userId: raw.user_id,
    userLogin: raw.user_login,
    userName: raw.user_name,
    gameId: raw.game_id,
    gameName: raw.game_name,
    title: raw.title,
    viewerCount: raw.viewer_count,
    startedAt: raw.started_at,
    language: raw.language,
    thumbnailUrl: formatThumbnailUrl(raw.thumbnail_url, 440, 248),
  };
}

function normalizeGame(raw: HelixGameRaw) {
  return {
    id: raw.id,
    name: raw.name,
    boxArtUrl: formatThumbnailUrl(raw.box_art_url, 285, 380),
    igdbId: raw.igdb_id ?? '',
  };
}

function normalizeSearchChannel(raw: HelixSearchChannelRaw) {
  return {
    id: raw.id,
    broadcasterLogin: raw.broadcaster_login,
    displayName: raw.display_name,
    gameId: raw.game_id,
    gameName: raw.game_name,
    isLive: Boolean(raw.is_live),
    title: raw.title,
    thumbnailUrl: formatThumbnailUrl(raw.thumbnail_url, 300, 300),
    startedAt: raw.started_at,
  };
}

function normalizeVideo(raw: HelixVideoRaw) {
  return {
    id: raw.id,
    userId: raw.user_id,
    userLogin: raw.user_login,
    userName: raw.user_name,
    title: raw.title,
    createdAt: raw.created_at,
    publishedAt: raw.published_at,
    url: raw.url,
    thumbnailUrl: formatThumbnailUrl(raw.thumbnail_url, 440, 248),
    viewCount: raw.view_count,
    duration: raw.duration,
  };
}

async function resolveBestToken(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): Promise<string> {
  const session = await getUserSession(req, res);
  if (session?.accessToken) {
    return session.accessToken;
  }
  return getAppAccessToken();
}

export default async function handler(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  const action = getQueryParam(req, 'action')?.trim();
  if (!action) {
    res.status(400).json({ error: 'Missing action query parameter' });
    return;
  }

  try {
    switch (action) {
      case 'followed-streams': {
        const session = await getUserSession(req, res);
        if (!session) {
          res.status(401).json({ error: 'Devi accedere con Twitch' });
          return;
        }
        const result = await helixGet<HelixListResponse<HelixStreamRaw>>(
          '/streams/followed',
          { user_id: session.user.id, first: '50' },
          session.accessToken
        );
        const streams = (result.data ?? []).map(normalizeStream);
        const ids = streams.map(s => s.userId).filter(Boolean);
        const profiles = ids.length ? await helixGet<HelixListResponse<{id:string; profile_image_url:string}>>(
          '/users', { id: ids }, session.accessToken
        ).catch(() => null) : null;
        const avatars = new Map(profiles?.data?.map(u => [u.id, u.profile_image_url]));
        res.status(200).json({
          streams: streams.map(s => ({ ...s, profileImageUrl: avatars.get(s.userId) || '' })),
        });
        return;
      }

      case 'top-streams': {
        const token = await resolveBestToken(req, res);
        const gameId = getQueryParam(req, 'game_id')?.trim();
        const language = getQueryParam(req, 'language')?.trim();
        const rawFirst = Number(getQueryParam(req, 'first') ?? 24);
        const first = String(
          Number.isFinite(rawFirst)
            ? Math.max(1, Math.min(50, Math.floor(rawFirst)))
            : 24
        );
        const result = await helixGet<HelixListResponse<HelixStreamRaw>>(
          '/streams',
          { first, game_id: gameId, language },
          token
        );
        res.status(200).json({
          streams: (result.data ?? []).map(normalizeStream),
        });
        return;
      }

      case 'top-games': {
        const token = await resolveBestToken(req, res);
        const rawFirst = Number(getQueryParam(req, 'first') ?? 20);
        const first = String(
          Number.isFinite(rawFirst)
            ? Math.max(1, Math.min(40, Math.floor(rawFirst)))
            : 20
        );
        const result = await helixGet<HelixListResponse<HelixGameRaw>>(
          '/games/top',
          { first },
          token
        );
        res.status(200).json({
          games: (result.data ?? []).map(normalizeGame),
        });
        return;
      }

      case 'search': {
        const q = getQueryParam(req, 'q')?.trim();
        if (!q) {
          res.status(400).json({ error: 'Missing q query parameter' });
          return;
        }
        const token = await resolveBestToken(req, res);
        const [channelsRes, categoriesRes] = await Promise.all([
          helixGet<HelixListResponse<HelixSearchChannelRaw>>(
            '/search/channels',
            { query: q, first: '20' },
            token
          ),
          helixGet<HelixListResponse<HelixGameRaw>>(
            '/search/categories',
            { query: q, first: '8' },
            token
          ),
        ]);
        res.status(200).json({
          channels: (channelsRes.data ?? []).map(normalizeSearchChannel),
          categories: (categoriesRes.data ?? []).map(normalizeGame),
        });
        return;
      }

      case 'channel-videos': {
        const channel = getQueryParam(req, 'channel')?.trim().toLowerCase();
        if (!channel) {
          res.status(400).json({ error: 'Missing channel query parameter' });
          return;
        }
        const token = await resolveBestToken(req, res);
        const usersRes = await helixGet<
          HelixListResponse<{ id: string; login: string }>
        >('/users', { login: channel }, token);
        const userId = usersRes.data?.[0]?.id;
        if (!userId) {
          res.status(200).json({ videos: [] });
          return;
        }
        const videosRes = await helixGet<HelixListResponse<HelixVideoRaw>>(
          '/videos',
          { user_id: userId, type: 'archive', first: '12' },
          token
        );
        res.status(200).json({
          videos: (videosRes.data ?? []).map(normalizeVideo),
        });
        return;
      }

      default:
        res.status(400).json({ error: `Unsupported action: ${action}` });
    }
  } catch (error) {
    if (error instanceof HelixApiError) {
      res.status(error.statusCode >= 400 ? error.statusCode : 500).json({
        error: error.message,
      });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: message });
  }
}
