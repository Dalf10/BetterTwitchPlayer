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
