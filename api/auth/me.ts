import {
  type ApiHttpRequest,
  type ApiHttpResponse,
  getUserSession,
} from '../_lib/twitch-helix.js';

export default async function handler(
  req: ApiHttpRequest,
  res: ApiHttpResponse
): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  const session = await getUserSession(req, res);
  if (!session) {
    res.status(200).json({ authenticated: false, user: null });
    return;
  }

  res.status(200).json({
    authenticated: true,
    canChat: session.canChat === true,
    user: session.user,
  });
}
