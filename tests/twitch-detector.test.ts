// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractChannelFromUrl,
  extractRouteFromUrl,
  getTwitchAuthTokenFromCookie,
  parseTwitchTimestampParam,
  watchTwitchNavigation,
  watchTwitchRoute,
  type TwitchRoute,
} from '../src/content/twitch-detector';

describe('extractChannelFromUrl', () => {
  it('extracts lowercase channel login for standard live channel URLs', () => {
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud')).toBe('shroud');
    expect(extractChannelFromUrl('https://twitch.tv/xqc')).toBe('xqc');
    expect(extractChannelFromUrl('https://m.twitch.tv/tarik')).toBe('tarik');
    expect(extractChannelFromUrl('https://www.twitch.tv/user_123')).toBe('user_123');
  });

  it('normalizes uppercase channel names and hostnames', () => {
    expect(extractChannelFromUrl('https://www.twitch.tv/SHROUD')).toBe('shroud');
    expect(extractChannelFromUrl('https://WWW.TWITCH.TV/KaiCenat')).toBe('kaicenat');
  });

  it('handles query parameters, hashes, and trailing slashes on live channel URLs', () => {
    expect(
      extractChannelFromUrl('https://www.twitch.tv/shroud?referrer=raid&tt_medium=live')
    ).toBe('shroud');
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud#chat')).toBe('shroud');
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud/')).toBe('shroud');
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud/?referrer=home')).toBe(
      'shroud'
    );
  });

  it('returns null for root and reserved Twitch routes', () => {
    expect(extractChannelFromUrl('https://www.twitch.tv/')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/directory')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/directory/following')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/videos/12345')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/clips/abcxyz')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/settings/profile')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/popout/shroud/chat')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/embed/shroud')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/drops')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/subscriptions')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/inventory')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/search?term=fps')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/login')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/turbo')).toBeNull();
  });

  it('returns null for multi-segment channel subpaths like videos, clips, about, schedule', () => {
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud/videos')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud/clips')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud/about')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/shroud/schedule')).toBeNull();
  });

  it('returns null for invalid channel characters, invalid lengths, or malformed URLs', () => {
    expect(extractChannelFromUrl('https://www.twitch.tv/a')).toBeNull();
    expect(
      extractChannelFromUrl('https://www.twitch.tv/abcdefghijklmnopqrstuvwxyz')
    ).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/invalid-name')).toBeNull();
    expect(extractChannelFromUrl('https://www.twitch.tv/user%20name')).toBeNull();
    expect(extractChannelFromUrl('not-a-valid-url')).toBeNull();
  });

  it('returns null for non-Twitch domains and unsupported protocols', () => {
    expect(extractChannelFromUrl('https://www.youtube.com/shroud')).toBeNull();
    expect(extractChannelFromUrl('https://evil-twitch.tv/shroud')).toBeNull();
    expect(extractChannelFromUrl('https://twitch.tv.example.com/shroud')).toBeNull();
    expect(extractChannelFromUrl('ftp://www.twitch.tv/shroud')).toBeNull();
  });
});

describe('getTwitchAuthTokenFromCookie', () => {
  it('returns undefined when cookie string is empty or missing auth-token', () => {
    expect(getTwitchAuthTokenFromCookie('')).toBeUndefined();
    expect(getTwitchAuthTokenFromCookie('twilight-user=abc; lang=it')).toBeUndefined();
    expect(getTwitchAuthTokenFromCookie('my-auth-token=secret')).toBeUndefined();
    expect(getTwitchAuthTokenFromCookie('auth-token=')).toBeUndefined();
  });

  it('extracts auth-token when it is the only cookie', () => {
    expect(getTwitchAuthTokenFromCookie('auth-token=abc123xyz')).toBe('abc123xyz');
  });

  it('extracts and decodes auth-token among multiple cookies', () => {
    const cookies =
      'unique_id=12345; auth-token=tok%3D123%2Fabc; persistent=true; language=en';
    expect(getTwitchAuthTokenFromCookie(cookies)).toBe('tok=123/abc');
  });

  it('falls back to document.cookie when no argument is provided', () => {
    document.cookie = 'other=1';
    expect(getTwitchAuthTokenFromCookie()).toBeUndefined();

    document.cookie = 'auth-token=live_cookie_token';
    expect(getTwitchAuthTokenFromCookie()).toBe('live_cookie_token');
  });
});

describe('watchTwitchNavigation', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
  });

  it('fires immediately, tracks SPA navigations without duplicate fires, and restores history on cleanup', () => {
    vi.useFakeTimers();

    // Set origin-compatible Twitch-like location? In jsdom default origin is http://localhost
    // Let's mock window.location via history or test URLs on twitch.tv by mocking location.href getter.
    let currentHref = 'https://www.twitch.tv/shroud';
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        get href() {
          return currentHref;
        },
      },
    });

    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    const changes: Array<string | null> = [];

    const stop = watchTwitchNavigation((ch) => {
      changes.push(ch);
    });

    expect(changes).toEqual(['shroud']);

    // Same channel with query param change -> should not fire
    currentHref = 'https://www.twitch.tv/shroud?referrer=raid';
    history.replaceState(null, '', '/shroud?referrer=raid');
    expect(changes).toEqual(['shroud']);

    // Navigate to directory -> should fire null
    currentHref = 'https://www.twitch.tv/directory';
    history.pushState(null, '', '/directory');
    expect(changes).toEqual(['shroud', null]);

    // Navigate to another channel via polling fallback without pushState
    currentHref = 'https://www.twitch.tv/summit1g';
    vi.advanceTimersByTime(850);
    expect(changes).toEqual(['shroud', null, 'summit1g']);

    // Navigate via popstate
    currentHref = 'https://www.twitch.tv/tarik';
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(changes).toEqual(['shroud', null, 'summit1g', 'tarik']);

    stop();

    expect(history.pushState).toBe(originalPushState);
    expect(history.replaceState).toBe(originalReplaceState);

    // No further calls after cleanup
    currentHref = 'https://www.twitch.tv/xqc';
    vi.advanceTimersByTime(1600);
    expect(changes).toEqual(['shroud', null, 'summit1g', 'tarik']);

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });
});

describe('parseTwitchTimestampParam', () => {
  it('parses h/m/s and raw second formats into integer seconds', () => {
    expect(parseTwitchTimestampParam('1h2m3s')).toBe(3723);
    expect(parseTwitchTimestampParam('45m10s')).toBe(2710);
    expect(parseTwitchTimestampParam('90s')).toBe(90);
    expect(parseTwitchTimestampParam('120')).toBe(120);
    expect(parseTwitchTimestampParam('2h')).toBe(7200);
    expect(parseTwitchTimestampParam('15m')).toBe(900);
    expect(parseTwitchTimestampParam('0h0m0s')).toBe(0);
    expect(parseTwitchTimestampParam(' 1H05M09S ')).toBe(3909);
  });

  it('returns 0 for null, empty, or invalid timestamp strings', () => {
    expect(parseTwitchTimestampParam(null)).toBe(0);
    expect(parseTwitchTimestampParam('')).toBe(0);
    expect(parseTwitchTimestampParam('   ')).toBe(0);
    expect(parseTwitchTimestampParam('-10')).toBe(0);
    expect(parseTwitchTimestampParam('abc')).toBe(0);
    expect(parseTwitchTimestampParam('1h2x')).toBe(0);
  });
});

describe('extractRouteFromUrl', () => {
  it('detects /videos/<digits> VOD routes with optional timestamp', () => {
    expect(extractRouteFromUrl('https://www.twitch.tv/videos/123456')).toEqual({
      kind: 'vod',
      vodId: '123456',
      startSeconds: 0,
    });
    expect(extractRouteFromUrl('https://twitch.tv/videos/987654321?t=45m10s')).toEqual({
      kind: 'vod',
      vodId: '987654321',
      startSeconds: 2710,
    });
    expect(extractRouteFromUrl('https://m.twitch.tv/videos/55555/?t=120')).toEqual({
      kind: 'vod',
      vodId: '55555',
      startSeconds: 120,
    });
  });

  it('detects /<channel>/video/<digits> VOD routes with timestamp', () => {
    expect(
      extractRouteFromUrl('https://www.twitch.tv/shroud/video/123456?t=1h2m3s')
    ).toEqual({
      kind: 'vod',
      vodId: '123456',
      startSeconds: 3723,
    });
  });

  it('detects live channel routes and returns none for reserved/non-Twitch URLs', () => {
    expect(extractRouteFromUrl('https://www.twitch.tv/shroud')).toEqual({
      kind: 'live',
      channel: 'shroud',
    });
    expect(extractRouteFromUrl('https://www.twitch.tv/directory')).toEqual({
      kind: 'none',
    });
    expect(extractRouteFromUrl('https://www.twitch.tv/videos/notanumber')).toEqual({
      kind: 'none',
    });
    expect(extractRouteFromUrl('https://www.twitch.tv/directory/video/123456')).toEqual({
      kind: 'none',
    });
    expect(extractRouteFromUrl('https://www.youtube.com/videos/123456')).toEqual({
      kind: 'none',
    });
    expect(extractRouteFromUrl('ftp://www.twitch.tv/videos/123456')).toEqual({
      kind: 'none',
    });
  });
});

describe('watchTwitchRoute', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
  });

  it('fires immediately, tracks live/vod/none transitions by serialized key, and cleans up', () => {
    vi.useFakeTimers();

    let currentHref = 'https://www.twitch.tv/shroud';
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        get href() {
          return currentHref;
        },
      },
    });

    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    const routes: TwitchRoute[] = [];

    const stop = watchTwitchRoute((route) => {
      routes.push(route);
    });

    expect(routes).toEqual([{ kind: 'live', channel: 'shroud' }]);

    // Navigate to a VOD via pushState
    currentHref = 'https://www.twitch.tv/videos/123456?t=90s';
    history.pushState(null, '', '/videos/123456?t=90s');
    expect(routes).toEqual([
      { kind: 'live', channel: 'shroud' },
      { kind: 'vod', vodId: '123456', startSeconds: 90 },
    ]);

    // Timestamp-only change on the same VOD -> serialized key `vod:123456` unchanged
    currentHref = 'https://www.twitch.tv/videos/123456?t=120s';
    history.replaceState(null, '', '/videos/123456?t=120s');
    expect(routes).toHaveLength(2);

    // Different VOD via polling fallback
    currentHref = 'https://www.twitch.tv/shroud/video/999999?t=1h2m3s';
    vi.advanceTimersByTime(850);
    expect(routes).toEqual([
      { kind: 'live', channel: 'shroud' },
      { kind: 'vod', vodId: '123456', startSeconds: 90 },
      { kind: 'vod', vodId: '999999', startSeconds: 3723 },
    ]);

    // Reserved route via popstate -> kind: 'none'
    currentHref = 'https://www.twitch.tv/directory';
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(routes).toEqual([
      { kind: 'live', channel: 'shroud' },
      { kind: 'vod', vodId: '123456', startSeconds: 90 },
      { kind: 'vod', vodId: '999999', startSeconds: 3723 },
      { kind: 'none' },
    ]);

    stop();

    expect(history.pushState).toBe(originalPushState);
    expect(history.replaceState).toBe(originalReplaceState);

    currentHref = 'https://www.twitch.tv/tarik';
    vi.advanceTimersByTime(1600);
    expect(routes).toHaveLength(4);

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });
});
