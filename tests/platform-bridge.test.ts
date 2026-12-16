// @vitest-environment jsdom
import Hls from 'hls.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  onStorageChanged,
  sendBackgroundRequest,
  storageGet,
  storageSet,
  toProxiedMediaUrl,
} from '../src/platform/bridge';
import { VodFrameScrubber } from '../src/player/storyboard-preview';
import { HlsDvrEngine } from '../src/player/hls-dvr-engine';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../src/shared/constants';
import {
  loadSettings,
  onSettingsChanged,
  saveSettings,
} from '../src/shared/settings';
import {
  loadVodProgressRecord,
  saveVodProgress,
} from '../src/shared/vod-progress';

describe('platform bridge', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('sendBackgroundRequest', () => {
    it('routes through chrome.runtime.sendMessage when available and handles lastError', async () => {
      const sendMessage = vi.fn((_req, cb) => {
        cb({ ok: true, data: { channel: 'xqc', isLive: true } });
      });
      const runtime = { sendMessage, lastError: undefined as { message?: string } | undefined };
      vi.stubGlobal('chrome', { runtime });

      const okRes = await sendBackgroundRequest<{ channel: string; isLive: boolean }>({
        type: 'FETCH_LIVE_STREAM',
        channel: 'xqc',
      });
      expect(okRes).toEqual({ ok: true, data: { channel: 'xqc', isLive: true } });
      expect(sendMessage).toHaveBeenCalledTimes(1);

      sendMessage.mockImplementationOnce((_req, cb) => {
        runtime.lastError = { message: 'Service worker inactive' };
        cb(undefined);
        runtime.lastError = undefined;
      });
      const errRes = await sendBackgroundRequest({
        type: 'FETCH_TEXT',
        url: 'https://example.com',
      });
      expect(errRes).toEqual({ ok: false, error: 'Service worker inactive' });

      sendMessage.mockImplementationOnce((_req, cb) => {
        runtime.lastError = {};
        cb(undefined);
        runtime.lastError = undefined;
      });
      const fallbackErrRes = await sendBackgroundRequest({
        type: 'FETCH_TEXT',
        url: 'https://example.com',
      });
      expect(fallbackErrRes).toEqual({ ok: false, error: 'Runtime error' });
    });

    it('falls back to POST /api/rpc in Web App mode and handles HTTP errors cleanly', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, data: 'hello' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const okRes = await sendBackgroundRequest<string>({
        type: 'FETCH_TEXT',
        url: 'https://cdn.example.com/a.m3u8',
      });
      expect(okRes).toEqual({ ok: true, data: 'hello' });
      expect(fetchMock).toHaveBeenCalledWith('/api/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'FETCH_TEXT',
          url: 'https://cdn.example.com/a.m3u8',
        }),
      });

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'Upstream timeout' }), {
          status: 502,
          statusText: 'Bad Gateway',
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const httpJsonErr = await sendBackgroundRequest({
        type: 'FETCH_7TV_EMOTES',
      });
      expect(httpJsonErr).toEqual({ ok: false, error: 'Upstream timeout' });

      fetchMock.mockResolvedValueOnce(
        new Response('', { status: 500, statusText: 'Internal Server Error' })
      );
      const httpEmptyErr = await sendBackgroundRequest({
        type: 'FETCH_7TV_EMOTES',
      });
      expect(httpEmptyErr).toEqual({
        ok: false,
        error: 'HTTP 500 Internal Server Error',
      });

      fetchMock.mockRejectedValueOnce(new Error('Network offline'));
      const netErr = await sendBackgroundRequest({
        type: 'FETCH_7TV_EMOTES',
      });
      expect(netErr).toEqual({ ok: false, error: 'Network offline' });
    });
  });

  describe('storageGet, storageSet, onStorageChanged', () => {
    it('uses localStorage and custom + storage events in Web App mode', async () => {
      const cb = vi.fn();
      const unsub = onStorageChanged('test_key', cb);

      await storageSet('test_key', { count: 42 });
      expect(await storageGet<{ count: number }>('test_key')).toEqual({
        count: 42,
      });
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb).toHaveBeenLastCalledWith({ count: 42 });

      // Cross-tab update via window 'storage' event
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'test_key',
          newValue: JSON.stringify({ count: 99 }),
        })
      );
      expect(cb).toHaveBeenCalledTimes(2);
      expect(cb).toHaveBeenLastCalledWith({ count: 99 });

      // Unrelated key is ignored
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'other_key',
          newValue: JSON.stringify({ count: 1 }),
        })
      );
      expect(cb).toHaveBeenCalledTimes(2);

      // Malformed JSON in localStorage returns undefined safely
      localStorage.setItem('bad_json', '{not-json');
      expect(await storageGet('bad_json')).toBeUndefined();

      unsub();
      await storageSet('test_key', { count: 100 });
      expect(cb).toHaveBeenCalledTimes(2);
    });

    it('uses chrome.storage.sync ?? local and chrome.storage.onChanged in Chrome mode', async () => {
      const syncStore: Record<string, unknown> = {};
      const localStore: Record<string, unknown> = {};
      const changeListeners = new Set<
        (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
      >();

      const makeArea = (store: Record<string, unknown>, areaName: string) => ({
        get: vi.fn((keys: string | string[], cb: (items: Record<string, unknown>) => void) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const res: Record<string, unknown> = {};
          for (const k of list) {
            if (k in store) res[k] = store[k];
          }
          cb(res);
        }),
        set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [k, v] of Object.entries(items)) {
            changes[k] = { oldValue: store[k], newValue: v };
            store[k] = v;
          }
          cb?.();
          for (const fn of changeListeners) {
            fn(changes, areaName);
          }
        }),
      });

      const syncArea = makeArea(syncStore, 'sync');
      const localArea = makeArea(localStore, 'local');

      vi.stubGlobal('chrome', {
        runtime: { lastError: undefined },
        storage: {
          sync: syncArea,
          local: localArea,
          onChanged: {
            addListener: vi.fn((fn) => changeListeners.add(fn)),
            removeListener: vi.fn((fn) => changeListeners.delete(fn)),
          },
        },
      });

      const onChange = vi.fn();
      const unsub = onStorageChanged(SETTINGS_STORAGE_KEY, onChange);

      await saveSettings({ volume: 0.42, showStats: true });
      expect(syncArea.set).toHaveBeenCalledTimes(1);
      expect(localArea.set).not.toHaveBeenCalled();
      expect(onChange).toHaveBeenCalledTimes(1);
      expect((await loadSettings()).volume).toBe(0.42);
      expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();

      // Explicit 'local' area used by vod-progress
      saveVodProgress('vod-chrome', 120, 3600);
      await new Promise((r) => setTimeout(r, 10));
      expect(localArea.set).toHaveBeenCalled();
      expect(syncArea.set).toHaveBeenCalledTimes(1);
      expect((await loadVodProgressRecord('vod-chrome'))?.seconds).toBe(120);

      unsub();
    });

    it('persists and broadcasts settings in Web App mode via localStorage', async () => {
      const listener = vi.fn();
      const unsub = onSettingsChanged(listener);

      const saved = await saveSettings({
        bufferProfile: 'ultra-low',
        volumeBoost: 1.5,
      });
      expect(saved.bufferProfile).toBe('ultra-low');
      expect(saved.volumeBoost).toBe(1.5);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].bufferProfile).toBe('ultra-low');

      const loaded = await loadSettings();
      expect(loaded).toEqual({
        ...DEFAULT_SETTINGS,
        bufferProfile: 'ultra-low',
        volumeBoost: 1.5,
      });

      unsub();
    });
  });

  describe('HlsDvrEngine video setup for iOS Safari / ManagedMediaSource', () => {
    it('sets playsInline=true on video and disableRemotePlayback=true only when ManagedMediaSource exists', () => {
      const videoDesktop = document.createElement('video') as HTMLVideoElement & {
        disableRemotePlayback?: boolean;
      };
      const desktopEngine = new HlsDvrEngine(videoDesktop, DEFAULT_SETTINGS);
      expect(videoDesktop.playsInline).toBe(true);
      expect(videoDesktop.disableRemotePlayback).not.toBe(true);
      desktopEngine.destroy();

      vi.stubGlobal('ManagedMediaSource', function MockManagedMediaSource() {});
      const videoIos = document.createElement('video') as HTMLVideoElement & {
        disableRemotePlayback?: boolean;
      };
      const iosEngine = new HlsDvrEngine(videoIos, DEFAULT_SETTINGS);
      expect(videoIos.playsInline).toBe(true);
      expect(videoIos.disableRemotePlayback).toBe(true);
      iosEngine.destroy();
    });
  });

  describe('toProxiedMediaUrl', () => {
    it('returns URLs unchanged when running inside the Chrome extension', () => {
      vi.stubGlobal('chrome', {
        runtime: { id: 'abcdefghijklmnop' },
      });

      const liveSegment = 'https://9c6ee9e29d42.j.cloudfront.hls.ttvnw.net/v1/segment/abc.ts';
      vi.unstubAllGlobals();
      expect(toProxiedMediaUrl(liveSegment)).toBe(liveSegment);
      vi.stubGlobal('chrome', { runtime: { id: 'abcdefghijklmnop' } });

      const urls = [
        'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8?sig=abc',
        'https://use11.playlist.ttvnw.net/v1/playlist/abc',
        'https://video-weaver.lax01.hls.ttvnw.net/v1/playlist/master.m3u8',
        'https://d2nvs31859zcd8.cloudfront.net/vod123/chunked/index-dvr.m3u8',
        'https://video-edge-c2c48c.lax01.ttvnw.net/v1/segment/123.ts',
        'btp-dvr://playlist.m3u8',
      ];

      for (const url of urls) {
        expect(toProxiedMediaUrl(url)).toBe(url);
      }
    });

    it('proxies blocked Twitch and CloudFront HTTPS origins on the Web App while preserving CORS-enabled and special URLs', () => {
      const live = 'https://use11.playlist.ttvnw.net/v1/playlist/abc?sig=a%2Bb&part=2';
      expect(toProxiedMediaUrl(live)).toBe('https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=' + encodeURIComponent(live));
      const usherUrl = 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8?sig=abc&token=%7B%7D';
      const hlsEdgeUrl = 'https://video-weaver.fra02.hls.ttvnw.net/v1/playlist/1080p.m3u8';
      const cloudfrontUrl = 'https://d2nvs31859zcd8.cloudfront.net/abc/chunked/index-dvr.m3u8';

      expect(toProxiedMediaUrl(usherUrl)).toBe(
        `https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=${encodeURIComponent(usherUrl)}`
      );
      expect(toProxiedMediaUrl(hlsEdgeUrl)).toBe(
        `https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=${encodeURIComponent(hlsEdgeUrl)}`
      );
      expect(toProxiedMediaUrl(cloudfrontUrl)).toBe(
        `https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=${encodeURIComponent(cloudfrontUrl)}`
      );

      const passthroughUrls = [
        'btp-dvr://playlist.m3u8',
        'btp-dvr://segment/42',
        '/api/hls-proxy?url=https%3A%2F%2Fusher.ttvnw.net%2Ftest.m3u8',
        'blob:https://bettertwitchplayer.vercel.app/1234-5678',
        'https://video-edge-c2c48c.lax01.ttvnw.net/v1/segment/seg-1.ts',
        'http://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
        'https://notcloudfront.net/index-dvr.m3u8',
      ];

      for (const url of passthroughUrls) {
        expect(toProxiedMediaUrl(url)).toBe(url);
      }
    });

    it('routes the 160p preview playlist through the web proxy during prewarm', () => {
      vi.useFakeTimers();
      const url = 'https://d2vi6trrdongqn.cloudfront.net/vod/160p30/index-dvr.m3u8';
      const scrubber = new VodFrameScrubber(url);
      vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
      vi.spyOn(Hls, 'isSupported').mockReturnValue(true);
      const load = vi.spyOn(Hls.DefaultConfig.loader.prototype, 'load').mockImplementation(() => {});
      try {
        scrubber.prewarm(0);
        vi.advanceTimersByTime(0);
        expect(load.mock.calls[0]?.[0]).toMatchObject({
          url: 'https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=' + encodeURIComponent(url),
        });
      } finally {
        scrubber.destroy();
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    });

    it('proxies playlist & fragment loader requests in HlsDvrEngine on Web App and restores original URLs before callbacks', () => {
      const seenContexts: Array<{ requestedUrl: string }> = [];
      const loadSpy = vi
        .spyOn(
          Hls.DefaultConfig.loader.prototype as {
            load: (
              context: { url: string; type: string },
              config: unknown,
              callbacks: {
                onSuccess: (
                  res: { url: string; data: unknown },
                  stats: unknown,
                  ctx: { url: string; type: string },
                  details: unknown
                ) => void;
              }
            ) => void;
          },
          'load'
        )
        .mockImplementation((context, _config, callbacks) => {
          seenContexts.push({ requestedUrl: context.url });
          // Simulate browser returning the proxied URL on response.url
          callbacks.onSuccess(
            {
              url: `https://bettertwitchplayer.vercel.app${context.url}`,
              data: '#EXTM3U\n#EXT-X-VERSION:3\n',
            },
            {
              aborted: false,
              loaded: 24,
              retry: 0,
              total: 24,
              chunkCount: 1,
              bwEstimate: 1_000_000,
              loading: { start: 0, first: 1, end: 2 },
              parsing: { start: 0, end: 0 },
              buffering: { start: 0, first: 0, end: 0 },
            },
            context,
            null
          );
        });

      const video = document.createElement('video');
      const engine = new HlsDvrEngine(video, {
        ...DEFAULT_SETTINGS,
        bufferProfile: 'smooth',
      });

      const vodPlaylistUrl =
        'https://d2nvs31859zcd8.cloudfront.net/vod123/chunked/index-dvr.m3u8';
      engine.loadVod({
        vodId: 'vod123',
        title: 'Test VOD',
        channel: 'streamer',
        lengthSeconds: 120,
        vodMasterPlaylistUrl: vodPlaylistUrl,
        vodMasterPlaylistText: '#EXTM3U',
      });

      const hlsInstance = (
        engine as unknown as {
          hls: {
            config: {
              pLoader: new (cfg: unknown) => {
                load: (
                  ctx: { type: string; url: string },
                  cfg: unknown,
                  cb: {
                    onSuccess: (
                      res: { url: string; data: unknown },
                      stats: unknown,
                      ctx: { type: string; url: string }
                    ) => void;
                    onError: () => void;
                    onTimeout: () => void;
                  }
                ) => void;
              };
              fLoader: new (cfg: unknown) => {
                load: (
                  ctx: { type: string; url: string },
                  cfg: unknown,
                  cb: {
                    onSuccess: (
                      res: { url: string; data: unknown },
                      stats: unknown,
                      ctx: { type: string; url: string }
                    ) => void;
                    onError: () => void;
                    onTimeout: () => void;
                  }
                ) => void;
              };
            };
          };
        }
      ).hls;

      expect(loadSpy).toHaveBeenCalled();
      expect(seenContexts[0].requestedUrl).toBe(
        `https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=${encodeURIComponent(vodPlaylistUrl)}`
      );

      // Verify VOD playlist loader restores original URL on response & context
      const pLoader = new hlsInstance.config.pLoader(hlsInstance.config);
      let playlistCallbackRes: { url: string; ctxUrl: string } | null = null;
      pLoader.load(
        { type: 'level', url: vodPlaylistUrl },
        {},
        {
          onSuccess: (res, _stats, ctx) => {
            playlistCallbackRes = { url: res.url, ctxUrl: ctx.url };
          },
          onError: () => {},
          onTimeout: () => {},
        }
      );
      expect(playlistCallbackRes).toEqual({
        url: vodPlaylistUrl,
        ctxUrl: vodPlaylistUrl,
      });

      // Verify CloudFront fragment loader proxies request & restores original URL
      const vodSegUrl =
        'https://d2nvs31859zcd8.cloudfront.net/vod123/chunked/10.ts';
      const fLoader = new hlsInstance.config.fLoader(hlsInstance.config);
      let fragCallbackRes: { url: string; ctxUrl: string } | null = null;
      fLoader.load(
        { type: 'media-fragment', url: vodSegUrl },
        {},
        {
          onSuccess: (res, _stats, ctx) => {
            fragCallbackRes = { url: res.url, ctxUrl: ctx.url };
          },
          onError: () => {},
          onTimeout: () => {},
        }
      );
      expect(seenContexts[seenContexts.length - 1].requestedUrl).toBe(
        `https://btp-hls-proxy.bettertwitchplayer.workers.dev?url=${encodeURIComponent(vodSegUrl)}`
      );
      expect(fragCallbackRes).toEqual({
        url: vodSegUrl,
        ctxUrl: vodSegUrl,
      });

      engine.destroy();
    });
  });
});
