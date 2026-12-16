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
  pagination?: {cursor?: string};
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

function normalizeGame(raw: HelixGameRaw, viewerCount?: number) {
  return {
    id: raw.id,
    name: raw.name,
    boxArtUrl: formatThumbnailUrl(raw.box_art_url, 285, 380),
    igdbId: raw.igdb_id ?? '',
    ...(typeof viewerCount === 'number' && Number.isFinite(viewerCount)
      ? { viewerCount }
      : {}),
  };
}

async function fetchCategoryViewers(ids: string[]): Promise<Map<string, number>> {
  const unique = [...new Set(ids.filter((id) => /^\d+$/.test(id)))].slice(0, 40);
  const counts = new Map<string, number>();
  if (unique.length === 0) {
    return counts;
  }
  const varDefs = unique.map((_, idx) => `$id${idx}:ID!`).join(',');
  const fields = unique.map((_, idx) => `g${idx}:game(id:$id${idx}){id viewersCount}`).join(' ');
  const variables = Object.fromEntries(unique.map((id, idx) => [`id${idx}`, id]));
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const response = await fetch('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: {
        'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: `query(${varDefs}){${fields}}`,
        variables,
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!response.ok) {
      return counts;
    }
    const payload = (await response.json()) as {
      data?: Record<string, { id?: string; viewersCount?: number | null } | null>;
    };
    for (const node of Object.values(payload.data ?? {})) {
      if (node?.id && typeof node.viewersCount === 'number' && Number.isFinite(node.viewersCount)) {
        counts.set(node.id, node.viewersCount);
      }
    }
  } catch {
    // Non-fatal: categories still render without viewer counts if GQL fails.
  }
  return counts;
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

// /users accepts at most 100 ids per call; stream lists here are capped at 50.
async function withAvatars<T extends { userId: string }>(streams: T[], token: string) {
  const ids = streams.map(s => s.userId).filter(Boolean);
  const profiles = ids.length ? await helixGet<HelixListResponse<{id:string; profile_image_url:string}>>(
    '/users', { id: ids }, token
  ).catch(() => null) : null;
  const avatars = new Map(profiles?.data?.map(u => [u.id, u.profile_image_url]));
  return streams.map(s => ({ ...s, profileImageUrl: avatars.get(s.userId) || '' }));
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
      case 'profiles': {
        const logins = (getQueryParam(req, 'logins') || '').toLowerCase().split(',');
        if (logins.length > 10 || logins.some(login => !/^\w{1,25}$/.test(login))) {
          res.status(400).json({ error: 'Invalid channels' });
          return;
        }
        const token = await resolveBestToken(req, res);
        type User = { id:string; login:string; display_name:string; description:string;
          profile_image_url:string; broadcaster_type:string; offline_image_url:string; created_at:string };
        type Channel = { broadcaster_id:string; game_id:string; game_name:string; tags:string[] };
        const users = await helixGet<HelixListResponse<User>>('/users', {login:logins}, token);
        const ids = (users.data ?? []).map(user => user.id);
        const [channels,streams] = await Promise.all([
          ids.length ? helixGet<HelixListResponse<Channel>>(
            '/channels', {broadcaster_id:ids}, token
          ).catch(() => null) : null,
          ids.length && getQueryParam(req,'detail') === '1' ? helixGet<HelixListResponse<HelixStreamRaw>>(
            '/streams', {user_id:ids}, token
          ).catch(() => null) : null,
        ]);
        res.status(200).json({profiles: (users.data ?? []).map(user => {
          const channel = channels?.data?.find(c => c.broadcaster_id === user.id);
          const stream = streams?.data?.find(s => s.user_id === user.id);
          return {
            id:user.id, banner:user.offline_image_url, joined:user.created_at,
            live:stream ? normalizeStream(stream) : streams ? null : undefined,
            login:user.login, name:user.display_name, avatar:user.profile_image_url,
            bio:user.description, type:user.broadcaster_type, tags:channel?.tags || [],
            gameId:channel?.game_id, game:channel?.game_name,
          };
        })});
        return;
      }

      case 'badges': {
        const id = getQueryParam(req, 'id');
        if (!id || !/^\d+$/.test(id)) {
          res.status(400).json({error:'Invalid channel ID'});
          return;
        }
        const token = await resolveBestToken(req, res);
        type SetData = HelixListResponse<{set_id:string; versions:{
          id:string; image_url_2x:string; title:string;
        }[]}>;
        const sets = await Promise.all([
          helixGet<SetData>('/chat/badges/global', {}, token).catch(() => null),
          helixGet<SetData>('/chat/badges', {broadcaster_id:id}, token).catch(() => null),
        ]);
        const badges: Record<string,{src:string;alt:string}> = {};
        for (const result of sets) {
          for (const set of result?.data ?? []) {
            for (const version of set.versions) {
              badges[set.set_id + '/' + version.id] = {src:version.image_url_2x,alt:version.title || set.set_id};
            }
          }
        }
        res.status(200).json({badges});
        return;
      }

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
        res.status(200).json({
          streams: await withAvatars((result.data ?? []).map(normalizeStream), session.accessToken),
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
          { first, game_id: gameId, language: language || undefined, after:getQueryParam(req,'after') || undefined },
          token
        );
        res.status(200).json({
          streams: await withAvatars((result.data ?? []).map(normalizeStream), token),
          cursor:result.pagination?.cursor,
        });
        return;
      }

      case 'game': {
        const id = getQueryParam(req,'game_id');
        if (!id || !/^\d+$/.test(id)) {
          res.status(400).json({error:'Invalid game ID'});
          return;
        }
        const token = await resolveBestToken(req, res);
        const [result, viewers] = await Promise.all([
          helixGet<HelixListResponse<HelixGameRaw>>('/games',{id},token),
          fetchCategoryViewers([id]),
        ]);
        const game = result.data?.[0];
        res.status(200).json({game:game ? normalizeGame(game, viewers.get(game.id)) : null});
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
        const query = getQueryParam(req,'q')?.trim() || undefined;
        const result = await helixGet<HelixListResponse<HelixGameRaw>>(
          query ? '/search/categories' : '/games/top',
          { first, query, after:getQueryParam(req,'after') || undefined },
          token
        );
        const rawGames = result.data ?? [];
        const viewers = await fetchCategoryViewers(rawGames.map((g) => g.id));
        res.status(200).json({
          games: rawGames.map((g) => normalizeGame(g, viewers.get(g.id))),
          cursor:result.pagination?.cursor,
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
        const preview = getQueryParam(req,'preview') === '1';
        const [channelsRes, categoriesRes] = await Promise.all([
          helixGet<HelixListResponse<HelixSearchChannelRaw>>(
            '/search/channels',
            { query: q, first: preview ? '5' : '50' },
            token
          ),
          helixGet<HelixListResponse<HelixGameRaw>>(
            '/search/categories',
            { query: q, first: preview ? '3' : '12' },
            token
          ),
        ]);
        const channels = (channelsRes.data ?? []).map(normalizeSearchChannel);
        const rawCategories = categoriesRes.data ?? [];
        const ids = channels.filter(ch => ch.isLive).map(ch => ch.id);
        const [live, categoryViewers] = await Promise.all([
          ids.length ? helixGet<HelixListResponse<HelixStreamRaw>>(
            '/streams', {user_id:ids, first:String(ids.length)}, token
          ).catch(() => null) : null,
          !preview && rawCategories.length
            ? fetchCategoryViewers(rawCategories.map((c) => c.id))
            : Promise.resolve(new Map<string, number>()),
        ]);
        const streams = new Map(live?.data?.map(s => [s.user_id,normalizeStream(s)]));
        res.status(200).json({
          channels: channels.map(ch => {
            const stream = streams.get(ch.id);
            return {...ch, viewerCount:stream?.viewerCount, previewUrl:stream?.thumbnailUrl};
          }),
          categories: rawCategories.map((c) => normalizeGame(c, categoryViewers.get(c.id))),
        });
        return;
      }

      case 'media': {
        const broadcaster = getQueryParam(req,'broadcaster_id');
        const game = getQueryParam(req,'game_id');
        const kind = getQueryParam(req,'kind') || 'all';
        const order = getQueryParam(req,'order') || 'time';
        const period = getQueryParam(req,'period') || 'all';
        const after = getQueryParam(req,'after') || undefined;
        if (!!game === !!broadcaster || !/^\d+$/.test(game || broadcaster || '') ||
            !['archive','highlight','upload','all','clips'].includes(kind) ||
            !['time','views','trending'].includes(order) || !['all','1','7','30'].includes(period)) {
          res.status(400).json({error:'Invalid media query'});
          return;
        }
        const token = await resolveBestToken(req,res);
        const common = {game_id:game || undefined,first:'24',after};
        if (kind === 'clips') {
          type Clip = {id:string; broadcaster_id:string; broadcaster_name:string; title:string;
            created_at:string; thumbnail_url:string; view_count:number; duration:number; url:string};
          const end = Date.now();
          const clips = await helixGet<HelixListResponse<Clip>>('/clips', {
            ...common, broadcaster_id:broadcaster || undefined,
            started_at:period === 'all' ? undefined : new Date(end-Number(period)*86400000).toISOString(),
            ended_at:period === 'all' ? undefined : new Date(end).toISOString(),
          },token);
          res.status(200).json({
            cursor:clips.pagination?.cursor,
            videos:(clips.data || []).map(c => normalizeVideo({
              ...c, user_id:c.broadcaster_id, user_name:c.broadcaster_name, user_login:'',
              published_at:c.created_at, duration:Math.ceil(c.duration)+'s',
            })),
          });
        } else {
          const periods:Record<string,string> = {'1':'day','7':'week','30':'month',all:'all'};
          const videos = await helixGet<HelixListResponse<HelixVideoRaw>>('/videos',{
            ...common, user_id:broadcaster || undefined, type:kind, sort:order, period:periods[period],
          },token);
          res.status(200).json({videos:(videos.data || []).map(normalizeVideo),cursor:videos.pagination?.cursor});
        }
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
