// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../public/vod-clock.js';
import { PlayerReplacer } from '../src/content/player-replacer';
import {
  loadVodProgress,
  loadVodProgressRecord,
  resolveVodStartSeconds,
  saveVodProgress,
} from '../src/shared/vod-progress';

describe('vod-progress persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('saves and loads VOD playback progress and ignores tiny positions under 5s', async () => {
    saveVodProgress('vod-123', 3, 3600);
    expect(await loadVodProgress('vod-123')).toBe(0);

    saveVodProgress('vod-123', 1425.7, 3600);
    expect(await loadVodProgress('vod-123')).toBe(1425);
  });

  it('clears saved progress when the VOD reaches completion (last 15s)', async () => {
    saveVodProgress('vod-999', 1800, 3600);
    expect(await loadVodProgress('vod-999')).toBe(1800);

    saveVodProgress('vod-999', 3590, 3600);
    expect(await loadVodProgress('vod-999')).toBe(0);
  });

  it('reconciles Twitch server-side viewingHistory bookmark with local progress across devices', async () => {
    // 1. Fresh device (no local progress): uses Twitch server-side bookmark
    expect(
      resolveVodStartSeconds({
        urlStartSeconds: 0,
        localSavedSeconds: 0,
        lastKnownTwitchBookmarkSeconds: null,
        twitchBookmarkSeconds: 2700,
        vodLengthSeconds: 7200,
      })
    ).toBe(2700);

    // 2. Watched further in BTP while Twitch bookmark stayed at 2700: uses local 3100
    saveVodProgress('vod-sync', 3100, 7200, 2700);
    const rec = await loadVodProgressRecord('vod-sync');
    expect(rec?.lastTwitchBookmarkSeconds).toBe(2700);
    expect(
      resolveVodStartSeconds({
        urlStartSeconds: 0,
        localSavedSeconds: rec!.seconds,
        lastKnownTwitchBookmarkSeconds: rec!.lastTwitchBookmarkSeconds ?? null,
        twitchBookmarkSeconds: 2700,
        vodLengthSeconds: 7200,
      })
    ).toBe(3100);

    // 3. Later watched on phone/TV (Twitch bookmark moved from 2700 -> 4200): uses Twitch 4200
    expect(
      resolveVodStartSeconds({
        urlStartSeconds: 0,
        localSavedSeconds: 3100,
        lastKnownTwitchBookmarkSeconds: 2700,
        twitchBookmarkSeconds: 4200,
        vodLengthSeconds: 7200,
      })
    ).toBe(4200);

    // 4. Explicit ?t= in URL always wins
    expect(
      resolveVodStartSeconds({
        urlStartSeconds: 120,
        localSavedSeconds: 3100,
        lastKnownTwitchBookmarkSeconds: 2700,
        twitchBookmarkSeconds: 4200,
        vodLengthSeconds: 7200,
      })
    ).toBe(120);
  });
});

describe('PlayerReplacer native player shutdown', () => {
  it('clicks native pause button, detaches video src, hides native video, and restores on restoreNativePlayer', async () => {
    const container = document.createElement('div');
    container.className = 'persistent-player';

    const nativeVideo = document.createElement('video');
    nativeVideo.setAttribute('src', 'blob:https://www.twitch.tv/fake-stream');
    const pauseSpy = vi.fn();
    const loadSpy = vi.fn();
    const playSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(nativeVideo, 'pause', { value: pauseSpy, configurable: true });
    Object.defineProperty(nativeVideo, 'load', { value: loadSpy, configurable: true });
    Object.defineProperty(nativeVideo, 'play', { value: playSpy, configurable: true });

    const nativePlayPauseBtn = document.createElement('button');
    nativePlayPauseBtn.setAttribute('data-a-target', 'player-play-pause-button');
    nativePlayPauseBtn.setAttribute('data-a-player-state', 'playing');
    const btnClickSpy = vi.fn(() => {
      const curr = nativePlayPauseBtn.getAttribute('data-a-player-state');
      nativePlayPauseBtn.setAttribute(
        'data-a-player-state',
        curr === 'playing' ? 'paused' : 'playing'
      );
    });
    nativePlayPauseBtn.addEventListener('click', btnClickSpy);

    container.append(nativeVideo, nativePlayPauseBtn);
    document.body.appendChild(container);

    const replacer = new PlayerReplacer({
      onContainerReady: () => {},
    });
    await Promise.resolve();

    // Native controller was paused via its button
    expect(btnClickSpy).toHaveBeenCalledTimes(1);
    expect(nativePlayPauseBtn.getAttribute('data-a-player-state')).toBe('paused');

    // Native <video> was paused, muted, detached from media source, and hidden
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(nativeVideo.getAttribute('src')).toBeNull();
    expect(nativeVideo.muted).toBe(true);
    expect(nativeVideo.preload).toBe('none');
    expect(nativeVideo.style.visibility).toBe('hidden');
    expect(nativeVideo.getAttribute('data-btp-suppressed')).toBe('true');

    // If Twitch tries to re-attach a src and fire loadstart while BTP is active, it gets detached again
    nativeVideo.setAttribute('src', 'blob:https://www.twitch.tv/reattached');
    nativeVideo.dispatchEvent(new Event('loadstart'));
    expect(nativeVideo.getAttribute('src')).toBeNull();

    const times: number[] = [];
    nativeVideo.addEventListener('timeupdate', () => times.push(nativeVideo.currentTime));
    for (const t of [0, 0.25, 0.5, 0.75, 1, 1.25, 3600, 50]) {
      replacer.syncSuppressedVideoTime(t);
    }
    expect(times).toEqual([0, 1, 3600, 50]);

    nativeVideo.remove();
    replacer.syncSuppressedVideoTime(51);
    expect(times).toEqual([0, 1, 3600, 50]);
    expect(nativeVideo.hasAttribute('data-btp-vod-time')).toBe(false);

    // Restoring native player cleans attributes and resumes native controller
    replacer.destroy();
    expect(Object.prototype.hasOwnProperty.call(nativeVideo, 'currentTime')).toBe(false);
    expect(nativeVideo.getAttribute('data-btp-suppressed')).toBeNull();
    expect(nativeVideo.style.visibility).toBe('');
    expect(btnClickSpy).toHaveBeenCalledTimes(2);
    expect(nativePlayPauseBtn.getAttribute('data-a-player-state')).toBe('playing');

    container.remove();
  });
});
