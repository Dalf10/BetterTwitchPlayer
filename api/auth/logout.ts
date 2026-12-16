import {
  type ApiHttpRequest,
  type ApiHttpResponse,
  isSecureRequest,
  serializeCookie,
  SESSION_COOKIE_NAME,
} from '../_lib/twitch-helix.js';

export default function handler(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): void {
  if (req.method && req.method !== 'POST' && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader(
    'Set-Cookie',
    serializeCookie(SESSION_COOKIE_NAME, '', {
      maxAge: 0,
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure: isSecureRequest(req),
    })
  );
  res.status(200).json({ ok: true });
}
