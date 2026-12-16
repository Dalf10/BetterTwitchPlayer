// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearWatchTime, loadChannelAvatar, preferredChannels, showProfile, trackPlayback } from './personal';
import { fetchMedia, fetchProfiles, type ChannelProfile } from './twitch-client';

vi.mock('./twitch-client', () => ({ fetchProfiles: vi.fn(), fetchMedia: vi.fn() }));

afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function player(channel: string) {
  const video = document.createElement('video');
  const stop = trackPlayback(video,channel);
  const emit = (event: string) => video.dispatchEvent(new Event(event));
  emit('playing');
  return {emit,stop};
}

it('ranks actual playback across sessions, excluding pauses, buffering and seeks', () => {
  let now = 0;
  vi.spyOn(performance,'now').mockImplementation(() => now);
  const first = player('Alice');
  for (const event of ['pause','waiting','seeking']) {
    now += 1000;
    first.emit(event);
    now += 10000;
    first.emit('timeupdate');
    first.emit('playing');
  }
  first.stop();
  const second = player('bob');
  now += 4000;
  second.stop();
  const mini = player('ALICE');
  now += 2000;
  expect(preferredChannels(['bob'])).toEqual({logins:['alice','bob'],counts:{alice:5,bob:4}});
  mini.stop();
});

it('clears pending mini player time and unregisters a stopped timer', () => {
  let now = 0;
  vi.spyOn(performance,'now').mockImplementation(() => now);
  const mini = player('demo');
  now += 2000;
  mini.emit('timeupdate');
  clearWatchTime();
  now += 1000;
  mini.stop();
  mini.emit('playing');
  now += 4000;
  expect(preferredChannels([]).counts).toEqual({demo:1});
  clearWatchTime();
  expect(preferredChannels(['A','a','bad/id','B']).logins).toEqual(['a','b']);
});

it('keeps the active profile when the previous channel responds late and escapes Twitch text', async () => {
  document.body.innerHTML = '<button id="channel-avatar"></button><section id="channel-profile"></section>';
  const profile: ChannelProfile = {
    login:'bob',name:'Bob',bio:'<b>Hello</b>',avatar:'https://example.test/avatar',
    tags:['Indie'],type:'partner',game:'Game'
  };
  let finish!: (value: ChannelProfile[]) => void;
  vi.mocked(fetchProfiles).mockReturnValueOnce(new Promise(resolve => {finish = resolve;}))
    .mockResolvedValueOnce([profile]);
  const old = showProfile('alice');
  await showProfile('BOB');
  finish([{...profile,login:'alice',name:'Alice',avatar:'https://example.test/old'}]);
  await old;
  const area = document.getElementById('channel-profile')!;
  expect(area.textContent).toContain('Bob');
  expect(area.textContent).toContain('<b>Hello</b>');
  expect(area.querySelector('b')).toBeNull();
  expect(area.querySelector('a')?.href).toBe('https://www.twitch.tv/bob/about');
  expect(document.querySelector('img')?.src).toBe(profile.avatar);
  await showProfile();
  expect(area.hidden).toBe(true);
  expect(area.textContent).toBe('');
});

it('renders rich Twitch-style profile with banner, tabs (Info, VOD, Highlight, Clip) and fetches media', async () => {
  document.body.innerHTML = '<button id="channel-avatar"></button><section id="channel-profile"></section>';
  const profile: ChannelProfile = {
    id: '42',
    login: 'bob',
    name: 'BobTV',
    bio: 'Streaming games daily',
    avatar: 'https://example.test/avatar.png',
    banner: 'https://example.test/banner.jpg',
    joined: '2020-05-10T10:00:00Z',
    tags: ['Italiano', 'RPG'],
    type: 'partner',
    gameId: '509658',
    game: 'Just Chatting',
  };
  vi.mocked(fetchProfiles).mockResolvedValueOnce([profile]);
  vi.mocked(fetchMedia).mockResolvedValueOnce({
    videos: [
      {
        id: 'clip1',
        userId: '42',
        userLogin: 'bob',
        userName: 'BobTV',
        title: 'Best moment',
        createdAt: '2026-01-01T00:00:00Z',
        publishedAt: '2026-01-01T00:00:00Z',
        url: 'https://clips.twitch.tv/clip1',
        thumbnailUrl: '',
        viewCount: 999,
        duration: '25s',
      },
    ],
  });

  await showProfile('bob', [], {
    renderVideo: (v, isClip) => {
      const btn = document.createElement('button');
      btn.dataset.mediaId = v.id;
      btn.dataset.isClip = String(Boolean(isClip));
      return btn;
    },
    onWatchLive: vi.fn(),
    onSelectCategory: vi.fn(),
  });

  const area = document.getElementById('channel-profile')!;
  expect(area.classList.contains('is-rich')).toBe(true);
  expect(area.querySelector('.btp-prof-banner')).not.toBeNull();
  expect(area.textContent).toContain('BobTV');
  expect(area.textContent).toContain('@bob');

  const clipTab = Array.from(area.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
    (b) => b.textContent === 'Clip'
  )!;
  clipTab.click();

  await vi.waitFor(() => {
    expect(area.querySelector('[data-media-id="clip1"][data-is-clip="true"]')).not.toBeNull();
  });
  expect(fetchMedia).toHaveBeenCalledWith(
    expect.objectContaining({ broadcaster_id: '42', kind: 'clips' }),
    expect.anything()
  );
});

it('populates channel avatar for live stream info without opening #channel-profile', async () => {
  document.body.innerHTML = '<button id="channel-avatar" hidden></button><section id="channel-profile" hidden></section>';
  vi.mocked(fetchProfiles).mockResolvedValueOnce([
    {
      login: 'alice',
      name: 'Alice',
      bio: '',
      avatar: 'https://example.test/alice.png',
      tags: [],
      type: '',
    },
  ]);

  await loadChannelAvatar('alice', []);
  const icon = document.getElementById('channel-avatar')!;
  const area = document.getElementById('channel-profile')!;
  expect(icon.hidden).toBe(false);
  expect(icon.querySelector('img')?.src).toBe('https://example.test/alice.png');
  expect(area.hidden).toBe(true);
});
