import type Hls from 'hls.js';

// Ignore small timing differences and keep some playable media after the seek.
const MIN_ADVANCE_SECONDS = 0.35;
const BUFFER_RESERVE_SECONDS = 1.25;
const EDGE_GAP_SECONDS = 1.5;
const MAX_WAIT_MS = 2500;

/**
 * hls.js selects its start position before fetching the first fragments.
 * Recheck it once while the first frame is still hidden and playback is paused.
 */
export function prepareUltraLowStart(
  video: HTMLVideoElement,
  hls: Pick<Hls, 'hasEnoughToStart' | 'liveSyncPosition'>,
  canAlign: () => boolean,
  onPlayBlocked: () => void,
  onAligned?: (from: number, to: number) => void,
  onRelease?: (event: string) => void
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
    video.removeEventListener('seeked', check);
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
    const current = video.currentTime;
    // Apply the same gate to backup playlists and sessions without a sync target.
    const ranges = video.buffered;
    let end = current;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= current && current < ranges.end(i)) {
        end = ranges.end(i);
        break;
      }
    }
    if (!expired && (!ready || end - current < EDGE_GAP_SECONDS)) return;
    const target = hls.liveSyncPosition;
    if (align && ready && target !== null && Number.isFinite(target)) {
      const position = Math.min(end - BUFFER_RESERVE_SECONDS, Math.max(target, end - EDGE_GAP_SECONDS));
      if (position - current >= MIN_ADVANCE_SECONDS) {
        video.currentTime = position;
        onAligned?.(current, position);
      }
    }

    pending = false;
    clearTimeout(timer);
    video.removeEventListener('play', cancel);
    onRelease?.(expired ? 'startup-timeout' : 'startup-ready');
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
  video.addEventListener('seeked', check);
  return { check, cancel, get pending() { return pending; } };
}
