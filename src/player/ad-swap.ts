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

/**
 * Parses `#EXT-X-STREAM-INF` variant pairs from an HLS master playlist and returns
 * the URL with the highest bandwidth, or the first variant URL if bandwidth is omitted.
 */
export function pickBestVariantUrl(masterM3u8: string): string | null {
  const lines = masterM3u8.split(/\r?\n/);
  let bestUrl: string | null = null;
  let bestBandwidth = -1;
  let pendingVariant = false;
  let pendingBandwidth = -1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      pendingVariant = true;
      const bwMatch = line.match(/(?:^|[,:\s])BANDWIDTH=(\d+)/i);
      pendingBandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : -1;
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (pendingVariant) {
      if (bestUrl === null || pendingBandwidth > bestBandwidth) {
        bestUrl = line;
        bestBandwidth = pendingBandwidth;
      }
      pendingVariant = false;
      pendingBandwidth = -1;
    }
  }

  return bestUrl;
}
