import type Hls from 'hls.js';

// Ignore small timing differences and keep some playable media after the seek.
const MIN_ADVANCE_SECONDS = 0.35;
const BUFFER_RESERVE_SECONDS = 0.5;
// Distance from the buffered edge at start, matching Twitch's own player.
const EDGE_GAP_SECONDS = 1;
const MAX_WAIT_MS = 500;

/**
 * hls.js selects its start position before fetching the first fragments.
 * Recheck it once while the first frame is still hidden and playback is paused.
 */
export function prepareUltraLowStart(
  video: HTMLVideoElement,
  hls: Pick<Hls, 'hasEnoughToStart' | 'liveSyncPosition'>,
  canAlign: () => boolean,
  onPlayBlocked: () => void
) {
  const autoplay = video.autoplay;
  const opacity = video.style.opacity;
  video.autoplay = false;
  video.style.opacity = '0';
  let pending = true;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    if (finished) return;
    finished = true;
    pending = false;
    clearTimeout(timer);
    video.removeEventListener('canplay', check);
    video.removeEventListener('progress', check);
    video.removeEventListener('play', cancel);
    video.removeEventListener('error', cancel);
    video.style.opacity = opacity;
    video.autoplay = autoplay;
  }

  function start(expired: boolean) {
    if (!pending) return;
    if (!video.paused) {
      cancel();
      return;
    }

    // A progressive append can fire canplay before hls.js makes its initial seek.
    // Never compete with that seek or wait indefinitely for another append.
    const align = canAlign();
    const ready = hls.hasEnoughToStart && !video.seeking && video.readyState >= 3;
    if (align && !ready && !expired) return;
    const current = video.currentTime;
    const target = hls.liveSyncPosition;
    if (align && ready && target !== null && Number.isFinite(target)) {
      const ranges = video.buffered;
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) > current || current >= ranges.end(i)) continue;
        // The promoted prefetch chunks stream in as Twitch writes them, so the
        // buffered end is the real live edge; liveSyncPosition sits ~2.5s behind it.
        const edgeStart = ranges.end(i) - EDGE_GAP_SECONDS;
        const safeEnd = ranges.end(i) - BUFFER_RESERVE_SECONDS;
        if (edgeStart < target && !expired) return;
        const position = edgeStart >= target ? edgeStart : Math.min(target, safeEnd);
        if (position - current >= MIN_ADVANCE_SECONDS) {
          video.currentTime = position;
        }
        break;
      }
    }

    pending = false;
    clearTimeout(timer);
    video.removeEventListener('play', cancel);
    video.play().then(cancel, () => {
      if (finished) return;
      cancel();
      onPlayBlocked();
    });
  }

  function check() {
    if (!pending || video.readyState < 3) return;
    if (timer === undefined) timer = setTimeout(() => start(true), MAX_WAIT_MS);
    start(false);
  }

  video.addEventListener('play', cancel);
  video.addEventListener('error', cancel);
  video.addEventListener('canplay', check);
  video.addEventListener('progress', check);
  return { check, cancel, get pending() { return pending; } };
}
