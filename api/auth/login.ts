import { randomBytes } from 'node:crypto';
import {
  type ApiHttpRequest,
  type ApiHttpResponse,
  CHAT_SCOPE,
  getQueryParam,
  getRedirectUri,
  getTwitchEnv,
  isSecureRequest,
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_STATE_MAX_AGE_SECONDS,
  serializeCookie,
} from '../_lib/twitch-helix.js';

export default function handler(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): void {
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  let clientId: string;
  let redirectUri: string;
  try {
    clientId = getTwitchEnv().clientId;
    redirectUri = getRedirectUri(req);
  } catch {
    res.status(302);
    res.setHeader('Location', '/?auth_error=config');
    res.end();
    return;
  }

  const channel = getQueryParam(req, 'chat') || '';
  const writing = /^[a-zA-Z0-9_]{1,25}$/.test(channel);
  const state = randomBytes(16).toString('hex') + (writing ? '.' + channel : '');
  const secure = isSecureRequest(req);

  res.setHeader(
    'Set-Cookie',
    serializeCookie(OAUTH_STATE_COOKIE_NAME, state, {
      maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure,
    })
  );

  const authUrl = new URL('https://id.twitch.tv/oauth2/authorize');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', writing ? 'user:read:follows ' + CHAT_SCOPE : 'user:read:follows');
  authUrl.searchParams.set('state', state);

  res.status(302);
  res.setHeader('Location', authUrl.toString());
  res.end();
}
