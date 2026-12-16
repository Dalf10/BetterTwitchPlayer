// Cloudflare Worker: CORS proxy for Twitch HLS resources that lack CORS headers
// (usher, *.playlist.ttvnw.net, VOD CloudFront). Replaces api/hls-proxy.ts on Vercel.
const ALLOWED_SUFFIXES = ['.ttvnw.net', '.cloudfront.net', '.twitch.tv', '.jtvnw.net'];
const FORWARDED = ['content-type', 'content-range', 'accept-ranges', 'cache-control', 'content-length'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

function allowedTarget(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  return ALLOWED_SUFFIXES.some(s => h.endsWith(s) && h.length > s.length) ? u : null;
}

const json = (status, error) =>
  new Response(JSON.stringify({ ok: false, error }), { status, headers: { ...CORS, 'content-type': 'application/json' } });

export default {
  async fetch(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, 'Method not allowed');

    const target = allowedTarget(new URL(req.url).searchParams.get('url')?.trim() ?? '');
    if (!target) return json(403, 'Invalid or disallowed target URL');

    // No Origin header upstream: *.playlist.ttvnw.net returns 403 for foreign origins.
    const headers = { 'User-Agent': UA, Accept: '*/*' };
    const range = req.headers.get('range');
    if (range) headers.Range = range;

    try {
      const up = await fetch(target, { method: req.method, headers });
      const out = new Headers(CORS);
      for (const k of FORWARDED) { const v = up.headers.get(k); if (v !== null) out.set(k, v); }
      // Streamed, not buffered, to keep segment latency low.
      return new Response(req.method === 'HEAD' ? null : up.body, { status: up.status, headers: out });
    } catch (e) {
      return json(502, `Upstream HLS fetch failed: ${e instanceof Error ? e.message : e}`);
    }
  },
};
