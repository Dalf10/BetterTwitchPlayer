// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatObserver } from '../src/content/chat-observer';
import '../public/vod-clock.js';
import { PlayerReplacer } from '../src/content/player-replacer';
import { pickBestVariantUrl } from '../src/player/ad-swap';
import { VideoAudioProcessor } from '../src/player/audio-processor';
import { DvrRingBuffer } from '../src/player/dvr-ring-buffer';
import { TimelinePreviewProvider } from '../src/player/storyboard-preview';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { sanitizeSettings } from '../src/shared/settings';
import { PlayerUI, type PlayerUICallbacks } from '../src/ui/player-ui';

function makeCallbacks(overrides: Partial<PlayerUICallbacks> = {}): PlayerUICallbacks {
  return {
    onTogglePlay: vi.fn(),
    onSeekEpoch: vi.fn(),
    onSeekRelative: vi.fn(),
    onGoLive: vi.fn(),
    onVolumeChange: vi.fn(),
    onMuteToggle: vi.fn(),
    onSpeedChange: vi.fn(),
    onQualityChange: vi.fn(),
    onBufferProfileChange: vi.fn(),
    onStatsToggle: vi.fn(),
    onPipToggle: vi.fn(),
    onSettingsPatch: vi.fn(),
    onTheaterToggle: vi.fn(),
    onRestoreNative: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

describe('Upgrades: Performance, Audio, Ad-Swap, VOD Chat Sync, Gear UI & PiP', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('pauses ChatObserver when chatOverlayStyle is off and resumes cleanly', async () => {
    const container = document.createElement('div');
    container.className = 'chat-scrollable-area__message-container';
    document.body.appendChild(container);

    const emitted: string[] = [];
    const observer = new ChatObserver((m) => emitted.push(m.id), true);

    const makeChatNode = (id: string, text: string) => {
      const el = document.createElement('div');
      el.className = 'chat-line__message';
      el.setAttribute('data-id', id);
      const user = document.createElement('span');
      user.setAttribute('data-a-target', 'chat-message-username');
      user.textContent = 'Viewer';
      const body = document.createElement('span');
      body.setAttribute('data-a-target', 'chat-line-message-body');
      body.textContent = text;
      el.append(user, body);
      return el;
    };

    container.appendChild(makeChatNode('msg-while-paused', 'hello'));
    await Promise.resolve();
    expect(emitted).toHaveLength(0);

    observer.setPaused(false);
    // Seeds existing messages when unpaused and observes new ones
    expect(emitted).toContain('msg-while-paused');

    container.appendChild(makeChatNode('msg-after-resume', 'world'));
    await Promise.resolve();
    expect(emitted).toContain('msg-after-resume');

    observer.destroy();
  });

  it('captures live snapshots asynchronously via canvas.toBlob + ObjectURL and revokes on clear', async () => {
    const revokeSpy = vi.fn();
    const createSpy = vi.fn(() => 'blob:https://www.twitch.tv/snap-1');
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'createObjectURL', {
      value: createSpy,
      configurable: true,
      writable: true,
    });

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'canvas') {
        Object.defineProperty(el, 'getContext', {
          value: () => ({ drawImage: vi.fn() }),
        });
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (b: Blob | null) => void) => {
            Promise.resolve().then(() => cb(new Blob(['jpeg'], { type: 'image/jpeg' })));
          },
        });
      }
      return el;
    }) as typeof document.createElement);

    const provider = new TimelinePreviewProvider();
    // Advance past initial cooldown
    (provider as unknown as { lastCaptureAtMs: number }).lastCaptureAtMs = 0;

    const fakeVideo = {
      paused: false,
      readyState: 4,
      videoWidth: 1920,
      videoHeight: 1080,
    } as HTMLVideoElement;

    provider.captureLiveSnapshot(fakeVideo, 50_000);
    await new Promise((r) => setTimeout(r, 10));

    expect(createSpy).toHaveBeenCalledTimes(1);
    const preview = provider.resolvePreview(50_000, {
      mode: 'live',
      isLiveEdge: true,
      paused: false,
      currentEpochMs: 50_000,
      liveEdgeEpochMs: 50_000,
      timelineStartEpochMs: 0,
      localBufferStartEpochMs: 0,
      localBufferEndEpochMs: 50_000,
      vodStartEpochMs: null,
      vodAvailable: false,
      latencySeconds: 2,
      playbackRate: 1,
    });
    expect(preview).toEqual({
      kind: 'image',
      url: 'blob:https://www.twitch.tv/snap-1',
    });

    provider.clear();
    expect(revokeSpy).toHaveBeenCalledWith('blob:https://www.twitch.tv/snap-1');
  });

  it('provides O(1) getLast() and hasSegments() on DvrRingBuffer', () => {
    const buf = new DvrRingBuffer(5);
    expect(buf.hasSegments()).toBe(false);
    expect(buf.getLast()).toBeNull();

    buf.push({
      sn: 10,
      url: 'https://cdn.example.com/10.ts',
      duration: 2,
      programDateTimeMs: 1000,
      data: new ArrayBuffer(64),
      byteLength: 64,
      discontinuity: false,
    });
    buf.push({
      sn: 11,
      url: 'https://cdn.example.com/11.ts',
      duration: 2,
      programDateTimeMs: 3000,
      data: new ArrayBuffer(64),
      byteLength: 64,
      discontinuity: false,
    });

    expect(buf.hasSegments()).toBe(true);
    expect(buf.getLast()?.sn).toBe(11);
  });

  it('matches target resolution in pickBestVariantUrl for Ad-Swap without picking audio_only', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=120000,VIDEO="audio_only"',
      'https://cdn.example.com/audio.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080',
      'https://cdn.example.com/1080p60.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=3200000,RESOLUTION=1280x720',
      'https://cdn.example.com/720p60.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=852x480',
      'https://cdn.example.com/480p.m3u8',
    ].join('\n');

    expect(pickBestVariantUrl(master)).toBe('https://cdn.example.com/1080p60.m3u8');
    expect(pickBestVariantUrl(master, 720)).toBe('https://cdn.example.com/720p60.m3u8');
    expect(pickBestVariantUrl(master, 480)).toBe('https://cdn.example.com/480p.m3u8');
    expect(pickBestVariantUrl(master, 540)).toBe('https://cdn.example.com/480p.m3u8');
  });

  it('syncs suppressed native <video> virtual currentTime and fires timeupdate for VOD chat sidebar', async () => {
    const container = document.createElement('div');
    container.className = 'persistent-player';
    const nativeVideo = document.createElement('video');
    nativeVideo.setAttribute('src', 'blob:https://www.twitch.tv/vod');
    Object.defineProperty(nativeVideo, 'pause', { value: vi.fn(), configurable: true });
    Object.defineProperty(nativeVideo, 'load', { value: vi.fn(), configurable: true });
    Object.defineProperty(nativeVideo, 'play', {
      value: vi.fn().mockResolvedValue(undefined),
      configurable: true,
    });
    container.appendChild(nativeVideo);
    document.body.appendChild(container);

    const replacer = new PlayerReplacer({ onContainerReady: () => {} });
    await Promise.resolve();

    let timeUpdates = 0;
    nativeVideo.addEventListener('timeupdate', () => {
      timeUpdates += 1;
    });

    replacer.syncSuppressedVideoTime(345.5);
    expect(nativeVideo.currentTime).toBe(345.5);
    expect(timeUpdates).toBe(1);

    // Small delta (< 0.8s) updates time without spamming timeupdate
    replacer.syncSuppressedVideoTime(345.9);
    expect(nativeVideo.currentTime).toBe(345.9);
    expect(timeUpdates).toBe(1);

    // Larger delta (>= 0.8s) dispatches timeupdate
    replacer.syncSuppressedVideoTime(347.0);
    expect(nativeVideo.currentTime).toBe(347.0);
    expect(timeUpdates).toBe(2);

    replacer.destroy();
  });

  it('initializes VideoAudioProcessor lazily only when volumeBoost > 1 or compressor is enabled', () => {
    const connectCalls: string[] = [];
    let currentGain = 1;

    class MockAudioContext {
      state = 'running';
      currentTime = 0;
      destination = { name: 'dest' };
      createMediaElementSource() {
        return {
          connect: (target: { name: string }) => connectCalls.push(`src->${target.name}`),
          disconnect: vi.fn(),
        };
      }
      createDynamicsCompressor() {
        return {
          name: 'comp',
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: (target: { name: string }) => connectCalls.push(`comp->${target.name}`),
          disconnect: vi.fn(),
        };
      }
      createGain() {
        return {
          name: 'gain',
          gain: {
            get value() {
              return currentGain;
            },
            set value(v: number) {
              currentGain = v;
            },
            setTargetAtTime: (v: number) => {
              currentGain = v;
            },
          },
          connect: (target: { name: string }) => connectCalls.push(`gain->${target.name}`),
          disconnect: vi.fn(),
        };
      }
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
    }

    vi.stubGlobal('AudioContext', MockAudioContext);

    const video = document.createElement('video');
    const proc = new VideoAudioProcessor(video, {
      volumeBoost: 1,
      compressorEnabled: false,
    });

    // Zero overhead when at 100% and compressor off
    expect(proc.isGraphInitialized()).toBe(false);

    // Enable 200% boost -> builds Web Audio graph
    proc.update({ volumeBoost: 2 });
    expect(proc.isGraphInitialized()).toBe(true);
    expect(currentGain).toBeCloseTo(2, 2);

    // Enable compressor -> wires src->comp->gain with makeup gain
    connectCalls.length = 0;
    proc.update({ compressorEnabled: true });
    expect(connectCalls).toEqual(['src->comp', 'comp->gain']);
    expect(currentGain).toBeGreaterThan(2.4);

    proc.destroy();
    vi.unstubAllGlobals();
  });

  it('sanitizes volumeBoost [1..3] and audioCompressor in settings', () => {
    const clean = sanitizeSettings({
      volumeBoost: 2.4,
      audioCompressor: true,
    });
    expect(clean.volumeBoost).toBe(2.4);
    expect(clean.audioCompressor).toBe(true);

    expect(sanitizeSettings({ volumeBoost: 9 }).volumeBoost).toBe(3);
    expect(sanitizeSettings({ volumeBoost: 0.2 }).volumeBoost).toBe(1);
  });

  it('previews volume, boost and all five chat ranges without replacing the input during a drag', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let settings = { ...DEFAULT_SETTINGS };
    const onBoostPreview = vi.fn();
    const onVolumeChange = vi.fn();
    const onSettingsPatch = vi.fn((patch: Partial<typeof settings>) => {
      settings = { ...settings, ...patch };
      ui.updateSettings(settings);
    });
    const ui = new PlayerUI(host, makeCallbacks({ onBoostPreview, onVolumeChange, onSettingsPatch }), settings, true);
    const shadow = host.lastElementChild!.shadowRoot!;
    const slide = (input: HTMLInputElement, values: number[]) => {
      for (const value of values) {
        input.value = String(value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        expect(input.isConnected).toBe(true);
        expect(input.valueAsNumber).toBe(value);
      }
    };
    const volume = shadow.querySelector<HTMLInputElement>('.btp-volume-slider')!;
    slide(volume, [0.2, 0.6, 0.35]);
    expect(ui.getVideoElement().volume).toBe(0.35);
    expect(onVolumeChange).not.toHaveBeenCalled();
    volume.dispatchEvent(new Event('change'));
    expect(onVolumeChange).toHaveBeenCalledWith(0.35);

    shadow.querySelector<HTMLButtonElement>('[aria-label="Impostazioni"]')!.click();
    shadow.querySelectorAll<HTMLButtonElement>('.btp-gear-row')[2].click();
    const boost = shadow.querySelector<HTMLInputElement>('.btp-form-range')!;
    slide(boost, [140, 250, 180]);
    expect(onBoostPreview.mock.calls.flat()).toEqual([1.4, 2.5, 1.8]);
    expect(boost.parentElement!.textContent).toContain('180%');
    expect(onSettingsPatch).not.toHaveBeenCalled();
    boost.dispatchEvent(new Event('change'));
    expect(onSettingsPatch).toHaveBeenCalledWith({ volumeBoost: 1.8 });
    expect(boost.isConnected).toBe(true);
    shadow.querySelector<HTMLButtonElement>('.btp-gear-back-btn')!.click();
    shadow.querySelectorAll<HTMLButtonElement>('.btp-gear-row')[3].click();
    const ranges = shadow.querySelectorAll<HTMLInputElement>('.btp-form-range');
    expect(ranges).toHaveLength(5);
    const keys = ['chatOverlayOpacity', 'chatOverlayFontSize', 'chatOverlayHeight',
      'chatOverlayMaxMessages', 'chatOverlayFadeSeconds'];
    ranges.forEach((range, i) => {
      slide(range, [Number(range.min), Number(range.max)]);
      expect(onSettingsPatch).toHaveBeenCalledTimes(i + 1);
      range.dispatchEvent(new Event('change'));
      expect(onSettingsPatch).toHaveBeenLastCalledWith({ [keys[i]]: i === 0 ? 0.9 : Number(range.max) });
      expect(range.isConnected).toBe(true);
    });
    ui.destroy();
  });

  it('scrubs in the PiP window, ignores other pointers and seeks once on release', async () => {
    const host = document.createElement('div');
    const frame = document.createElement('iframe');
    document.body.append(host, frame);
    const onSeekEpoch = vi.fn();
    const ui = new PlayerUI(host, makeCallbacks({ onSeekEpoch }), DEFAULT_SETTINGS, true);
    const body = frame.contentDocument!.body;
    ui.mountIntoExternalContainer(body);
    const slider = body.querySelector<HTMLElement>('.btp-timeline')!;
    const track = slider.querySelector<HTMLElement>('.btp-timeline-track')!;
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 10, width: 200 } as DOMRect);
    const pointer = (type: string, clientX: number, pointerId = 1) =>
      slider.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerId }));
    pointer('pointerdown', 30);
    pointer('pointermove', 160);
    pointer('pointerup', 50, 2);
    expect(slider.getAttribute('aria-valuenow')).toBe('75');
    expect(onSeekEpoch).not.toHaveBeenCalled();
    pointer('pointerup', 160);
    await Promise.resolve();
    slider.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: 160 }));
    expect(onSeekEpoch).toHaveBeenCalledTimes(1);
    pointer('pointerdown', 30);
    pointer('pointercancel', 0);
    expect(onSeekEpoch).toHaveBeenCalledTimes(1);
    ui.destroy();
  });

  it('keeps the extension video outside the controls shadow tree across PiP transitions', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ui = new PlayerUI(host, makeCallbacks({}), { ...DEFAULT_SETTINGS }, true);
    const video = ui.getVideoElement();
    const controls = host.lastElementChild!.shadowRoot!;
    expect(controls.querySelector('.btp-overlay-controls')).not.toBeNull();
    ui.setAdSwapActive(true);
    expect(controls.querySelector('.btp-adswap-toast.btp-visible')).not.toBeNull();
    ui.setAdSwapActive(false);
    expect(controls.querySelector('slot')).toBeNull();
    expect(video.assignedSlot).toBeNull();
    const pip = document.createElement('div');
    ui.mountIntoExternalContainer(pip);
    expect(pip.querySelector('video')).toBe(video);
    ui.mountIntoExternalContainer(null);
    expect(video.parentElement).toBe(host);
    expect(controls.querySelector('.btp-overlay-controls')).not.toBeNull();
    ui.destroy();
    expect(host.childElementCount).toBe(0);
    host.remove();
  });

  it('renders minimalist player bar with unified gear menu and persistent PiP external mounting', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onPipToggle = vi.fn();
    const onSpeedChange = vi.fn();
    const onSettingsPatch = vi.fn();

    const ui = new PlayerUI(
      host,
      makeCallbacks({ onPipToggle, onSpeedChange, onSettingsPatch }),
      { ...DEFAULT_SETTINGS }
    );

    const shadow = host.shadowRoot!;
    const rightControls = shadow.querySelector('.btp-controls-right')!;
    // Minimalist right bar: only Quality, Gear, PiP, Theater, Fullscreen (5 top-level controls)
    expect(rightControls.children).toHaveLength(5);

    const gearBtn = shadow.querySelector('button[aria-label="Impostazioni"]') as HTMLButtonElement;
    const pipBtn = shadow.querySelector('button[aria-label="Picture-in-Picture"]') as HTMLButtonElement;
    expect(gearBtn).not.toBeNull();
    expect(pipBtn).not.toBeNull();

    // Click PiP button & press 'P' key
    pipBtn.click();
    expect(onPipToggle).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    expect(onPipToggle).toHaveBeenCalledTimes(2);

    // Open gear menu -> see main rows (Velocità, Profilo Anti-Lag, Audio & Boost, Chat su schermo, Statistiche, Player originale)
    gearBtn.click();
    const gearPopover = shadow.querySelector('.btp-gear-popover') as HTMLElement;
    expect(gearPopover.classList.contains('btp-open')).toBe(true);
    const rows = Array.from(gearPopover.querySelectorAll<HTMLButtonElement>('.btp-gear-row'));
    expect(rows).toHaveLength(6);

    // Navigate into Speed submenu and select 1.5x
    rows[0].click();
    const speedItems = Array.from(gearPopover.querySelectorAll<HTMLButtonElement>('.btp-menu-item'));
    const item15 = speedItems.find((el) => el.textContent?.includes('1.5x'));
    expect(item15).toBeDefined();
    item15!.click();
    expect(onSpeedChange).toHaveBeenCalledWith(1.5);

    // Reopen gear menu -> navigate into Audio & Boost submenu -> toggle compressor
    gearBtn.click();
    const mainRows2 = Array.from(gearPopover.querySelectorAll<HTMLButtonElement>('.btp-gear-row'));
    mainRows2[2].click();
    const compCheckbox = gearPopover.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    compCheckbox.checked = true;
    compCheckbox.dispatchEvent(new Event('change'));
    expect(onSettingsPatch).toHaveBeenCalledWith({ audioCompressor: true });

    // Mount into external Document PiP container and restore back to main page Shadow DOM
    const externalBody = document.createElement('div');
    document.body.appendChild(externalBody);
    ui.mountIntoExternalContainer(externalBody);
    expect(externalBody.querySelector('.btp-root')).not.toBeNull();
    expect(externalBody.querySelector('video.btp-video')).not.toBeNull();
    expect(shadow.querySelector('.btp-host-pip-placeholder')).not.toBeNull();

    ui.mountIntoExternalContainer(null);
    expect(shadow.querySelector('.btp-root')).not.toBeNull();
    expect(host.querySelector('video.btp-video')).not.toBeNull();
    expect(shadow.querySelector('.btp-host-pip-placeholder')).toBeNull();

    ui.destroy();
  });
});
