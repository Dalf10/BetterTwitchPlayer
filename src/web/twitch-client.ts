export interface TwitchAuthUser {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl: string;
}

export interface TwitchAuthState {
  canChat?: boolean;
  authenticated: boolean;
  user: TwitchAuthUser | null;
}

export interface HelixStreamItem {
  profileImageUrl?: string;
  id: string;
  userId: string;
  userLogin: string;
  userName: string;
  gameId: string;
  gameName: string;
  title: string;
  viewerCount: number;
  startedAt: string;
  language: string;
  thumbnailUrl: string;
}

export interface HelixGameItem {
  id: string;
  name: string;
  boxArtUrl: string;
  igdbId: string;
  viewerCount?: number;
}

export interface HelixSearchChannelItem {
  viewerCount?: number;
  previewUrl?: string;
  id: string;
  broadcasterLogin: string;
  displayName: string;
  gameId: string;
  gameName: string;
  isLive: boolean;
  title: string;
  thumbnailUrl: string;
  startedAt: string;
}

export interface HelixSearchResult {
  channels: HelixSearchChannelItem[];
  categories: HelixGameItem[];
}

export interface HelixVideoItem {
  id: string;
  userId: string;
  userLogin: string;
  userName: string;
  title: string;
  createdAt: string;
  publishedAt: string;
  url: string;
  thumbnailUrl: string;
  viewCount: number;
  duration: string;
}

export class TwitchClientError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...init,
  });
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
  } & T;
  if (!response.ok) {
    throw new TwitchClientError(
      response.status,
      payload.error || `HTTP ${response.status}`
    );
  }
  return payload;
}

export async function fetchAuthMe(): Promise<TwitchAuthState> {
  try {
    return await fetchJson<TwitchAuthState>('/api/auth/me');
  } catch {
    return { authenticated: false, user: null };
  }
}

export async function logoutTwitch(): Promise<void> {
  await fetchJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export async function fetchFollowedStreams(): Promise<HelixStreamItem[]> {
  const data = await fetchJson<{ streams?: HelixStreamItem[] }>(
    '/api/helix?action=followed-streams'
  );
  return data.streams ?? [];
}

export async function fetchTopStreamsPage(
  options?: {
    gameId?: string;
    language?: string;
    first?: number;
    after?: string;
  },
  signal?: AbortSignal
): Promise<{ streams: HelixStreamItem[]; cursor?: string }> {
  const params = new URLSearchParams({ action: 'top-streams' });
  if (options?.gameId) {
    params.set('game_id', options.gameId);
  }
  if (options?.language) {
    params.set('language', options.language);
  }
  if (options?.first) {
    params.set('first', String(options.first));
  }
  if (options?.after) {
    params.set('after', options.after);
  }
  const data = await fetchJson<{ streams?: HelixStreamItem[]; cursor?: string }>(
    `/api/helix?${params.toString()}`,
    signal ? { signal } : undefined
  );
  return {
    streams: data.streams ?? [],
    cursor: data.cursor,
  };
}

export async function fetchTopStreams(options?: {
  gameId?: string;
  language?: string;
  first?: number;
  after?: string;
}): Promise<HelixStreamItem[]> {
  const page = await fetchTopStreamsPage(options);
  return page.streams;
}

export async function fetchTopGamesPage(
  options?: {
    first?: number;
    query?: string;
    after?: string;
  },
  signal?: AbortSignal
): Promise<{ games: HelixGameItem[]; cursor?: string }> {
  const params = new URLSearchParams({ action: 'top-games' });
  if (options?.first) {
    params.set('first', String(options.first));
  }
  if (options?.query) {
    params.set('q', options.query);
  }
  if (options?.after) {
    params.set('after', options.after);
  }
  const data = await fetchJson<{ games?: HelixGameItem[]; cursor?: string }>(
    `/api/helix?${params.toString()}`,
    signal ? { signal } : undefined
  );
  return {
    games: data.games ?? [],
    cursor: data.cursor,
  };
}

export async function fetchTopGames(first = 20): Promise<HelixGameItem[]> {
  const page = await fetchTopGamesPage({ first });
  return page.games;
}

export async function fetchGame(gameId:string): Promise<HelixGameItem|null> {
  const {game} = await fetchJson<{game:HelixGameItem|null}>('/api/helix?action=game&game_id=' + encodeURIComponent(gameId));
  return game;
}

export async function searchTwitch(query: string, preview?: {signal: AbortSignal}): Promise<HelixSearchResult> {
  const params = new URLSearchParams({
    action: 'search',
    ...(preview ? {preview:'1'} : {}),
    q: query,
  });
  const data = await fetchJson<Partial<HelixSearchResult>>(
    `/api/helix?${params.toString()}`, preview
  );
  return {
    channels: data.channels ?? [],
    categories: data.categories ?? [],
  };
}

export async function fetchChannelVideos(
  channel: string
): Promise<HelixVideoItem[]> {
  const params = new URLSearchParams({
    action: 'channel-videos',
    channel,
  });
  const data = await fetchJson<{ videos?: HelixVideoItem[] }>(
    `/api/helix?${params.toString()}`
  );
  return data.videos ?? [];
}

export async function sendChatMessage(broadcasterId: string, message: string): Promise<void> {
  const result = await fetchJson<{ sent: boolean }>('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-BTP-Chat': '1' },
    body: JSON.stringify({ broadcasterId, message }),
  });
  if (!result.sent) throw new Error('Invio non confermato');
}

export interface ChannelProfile {
  id?: string;
  banner?: string;
  joined?: string;
  live?: HelixStreamItem | null;
  login: string;
  name: string;
  avatar: string;
  bio: string;
  type: string;
  tags: string[];
  gameId?: string;
  game?: string;
}

export async function fetchProfiles(logins: string[], detail = false, signal?:AbortSignal) {
  if (!logins.length) return [];
  const data = await fetchJson<{profiles:ChannelProfile[]}>(
    '/api/helix?action=profiles&logins=' + encodeURIComponent(logins.join(',')) + (detail ? '&detail=1' : ''),
    {signal}
  );
  return data.profiles ?? [];
}

export function fetchMedia(params:Record<string,string>, signal?:AbortSignal) {
  const query = new URLSearchParams({...params,action:'media'});
  return fetchJson<{videos:HelixVideoItem[]; cursor?:string}>('/api/helix?' + query, {signal});
}

export async function fetchBadges(id: string) {
  const data = await fetchJson<{badges:Record<string,import('../shared/types').ChatBadge>}>(
    '/api/helix?action=badges&id=' + encodeURIComponent(id)
  );
  return data.badges ?? {};
}
