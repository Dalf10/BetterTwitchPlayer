import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveTwitchUsernameColor,
  TWITCH_GQL_ENDPOINT,
} from '../src/shared/constants';
import type { ChatFragment, ThirdPartyEmote } from '../src/shared/types';
import { fetch7TvEmotes } from '../src/background/seventv-api';
import {
  fetchFullLiveStreamInfo,
  fetchFullVodStreamInfo,
  fetchVodCommentsAtOffset,
} from '../src/background/twitch-api';
import { handleBackgroundRequest } from '../src/background/index';
import {
  applyThirdPartyEmotes,
  buildEmoteMap,
} from '../src/content/emote-parser';

interface MockGqlBody {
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

function makeTextResponse(text: string, status = 200): Response {
  return new Response(text, {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
  });
}

describe('7TV emotes, emote parser, and VOD comments', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('fetch7TvEmotes', () => {
    it('merges global and channel emotes, normalizes host URLs, prefers 2x.webp, and overrides by code', async () => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://7tv.io/v3/emote-sets/global') {
          return makeJsonResponse({
            emotes: [
              {
                id: 'global-1',
                name: 'Clap',
                flags: 0,
                data: {
                  flags: 0,
                  host: {
                    url: '//cdn.7tv.app/emote/global-1',
                    files: [
                      { name: '1x.webp' },
                      { name: '2x.webp' },
                      { name: '2x.avif' },
                    ],
                  },
                },
              },
              {
                id: 'global-2',
                name: 'catJAM',
                flags: 0,
                data: {
                  flags: 256,
                  host: {
                    url: '//cdn.7tv.app/emote/global-2',
                    files: [{ name: '1x.webp' }, { name: '2x.avif' }],
                  },
                },
              },
            ],
          });
        }

        if (url === 'https://7tv.io/v3/users/twitch/123456') {
          return makeJsonResponse({
            emote_set: {
              emotes: [
                {
                  id: 'chan-override',
                  name: 'catJAM',
                  flags: 1,
                  data: {
                    flags: 0,
                    host: {
                      url: '',
                      files: [{ name: '2x.avif' }, { name: '1x.avif' }],
                    },
                  },
                },
                {
                  id: 'chan-only',
                  name: 'KEKW',
                  flags: 0,
                  data: {
                    flags: 0,
                    host: {
                      url: 'https://cdn.7tv.app/emote/chan-only/',
                      files: [
                        { name: '2x_static.webp' },
                        { name: '3x.webp' },
                      ],
                    },
                  },
                },
              ],
            },
          });
        }

        throw new Error(`Unexpected URL: ${url}`);
      });

      const emotes = await fetch7TvEmotes('123456');

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(emotes).toEqual([
        {
          id: 'global-1',
          code: 'Clap',
          url: 'https://cdn.7tv.app/emote/global-1/2x.webp',
          zeroWidth: false,
        },
        {
          id: 'chan-override',
          code: 'catJAM',
          url: 'https://cdn.7tv.app/emote/chan-override/2x.avif',
          zeroWidth: true,
        },
        {
          id: 'chan-only',
          code: 'KEKW',
          url: 'https://cdn.7tv.app/emote/chan-only/3x.webp',
          zeroWidth: false,
        },
      ]);
    });

    it('falls back gracefully on 404 and network errors without throwing', async () => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://7tv.io/v3/emote-sets/global') {
          return makeJsonResponse({
            emotes: [
              {
                id: 'g1',
                name: 'WideHard',
                flags: 0,
                data: {
                  flags: 256,
                  host: {
                    url: '//cdn.7tv.app/emote/g1',
                    files: [],
                  },
                },
              },
            ],
          });
        }
        if (url === 'https://7tv.io/v3/users/twitch/999') {
          return makeTextResponse('Not Found', 404);
        }
        throw new Error('Unexpected URL');
      });

      const partial = await fetch7TvEmotes('999');
      expect(partial).toEqual([
        {
          id: 'g1',
          code: 'WideHard',
          url: 'https://cdn.7tv.app/emote/g1/2x.webp',
          zeroWidth: true,
        },
      ]);

      fetchMock.mockRejectedValue(new Error('Network down'));
      const empty = await fetch7TvEmotes('999');
      expect(empty).toEqual([]);
    });

    it('fetches only global emotes when twitchUserId is omitted or empty', async () => {
      fetchMock.mockResolvedValue(
        makeJsonResponse({
          emotes: [
            {
              id: 'g2',
              name: 'PogU',
              data: {
                host: {
                  url: '//cdn.7tv.app/emote/g2',
                  files: [{ name: '1x.avif' }],
                },
              },
            },
          ],
        })
      );

      const emotes = await fetch7TvEmotes('   ');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://7tv.io/v3/emote-sets/global'
      );
      expect(emotes).toEqual([
        {
          id: 'g2',
          code: 'PogU',
          url: 'https://cdn.7tv.app/emote/g2/1x.avif',
          zeroWidth: false,
        },
      ]);
    });

    it('falls back to api.7tv.app when 7tv.io returns 5xx or throws a network error', async () => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://7tv.io/v3/emote-sets/global') {
          return makeTextResponse('Bad Gateway', 502);
        }
        if (url === 'https://api.7tv.app/v3/emote-sets/global') {
          return makeJsonResponse({
            emotes: [
              {
                id: 'g-fb',
                name: 'Clap',
                data: {
                  host: {
                    url: 'cdn.7tv.app/emote/g-fb',
                    files: [{ name: '2x.webp' }],
                  },
                },
              },
            ],
          });
        }
        if (url === 'https://7tv.io/v3/users/twitch/777') {
          throw new Error('ECONNRESET');
        }
        if (url === 'https://api.7tv.app/v3/users/twitch/777') {
          return makeJsonResponse({
            emote_set: {
              emotes: [
                {
                  id: 'c-fb',
                  name: 'KEKW',
                  data: {
                    host: {
                      url: '//cdn.7tv.app/emote/c-fb',
                      files: [{ name: '2x.webp' }],
                    },
                  },
                },
              ],
            },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const emotes = await fetch7TvEmotes('777');
      expect(emotes).toEqual([
        {
          id: 'g-fb',
          code: 'Clap',
          url: 'https://cdn.7tv.app/emote/g-fb/2x.webp',
          zeroWidth: false,
        },
        {
          id: 'c-fb',
          code: 'KEKW',
          url: 'https://cdn.7tv.app/emote/c-fb/2x.webp',
          zeroWidth: false,
        },
      ]);
    });

    it('fetches /emote-sets/{id} when user response provides emote_set_id or connection emote_set_id without inline emotes', async () => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://7tv.io/v3/emote-sets/global') {
          return makeJsonResponse({ emotes: [] });
        }
        if (url === 'https://7tv.io/v3/users/twitch/444') {
          return makeJsonResponse({
            emote_set_id: 'set-direct',
            emote_set: null,
          });
        }
        if (url === 'https://7tv.io/v3/emote-sets/set-direct') {
          return makeJsonResponse({
            emotes: [
              {
                id: 'e-direct',
                name: 'OMEGALUL',
                data: {
                  host: {
                    url: '//cdn.7tv.app/emote/e-direct',
                    files: [{ name: '2x.webp' }],
                  },
                },
              },
            ],
          });
        }
        if (url === 'https://7tv.io/v3/users/twitch/555') {
          return makeJsonResponse({
            user: {
              connections: [
                {
                  id: '555',
                  platform: 'TWITCH',
                  emote_set_id: 'set-conn',
                },
              ],
            },
          });
        }
        if (url === 'https://7tv.io/v3/emote-sets/set-conn') {
          return makeJsonResponse({
            emotes: [
              {
                id: 'e-conn',
                name: 'catJAM',
                data: {
                  host: {
                    url: '//cdn.7tv.app/emote/e-conn',
                    files: [{ name: '2x.webp' }],
                  },
                },
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      expect(await fetch7TvEmotes('444')).toEqual([
        {
          id: 'e-direct',
          code: 'OMEGALUL',
          url: 'https://cdn.7tv.app/emote/e-direct/2x.webp',
          zeroWidth: false,
        },
      ]);

      expect(await fetch7TvEmotes('555')).toEqual([
        {
          id: 'e-conn',
          code: 'catJAM',
          url: 'https://cdn.7tv.app/emote/e-conn/2x.webp',
          zeroWidth: false,
        },
      ]);
    });
  });

  describe('emote-parser', () => {
    const sampleEmotes: ThirdPartyEmote[] = [
      {
        id: 'e1',
        code: 'KEKW',
        url: 'https://cdn.7tv.app/emote/e1/2x.webp',
        zeroWidth: false,
      },
      {
        id: 'e2',
        code: 'catJAM',
        url: 'https://cdn.7tv.app/emote/e2/2x.webp',
        zeroWidth: true,
      },
    ];

    it('replaces 7TV tokens while preserving whitespace, existing Twitch emotes, and coalescing text', () => {
      const emoteMap = buildEmoteMap(sampleEmotes);
      const input: ChatFragment[] = [
        { type: 'text', text: 'hello   KEKW  world ' },
        {
          type: 'emote',
          src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
          alt: 'Kappa',
        },
        { type: 'text', text: ' nice catJAM' },
      ];

      const output = applyThirdPartyEmotes(input, emoteMap);

      expect(output).toEqual([
        { type: 'text', text: 'hello   ' },
        {
          type: 'emote',
          src: 'https://cdn.7tv.app/emote/e1/2x.webp',
          alt: 'KEKW',
        },
        { type: 'text', text: '  world ' },
        {
          type: 'emote',
          src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
          alt: 'Kappa',
        },
        { type: 'text', text: ' nice ' },
        {
          type: 'emote',
          src: 'https://cdn.7tv.app/emote/e2/2x.webp',
          alt: 'catJAM',
        },
      ]);
    });

    it('returns original fragments untouched when emoteMap is empty', () => {
      const input: ChatFragment[] = [{ type: 'text', text: 'KEKW' }];
      const output = applyThirdPartyEmotes(input, buildEmoteMap([]));
      expect(output).toBe(input);
    });

    it('matches emotes with attached invisible chatter filler characters', () => {
      const emoteMap = buildEmoteMap(sampleEmotes);
      const input: ChatFragment[] = [
        { type: 'text', text: 'KEKW\u{E0000} \u200bcatJAM\u034f test' },
      ];
      const output = applyThirdPartyEmotes(input, emoteMap);
      expect(output).toEqual([
        {
          type: 'emote',
          src: 'https://cdn.7tv.app/emote/e1/2x.webp',
          alt: 'KEKW',
        },
        { type: 'text', text: ' ' },
        {
          type: 'emote',
          src: 'https://cdn.7tv.app/emote/e2/2x.webp',
          alt: 'catJAM',
        },
        { type: 'text', text: ' test' },
      ]);
    });
  });

  describe('VOD comments and channelUserId', () => {
    it('parses GQL VOD comments with Twitch emote fragments and defaults', async () => {
      fetchMock.mockImplementation(async (input, init) => {
        expect(input).toBe(TWITCH_GQL_ENDPOINT);
        const headers = init?.headers as Record<string, string>;
        expect(headers.Authorization).toBe('OAuth vod-oauth');

        const body = JSON.parse(String(init?.body)) as MockGqlBody;
        expect(body.query).toContain('BtpVodComments');
        expect(body.variables).toEqual({ vodID: '777888', offset: 42 });

        return makeJsonResponse({
          data: {
            video: {
              comments: {
                edges: [
                  {
                    node: {
                      id: 'c1',
                      contentOffsetSeconds: 42,
                      commenter: { displayName: 'Alice', login: 'alice' },
                      message: {
                        userColor: '#00ff88',
                        fragments: [
                          { text: 'Pog ', emote: null },
                          { text: 'Kappa', emote: { emoteID: '25' } },
                          { text: '', emote: null },
                          { text: ' !', emote: null },
                        ],
                      },
                    },
                  },
                  {
                    node: {
                      id: 'c2',
                      contentOffsetSeconds: 44,
                      commenter: { displayName: null, login: 'bob' },
                      message: {
                        userColor: null,
                        fragments: [{ text: null, emote: { emoteID: '425618' } }],
                      },
                    },
                  },
                  {
                    node: {
                      id: 'c3',
                      contentOffsetSeconds: 45,
                      commenter: null,
                      message: {
                        userColor: '',
                        fragments: [{ text: 'hi', emote: null }],
                      },
                    },
                  },
                ],
              },
            },
          },
        });
      });

      const comments = await fetchVodCommentsAtOffset(
        ' 777888 ',
        42.9,
        'vod-oauth'
      );

      expect(comments).toEqual([
        {
          id: 'c1',
          contentOffsetSeconds: 42,
          author: 'Alice',
          authorColor: '#00ff88',
          fragments: [
            { type: 'text', text: 'Pog ' },
            {
              type: 'emote',
              src: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0',
              alt: 'Kappa',
            },
            { type: 'text', text: ' !' },
          ],
        },
        {
          id: 'c2',
          contentOffsetSeconds: 44,
          author: 'bob',
          authorColor: resolveTwitchUsernameColor('bob'),
          fragments: [
            {
              type: 'emote',
              src: 'https://static-cdn.jtvnw.net/emoticons/v2/425618/default/dark/1.0',
              alt: 'emote',
            },
          ],
        },
        {
          id: 'c3',
          contentOffsetSeconds: 45,
          author: 'Viewer',
          authorColor: resolveTwitchUsernameColor('Viewer'),
          fragments: [{ type: 'text', text: 'hi' }],
        },
      ]);
    });

    it('returns [] gracefully when video or comments are null', async () => {
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ data: { video: null } }));
      expect(await fetchVodCommentsAtOffset('123', -10)).toEqual([]);

      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ data: { video: { comments: null } } })
      );
      expect(await fetchVodCommentsAtOffset('123', 0)).toEqual([]);
    });

    it('populates channelUserId on LiveStreamInfo and VodStreamInfo', async () => {
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === TWITCH_GQL_ENDPOINT) {
          const body = JSON.parse(String(init?.body)) as MockGqlBody;
          if (body.query.includes('BtpChannelBroadcastAndVod')) {
            return makeJsonResponse({
              data: {
                user: {
                  id: 'user-9988',
                  stream: {
                    id: 'stream-1',
                    title: 'Live',
                    createdAt: '2026-12-14T18:00:00Z',
                    type: 'live',
                  },
                  videos: { edges: [] },
                },
              },
            });
          }
          if (body.query.includes('BtpStreamPlaybackAccessToken')) {
            return makeJsonResponse({
              data: {
                streamPlaybackAccessToken: { value: 'tok', signature: 'sig' },
              },
            });
          }
          if (body.query.includes('BtpVodInfo')) {
            return makeJsonResponse({
              data: {
                video: {
                  id: '555666',
                  title: 'Past Broadcast',
                  lengthSeconds: 1800,
                  owner: {
                    id: 'user-5566',
                    login: 'streamer',
                  },
                },
              },
            });
          }
          if (body.query.includes('BtpVodPlaybackAccessToken')) {
            return makeJsonResponse({
              data: {
                videoPlaybackAccessToken: { value: 'vtok', signature: 'vsig' },
              },
            });
          }
        }
        return makeTextResponse('#EXTM3U');
      });

      const liveInfo = await fetchFullLiveStreamInfo('streamer');
      expect(liveInfo.channelUserId).toBe('user-9988');

      const vodInfo = await fetchFullVodStreamInfo('555666');
      expect(vodInfo.channelUserId).toBe('user-5566');
    });

    it('routes FETCH_7TV_EMOTES and FETCH_VOD_COMMENTS in background handler', async () => {
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url === 'https://7tv.io/v3/emote-sets/global') {
          return makeJsonResponse({
            emotes: [
              {
                id: 'g1',
                name: 'LULW',
                data: {
                  host: {
                    url: '//cdn.7tv.app/emote/g1',
                    files: [{ name: '2x.webp' }],
                  },
                },
              },
            ],
          });
        }
        if (url === TWITCH_GQL_ENDPOINT) {
          return makeJsonResponse({
            data: {
              video: {
                comments: {
                  edges: [
                    {
                      node: {
                        id: 'bg-c1',
                        contentOffsetSeconds: 10,
                        commenter: { displayName: 'Mod', login: 'mod' },
                        message: {
                          userColor: '#ff0000',
                          fragments: [{ text: 'hello', emote: null }],
                        },
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const emotesRes = await handleBackgroundRequest({
        type: 'FETCH_7TV_EMOTES',
      });
      expect(emotesRes).toEqual({
        ok: true,
        data: [
          {
            id: 'g1',
            code: 'LULW',
            url: 'https://cdn.7tv.app/emote/g1/2x.webp',
            zeroWidth: false,
          },
        ],
      });

      const commentsRes = await handleBackgroundRequest({
        type: 'FETCH_VOD_COMMENTS',
        vodId: '1234',
        offsetSeconds: 10,
      });
      expect(commentsRes).toEqual({
        ok: true,
        data: [
          {
            id: 'bg-c1',
            contentOffsetSeconds: 10,
            author: 'Mod',
            authorColor: '#ff0000',
            fragments: [{ type: 'text', text: 'hello' }],
          },
        ],
      });
    });
  });
});
