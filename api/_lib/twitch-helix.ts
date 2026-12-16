import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

export interface TwitchUserProfile {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl: string;
}

export const CHAT_SCOPE = 'user:write:chat';

export interface TwitchUserSession {
  canChat?: boolean;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: TwitchUserProfile;
}

export interface ApiHttpRequest {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ApiHttpResponse {
  setHeader(name: string, value: string | string[]): void;
  status(code: number): ApiHttpResponse;
  json(body: unknown): void;
  end(chunk?: string): void;
}

export interface CookieOptions {
  maxAge?: number;
  httpOnly?: boolean;
  sameSite?: 'Lax' | 'Strict' | 'None';
  path?: string;
  secure?: boolean;
}

export const SESSION_COOKIE_NAME = 'btp_session';
export const OAUTH_STATE_COOKIE_NAME = 'btp_oauth_state';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60;

interface TwitchEnvConfig {
  clientId: string;
  clientSecret: string;
  redirectUriOverride?: string;
}

interface TwitchTokenResponse {
  scope?: string[];
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  message?: string;
}

let cachedAppToken: { token: string; expiresAt: number } | null = null;

function readEnv(name: string): string | undefined {
  const proc = (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  const val = proc?.env?.[name];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function getHeaderValue(
  req: ApiHttpRequest,
  headerName: string
): string | undefined {
  const headers = req.headers;
  if (!headers) {
    return undefined;
  }
  const lower = headerName.toLowerCase();
  const raw = headers[lower] ?? headers[headerName];
  if (Array.isArray(raw)) {
    return raw[0]?.trim();
  }
  return typeof raw === 'string' ? raw.trim() : undefined;
}

export function getQueryParam(
  req: ApiHttpRequest,
  key: string
): string | undefined {
  const direct = req.query?.[key];
  if (typeof direct === 'string') {
    return direct;
  }
  if (Array.isArray(direct) && typeof direct[0] === 'string') {
    return direct[0];
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const val = parsed.searchParams.get(key);
      if (val !== null) {
        return val;
      }
    } catch {
      // Ignore malformed request URL.
    }
  }
  return undefined;
}

export function getTwitchEnv(): TwitchEnvConfig {
  const clientId = readEnv('TWITCH_CLIENT_ID');
  const clientSecret = readEnv('TWITCH_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error(
      'Missing TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET environment variables'
    );
  }
  return {
    clientId,
    clientSecret,
    redirectUriOverride: readEnv('TWITCH_REDIRECT_URI'),
  };
}

export function isLocalHostHeader(host: string): boolean {
  const normalized = host.toLowerCase();
  return (
    normalized.startsWith('localhost') ||
    normalized.startsWith('127.0.0.1') ||
    normalized.startsWith('[::1]')
  );
}

export function isSecureRequest(req: ApiHttpRequest): boolean {
  const forwardedProto = getHeaderValue(req, 'x-forwarded-proto');
  if (forwardedProto) {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  const host =
    getHeaderValue(req, 'x-forwarded-host') ??
    getHeaderValue(req, 'host') ??
    '';
  if (!host) {
    return true;
  }
  return !isLocalHostHeader(host);
}

export function getRedirectUri(req: ApiHttpRequest): string {
  const env = getTwitchEnv();
  if (env.redirectUriOverride) {
    return env.redirectUriOverride;
  }
  const rawHost =
    getHeaderValue(req, 'x-forwarded-host') ??
    getHeaderValue(req, 'host') ??
    'bettertwitchplayer.vercel.app';
  const host = rawHost.split(',')[0].trim();
  const forwardedProto = getHeaderValue(req, 'x-forwarded-proto');
  const proto = forwardedProto
    ? forwardedProto.split(',')[0].trim()
    : isLocalHostHeader(host)
      ? 'http'
      : 'https';
  return `${proto}://${host}/api/auth/callback`;
}

function deriveEncryptionKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function encryptSession(
  session: TwitchUserSession,
  secretOverride?: string
): string {
  const secret = secretOverride ?? getTwitchEnv().clientSecret;
  const key = deriveEncryptionKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(session), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSession(
  cookieValue: string,
  secretOverride?: string
): TwitchUserSession | null {
  if (!cookieValue) {
    return null;
  }
  const parts = cookieValue.split('.');
  if (parts.length !== 3) {
    return null;
  }
  try {
    const secret = secretOverride ?? getTwitchEnv().clientSecret;
    const key = deriveEncryptionKey(secret);
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0) {
      return null;
    }
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(decrypted) as Partial<TwitchUserSession>;
    if (
      !parsed ||
      typeof parsed.accessToken !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      !parsed.user ||
      typeof parsed.user.id !== 'string' ||
      typeof parsed.user.login !== 'string'
    ) {
      return null;
    }
    return {
      canChat: parsed.canChat === true,
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : '',
      expiresAt: parsed.expiresAt,
      user: {
        id: parsed.user.id,
        login: parsed.user.login,
        displayName:
          typeof parsed.user.displayName === 'string'
            ? parsed.user.displayName
            : parsed.user.login,
        profileImageUrl:
          typeof parsed.user.profileImageUrl === 'string'
            ? parsed.user.profileImageUrl
            : '',
      },
    };
  } catch {
    return null;
  }
}

export function parseCookies(req: ApiHttpRequest): Record<string, string> {
  const rawCookie = getHeaderValue(req, 'cookie');
  if (!rawCookie) {
    return {};
  }
  const cookies: Record<string, string> = {};
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[name] = decodeURIComponent(val);
    } catch {
      cookies[name] = val;
    }
  }
  return cookies;
}

export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions = {}
): string {
  const parts: string[] = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? '/'}`);
  if (typeof options.maxAge === 'number') {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  }
  if (options.httpOnly !== false) {
    parts.push('HttpOnly');
  }
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export async function getAppAccessToken(): Promise<string> {
  if (cachedAppToken && cachedAppToken.expiresAt > Date.now() + 60_000) {
    return cachedAppToken.token;
  }
  const { clientId, clientSecret } = getTwitchEnv();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'client_credentials',
  });
  const response = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const payload = (await response.json().catch(() => ({}))) as TwitchTokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      `Failed to fetch Twitch app token (${response.status}): ${payload.message ?? 'unknown error'}`
    );
  }
  const expiresInMs = Math.max(60, Number(payload.expires_in ?? 3600)) * 1000;
  cachedAppToken = {
    token: payload.access_token,
    expiresAt: Date.now() + expiresInMs,
  };
  return cachedAppToken.token;
}

async function refreshTwitchUserToken(
  session: TwitchUserSession
): Promise<TwitchUserSession | null> {
  if (!session.refreshToken) {
    return null;
  }
  const { clientId, clientSecret } = getTwitchEnv();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken,
  });
  const response = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!response.ok) {
    return null;
  }
  const payload = (await response.json().catch(() => ({}))) as TwitchTokenResponse;
  if (!payload.access_token) {
    return null;
  }
  const expiresInMs = Math.max(60, Number(payload.expires_in ?? 14400)) * 1000;
  return {
    accessToken: payload.access_token,
    canChat: payload.scope?.includes(CHAT_SCOPE) ?? session.canChat,
    refreshToken: payload.refresh_token || session.refreshToken,
    expiresAt: Date.now() + expiresInMs,
    user: session.user,
  };
}

export async function getUserSession(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): Promise<TwitchUserSession | null> {
  let env: TwitchEnvConfig;
  try {
    env = getTwitchEnv();
  } catch {
    return null;
  }

  const cookies = parseCookies(req);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) {
    return null;
  }
  const session = decryptSession(raw, env.clientSecret);
  if (!session) {
    return null;
  }
  if (session.expiresAt >= Date.now() + 60_000) {
    return session;
  }

  const refreshed = await refreshTwitchUserToken(session);
  const secure = isSecureRequest(req);
  if (!refreshed) {
    res.setHeader(
      'Set-Cookie',
      serializeCookie(SESSION_COOKIE_NAME, '', {
        maxAge: 0,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        secure,
      })
    );
    return null;
  }

  res.setHeader(
    'Set-Cookie',
    serializeCookie(
      SESSION_COOKIE_NAME,
      encryptSession(refreshed, env.clientSecret),
      {
        maxAge: SESSION_MAX_AGE_SECONDS,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        secure,
      }
    )
  );
  return refreshed;
}

export class HelixApiError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function helixGet<T>(
  path: string,
  params: Record<string, string | string[] | undefined>,
  token: string
): Promise<T> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`https://api.twitch.tv/helix${normalizedPath}`);
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item) url.searchParams.append(key, item);
    }
  }

  return helixRequest<T>(url, token);
}

export async function helixPost<T>(path: string, body: Record<string,string>, token: string): Promise<T> {
  return helixRequest<T>(new URL('https://api.twitch.tv/helix' + path), token, body);
}

async function helixRequest<T>(url: URL, token: string, body?: Record<string,string>): Promise<T> {
  const { clientId } = getTwitchEnv();
  const response = await fetch(url.toString(), {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      'Client-Id': clientId,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body && { 'Content-Type': 'application/json' }),
    },
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new HelixApiError(
      response.status,
      `Twitch Helix ${response.status}: ${errorText || response.statusText}`
    );
  }

  return (await response.json()) as T;
}
