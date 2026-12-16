import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, TWITCH_GQL_ENDPOINT } from '../src/shared/constants';
import {
  BACKUP_PLAYER_TYPES,
  getStitchedAdEndMs,
  hasActiveStitchedAd,
  hasStitchedAd,
  pickBestVariantUrl,
} from '../src/player/ad-swap';
import {
  fetchBackupLivePlaylist,
  fetchFullVodStreamInfo,
} from '../src/background/twitch-api';
import { handleBackgroundRequest } from '../src/background/index';

interface MockGqlRequestBody {
  query: string;
  variables: Record<string, unknown>;
}

const mockHlsInstances: Array<{
  config: Record<string, unknown>;
  loadedSource: string | null;
  destroyed: boolean;
  emitEvent: (event: string, data: unknown) => void;
}> = [];

let mockBaseLoadImpl:
  | ((
      context: Record<string, unknown>,
      config: unknown,
      callbacks: {
        onSuccess: (
          response: { url: string; data: unknown },
          stats: unknown,
          ctx: Record<string, unknown>,
          networkDetails: unknown
        ) => void;
      }
    ) => void)
  | null = null;

vi.mock('hls.js', () => {
  class MockBaseLoader {
    context: unknown = null;
    stats: unknown = null;
    load(
      context: Record<string, unknown>,
      config: unknown,
      callbacks: {
        onSuccess: (
          response: { url: string; data: unknown },
          stats: unknown,
          ctx: Record<string, unknown>,
          networkDetails: unknown
        ) => void;
      }
    ): void {
      mockBaseLoadImpl?.(context, config, callbacks);
    }
    abort(): void {}
    destroy(): void {}
  }

  class MockHls {
    static DefaultConfig = { loader: MockBaseLoader };
    static Events = {
      MANIFEST_PARSED: 'hlsManifestParsed',
      LEVEL_SWITCHED: 'hlsLevelSwitched',
      LEVEL_LOADED: 'hlsLevelLoaded',
      BUFFER_APPENDED: 'hlsBufferAppended',
      FRAG_BUFFERED: 'hlsFragBuffered',
      ERROR: 'hlsError',
    };
    static ErrorTypes = {
      MEDIA_ERROR: 'mediaError',
      NETWORK_ERROR: 'networkError',
    };
    static ErrorDetails = {
      FRAG_PARSING_ERROR: 'fragParsingError',
      BUFFER_ADD_CODEC_ERROR: 'bufferAddCodecError',
      MANIFEST_INCOMPATIBLE_CODECS_ERROR: 'manifestIncompatibleCodecsError',
      FRAG_LOAD_ERROR: 'fragLoadError',
      LEVEL_LOAD_ERROR: 'levelLoadError',
      LEVEL_PARSING_ERROR: 'levelParsingError',
    };

    config: Record<string, unknown>;
    levels: unknown[] = [];
    currentLevel = -1;
    lowLatencyMode = false;
    liveSyncPosition: number | null = null;
    bandwidthEstimate = 0;
    latency = 0;
    playingDate: Date | null = null;
    mainForwardBufferInfo: { len: number } | null = null;
    loadedSource: string | null = null;
    destroyed = false;
    private eventHandlers = new Map<string, Array<(event: string, data: unknown) => void>>();

    constructor(config: Record<string, unknown>) {
      this.config = config;
      mockHlsInstances.push(this);
    }

    on(event: string, handler: (event: string, data: unknown) => void): void {
      const list = this.eventHandlers.get(event) ?? [];
      list.push(handler);
      this.eventHandlers.set(event, list);
    }
    emitEvent(event: string, data: unknown): void {
      for (const handler of this.eventHandlers.get(event) ?? []) {
        handler(event, data);
      }
    }
    attachMedia(): void {}
    loadSource(url: string): void {
      this.loadedSource = url;
    }
    startLoad(): void {}
    recoverMediaError(): void {}
    swapAudioCodec(): void {}
    destroy(): void {
      this.destroyed = true;
    }
  }

  return { default: MockHls, FetchLoader: MockBaseLoader };
});

import { HlsDvrEngine } from '../src/player/hls-dvr-engine';

function makeJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTextResponse(
  text: string,
  status = 200,
  statusText = 'OK'
): Response {
  return new Response(text, {
    status,
    statusText,
    headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
  });
}

function createMockVideo(): HTMLVideoElement {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    style: { opacity: '' },
    volume: 1,
    muted: false,
    paused: false,
    currentTime: 0,
    duration: Number.NaN,
    playbackRate: 1,
    videoWidth: 1920,
    videoHeight: 1080,
    buffered: {
      length: 0,
      start: () => 0,
      end: () => 0,
    },
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    addEventListener: (type: string, fn: EventListener) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    },
  } as unknown as HTMLVideoElement;
}

describe('ad-swap helpers', () => {
  it('detects stitched ad markers via hasStitchedAd case-insensitively', () => {
    const withStitchedAdUrl = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:2',
      '#EXTINF:2.000,',
      'https://cdn.example.com/stitched-ad/seg-1.ts',
    ].join('\n');

    const withTwitchAdTag = [
      '#EXTM3U',
      '#EXT-X-TWITCH-AD:DURATION=30',
      '#EXT-X-X-TV-TWITCH-AD-INFO:ID="ad-1"',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-1.ts',
    ].join('\n');

    const withDateRangeAd = [
      '#EXTM3U',
      '#EXT-X-DATERANGE:ID="stitched-123",CLASS="twitch-stitched-ad",DURATION=30.0',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-1.ts',
    ].join('\n');

    const cleanPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:2',
      '#EXT-X-MEDIA-SEQUENCE:500',
      '#EXTINF:2.000,live',
      'https://video-weaver.example.com/v1/segment/500.ts',
    ].join('\n');

    expect(hasStitchedAd(withStitchedAdUrl)).toBe(true);
    expect(hasStitchedAd(withTwitchAdTag)).toBe(true);
    expect(hasStitchedAd(withDateRangeAd)).toBe(true);
    expect(hasStitchedAd(cleanPlaylist)).toBe(false);
    expect(hasStitchedAd('')).toBe(false);
  });

  it('picks the highest-bandwidth variant URL via pickBestVariantUrl', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
      'https://cdn.example.com/720p.m3u8',
      '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=6000000,BANDWIDTH=8500000,RESOLUTION=1920x1080',
      'https://cdn.example.com/1080p60.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=450000,RESOLUTION=640x360',
      'https://cdn.example.com/360p.m3u8',
    ].join('\n');

    expect(pickBestVariantUrl(master)).toBe(
      'https://cdn.example.com/1080p60.m3u8'
    );

    const noBandwidthMaster = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:RESOLUTION=1280x720',
      'https://cdn.example.com/first.m3u8',
      '#EXT-X-STREAM-INF:RESOLUTION=852x480',
      'https://cdn.example.com/second.m3u8',
    ].join('\n');

    expect(pickBestVariantUrl(noBandwidthMaster)).toBe(
      'https://cdn.example.com/first.m3u8'
    );
    expect(pickBestVariantUrl('#EXTM3U\n#EXT-X-VERSION:3')).toBeNull();
  });
});

describe('fetchBackupLivePlaylist & fetchFullVodStreamInfo', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips embed when embed has stitched-ad and returns popout when clean', async () => {
    const requestedPlayerTypes: string[] = [];

    const masterFor = (pt: string) =>
      [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000',
        `https://variant.example.com/${pt}/720p.m3u8`,
        '#EXT-X-STREAM-INF:BANDWIDTH=6500000',
        `https://variant.example.com/${pt}/1080p.m3u8`,
      ].join('\n');

    const adVariant = [
      '#EXTM3U',
      '#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad"',
      '#EXTINF:2.0,',
      'https://ad.example.com/stitched-ad/seg1.ts',
    ].join('\n');

    const cleanVariant = [
      '#EXTM3U',
      '#EXTINF:2.0,live',
      'https://clean.example.com/seg100.ts',
    ].join('\n');

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        const pt = String(body.variables.playerType);
        requestedPlayerTypes.push(pt);
        return makeJsonResponse({
          data: {
            streamPlaybackAccessToken: {
              value: `{"pt":"${pt}"}`,
              signature: `sig-${pt}`,
            },
          },
        });
      }

      if (url.startsWith('https://usher.ttvnw.net/api/channel/hls/streamer.m3u8')) {
        const parsed = new URL(url);
        const pt = parsed.searchParams.get('player_type') ?? '';
        return makeTextResponse(masterFor(pt));
      }

      if (url === 'https://variant.example.com/embed/1080p.m3u8') {
        return makeTextResponse(adVariant);
      }

      if (url === 'https://variant.example.com/popout/1080p.m3u8') {
        return makeTextResponse(cleanVariant);
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    const result = await fetchBackupLivePlaylist('Streamer');

    expect(BACKUP_PLAYER_TYPES).toEqual(['embed', 'popout', 'autoplay']);
    expect(requestedPlayerTypes).toEqual(['embed', 'popout']);
    expect(result).not.toBeNull();
    expect(result?.playerType).toBe('popout');
    expect(result?.variantUrl).toBe('https://variant.example.com/popout/1080p.m3u8');
    expect(result?.variantText).toBe(cleanVariant);
    expect(new URL(result!.masterUrl).searchParams.get('player_type')).toBe('popout');
  });

  it('returns null when all backup playerTypes have ads or fail', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        const pt = String(body.variables.playerType);
        if (pt === 'embed') {
          return makeJsonResponse({ errors: [{ message: 'GQL failure' }] });
        }
        return makeJsonResponse({
          data: {
            streamPlaybackAccessToken: { value: 'tok', signature: 'sig' },
          },
        });
      }

      if (url.startsWith('https://usher.ttvnw.net/api/channel/hls/')) {
        const pt = new URL(url).searchParams.get('player_type');
        return makeTextResponse(
          `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\nhttps://variant.example.com/${pt}.m3u8`
        );
      }

      if (url === 'https://variant.example.com/popout.m3u8') {
        return makeTextResponse('Forbidden', 403, 'Forbidden');
      }

      if (url === 'https://variant.example.com/autoplay.m3u8') {
        return makeTextResponse('#EXTM3U\n#X-TV-TWITCH-AD\n#EXTINF:2.0,\nseg.ts');
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    const result = await fetchBackupLivePlaylist('streamer');
    expect(result).toBeNull();

    const bgRes = await handleBackgroundRequest({
      type: 'FETCH_BACKUP_LIVE_PLAYLIST',
      channel: 'streamer',
    });
    expect(bgRes).toEqual({ ok: true, data: null });
  });

  it('parses GQL video metadata and VOD playlist in fetchFullVodStreamInfo', async () => {
    const vodM3u8 =
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\nhttps://vod.example.com/chunked.m3u8';

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        if (body.query.includes('video(id: $vodID)')) {
          expect(body.variables).toEqual({ vodID: '22334455' });
          return makeJsonResponse({
            data: {
              video: {
                id: '22334455',
                title: 'Grand Finals VOD',
                lengthSeconds: 7245,
                owner: { login: 'esl_cs' },
              },
            },
          });
        }
        if (body.query.includes('videoPlaybackAccessToken')) {
          expect(body.variables).toEqual({ vodID: '22334455' });
          return makeJsonResponse({
            data: {
              videoPlaybackAccessToken: {
                value: '{"vod":"22334455"}',
                signature: 'vod-sig',
              },
            },
          });
        }
      }

      if (url.startsWith('https://usher.ttvnw.net/vod/22334455.m3u8')) {
        return makeTextResponse(vodM3u8);
      }

      throw new Error(`Unexpected URL: ${url}`);
    });

    const info = await fetchFullVodStreamInfo('22334455', 'oauth-tok');
    expect(info.vodId).toBe('22334455');
    expect(info.title).toBe('Grand Finals VOD');
    expect(info.channel).toBe('esl_cs');
    expect(info.lengthSeconds).toBe(7245);
    expect(info.vodMasterPlaylistUrl).toContain(
      'https://usher.ttvnw.net/vod/22334455.m3u8'
    );
    expect(info.vodMasterPlaylistText).toBe(vodM3u8);

    const bgRes = await handleBackgroundRequest({
      type: 'FETCH_VOD_STREAM',
      vodId: '22334455',
    });
    expect(bgRes.ok).toBe(true);
    if (bgRes.ok) {
      expect((bgRes.data as typeof info).title).toBe('Grand Finals VOD');
    }
  });

  it('throws clear error when VOD is not found', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        if (body.query.includes('video(id: $vodID)')) {
          return makeJsonResponse({ data: { video: null } });
        }
        return makeJsonResponse({
          data: {
            videoPlaybackAccessToken: { value: 'vtok', signature: 'vsig' },
          },
        });
      }
      return makeTextResponse('#EXTM3U');
    });

    await expect(fetchFullVodStreamInfo('999999')).rejects.toThrow(
      'VOD "999999" not found'
    );
  });
});

describe('HlsDvrEngine standalone VOD & adSwap stats', () => {
  it('supports loadVod, standalone timeline state, seeking, and goLive no-op', () => {
    mockHlsInstances.length = 0;
    const video = createMockVideo();
    const engine = new HlsDvrEngine(video, { ...DEFAULT_SETTINGS });

    engine.loadVod(
      {
        vodId: '555666',
        title: 'Highlight VOD',
        channel: 'streamer',
        lengthSeconds: 1800,
        vodMasterPlaylistUrl: 'https://usher.ttvnw.net/vod/555666.m3u8',
        vodMasterPlaylistText: '#EXTM3U',
      },
      120
    );

    expect(mockHlsInstances).toHaveLength(1);
    expect(mockHlsInstances[0].loadedSource).toBe(
      'https://usher.ttvnw.net/vod/555666.m3u8'
    );
    expect(mockHlsInstances[0].config.startPosition).toBe(120);

    (video as { currentTime: number }).currentTime = 120;
    const timeline = engine.getTimelineState();
    expect(timeline).toEqual({
      mode: 'vod-dvr',
      isLiveEdge: false,
      paused: false,
      currentEpochMs: 120_000,
      liveEdgeEpochMs: 1_800_000,
      timelineStartEpochMs: 0,
      localBufferStartEpochMs: 1_800_000,
      localBufferEndEpochMs: 1_800_000,
      vodStartEpochMs: 0,
      vodAvailable: true,
      latencySeconds: 0,
      playbackRate: 1,
      isStandaloneVod: true,
    });

    engine.seekToEpochMs(600_000);
    expect(video.currentTime).toBe(600);

    engine.seekToEpochMs(9_999_000);
    expect(video.currentTime).toBe(1800);

    engine.seekRelative(-30);
    expect(video.currentTime).toBe(1770);

    // goLive() must be a safe no-op in standalone VOD mode
    engine.goLive();
    expect(engine.getTimelineState().mode).toBe('vod-dvr');
    expect(engine.getStats().adSwapActive).toBe(false);

    engine.destroy();
  });

  it('intercepts stitched-ad playlists in live mode, swaps to clean backup, skips ad DVR capture, and restores on clean playlist', async () => {
    mockHlsInstances.length = 0;
    const sendMessageMock = vi.fn((req, cb) => {
      if (req.type === 'FETCH_BACKUP_LIVE_PLAYLIST') {
        cb({
          ok: true,
          data: {
            playerType: 'popout',
            masterUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8?player_type=popout',
            variantUrl: 'https://backup.example.com/popout/1080p.m3u8',
            variantText: '#EXTM3U\n#EXTINF:2.0,\nhttps://backup.example.com/popout/seg-1.ts',
          },
        });
      } else if (req.type === 'FETCH_TEXT') {
        cb({
          ok: true,
          data: '#EXTM3U\n#EXTINF:2.0,\nhttps://backup.example.com/popout/seg-2.ts',
        });
      }
    });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMessageMock,
        lastError: undefined,
      },
    });

    const video = createMockVideo();
    const engine = new HlsDvrEngine(video, { ...DEFAULT_SETTINGS, adSwapEnabled: true });
    engine.setStreamContext('oauth-123', 'av1,h264');
    engine.load({
      channel: 'streamer',
      isLive: true,
      title: 'Live',
      broadcastId: 'b1',
      streamStartedAtMs: Date.now() - 60_000,
      liveMasterPlaylistUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
      liveMasterPlaylistText: '#EXTM3U',
      vodAvailable: false,
      vodId: null,
      vodStartedAtMs: null,
      vodMasterPlaylistUrl: null,
      vodMasterPlaylistText: null,
    });

    type MockLoaderCtor = {
      new (cfg: unknown): {
        load: (
          ctx: Record<string, unknown>,
          cfg: unknown,
          cb: {
            onSuccess: (
              res: { url: string; data: unknown },
              stats: unknown,
              ctx: Record<string, unknown>,
              details: unknown
            ) => void;
          }
        ) => void;
      };
    };
    const PlaylistLoaderClass = mockHlsInstances[0].config.pLoader as MockLoaderCtor;
    const FragmentLoaderClass = mockHlsInstances[0].config.fLoader as MockLoaderCtor;
    const playlistLoader = new PlaylistLoaderClass(mockHlsInstances[0].config);
    const fragmentLoader = new FragmentLoaderClass(mockHlsInstances[0].config);

    // 1. Primary playlist returns stitched ad -> should swap to backup
    const adPlaylist = '#EXTM3U\n#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad"\n#EXTINF:2.0,\nhttps://cdn.example.com/stitched-ad/seg1.ts';
    mockBaseLoadImpl = (ctx, _cfg, cb) => {
      if (ctx.type === 'level') {
        cb.onSuccess({ url: String(ctx.url), data: adPlaylist }, {}, ctx, null);
      } else if (ctx.type === 'media-fragment') {
        cb.onSuccess({ url: String(ctx.url), data: new ArrayBuffer(512) }, {}, ctx, null);
      }
    };

    const swappedResult = await new Promise<{ url: string; data: unknown }>((resolve) => {
      playlistLoader.load(
        { type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
        {},
        { onSuccess: (res) => resolve(res) }
      );
    });

    expect(engine.getStats().adSwapActive).toBe(true);
    expect(swappedResult).toEqual({
      url: 'https://backup.example.com/popout/1080p.m3u8',
      data: '#EXTM3U\n#EXTINF:2.0,\nhttps://backup.example.com/popout/seg-1.ts',
    });
    expect(sendMessageMock).toHaveBeenCalledTimes(1);

    // 2. Fragment loaded while adSwapActive is true must NOT be cached into DVR ring buffer
    await new Promise<void>((resolve) => {
      fragmentLoader.load(
        {
          type: 'media-fragment',
          url: 'https://backup.example.com/popout/seg-1.ts',
          frag: { sn: 1, url: 'https://backup.example.com/popout/seg-1.ts', duration: 2, cc: 0 },
        },
        {},
        { onSuccess: () => resolve() }
      );
    });
    expect(engine.getStats().dvrSegmentsCount).toBe(0);

    // 3. Primary playlist returns clean -> adSwapActive resets to false and segments cache again
    const cleanPlaylist = '#EXTM3U\n#EXTINF:2.0,\nhttps://primary.example.com/seg-2.ts';
    mockBaseLoadImpl = (ctx, _cfg, cb) => {
      if (ctx.type === 'level') {
        cb.onSuccess({ url: String(ctx.url), data: cleanPlaylist }, {}, ctx, null);
      } else if (ctx.type === 'media-fragment') {
        cb.onSuccess({ url: String(ctx.url), data: new ArrayBuffer(512) }, {}, ctx, null);
      }
    };

    const restoredResult = await new Promise<{ url: string; data: unknown }>((resolve) => {
      playlistLoader.load(
        { type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
        {},
        { onSuccess: (res) => resolve(res) }
      );
    });

    expect(engine.getStats().adSwapActive).toBe(false);
    expect(restoredResult).toEqual({
      url: 'https://primary.example.com/1080p.m3u8',
      data: cleanPlaylist,
    });

    await new Promise<void>((resolve) => {
      fragmentLoader.load(
        {
          type: 'media-fragment',
          url: 'https://primary.example.com/seg-2.ts',
          frag: { sn: 2, url: 'https://primary.example.com/seg-2.ts', duration: 2, cc: 0 },
        },
        {},
        { onSuccess: () => resolve() }
      );
    });
    expect(engine.getStats().dvrSegmentsCount).toBe(1);

    mockBaseLoadImpl = null;
    vi.unstubAllGlobals();
    engine.destroy();
  });

  it('emits adSwap state transitions without duplicates when ads start, persist, and end', async () => {
    mockHlsInstances.length = 0;
    const sendMessageMock = vi.fn((req, cb) => {
      if (req.type === 'FETCH_BACKUP_LIVE_PLAYLIST') {
        cb({
          ok: true,
          data: {
            playerType: 'popout',
            masterUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8?player_type=popout',
            variantUrl: 'https://backup.example.com/popout/1080p.m3u8',
            variantText: '#EXTM3U\n#EXTINF:2.0,\nhttps://backup.example.com/popout/seg-1.ts',
          },
        });
      } else if (req.type === 'FETCH_TEXT') {
        cb({
          ok: true,
          data: '#EXTM3U\n#EXTINF:2.0,\nhttps://backup.example.com/popout/seg-2.ts',
        });
      }
    });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMessageMock,
        lastError: undefined,
      },
    });

    const video = createMockVideo();
    const engine = new HlsDvrEngine(video, { ...DEFAULT_SETTINGS, adSwapEnabled: true });
    const adSwapEvents: boolean[] = [];
    engine.on('adSwap', (active) => {
      adSwapEvents.push(Boolean(active));
    });

    engine.load({
      channel: 'streamer',
      isLive: true,
      title: 'Live',
      broadcastId: 'b1',
      streamStartedAtMs: Date.now() - 60_000,
      liveMasterPlaylistUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
      liveMasterPlaylistText: '#EXTM3U',
      vodAvailable: false,
      vodId: null,
      vodStartedAtMs: null,
      vodMasterPlaylistUrl: null,
      vodMasterPlaylistText: null,
    });

    type MockLoaderCtor = {
      new (cfg: unknown): {
        load: (
          ctx: Record<string, unknown>,
          cfg: unknown,
          cb: {
            onSuccess: (
              res: { url: string; data: unknown },
              stats: unknown,
              ctx: Record<string, unknown>,
              details: unknown
            ) => void;
          }
        ) => void;
      };
    };
    const PlaylistLoaderClass = mockHlsInstances[0].config.pLoader as MockLoaderCtor;
    const playlistLoader = new PlaylistLoaderClass(mockHlsInstances[0].config);

    const adPlaylist = '#EXTM3U\n#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad"\n#EXTINF:2.0,\nhttps://cdn.example.com/stitched-ad/seg1.ts';
    const cleanPlaylist = '#EXTM3U\n#EXTINF:2.0,\nhttps://primary.example.com/seg-2.ts';

    mockBaseLoadImpl = (ctx, _cfg, cb) => {
      cb.onSuccess({ url: String(ctx.url), data: adPlaylist }, {}, ctx, null);
    };

    const loadLevel = () =>
      new Promise<void>((resolve) => {
        playlistLoader.load(
          { type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
          {},
          { onSuccess: () => resolve() }
        );
      });

    // Trigger ad-swap twice -> should emit `true` only once
    await loadLevel();
    await loadLevel();
    expect(adSwapEvents).toEqual([true]);

    // Return clean playlist twice -> should emit `false` only once
    mockBaseLoadImpl = (ctx, _cfg, cb) => {
      cb.onSuccess({ url: String(ctx.url), data: cleanPlaylist }, {}, ctx, null);
    };
    await loadLevel();
    await loadLevel();
    expect(adSwapEvents).toEqual([true, false]);

    mockBaseLoadImpl = null;
    vi.unstubAllGlobals();
    engine.destroy();
  });

  it('recovers cleanly from fatal HLS errors during active ad-swap and sanitizes raw M3U8 error dumps', async () => {
    mockHlsInstances.length = 0;
    const sendMessageMock = vi.fn((req, cb) => {
      if (req.type === 'FETCH_BACKUP_LIVE_PLAYLIST') {
        cb({
          ok: true,
          data: {
            playerType: 'popout',
            masterUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8?player_type=popout',
            variantUrl: 'https://backup.example.com/popout/1080p.m3u8',
            variantText: '#EXTM3U\n#EXTINF:2.0,\nhttps://backup.example.com/popout/seg-1.ts',
          },
        });
      }
    });
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMessageMock,
        lastError: undefined,
      },
    });

    const video = createMockVideo();
    const engine = new HlsDvrEngine(video, { ...DEFAULT_SETTINGS, adSwapEnabled: true });
    const errors: unknown[] = [];
    const adSwapEvents: boolean[] = [];
    engine.on('error', (err) => errors.push(err));
    engine.on('adSwap', (active) => adSwapEvents.push(Boolean(active)));

    engine.load({
      channel: 'streamer',
      isLive: true,
      title: 'Live',
      broadcastId: 'b1',
      streamStartedAtMs: Date.now() - 60_000,
      liveMasterPlaylistUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
      liveMasterPlaylistText: '#EXTM3U',
      vodAvailable: false,
      vodId: null,
      vodStartedAtMs: null,
      vodMasterPlaylistUrl: null,
      vodMasterPlaylistText: null,
    });

    type MockLoaderCtor = {
      new (cfg: unknown): {
        load: (
          ctx: Record<string, unknown>,
          cfg: unknown,
          cb: { onSuccess: (res: { url: string; data: unknown }, stats: unknown, ctx: Record<string, unknown>, details: unknown) => void }
        ) => void;
      };
    };
    const PlaylistLoaderClass = mockHlsInstances[0].config.pLoader as MockLoaderCtor;
    const playlistLoader = new PlaylistLoaderClass(mockHlsInstances[0].config);

    const adPlaylist = '#EXTM3U\n#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad"\n#EXTINF:2.0,\nhttps://cdn.example.com/stitched-ad/seg1.ts';
    mockBaseLoadImpl = (ctx, _cfg, cb) => {
      cb.onSuccess({ url: String(ctx.url), data: adPlaylist }, {}, ctx, null);
    };

    await new Promise<void>((resolve) => {
      playlistLoader.load(
        { type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
        {},
        { onSuccess: () => resolve() }
      );
    });

    expect(engine.getStats().adSwapActive).toBe(true);
    expect(mockHlsInstances).toHaveLength(1);

    // Fatal HLS error during ad-swap must restart session and reset adSwapActive without emitting error
    mockHlsInstances[0].emitEvent('hlsError', {
      fatal: true,
      type: 'networkError',
      details: 'levelParsingError',
      reason: 'Playlist starting @390 #EXTM3U #EXT-X-VERSION:6',
    });

    expect(errors).toEqual([]);
    expect(engine.getStats().adSwapActive).toBe(false);
    expect(adSwapEvents).toEqual([true, false]);
    expect(mockHlsInstances).toHaveLength(2);

    // Non-ad fatal error with raw M3U8 text must sanitize message down to details after retries exhaust
    for (let i = 0; i < 7; i++) {
      mockHlsInstances[mockHlsInstances.length - 1].emitEvent('hlsError', {
        fatal: true,
        type: 'networkError',
        details: 'levelParsingError',
        reason: 'Playlist starting @390 #EXTM3U #EXT-X-VERSION:6 #EXTINF:2.000',
      });
    }
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual({
      message: 'levelParsingError',
      type: 'networkError',
      details: 'levelParsingError',
    });

    mockBaseLoadImpl = null;
    vi.unstubAllGlobals();
    engine.destroy();
  });

  it.each(['ultra-low', 'balanced', 'smooth'] as const)(
    'only defers the initial play for ultra-low (%s)',
    async (bufferProfile) => {
      mockHlsInstances.length = 0;
      const video = createMockVideo();
      Object.assign(video, { paused: true, readyState: 0, autoplay: true });
      const engine = new HlsDvrEngine(video, { ...DEFAULT_SETTINGS, bufferProfile });
      try {
        engine.load({
          channel: 'streamer', isLive: true, title: 'Live', broadcastId: 'b1',
          streamStartedAtMs: Date.now() - 60_000,
          liveMasterPlaylistUrl: 'https://cdn.example.com/live.m3u8',
          liveMasterPlaylistText: '#EXTM3U', vodAvailable: false, vodId: null,
          vodStartedAtMs: null, vodMasterPlaylistUrl: null, vodMasterPlaylistText: null,
        });
        const hls = mockHlsInstances[0];
        hls.emitEvent('hlsManifestParsed', { levels: [] });
        const ultra = bufferProfile === 'ultra-low';
        expect(video.play).toHaveBeenCalledTimes(ultra ? 0 : 1);
        Object.assign(video, {
          readyState: 3, currentTime: 19.5,
          buffered: { length: 1, start: () => 18, end: () => 22.5 },
        });
        Object.assign(hls, { hasEnoughToStart: true, liveSyncPosition: 21.5 });
        hls.emitEvent('hlsBufferAppended', {});
        await Promise.resolve();
        hls.emitEvent('hlsFragBuffered', {});
        expect(video.play).toHaveBeenCalledTimes(1);
        expect(video.currentTime).toBe(ultra ? 21.25 : 19.5);
        expect(engine.getStats().startup?.seek).toBe(ultra ? 1.75 : null);
        expect(video.style.opacity).toBe('');
      } finally {
        engine.destroy();
      }
    }
  );

  it('promotes live prefetch in ultra-low mode and restarts cleanly on levelParsingError without dropping quality', async () => {
    mockHlsInstances.length = 0;
    const video = createMockVideo();
    const engine = new HlsDvrEngine(video, {
      ...DEFAULT_SETTINGS,
      bufferProfile: 'ultra-low',
    });
    const errors: unknown[] = [];
    engine.on('error', (err) => errors.push(err));

    engine.load({
      channel: 'streamer',
      isLive: true,
      title: 'Live',
      broadcastId: 'b1',
      streamStartedAtMs: Date.now() - 60_000,
      liveMasterPlaylistUrl: 'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8',
      liveMasterPlaylistText: '#EXTM3U',
      vodAvailable: false,
      vodId: null,
      vodStartedAtMs: null,
      vodMasterPlaylistUrl: null,
      vodMasterPlaylistText: null,
    });

    type MockLoaderCtor = {
      new (cfg: unknown): {
        load: (
          ctx: Record<string, unknown>,
          cfg: unknown,
          cb: { onSuccess: (res: { url: string; data: unknown }, stats: unknown, ctx: Record<string, unknown>, details: unknown) => void }
        ) => void;
      };
    };

    const prefetchPlaylist = [
      '#EXTM3U',
      '#EXTINF:2.000,',
      'https://cdn.example.com/seg-100.ts',
      '#EXT-X-TWITCH-PREFETCH:https://cdn.example.com/seg-101.ts',
    ].join('\n');

    mockBaseLoadImpl = (ctx, _cfg, cb) => {
      cb.onSuccess({ url: String(ctx.url), data: prefetchPlaylist }, {}, ctx, null);
    };

    // Live playlists with EXT-X-TWITCH-PREFETCH promote the first prefetch segment in ultra-low mode
    const loader1 = new (mockHlsInstances[0].config.pLoader as MockLoaderCtor)(
      mockHlsInstances[0].config
    );
    const res1 = await new Promise<{ url: string; data: unknown }>((resolve) => {
      loader1.load(
        { type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
        {},
        { onSuccess: (res) => resolve(res) }
      );
    });
    expect(String(res1.data)).toContain('#EXTINF:2.000,\nhttps://cdn.example.com/seg-101.ts');
    expect(String(res1.data)).not.toContain('#EXT-X-TWITCH-PREFETCH:');

    // Trigger fatal levelParsingError in ultra-low mode -> disables prefetch and restarts cleanly
    mockHlsInstances[0].emitEvent('hlsError', {
      fatal: true,
      type: 'networkError',
      details: 'levelParsingError',
      reason: 'levelParsingError',
    });

    expect(errors).toEqual([]);
    expect(mockHlsInstances).toHaveLength(2);

    const loader2 = new (mockHlsInstances[1].config.pLoader as MockLoaderCtor)(
      mockHlsInstances[1].config
    );
    const res2 = await new Promise<{ url: string; data: unknown }>((resolve) => {
      loader2.load(
        { type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
        {},
        { onSuccess: (res) => resolve(res) }
      );
    });
    expect(res2.data).toBe(prefetchPlaylist);

    const advance = (endSN: number) => mockHlsInstances[1].emitEvent('hlsLevelLoaded', {
      details: { endSN, fragments: [{ endProgramDateTime: Date.now() }] },
    });
    const reload = () => new Promise<unknown>(resolve => {
      loader2.load({ type: 'level', url: 'https://primary.example.com/1080p.m3u8' },
        {}, { onSuccess: res => resolve(res.data) });
    });
    advance(100);
    advance(100);
    advance(101);
    expect(await reload()).toBe(prefetchPlaylist);
    advance(102);
    expect(await reload()).toBe(res1.data);

    mockBaseLoadImpl = null;
    engine.destroy();
  });
});

describe('stitched ad end detection (Web App)', () => {
  const ad = (start: string, dur: string, pos: string, filled: string) =>
    `#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${start}",DURATION=${dur},X-TV-TWITCH-AD-POD-POSITION="${pos}",X-TV-TWITCH-AD-POD-FILLED-DURATION="${filled}"`;
  const seg = (title: string) => `#EXTINF:2.000,${title}\nhttps://x/seg.ts`;

  it('uses the pod filled duration from the first ad', () => {
    const text = ['#EXTM3U', ad('2026-12-16T15:58:07.020Z', '30.235', '0', '90')].join('\n');
    expect(getStitchedAdEndMs(text)).toBe(Date.parse('2026-12-16T15:58:07.020Z') + 90_000);
  });

  it('uses the latest ad end when it exceeds the pod estimate', () => {
    const text = [ad('2026-12-16T15:58:07.020Z', '30', '0', '30'), ad('2026-12-16T15:58:37.020Z', '15', '1', '30')].join('\n');
    expect(getStitchedAdEndMs(text)).toBe(Date.parse('2026-12-16T15:58:52.020Z'));
  });

  it('returns null without stitched ad markers', () => {
    expect(getStitchedAdEndMs('#EXTM3U\n#EXTINF:2.000,live')).toBeNull();
  });

  it('treats the ad as over once the playlist tail is back to live segments', () => {
    const marker = ad('2026-12-16T15:58:07.020Z', '30', '0', '30');
    const during = [marker, seg('Amazon|1'), seg('Amazon|1'), seg('live'), seg('Amazon|1')].join('\n');
    const after = [marker, seg('Amazon|1'), seg('live'), seg('live'), seg('live')].join('\n');
    expect(hasActiveStitchedAd(during)).toBe(true);
    expect(hasActiveStitchedAd(after)).toBe(false);
    expect(hasStitchedAd(after)).toBe(true);
  });
});
