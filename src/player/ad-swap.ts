export const BACKUP_PLAYER_TYPES = ['embed', 'popout', 'autoplay'] as const;

const STITCHED_AD_PATTERN =
  /twitch-stitched-ad|stitched-ad|x-tv-twitch-ad|#EXT-X-DATERANGE:[^\r\n]*CLASS="twitch-stitched-ad"/i;

/**
 * Returns true if an HLS media playlist contains Twitch stitched ad markers.
 */
export function hasStitchedAd(m3u8Text: string): boolean {
  if (!m3u8Text) {
    return false;
  }
  return STITCHED_AD_PATTERN.test(m3u8Text);
}

export interface ParsedVariantOption {
  url: string;
  bandwidth: number;
  height: number;
  isAudioOnly: boolean;
}

/**
 * Parses `#EXT-X-STREAM-INF` variant pairs from an HLS master playlist and returns
 * the best matching video variant URL. When `targetHeight` (> 0) is provided, prefers
 * the closest available height (choosing <= targetHeight first when possible, otherwise
 * the closest height) and breaks ties by highest bandwidth; otherwise returns the
 * highest-bandwidth variant URL (or first variant URL if bandwidth is omitted).
 */
export function pickBestVariantUrl(
  masterM3u8: string,
  targetHeight?: number
): string | null {
  const lines = masterM3u8.split(/\r?\n/);
  const variants: ParsedVariantOption[] = [];
  let pendingVariant = false;
  let pendingBandwidth = -1;
  let pendingHeight = 0;
  let pendingAudioOnly = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      pendingVariant = true;
      const bwMatch = line.match(/(?:^|[,:\s])BANDWIDTH=(\d+)/i);
      pendingBandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : -1;
      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      pendingHeight = resMatch ? Number.parseInt(resMatch[2], 10) : 0;
      pendingAudioOnly =
        /VIDEO="audio_only"/i.test(line) || /NAME="audio_only"/i.test(line);
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (pendingVariant) {
      variants.push({
        url: line,
        bandwidth: pendingBandwidth,
        height: pendingHeight,
        isAudioOnly: pendingAudioOnly,
      });
      pendingVariant = false;
      pendingBandwidth = -1;
      pendingHeight = 0;
      pendingAudioOnly = false;
    }
  }

  if (variants.length === 0) {
    return null;
  }

  const videoVariants = variants.filter((v) => !v.isAudioOnly);
  const pool = videoVariants.length > 0 ? videoVariants : variants;

  if (
    typeof targetHeight === 'number' &&
    Number.isFinite(targetHeight) &&
    targetHeight > 0 &&
    pool.some((v) => v.height > 0)
  ) {
    const withHeight = pool.filter((v) => v.height > 0);
    const notExceeding = withHeight.filter((v) => v.height <= targetHeight);
    const candidates = notExceeding.length > 0 ? notExceeding : withHeight;

    let best = candidates[0];
    let bestDist = Math.abs(best.height - targetHeight);
    for (let i = 1; i < candidates.length; i++) {
      const cur = candidates[i];
      const dist = Math.abs(cur.height - targetHeight);
      if (dist < bestDist || (dist === bestDist && cur.bandwidth > best.bandwidth)) {
        best = cur;
        bestDist = dist;
      }
    }
    return best.url;
  }

  let bestUrl: string | null = null;
  let bestBandwidth = -1;
  for (const v of pool) {
    if (bestUrl === null || v.bandwidth > bestBandwidth) {
      bestUrl = v.url;
      bestBandwidth = v.bandwidth;
    }
  }

  return bestUrl;
}

const STITCHED_AD_DATERANGE = /#EXT-X-DATERANGE:([^\r\n]*CLASS="twitch-stitched-ad"[^\r\n]*)/gi;

/**
 * Returns the epoch ms at which the current stitched ad break ends, or null if unknown.
 * Uses each ad's START-DATE + DURATION, and the pod's filled duration from the first ad,
 * because later ads of a pod are not yet listed in the playlist.
 */
export function getStitchedAdEndMs(m3u8Text: string): number | null {
  if (!m3u8Text) {
    return null;
  }
  let end: number | null = null;
  for (const match of m3u8Text.matchAll(STITCHED_AD_DATERANGE)) {
    const attrs = match[1];
    const start = Date.parse(/START-DATE="([^"]+)"/i.exec(attrs)?.[1] ?? '');
    if (!Number.isFinite(start)) {
      continue;
    }
    const duration = Number.parseFloat(/(?:^|,)DURATION=([\d.]+)/i.exec(attrs)?.[1] ?? '');
    const podPosition = Number.parseInt(/X-TV-TWITCH-AD-POD-POSITION="(\d+)"/i.exec(attrs)?.[1] ?? '', 10);
    const podFilled = Number.parseFloat(/X-TV-TWITCH-AD-POD-FILLED-DURATION="([\d.]+)"/i.exec(attrs)?.[1] ?? '');
    const candidates = [
      Number.isFinite(duration) ? start + duration * 1000 : NaN,
      podPosition === 0 && Number.isFinite(podFilled) ? start + podFilled * 1000 : NaN,
    ];
    for (const c of candidates) {
      if (Number.isFinite(c) && (end === null || c > end)) {
        end = c;
      }
    }
  }
  return end;
}

/**
 * Like hasStitchedAd, but false once the playlist tail is back to live content:
 * Twitch keeps the ad DATERANGE in the playlist long after the break ends.
 * Live segments are titled "live"; ad segments carry the ad source (e.g. "Amazon|...").
 */
export function hasActiveStitchedAd(m3u8Text: string, liveTailSegments = 3): boolean {
  if (!hasStitchedAd(m3u8Text)) {
    return false;
  }
  const titles = m3u8Text
    .split(/\r?\n/)
    .filter((line) => line.startsWith('#EXTINF'))
    .map((line) => line.slice(line.indexOf(',') + 1).trim().toLowerCase());
  if (titles.length < liveTailSegments) {
    return true;
  }
  return !titles.slice(-liveTailSegments).every((title) => title === 'live');
}
