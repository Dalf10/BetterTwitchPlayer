import {
  type ApiHttpRequest, type ApiHttpResponse,
  getHeaderValue, getUserSession, HelixApiError, helixPost, isSecureRequest,
} from './_lib/twitch-helix.js';

interface ChatResponse {
  data?: Array<{ is_sent: boolean; drop_reason?: { message?: string } | null }>;
}

export default async function handler(req: ApiHttpRequest, res: ApiHttpResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Metodo non valido' });
  }
  const origin = getHeaderValue(req, 'origin');
  const host = getHeaderValue(req, 'host');
  const protocol = isSecureRequest(req) ? 'https://' : 'http://';
  if (!host || origin !== protocol + host ||
      getHeaderValue(req, 'x-btp-chat') !== '1' ||
      getHeaderValue(req, 'content-type')?.split(';')[0] !== 'application/json') {
    return res.status(403).json({ error: 'Richiesta non valida' });
  }
  const body = req.body as { broadcasterId?: unknown; message?: unknown } | null;
  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  const broadcaster = body?.broadcasterId;
  if (typeof broadcaster !== 'string' || !/^\d{1,20}$/.test(broadcaster) ||
      !message || message.length > 500 || /[\r\n\0]/.test(message)) {
    return res.status(400).json({ error: 'Canale o messaggio non valido' });
  }

  try {
    const session = await getUserSession(req, res);
    if (!session?.canChat) {
      return res.status(401).json({ error: 'Autorizza Twitch per scrivere in chat.' });
    }
    const result = await helixPost<ChatResponse>('/chat/messages', {
      broadcaster_id: broadcaster,
      sender_id: session.user.id,
      message,
    }, session.accessToken);
    const delivery = result.data?.[0];
    if (delivery?.is_sent !== true) {
      return res.status(422).json({ error: delivery?.drop_reason?.message || 'Twitch non ha accettato il messaggio.' });
    }
    res.status(200).json({ sent: true });
  } catch (err) {
    const status = err instanceof HelixApiError ? err.statusCode : 502;
    const error = status === 401 ? 'Accedi di nuovo a Twitch.'
      : status === 429 ? 'Troppi messaggi. Attendi prima di riprovare.'
      : status === 403 ? 'Non puoi scrivere in questo canale.'
      : 'Invio non confermato. Controlla la chat prima di riprovare.';
    res.status(status).json({ error });
  }
}
