import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TWITCH_CLIENT_ID,
  TWITCH_GQL_ENDPOINT,
} from '../src/shared/constants';
import {
  fetchChannelBroadcastAndVod,
  fetchFullLiveStreamInfo,
  fetchLiveMasterPlaylist,
  fetchVodMasterPlaylist,
} from '../src/background/twitch-api';
import { handleBackgroundRequest } from '../src/background/index';

interface MockGqlRequestBody {
  query: string;
  variables: Record<string, unknown>;
}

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

describe('twitch-api', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('handles offline channels and normalizes channel login', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      expect(input).toBe(TWITCH_GQL_ENDPOINT);
      const headers = init?.headers as Record<string, string>;
      expect(headers['Client-ID']).toBe(TWITCH_CLIENT_ID);
      expect(headers.Authorization).toBeUndefined();

      const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
      expect(body.variables).toEqual({ login: 'shroud' });

      return makeJsonResponse({
        data: {
          user: {
            stream: null,
            videos: {
              edges: [
                {
                  node: {
                    id: '999888777',
                    status: 'ARCHIVED',
                    createdAt: '2026-12-14T10:00:00Z',
                    lengthSeconds: 3600,
                  },
                },
              ],
            },
          },
        },
      });
    });

    const info = await fetchFullLiveStreamInfo('  ShRoUd  ');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(info).toEqual({
      channel: 'shroud',
      isLive: false,
      title: '',
      broadcastId: null,
      streamStartedAtMs: 0,
      liveMasterPlaylistUrl: '',
      liveMasterPlaylistText: '',
      vodAvailable: false,
      vodId: null,
      vodStartedAtMs: null,
      vodMasterPlaylistUrl: null,
      vodMasterPlaylistText: null,
    });
  });

  it('fetches live and matching RECORDING VOD playlists in parallel', async () => {
    const streamCreatedAt = '2026-12-14T18:00:00Z';
    const vodCreatedAt = '2026-12-14T18:05:00Z'; // >180s diff, still matches via RECORDING status
    const liveM3u8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\nhttps://live.example/chunk.m3u8';
    const vodM3u8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000\nhttps://vod.example/chunk.m3u8';

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const headers = init?.headers as Record<string, string>;
        expect(headers['Client-ID']).toBe(TWITCH_CLIENT_ID);
        expect(headers.Authorization).toBe('OAuth secret-oauth-token');

        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        if (body.query.includes('stream {')) {
          return makeJsonResponse({
            data: {
              user: {
                stream: {
                  id: 'stream-123',
                  title: 'Live Ranked Grind',
                  createdAt: streamCreatedAt,
                  type: 'live',
                },
                videos: {
                  edges: [
                    {
                      node: {
                        id: 'vod-456',
                        status: 'RECORDING',
                        createdAt: vodCreatedAt,
                        lengthSeconds: 1200,
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        if (body.query.includes('streamPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              streamPlaybackAccessToken: {
                value: '{"ch":"streamer"}',
                signature: 'live-sig',
              },
            },
          });
        }
        if (body.query.includes('videoPlaybackAccessToken')) {
          expect(body.variables).toEqual({ vodID: 'vod-456' });
          return makeJsonResponse({
            data: {
              videoPlaybackAccessToken: {
                value: '{"vod":"vod-456"}',
                signature: 'vod-sig',
              },
            },
          });
        }
      }

      if (url.startsWith('https://usher.ttvnw.net/api/channel/hls/streamer.m3u8')) {
        return makeTextResponse(liveM3u8);
      }

      if (url.startsWith('https://usher.ttvnw.net/vod/vod-456.m3u8')) {
        return makeTextResponse(vodM3u8);
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const info = await fetchFullLiveStreamInfo('Streamer', 'secret-oauth-token');

    expect(info.isLive).toBe(true);
    expect(info.channel).toBe('streamer');
    expect(info.title).toBe('Live Ranked Grind');
    expect(info.broadcastId).toBe('stream-123');
    expect(info.streamStartedAtMs).toBe(Date.parse(streamCreatedAt));
    expect(info.liveMasterPlaylistText).toBe(liveM3u8);
    expect(info.liveMasterPlaylistUrl).toContain(
      'https://usher.ttvnw.net/api/channel/hls/streamer.m3u8'
    );
    expect(info.vodAvailable).toBe(true);
    expect(info.vodId).toBe('vod-456');
    expect(info.vodStartedAtMs).toBe(Date.parse(vodCreatedAt));
    expect(info.vodMasterPlaylistText).toBe(vodM3u8);
    expect(info.vodMasterPlaylistUrl).toContain(
      'https://usher.ttvnw.net/vod/vod-456.m3u8'
    );
    expect(info.vodError).toBeUndefined();
  });

  it('matches archive VOD created within 180s even when status is not RECORDING, and ignores older VODs', async () => {
    const streamCreatedAt = '2026-12-14T19:00:00.000Z';
    const matchingVodCreatedAt = '2026-12-14T19:02:30.000Z'; // +150s < 180s
    const oldVodCreatedAt = '2026-12-14T18:55:00.000Z'; // -300s >= 180s

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        if (body.query.includes('stream {')) {
          const login = body.variables.login;
          return makeJsonResponse({
            data: {
              user: {
                stream: {
                  id: 'stream-789',
                  title: 'Test Stream',
                  createdAt: streamCreatedAt,
                  type: 'live',
                },
                videos: {
                  edges: [
                    {
                      node: {
                        id: login === 'recent' ? 'vod-recent' : 'vod-old',
                        status: 'UNPUBLISHED',
                        createdAt:
                          login === 'recent'
                            ? matchingVodCreatedAt
                            : oldVodCreatedAt,
                        lengthSeconds: 60,
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        if (body.query.includes('streamPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              streamPlaybackAccessToken: { value: 'tok', signature: 'sig' },
            },
          });
        }
        if (body.query.includes('videoPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              videoPlaybackAccessToken: { value: 'vtok', signature: 'vsig' },
            },
          });
        }
      }
      if (url.includes('/api/channel/hls/')) {
        return makeTextResponse('#EXTM3U\nlive');
      }
      if (url.includes('/vod/vod-recent.m3u8')) {
        return makeTextResponse('#EXTM3U\nvod');
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const recentResult = await fetchChannelBroadcastAndVod('recent');
    expect(recentResult.matchingLiveVod?.id).toBe('vod-recent');

    const recentFull = await fetchFullLiveStreamInfo('recent');
    expect(recentFull.vodAvailable).toBe(true);
    expect(recentFull.vodId).toBe('vod-recent');

    const oldResult = await fetchChannelBroadcastAndVod('old');
    expect(oldResult.latestVod?.id).toBe('vod-old');
    expect(oldResult.matchingLiveVod).toBeNull();

    const oldFull = await fetchFullLiveStreamInfo('old');
    expect(oldFull.isLive).toBe(true);
    expect(oldFull.vodAvailable).toBe(false);
    expect(oldFull.vodId).toBeNull();
  });

  it('keeps live stream working when sub-only VOD fetch returns 403', async () => {
    const liveM3u8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\nhttps://live.example/src.m3u8';

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        if (body.query.includes('stream {')) {
          return makeJsonResponse({
            data: {
              user: {
                stream: {
                  id: 'stream-sub',
                  title: 'Sub-only VOD stream',
                  createdAt: '2026-12-14T18:00:00Z',
                  type: 'live',
                },
                videos: {
                  edges: [
                    {
                      node: {
                        id: 'vod-sub-only',
                        status: 'RECORDING',
                        createdAt: '2026-12-14T18:00:10Z',
                        lengthSeconds: 300,
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        if (body.query.includes('streamPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              streamPlaybackAccessToken: {
                value: 'live-token',
                signature: 'live-sig',
              },
            },
          });
        }
        if (body.query.includes('videoPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              videoPlaybackAccessToken: {
                value: 'vod-token',
                signature: 'vod-sig',
              },
            },
          });
        }
      }

      if (url.startsWith('https://usher.ttvnw.net/api/channel/hls/substream.m3u8')) {
        return makeTextResponse(liveM3u8);
      }

      if (url.startsWith('https://usher.ttvnw.net/vod/vod-sub-only.m3u8')) {
        return makeTextResponse('Forbidden', 403, 'Forbidden');
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const info = await fetchFullLiveStreamInfo('substream');

    expect(info.isLive).toBe(true);
    expect(info.liveMasterPlaylistText).toBe(liveM3u8);
    expect(info.vodAvailable).toBe(false);
    expect(info.vodMasterPlaylistUrl).toBeNull();
    expect(info.vodMasterPlaylistText).toBeNull();
    expect(info.vodError).toBeDefined();
    expect(info.vodError).toContain('403');
  });

  it('properly URL-encodes token and sig parameters on live and VOD Usher endpoints', async () => {
    const specialToken =
      '{"adblock":false,"ch":"a&b=c","extra":"+slash/space here"}';
    const specialSig = 'abc+123/456=xyz&injected=bad';

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === TWITCH_GQL_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as MockGqlRequestBody;
        if (body.query.includes('streamPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              streamPlaybackAccessToken: {
                value: specialToken,
                signature: specialSig,
              },
            },
          });
        }
        if (body.query.includes('videoPlaybackAccessToken')) {
          return makeJsonResponse({
            data: {
              videoPlaybackAccessToken: {
                value: specialToken,
                signature: specialSig,
              },
            },
          });
        }
      }

      return makeTextResponse('#EXTM3U');
    });

    const liveResult = await fetchLiveMasterPlaylist('Test_Chan');
    const liveUrl = new URL(liveResult.url);

    expect(liveUrl.origin).toBe('https://usher.ttvnw.net');
    expect(liveUrl.pathname).toBe('/api/channel/hls/test_chan.m3u8');
    expect(liveUrl.searchParams.get('allow_source')).toBe('true');
    expect(liveUrl.searchParams.get('allow_audio_only')).toBe('true');
    expect(liveUrl.searchParams.get('fast_bread')).toBe('true');
    expect(liveUrl.searchParams.get('playlist_include_framerate')).toBe('true');
    expect(liveUrl.searchParams.get('reassignments_supported')).toBe('true');
    expect(liveUrl.searchParams.get('supported_codecs')).toBe('av1,h265,h264');
    expect(liveUrl.searchParams.get('platform')).toBe('web');
    expect(liveUrl.searchParams.get('player_type')).toBe('site');
    expect(liveUrl.searchParams.get('player_backend')).toBe('mediaplayer');
    expect(liveUrl.searchParams.get('p')).toMatch(/^\d{6}$/);
    expect(liveUrl.searchParams.get('client_id')).toBe(TWITCH_CLIENT_ID);
    expect(liveUrl.searchParams.get('token')).toBe(specialToken);
    expect(liveUrl.searchParams.get('sig')).toBe(specialSig);
    expect(liveUrl.searchParams.get('injected')).toBeNull();
    expect(liveResult.url).not.toContain('&injected=bad');

    const customLive = await fetchLiveMasterPlaylist('Test_Chan', undefined, 'h265,h264');
    expect(new URL(customLive.url).searchParams.get('supported_codecs')).toBe('h265,h264');

    const vodResult = await fetchVodMasterPlaylist('123456');
    const vodUrl = new URL(vodResult.url);

    expect(vodUrl.origin).toBe('https://usher.ttvnw.net');
    expect(vodUrl.pathname).toBe('/vod/123456.m3u8');
    expect(vodUrl.searchParams.get('allow_source')).toBe('true');
    expect(vodUrl.searchParams.get('allow_audio_only')).toBe('true');
    expect(vodUrl.searchParams.get('playlist_include_framerate')).toBe('true');
    expect(vodUrl.searchParams.get('reassignments_supported')).toBe('true');
    expect(vodUrl.searchParams.get('supported_codecs')).toBe('av1,h265,h264');
    expect(vodUrl.searchParams.get('platform')).toBe('web');
    expect(vodUrl.searchParams.get('player_type')).toBe('site');
    expect(vodUrl.searchParams.get('player_backend')).toBe('mediaplayer');
    expect(vodUrl.searchParams.get('client_id')).toBe(TWITCH_CLIENT_ID);
    expect(vodUrl.searchParams.get('nauth')).toBe(specialToken);
    expect(vodUrl.searchParams.get('nauthsig')).toBe(specialSig);
    expect(vodUrl.searchParams.get('injected')).toBeNull();
  });

  it('routes FETCH_VOD_PLAYLIST and FETCH_TEXT through background message handler', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'https://example.com/playlist.m3u8') {
        return makeTextResponse('#EXTM3U\nsegment.ts');
      }
      if (url === 'https://example.com/missing.m3u8') {
        return makeTextResponse('Not Found', 404, 'Not Found');
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const okRes = await handleBackgroundRequest({
      type: 'FETCH_TEXT',
      url: 'https://example.com/playlist.m3u8',
    });
    expect(okRes).toEqual({ ok: true, data: '#EXTM3U\nsegment.ts' });

    const errRes = await handleBackgroundRequest({
      type: 'FETCH_TEXT',
      url: 'https://example.com/missing.m3u8',
    });
    expect(errRes.ok).toBe(false);
    if (!errRes.ok) {
      expect(errRes.error).toContain('404');
    }
  });
});
