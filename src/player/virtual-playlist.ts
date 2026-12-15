import { DVR_INIT_PREFIX, DVR_SEGMENT_PREFIX } from '../shared/constants';
import type { SegmentEntry } from './dvr-ring-buffer';

/**
 * Parsed segment entry extracted from a live HLS media playlist.
 */
export interface ParsedMediaSegment {
  sn: number;
  url: string;
  duration: number;
  programDateTimeMs: number | null;
  discontinuity: boolean;
  initSegmentUrl?: string;
  targetDuration: number;
}

function resolveUrl(uri: string, baseUrl: string): string {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    return uri;
  }
}

function parseExtXMapUri(tagLine: string): string | null {
  const match = /URI=(?:"([^"]+)"|([^,\s]+))/i.exec(tagLine);
  if (!match) {
    return null;
  }
  return match[1] ?? match[2] ?? null;
}

/**
 * Generate an in-memory HLS media playlist backed by `btp-dvr://` virtual URLs
 * so hls.js can seek freely across all segments cached in the DVR ring buffer.
 */
export function buildVirtualPlaylist(
  segments: SegmentEntry[],
  targetDuration?: number,
  endList = true
): string {
  if (segments.length === 0) {
    const emptyLines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(targetDuration ?? 2))}`,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:EVENT',
    ];
    if (endList) {
      emptyLines.push('#EXT-X-ENDLIST');
    }
    return emptyLines.join('\n');
  }

  const hasInitSegments = segments.some((seg) => Boolean(seg.initSegmentUrl));
  const maxSegmentDuration = segments.reduce(
    (max, seg) => (seg.duration > max ? seg.duration : max),
    1
  );
  const resolvedTargetDuration = Math.max(
    1,
    Math.ceil(
      targetDuration && Number.isFinite(targetDuration) && targetDuration > 0
        ? targetDuration
        : maxSegmentDuration
    )
  );

  const lines: string[] = [
    '#EXTM3U',
    `#EXT-X-VERSION:${hasInitSegments ? 6 : 3}`,
    `#EXT-X-TARGETDURATION:${resolvedTargetDuration}`,
    `#EXT-X-MEDIA-SEQUENCE:${segments[0].sn}`,
    '#EXT-X-PLAYLIST-TYPE:EVENT',
  ];

  let lastInitUrl: string | undefined;

  for (const seg of segments) {
    if (seg.discontinuity) {
      lines.push('#EXT-X-DISCONTINUITY');
    }

    if (seg.initSegmentUrl && seg.initSegmentUrl !== lastInitUrl) {
      lines.push(
        `#EXT-X-MAP:URI="${DVR_INIT_PREFIX}${encodeURIComponent(seg.initSegmentUrl)}"`
      );
      lastInitUrl = seg.initSegmentUrl;
    }

    if (Number.isFinite(seg.programDateTimeMs) && seg.programDateTimeMs > 0) {
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(seg.programDateTimeMs).toISOString()}`);
    }

    lines.push(`#EXTINF:${seg.duration.toFixed(3)},`);
    lines.push(`${DVR_SEGMENT_PREFIX}${seg.sn}`);
  }

  if (endList) {
    lines.push('#EXT-X-ENDLIST');
  }

  return lines.join('\n');
}

/**
 * Parse an HLS media playlist into ordered segment metadata with resolved URLs.
 */
export function parseMediaPlaylistSegments(
  m3u8Text: string,
  baseUrl: string
): ParsedMediaSegment[] {
  const lines = m3u8Text.split(/\r?\n/);
  const result: ParsedMediaSegment[] = [];

  let mediaSequence = 0;
  let targetDuration = 2;
  let segmentIndex = 0;
  let pendingDuration: number | null = null;
  let pendingDiscontinuity = false;
  let pendingProgramDateTimeMs: number | null = null;
  let currentInitSegmentUrl: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const parsed = Number.parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        mediaSequence = parsed;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const parsed = Number.parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        targetDuration = Math.ceil(parsed);
      }
      continue;
    }

    if (line === '#EXT-X-DISCONTINUITY') {
      pendingDiscontinuity = true;
      continue;
    }

    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      const iso = line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length).trim();
      const timestamp = Date.parse(iso);
      if (Number.isFinite(timestamp)) {
        pendingProgramDateTimeMs = timestamp;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const rawUri = parseExtXMapUri(line);
      if (rawUri) {
        currentInitSegmentUrl = resolveUrl(rawUri, baseUrl);
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const durationText = line.slice('#EXTINF:'.length).split(',')[0];
      const parsed = Number.parseFloat(durationText);
      if (Number.isFinite(parsed) && parsed >= 0) {
        pendingDuration = parsed;
      }
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (pendingDuration !== null) {
      result.push({
        sn: mediaSequence + segmentIndex,
        url: resolveUrl(line, baseUrl),
        duration: pendingDuration,
        programDateTimeMs: pendingProgramDateTimeMs,
        discontinuity: pendingDiscontinuity,
        initSegmentUrl: currentInitSegmentUrl,
        targetDuration,
      });

      segmentIndex += 1;
      pendingDuration = null;
      pendingDiscontinuity = false;
      pendingProgramDateTimeMs = null;
    }
  }

  return result;
}

/**
 * Promotes the first `#EXT-X-TWITCH-PREFETCH:` segment into a standard `#EXTINF`
 * entry and strips trailing prefetch hints so stock `hls.js` can pull the active
 * live chunk immediately (~2s lower latency) in ultra-low latency mode.
 */
export function promoteTwitchPrefetch(m3u8Text: string): string {
  if (
    !m3u8Text.includes('#EXT-X-TWITCH-PREFETCH:') ||
    m3u8Text.includes('#EXT-X-PART:') ||
    /^#EXT-X-DISCONTINUITY\s*$/m.test(m3u8Text) ||
    /stitched-ad|x-tv-twitch-ad/i.test(m3u8Text)
  ) {
    return m3u8Text;
  }

  const lines = m3u8Text.split(/\r?\n/);
  let lastDuration = '2.000';
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const durPart = line.slice('#EXTINF:'.length).split(',')[0].trim();
      const parsed = Number.parseFloat(durPart);
      if (Number.isFinite(parsed) && parsed > 0) {
        lastDuration = parsed.toFixed(3);
      }
    }
  }

  const output: string[] = [];
  let promotedFirst = false;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
      if (!promotedFirst) {
        const uri = line.slice('#EXT-X-TWITCH-PREFETCH:'.length).trim();
        if (uri && !lines.includes(uri)) {
          output.push(`#EXTINF:${lastDuration},`);
          output.push(uri);
          promotedFirst = true;
        }
      }
      continue;
    }
    output.push(line);
  }

  return output.join('\n');
}

/**
 * Tightens Twitch's inflated `#EXT-X-TARGETDURATION:6` header down to the true
 * ceiling of the playlist's `#EXTINF` segment durations (at least 2s).
 *
 * Twitch hardcodes `TARGETDURATION:6` even when every live segment is `2.000s`,
 * which causes `hls.js` to hard-clamp `liveSyncPosition` to `edge - 6s` and
 * stretch live playlist polling intervals to 3-6s. Tightening to
 * `Math.max(2, Math.ceil(maxExtinf))` stays strictly RFC 8216 compliant while
 * unlocking true ~2.5s ultra-low latency and responsive 2s playlist reloads.
 */
export function normalizeTwitchTargetDuration(m3u8Text: string): string {
  const targetMatch = m3u8Text.match(/^#EXT-X-TARGETDURATION:(\d+)\s*$/m);
  if (!targetMatch) {
    return m3u8Text;
  }

  const declaredTarget = Number.parseInt(targetMatch[1], 10);
  if (!Number.isFinite(declaredTarget) || declaredTarget <= 2) {
    return m3u8Text;
  }

  let maxExtinf = 0;
  let extinfCount = 0;
  const extinfRegex = /^#EXTINF:([\d.]+)/gm;
  let match: RegExpExecArray | null;
  while ((match = extinfRegex.exec(m3u8Text)) !== null) {
    const dur = Number.parseFloat(match[1]);
    if (!Number.isFinite(dur) || dur <= 0) {
      return m3u8Text;
    }
    if (dur > maxExtinf) {
      maxExtinf = dur;
    }
    extinfCount += 1;
  }

  if (extinfCount === 0 || maxExtinf <= 0) {
    return m3u8Text;
  }

  const tightTarget = Math.max(2, Math.ceil(maxExtinf));
  if (declaredTarget <= tightTarget) {
    return m3u8Text;
  }

  return m3u8Text.replace(
    /^#EXT-X-TARGETDURATION:\d+/m,
    `#EXT-X-TARGETDURATION:${tightTarget}`
  );
}
