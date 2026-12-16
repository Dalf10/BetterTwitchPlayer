import { handleBackgroundRequest } from '../src/background/index.js';
import type { BackgroundRequest } from '../src/shared/types.js';

interface RpcHttpRequest {
  method?: string;
  body?: unknown;
}

interface RpcHttpResponse {
  setHeader(name: string, value: string): void;
  status(code: number): RpcHttpResponse;
  json(body: unknown): void;
  end(): void;
}

const ALLOWED_REQUEST_TYPES: ReadonlySet<string> = new Set<
  BackgroundRequest['type']
>([
  'FETCH_LIVE_STREAM',
  'FETCH_VOD_PLAYLIST',
  'FETCH_VOD_STREAM',
  'FETCH_BACKUP_LIVE_PLAYLIST',
  'FETCH_7TV_EMOTES',
  'FETCH_VOD_COMMENTS',
  'FETCH_TEXT',
]);

function setCorsHeaders(res: RpcHttpResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function parseJsonBody(rawBody: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (typeof rawBody === 'string') {
    if (rawBody.trim().length === 0) {
      return { ok: false, error: 'Request body must not be empty' };
    }
    try {
      return { ok: true, value: JSON.parse(rawBody) as unknown };
    } catch {
      return { ok: false, error: 'Invalid JSON request body' };
    }
  }
  return { ok: true, value: rawBody };
}

function isBackgroundRequest(value: unknown): value is BackgroundRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && ALLOWED_REQUEST_TYPES.has(type);
}

/**
 * Vercel Serverless Function entrypoint proxying BackgroundRequest payloads
 * to the shared background handler.
 */
export default async function handler(
  req: RpcHttpRequest,
  res: RpcHttpResponse
): Promise<void> {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const parsed = parseJsonBody(req.body);
  if (!parsed.ok) {
    res.status(400).json({ ok: false, error: parsed.error });
    return;
  }

  if (!isBackgroundRequest(parsed.value)) {
    res.status(400).json({ ok: false, error: 'Invalid or missing request type' });
    return;
  }

  try {
    const result = await handleBackgroundRequest(parsed.value);
    res.status(200).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ ok: false, error: message });
  }
}
