// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { PlayerUI, type PlayerUICallbacks } from '../src/ui/player-ui';
import {
  parseAppLocation,
  parseUserTargetInput,
  routeToPath,
} from '../src/web/route-parser';
import {
  fetchAuthMe,
  fetchChannelVideos,
  fetchFollowedStreams,
  fetchTopGames,
  fetchTopStreams,
  logoutTwitch,
  searchTwitch,
  TwitchClientError,
} from '../src/web/twitch-client';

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

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Web App (PWA) routing, Twitch client, DOM integrity & PlayerUI iOS/mobile behaviors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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

  describe('twitch-client helpers', () => {
    it('fetches auth state safely and handles logout', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({
          authenticated: true,
          user: {
            id: '42',
            login: 'dario_moccia',
            displayName: 'DarioMocciaTwitch',
            profileImageUrl: 'https://static-cdn.jtvnw.net/avatar.png',
          },
        })
      );

      const auth = await fetchAuthMe();
      expect(auth).toEqual({
        authenticated: true,
        user: {
          id: '42',
          login: 'dario_moccia',
          displayName: 'DarioMocciaTwitch',
          profileImageUrl: 'https://static-cdn.jtvnw.net/avatar.png',
        },
      });
      expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', {
        credentials: 'same-origin',
      });

      fetchMock.mockRejectedValueOnce(new Error('offline'));
      expect(await fetchAuthMe()).toEqual({ authenticated: false, user: null });

      fetchMock.mockResolvedValueOnce(makeJsonResponse({ ok: true }));
      await logoutTwitch();
      expect(fetchMock).toHaveBeenLastCalledWith('/api/auth/logout', {
        credentials: 'same-origin',
        method: 'POST',
      });
    });

    it('fetches followed streams and throws TwitchClientError on HTTP errors', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({
          streams: [
            {
              id: 's1',
              userId: '1',
              userLogin: 'xqc',
              userName: 'xQc',
              gameId: '509658',
              gameName: 'Just Chatting',
              title: 'Live now',
              viewerCount: 25000,
              startedAt: '2026-01-01T10:00:00Z',
              language: 'en',
              thumbnailUrl: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_xqc-440x248.jpg',
            },
          ],
        })
      );

      const streams = await fetchFollowedStreams();
      expect(streams).toHaveLength(1);
      expect(streams[0].userLogin).toBe('xqc');
      expect(fetchMock).toHaveBeenLastCalledWith('/api/helix?action=followed-streams', {
        credentials: 'same-origin',
      });

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ error: 'Devi accedere con Twitch' }, 401)
      );
      await expect(fetchFollowedStreams()).rejects.toMatchObject({
        name: 'Error',
        statusCode: 401,
        message: 'Devi accedere con Twitch',
      });

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ error: 'Missing TWITCH_CLIENT_ID' }, 500)
      );
      try {
        await fetchTopStreams();
        expect.unreachable('Should have thrown TwitchClientError');
      } catch (err) {
        expect(err).toBeInstanceOf(TwitchClientError);
        expect((err as TwitchClientError).statusCode).toBe(500);
      }
    });

    it('builds query parameters for top-streams, top-games, search, and channel-videos', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);

      fetchMock.mockResolvedValueOnce(makeJsonResponse({ streams: [] }));
      await fetchTopStreams({ gameId: '509658', language: 'it', first: 12 });
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/helix?action=top-streams&game_id=509658&language=it&first=12',
        { credentials: 'same-origin' }
      );

      fetchMock.mockResolvedValueOnce(makeJsonResponse({ games: [] }));
      await fetchTopGames(24);
      expect(fetchMock).toHaveBeenLastCalledWith('/api/helix?action=top-games&first=24', {
        credentials: 'same-origin',
      });

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({
          channels: [{ id: '1', broadcasterLogin: 'dario_moccia' }],
          categories: [{ id: '509658', name: 'Just Chatting' }],
        })
      );
      const searchRes = await searchTwitch('just chatting');
      expect(searchRes.channels).toHaveLength(1);
      expect(searchRes.categories).toHaveLength(1);
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/helix?action=search&q=just+chatting',
        { credentials: 'same-origin' }
      );

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({
          videos: [{ id: '998877', userLogin: 'dario_moccia', title: 'VOD' }],
        })
      );
      const vods = await fetchChannelVideos('dario_moccia');
      expect(vods).toHaveLength(1);
      expect(vods[0].id).toBe('998877');
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/helix?action=channel-videos&channel=dario_moccia',
        { credentials: 'same-origin' }
      );
    });
  });

  describe('src/web/index.html DOM integrity', () => {
    it('contains all required auth, browse hub, player, VOD, install modal, and settings IDs', async () => {
      const fsSpecifier = 'node:fs';
      const pathSpecifier = 'node:path';
      const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
        readFileSync: (filePath: string, encoding: string) => string;
      };
      const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
        resolve: (...segments: string[]) => string;
      };

      const html = fs.readFileSync(path.resolve('src/web/index.html'), 'utf8');
      const doc = new DOMParser().parseFromString(html, 'text/html');

      const requiredIds = [
        // Topbar & Auth
        'btp-topbar',
        'btp-brand-link',
        'btp-search-form',
        'btp-target-input',
        'btp-launch-btn',
        'btp-search-error',
        'btp-login-btn',
        'btp-user-pill',
        'btp-user-avatar',
        'btp-user-name',
        'btp-logout-btn',
        'btp-settings-btn',
        // Recent bar
        'btp-recent-bar',
        'btp-recent-list',
        // Stage & Browse Hub
        'btp-stage',
        'btp-player-mount',
        'btp-empty-state',
        'btp-auth-error-banner',
        'btp-auth-error-text',
        'btp-auth-error-close',
        'btp-landing-form',
        'btp-landing-input',
        'btp-landing-error',
        'btp-landing-recents-wrap',
        'btp-landing-recents',
        'btp-clear-recents-btn',
        'btp-browse-hub',
        'btp-tab-followed',
        'btp-tab-top-streams',
        'btp-tab-categories',
        'btp-tab-search',
        'btp-category-filter',
        'btp-category-filter-name',
        'btp-category-filter-clear',
        'btp-browse-refresh-btn',
        'btp-followed-login-cta',
        'btp-search-direct-row',
        'btp-search-direct-btn',
        'btp-browse-status',
        'btp-browse-grid',
        'btp-landing-settings-btn',
        // Offline & Stream Info & VODs
        'btp-offline-state',
        'btp-offline-title',
        'btp-offline-twitch-link',
        'btp-offline-retry-btn',
        'btp-offline-home-btn',
        'btp-offline-vods',
        'btp-stream-info',
        'btp-info-badge',
        'btp-info-badge-text',
        'btp-info-channel',
        'btp-info-extra',
        'btp-info-title',
        'btp-reload-btn',
        'btp-twitch-link',
        'btp-channel-vods',
        'btp-channel-vods-title',
        'btp-channel-vods-grid',
        // Install Modal
        'btp-install-pwa-btn',
        'btp-install-pwa-label',
        'btp-install-ext-btn',
        'btp-install-modal-backdrop',
        'btp-install-modal-title',
        'btp-install-modal-close',
        'btp-install-modal-done',
        'btp-modal-pwa-content',
        'btp-modal-ext-content',
        'btp-copy-ext-cmd-btn',
        'btp-ext-cmd-code',
        // Settings Drawer
        'btp-settings-backdrop',
        'btp-settings-drawer',
        'btp-settings-close-btn',
        'btp-save-toast',
        'preferred-quality-select',
        'volume-boost-range',
        'volume-boost-value',
        'audio-compressor-toggle',
        'dvr-ram-badge',
        'vod-rewind-toggle',
        'ad-swap-toggle',
        'show-stats-toggle',
        'chat-style-select',
        'chat-position-select',
        'chat-opacity-range',
        'chat-opacity-value',
        'chat-fontsize-range',
        'chat-fontsize-value',
        'chat-width-range',
        'chat-width-value',
        'chat-height-range',
        'chat-height-value',
        'chat-fade-range',
        'chat-fade-value',
        'chat-maxmsg-range',
        'chat-maxmsg-value',
        'chat-fullscreen-checkbox',
        'custom-theme-dot',
        'custom-accent-color',
        'custom-accent-hex',
        'btp-reset-settings-btn',
      ];

      for (const id of requiredIds) {
        expect(doc.getElementById(id), `Expected #${id} in src/web/index.html`).not.toBeNull();
      }
      expect(doc.querySelectorAll('input[name="bufferProfile"]')).toHaveLength(3);
      expect(doc.querySelectorAll('input[name="localDvrMinutes"]')).toHaveLength(4);
      expect(doc.querySelectorAll('[data-theme-preset]')).toHaveLength(7);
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
