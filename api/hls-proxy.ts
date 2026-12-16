import {
  type ApiHttpRequest,
  type ApiHttpResponse,
  getHeaderValue,
  getQueryParam,
} from './_lib/twitch-helix.js';

interface ProxyHttpResponse extends Omit<ApiHttpResponse, 'status' | 'end'> {
  status(code: number): ProxyHttpResponse;
  end(chunk?: string | Uint8Array): void;
}

type BufferConstructorLike = {
  from(data: ArrayBuffer): Uint8Array;
};

const ALLOWED_HOST_SUFFIXES = [
  '.ttvnw.net',
  '.cloudfront.net',
  '.twitch.tv',
  '.jtvnw.net',
] as const;

const FORWARDED_UPSTREAM_HEADERS = [
  'content-type',
  'content-range',
  'accept-ranges',
  'cache-control',
] as const;

const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function setCorsHeaders(res: ProxyHttpResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Accept-Ranges'
  );
}

function isAllowedTargetUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return null;
  }

  if (hostname === 'usher.ttvnw.net') {
    return parsed;
  }

  for (const suffix of ALLOWED_HOST_SUFFIXES) {
    if (hostname.endsWith(suffix) && hostname.length > suffix.length) {
      return parsed;
    }
  }

  return null;
}

function toNodeBody(arrayBuffer: ArrayBuffer): Uint8Array {
  const nodeBuffer = (globalThis as { Buffer?: BufferConstructorLike }).Buffer;
  return nodeBuffer ? nodeBuffer.from(arrayBuffer) : new Uint8Array(arrayBuffer);
}

/**
 * Vercel Serverless Function proxying Twitch/CloudFront HLS playlists and
 * media segments with permissive CORS headers for the standalone Web App.
 */
export default async function handler(
  req: ApiHttpRequest,
  res: ProxyHttpResponse
): Promise<void> {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const rawUrl = getQueryParam(req, 'url')?.trim();
  const targetUrl = rawUrl ? isAllowedTargetUrl(rawUrl) : null;
  if (!targetUrl) {
    res.status(403).json({ ok: false, error: 'Invalid or disallowed target URL' });
    return;
  }

  const upstreamHeaders: Record<string, string> = {
    'User-Agent': UPSTREAM_USER_AGENT,
    Accept: '*/*',
  };

  const rangeHeader = getHeaderValue(req, 'range');
  if (rangeHeader) {
    upstreamHeaders['Range'] = rangeHeader;
  }

  const method = req.method === 'HEAD' ? 'HEAD' : 'GET';

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method,
      headers: upstreamHeaders,
    });

    for (const headerName of FORWARDED_UPSTREAM_HEADERS) {
      const value = upstream.headers.get(headerName);
      if (value !== null) {
        res.setHeader(headerName, value);
      }
    }

    if (method === 'HEAD') {
      const contentLength = upstream.headers.get('content-length');
      if (contentLength !== null) {
        res.setHeader('content-length', contentLength);
      }
      res.status(upstream.status).end();
      return;
    }

    const body = toNodeBody(await upstream.arrayBuffer());
    res.setHeader('content-length', String(body.byteLength));
    res.status(upstream.status).end(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(502).json({
      ok: false,
      error: `Upstream HLS fetch failed: ${message}`,
    });
  }
}
