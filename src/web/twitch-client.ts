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
}

export interface HelixSearchChannelItem {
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

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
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

export async function fetchTopStreams(options?: {
  gameId?: string;
  language?: string;
  first?: number;
}): Promise<HelixStreamItem[]> {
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
  const data = await fetchJson<{ streams?: HelixStreamItem[] }>(
    `/api/helix?${params.toString()}`
  );
  return data.streams ?? [];
}

export async function fetchTopGames(first = 20): Promise<HelixGameItem[]> {
  const params = new URLSearchParams({
    action: 'top-games',
    first: String(first),
  });
  const data = await fetchJson<{ games?: HelixGameItem[] }>(
    `/api/helix?${params.toString()}`
  );
  return data.games ?? [];
}

export async function searchTwitch(query: string): Promise<HelixSearchResult> {
  const params = new URLSearchParams({
    action: 'search',
    q: query,
  });
  const data = await fetchJson<Partial<HelixSearchResult>>(
    `/api/helix?${params.toString()}`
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
