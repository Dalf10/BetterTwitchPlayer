import {
  type ApiHttpRequest,
  type ApiHttpResponse,
  CHAT_SCOPE,
  encryptSession,
  getQueryParam,
  getRedirectUri,
  getTwitchEnv,
  helixGet,
  isSecureRequest,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  serializeCookie,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  type TwitchUserSession,
} from '../_lib/twitch-helix.js';

interface OAuthTokenResponse {
  scope?: string[];
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

interface HelixUsersResponse {
  data?: Array<{
    id: string;
    login: string;
    display_name: string;
    profile_image_url: string;
  }>;
}

function redirectWithAuthError(
  res: ApiHttpResponse,
  secure: boolean,
  reason = '1'
): void {
  res.setHeader(
    'Set-Cookie',
    serializeCookie(OAUTH_STATE_COOKIE_NAME, '', {
      maxAge: 0,
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure,
    })
  );
  res.status(302);
  res.setHeader('Location', `/?auth_error=${encodeURIComponent(reason)}`);
  res.end();
}

export default async function handler(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const secure = isSecureRequest(req);
  const oauthError = getQueryParam(req, 'error');
  const code = getQueryParam(req, 'code');
  const state = getQueryParam(req, 'state');
  const cookies = parseCookies(req);
  const expectedState = cookies[OAUTH_STATE_COOKIE_NAME];

  if (
    oauthError ||
    !code ||
    !state ||
    !expectedState ||
    state !== expectedState
  ) {
    redirectWithAuthError(res, secure, oauthError || 'state');
    return;
  }

  try {
    const { clientId, clientSecret } = getTwitchEnv();
    const redirectUri = getRedirectUri(req);

    const tokenBody = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    });

    const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    });
    if (!tokenRes.ok) {
      redirectWithAuthError(res, secure, 'token');
      return;
    }

    const tokenJson = (await tokenRes.json()) as OAuthTokenResponse;
    if (!tokenJson.access_token) {
      redirectWithAuthError(res, secure, 'token');
      return;
    }

    const usersRes = await helixGet<HelixUsersResponse>(
      '/users',
      {},
      tokenJson.access_token
    );
    const user = usersRes.data?.[0];
    if (!user) {
      redirectWithAuthError(res, secure, 'user');
      return;
    }

    const expiresInMs = Math.max(60, Number(tokenJson.expires_in ?? 14400)) * 1000;
    const session: TwitchUserSession = {
      canChat: tokenJson.scope?.includes(CHAT_SCOPE) === true,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? '',
      expiresAt: Date.now() + expiresInMs,
      user: {
        id: user.id,
        login: user.login,
        displayName: user.display_name || user.login,
        profileImageUrl: user.profile_image_url || '',
      },
    };

    const encrypted = encryptSession(session, clientSecret);
    res.setHeader('Set-Cookie', [
      serializeCookie(SESSION_COOKIE_NAME, encrypted, {
        maxAge: SESSION_MAX_AGE_SECONDS,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        secure,
      }),
      serializeCookie(OAUTH_STATE_COOKIE_NAME, '', {
        maxAge: 0,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        secure,
      }),
    ]);

    res.status(302);
    const channel = state.split('.')[1] || '';
    res.setHeader('Location', /^[a-zA-Z0-9_]{1,25}$/.test(channel) ? '/' + channel : '/');
    res.end();
  } catch {
    redirectWithAuthError(res, secure, 'server');
  }
}
