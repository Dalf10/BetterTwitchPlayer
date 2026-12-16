// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  filterGames,
  mountDirectory,
  parseDurationToSeconds,
  sortCategoryVideos,
  sortGames,
} from './categories';
import type { HelixGameItem, HelixVideoItem } from './twitch-client';

function makeGames(): HelixGameItem[] {
  return [
    { id: '1', name: 'Valorant', boxArtUrl: 'https://img/val.jpg', igdbId: '', viewerCount: 55000 },
    { id: '2', name: 'Just Chatting', boxArtUrl: 'https://img/jc.jpg', igdbId: '', viewerCount: 320000 },
    { id: '3', name: 'Elden Ring', boxArtUrl: 'https://img/er.jpg', igdbId: '', viewerCount: 18500 },
  ];
}

function makeVideos(): HelixVideoItem[] {
  return [
    {
      id: 'v1',
      userId: '10',
      userLogin: 'alice',
      userName: 'Alice',
      title: 'Short clip',
      createdAt: '2026-01-01T10:00:00Z',
      publishedAt: '2026-01-01T10:00:00Z',
      url: 'https://www.twitch.tv/videos/v1',
      thumbnailUrl: '',
      viewCount: 500,
      duration: '45s',
    },
    {
      id: 'v2',
      userId: '10',
      userLogin: 'alice',
      userName: 'Alice',
      title: 'Long VOD',
      createdAt: '2026-01-02T10:00:00Z',
      publishedAt: '2026-01-02T10:00:00Z',
      url: 'https://www.twitch.tv/videos/v2',
      thumbnailUrl: '',
      viewCount: 1200,
      duration: '2h15m10s',
    },
  ];
}

describe('categories directory helpers & component', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('parses Helix durations, filters and sorts games (including viewers-desc) and videos', () => {
    expect(parseDurationToSeconds('2h15m10s')).toBe(8110);
    expect(parseDurationToSeconds('45s')).toBe(45);
    expect(parseDurationToSeconds('')).toBe(0);

    const games = makeGames();
    expect(filterGames(games, '  elDen ').map((g) => g.id)).toEqual(['3']);
    expect(sortGames(games, 'popular').map((g) => g.id)).toEqual(['1', '2', '3']);
    expect(sortGames(games, 'viewers-desc').map((g) => g.id)).toEqual(['2', '1', '3']);
    expect(sortGames(games, 'name-asc').map((g) => g.name)).toEqual([
      'Elden Ring',
      'Just Chatting',
      'Valorant',
    ]);
    expect(sortGames(games, 'name-desc').map((g) => g.name)).toEqual([
      'Valorant',
      'Just Chatting',
      'Elden Ring',
    ]);

    const videos = makeVideos();
    expect(sortCategoryVideos(videos, 'views').map((v) => v.id)).toEqual(['v2', 'v1']);
    expect(sortCategoryVideos(videos, 'duration-desc').map((v) => v.id)).toEqual(['v2', 'v1']);
    expect(sortCategoryVideos(videos, 'duration-asc').map((v) => v.id)).toEqual(['v1', 'v2']);
  });

  it('renders category detail with ONLY live channels and current viewer count', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          streams: [
            {
              id: 's1',
              userId: '99',
              userLogin: 'dario',
              userName: 'Dario',
              gameId: '2',
              gameName: 'Just Chatting',
              title: 'Live in category',
              viewerCount: 2500,
              startedAt: '2026-01-01T12:00:00Z',
              language: 'it',
              thumbnailUrl: 'https://img/live.jpg',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const statuses: Array<string | null> = [];

    const cleanup = mountDirectory(makeGames()[1], host, {
      stream: (s) => {
        const el = document.createElement('div');
        el.dataset.stream = s.userLogin;
        return el;
      },
      game: (g) => {
        const el = document.createElement('div');
        el.dataset.game = g.id;
        return el;
      },
      close: vi.fn(),
      status: (text) => statuses.push(text),
    });

    await vi.waitFor(() => {
      expect(host.querySelector('[data-stream="dario"]')).not.toBeNull();
    });

    expect(host.querySelector('.btp-dir-hero-viewers')?.textContent).toBe('320K spettatori');
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(statuses.at(-1)).toBeNull();
    cleanup();
  });
});
