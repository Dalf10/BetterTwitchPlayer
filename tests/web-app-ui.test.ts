// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { PlayerUI, type PlayerUICallbacks } from '../src/ui/player-ui';
import {
  parseAppLocation,
  parseUserTargetInput,
  routeToPath,
} from '../src/web/route-parser';

function makeWebCallbacks(
  overrides: Partial<PlayerUICallbacks> = {}
): PlayerUICallbacks {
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
    onRetry: vi.fn(),
    ...overrides,
  };
}

describe('Web App (PWA) routing & PlayerUI iOS/mobile behaviors', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  describe('route-parser', () => {
    it('parses app URL paths and query params for live channels, VODs, and reserved routes', () => {
      expect(parseAppLocation('https://btp.vercel.app/')).toEqual({ kind: 'none' });
      expect(parseAppLocation('https://btp.vercel.app/dario_moccia')).toEqual({
        kind: 'live',
        channel: 'dario_moccia',
      });
      expect(parseAppLocation('https://btp.vercel.app/videos/23456789?t=1h2m3s')).toEqual({
        kind: 'vod',
        vodId: '23456789',
        startSeconds: 3723,
      });
      expect(
        parseAppLocation('https://btp.vercel.app/dario_moccia/video/23456789?t=90s')
      ).toEqual({
        kind: 'vod',
        vodId: '23456789',
        startSeconds: 90,
      });
      expect(parseAppLocation('https://btp.vercel.app/api')).toEqual({ kind: 'none' });
      expect(parseAppLocation('https://btp.vercel.app/sw.js')).toEqual({ kind: 'none' });
      expect(parseAppLocation('https://btp.vercel.app/videos')).toEqual({ kind: 'none' });
    });

    it('parses pasted Twitch URLs, bare channel names, and VOD IDs', () => {
      expect(parseUserTargetInput('https://www.twitch.tv/dario_moccia')).toEqual({
        kind: 'live',
        channel: 'dario_moccia',
      });
      expect(parseUserTargetInput('twitch.tv/videos/123456?t=1h2m3s')).toEqual({
        kind: 'vod',
        vodId: '123456',
        startSeconds: 3723,
      });
      expect(parseUserTargetInput('m.twitch.tv/xqc/video/987654?t=45')).toEqual({
        kind: 'vod',
        vodId: '987654',
        startSeconds: 45,
      });
      expect(parseUserTargetInput('@Dario_Moccia')).toEqual({
        kind: 'live',
        channel: 'dario_moccia',
      });
      expect(parseUserTargetInput('videos/123456?t=2m10s')).toEqual({
        kind: 'vod',
        vodId: '123456',
        startSeconds: 130,
      });
      expect(parseUserTargetInput('123456789')).toEqual({
        kind: 'vod',
        vodId: '123456789',
        startSeconds: 0,
      });
      expect(parseUserTargetInput('   ')).toBeNull();
      expect(parseUserTargetInput('https://example.com/foo/bar')).toBeNull();
    });

    it('serializes routes into canonical Web App paths', () => {
      expect(routeToPath({ kind: 'none' })).toBe('/');
      expect(routeToPath({ kind: 'live', channel: 'dario_moccia' })).toBe('/dario_moccia');
      expect(routeToPath({ kind: 'vod', vodId: '123456', startSeconds: 0 })).toBe(
        '/videos/123456'
      );
      expect(routeToPath({ kind: 'vod', vodId: '123456', startSeconds: 95 })).toBe(
        '/videos/123456?t=95s'
      );
    });
  });

  describe('PlayerUI iOS CSS fullscreen fallback, touch reveal & optional onRestoreNative', () => {
    it('falls back to CSS fullscreen when requestFullscreen is unavailable and cleans up on Escape/destroy', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const onCssFullscreenChange = vi.fn();

      const ui = new PlayerUI(
        host,
        makeWebCallbacks({ onCssFullscreenChange }),
        {
          ...DEFAULT_SETTINGS,
          chatOverlayStyle: 'glass',
          chatOverlayFullscreenOnly: true,
        }
      );

      const shadow = host.shadowRoot!;
      const rootEl = shadow.querySelector('.btp-root') as HTMLElement;
      const chatOverlayEl = shadow.querySelector('.btp-chat-overlay') as HTMLElement;
      const fsBtn = shadow.querySelector(
        'button[aria-label="Schermo intero"]'
      ) as HTMLButtonElement;

      expect(chatOverlayEl.classList.contains('btp-chat-hidden')).toBe(true);
      expect(rootEl.classList.contains('btp-fullscreen')).toBe(false);

      // Simulate iOS Safari (no requestFullscreen on div)
      Object.defineProperty(host, 'requestFullscreen', {
        value: undefined,
        configurable: true,
      });

      fsBtn.click();
      expect(onCssFullscreenChange).toHaveBeenLastCalledWith(true);
      expect(rootEl.classList.contains('btp-fullscreen')).toBe(true);
      expect(chatOverlayEl.classList.contains('btp-chat-hidden')).toBe(false);
      expect(ui.isCssFullscreenActive()).toBe(true);

      // Escape exits CSS fullscreen
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(onCssFullscreenChange).toHaveBeenLastCalledWith(false);
      expect(rootEl.classList.contains('btp-fullscreen')).toBe(false);
      expect(chatOverlayEl.classList.contains('btp-chat-hidden')).toBe(true);

      // Re-enter via F key and verify destroy() notifies exit
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      expect(ui.isCssFullscreenActive()).toBe(true);

      ui.destroy();
      expect(onCssFullscreenChange).toHaveBeenLastCalledWith(false);
    });

    it('falls back to CSS fullscreen if requestFullscreen rejects', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const onCssFullscreenChange = vi.fn();

      Object.defineProperty(host, 'requestFullscreen', {
        value: vi.fn().mockRejectedValue(new Error('Not allowed')),
        configurable: true,
      });

      const ui = new PlayerUI(
        host,
        makeWebCallbacks({ onCssFullscreenChange }),
        { ...DEFAULT_SETTINGS }
      );

      const fsBtn = host.shadowRoot!.querySelector(
        'button[aria-label="Schermo intero"]'
      ) as HTMLButtonElement;
      fsBtn.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(onCssFullscreenChange).toHaveBeenCalledWith(true);
      expect(ui.isCssFullscreenActive()).toBe(true);
      ui.destroy();
    });

    it('reveals idle controls on first touch tap without pausing playback', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const onTogglePlay = vi.fn();

      const ui = new PlayerUI(host, makeWebCallbacks({ onTogglePlay }), {
        ...DEFAULT_SETTINGS,
      });
      const shadow = host.shadowRoot!;
      const rootEl = shadow.querySelector('.btp-root') as HTMLElement;
      const surfaceEl = shadow.querySelector('.btp-click-surface') as HTMLElement;

      rootEl.classList.add('btp-idle');
      const touchDown = new Event('pointerdown', { bubbles: true }) as Event & {
        pointerType?: string;
      };
      touchDown.pointerType = 'touch';
      surfaceEl.dispatchEvent(touchDown);
      surfaceEl.click();

      expect(onTogglePlay).not.toHaveBeenCalled();
      expect(rootEl.classList.contains('btp-idle')).toBe(false);

      // Second tap while controls are visible toggles playback normally
      const touchDown2 = new Event('pointerdown', { bubbles: true }) as Event & {
        pointerType?: string;
      };
      touchDown2.pointerType = 'touch';
      surfaceEl.dispatchEvent(touchDown2);
      surfaceEl.click();
      expect(onTogglePlay).toHaveBeenCalledTimes(1);

      ui.destroy();
    });

    it('hides extension-only "Player originale" actions when onRestoreNative is omitted', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const ui = new PlayerUI(host, makeWebCallbacks(), { ...DEFAULT_SETTINGS });
      const shadow = host.shadowRoot!;

      const gearBtn = shadow.querySelector(
        'button[aria-label="Impostazioni"]'
      ) as HTMLButtonElement;
      gearBtn.click();
      const gearRows = Array.from(shadow.querySelectorAll('.btp-gear-row'));
      expect(gearRows).toHaveLength(5);
      expect(gearRows.some((r) => r.textContent?.includes('Player originale'))).toBe(false);

      ui.setError('Errore test');
      const errorBtns = Array.from(
        shadow.querySelectorAll('.btp-error-actions button')
      );
      expect(errorBtns).toHaveLength(1);
      expect(errorBtns[0].textContent).toBe('Riprova');

      ui.destroy();
    });
  });
});
