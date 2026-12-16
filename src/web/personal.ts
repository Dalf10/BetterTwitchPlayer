import { sortCategoryVideos, type CategoryMediaSort } from './categories';
import { byId, button } from './shell';
import {
  createEmptyState,
  createMediaCardSkeletonGrid,
  createProfileSkeleton,
  setButtonLoading,
} from './skeletons';
import {
  fetchMedia,
  fetchProfiles,
  type ChannelProfile,
  type HelixGameItem,
  type HelixStreamItem,
  type HelixVideoItem,
} from './twitch-client';

const key = 'btp_watch_seconds';
// The mini player can still be active while the user visits Home or clears history.
const activeTimers = new Set<{ flush: () => void; discard: () => void }>();
const validLogin = /^\w{1,25}$/;

export type ProfileTab = 'info' | 'archive' | 'highlight' | 'clips';

export interface ProfileCallbacks {
  renderVideo?: (video: HelixVideoItem, isClip?: boolean) => HTMLElement;
  onWatchLive?: (channel: string) => void;
  onSelectCategory?: (game: HelixGameItem) => void;
  onRetryLive?: (channel: string) => void;
  standalone?: boolean;
  isOffline?: boolean;
}

function totals(): Record<string, number> {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '{}');
    return Object.fromEntries(
      Object.entries(data).filter(
        ([login, n]) =>
          validLogin.test(login) && typeof n === 'number' && Number.isFinite(n) && n > 0
      )
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

export function clearWatchTime() {
  for (const timer of activeTimers) timer.discard();
  try {
    localStorage.removeItem(key);
  } catch {
    /* private browsing */
  }
}

export function trackPlayback(video: HTMLVideoElement, channel: string) {
  const login = channel.toLowerCase();
  if (!validLogin.test(login)) return () => {};
  let last = performance.now();
  let pending = 0;
  const canPlay = () => !video.paused && !video.seeking && !video.ended && video.readyState >= 3;
  let playing = canPlay();
  function sample(flush = false) {
    const now = performance.now();
    if (playing) pending += Math.min(5, (now - last) / 1000);
    last = now;
    if (pending >= 15 || (flush && pending > 0)) {
      const counts = new Map(Object.entries(totals()));
      counts.set(login, (counts.get(login) ?? 0) + pending);
      const ranked = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 100);
      try {
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(ranked)));
      } catch {
        /* optional */
      }
      pending = 0;
    }
  }
  const start = () => {
    sample();
    playing = true;
  };
  const stop = () => {
    sample(true);
    playing = false;
  };
  const tick = () => sample();
  const flush = () => sample(true);
  const resumeAfterSeek = () => {
    if (canPlay()) start();
  };
  const timer = {
    flush,
    discard() {
      pending = 0;
      last = performance.now();
    },
  };
  activeTimers.add(timer);
  const onStorage = (event: StorageEvent) => {
    if ((event.key === key || event.key === null) && event.newValue === null) timer.discard();
  };
  const interruptions = ['pause', 'waiting', 'seeking', 'ended', 'emptied', 'error'];
  for (const event of interruptions) video.addEventListener(event, stop);
  video.addEventListener('playing', start);
  video.addEventListener('seeked', resumeAfterSeek);
  video.addEventListener('timeupdate', tick);
  window.addEventListener('pagehide', flush);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', flush);
  return () => {
    stop();
    activeTimers.delete(timer);
    for (const event of interruptions) video.removeEventListener(event, stop);
    video.removeEventListener('playing', start);
    video.removeEventListener('seeked', resumeAfterSeek);
    video.removeEventListener('timeupdate', tick);
    window.removeEventListener('pagehide', flush);
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', flush);
  };
}

function avatar(el: HTMLElement, name: string, url?: string) {
  el.textContent = name.slice(0, 2).toUpperCase();
  if (!url?.startsWith('https://')) return;
  const image = new Image();
  image.alt = '';
  image.onerror = () => {
    if (image.parentNode === el) el.textContent = name.slice(0, 2).toUpperCase();
  };
  image.src = url;
  el.replaceChildren(image);
}

function label(tag: string, text: string) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function formatJoinedDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  try {
    return new Intl.DateTimeFormat('it-IT', { month: 'short', year: 'numeric' }).format(
      new Date(ts)
    );
  } catch {
    return '';
  }
}

let profileSeq = 0;
let profileAbort: AbortController | undefined;
let avatarSeq = 0;

export async function loadChannelAvatar(login = '', online: HelixStreamItem[] = []) {
  const seq = ++avatarSeq;
  const icon = document.getElementById('channel-avatar');
  if (!icon) return;
  login = login.toLowerCase();
  icon.hidden = !validLogin.test(login);
  if (icon.hidden) {
    icon.replaceChildren();
    return;
  }
  const known = online.find((s) => s.userLogin === login);
  avatar(icon, login, known?.profileImageUrl);
  if (known?.profileImageUrl) return;
  const [user] = await fetchProfiles([login]).catch(() => []);
  if (!user || seq !== avatarSeq || user.login !== login) return;
  avatar(icon, user.name, user.avatar);
}

export async function showProfile(
  login = '',
  online: HelixStreamItem[] = [],
  callbacks?: ProfileCallbacks
) {
  const seq = ++profileSeq;
  profileAbort?.abort();
  profileAbort = new AbortController();
  const signal = profileAbort.signal;

  const area = byId('channel-profile');
  const icon = byId('channel-avatar');
  login = login.toLowerCase();
  area.hidden = icon.hidden = !validLogin.test(login);
  area.classList.remove('is-rich', 'has-banner');
  if (area.hidden) {
    area.replaceChildren();
    icon.replaceChildren();
    return;
  }

  const known = online.find((s) => s.userLogin === login);
  avatar(icon, login, known?.profileImageUrl);
  const title = label('h2', known?.userName || login);
  const link = document.createElement('a');
  link.href = 'https://www.twitch.tv/' + encodeURIComponent(login) + '/about';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Profilo Twitch ↗';
  if (callbacks?.standalone) {
    area.classList.add('is-rich');
    area.replaceChildren(createProfileSkeleton());
  } else {
    area.replaceChildren(label('small', 'Profilo del canale'), title, link);
  }

  const [user] = await fetchProfiles([login], Boolean(callbacks), signal).catch(() => []);
  if (!user || seq !== profileSeq || user.login !== login) return;

  avatar(icon, user.name, user.avatar || known?.profileImageUrl);
  title.textContent = user.name;
  if (user.type) {
    title.append(label('span', user.type === 'partner' ? 'Partner' : 'Affiliato'));
  }

  // If no rich callbacks/id are present (e.g., lightweight unit test DOM), render simple card.
  if (!callbacks?.renderVideo || !user.id) {
    if (user.bio) link.before(label('p', user.bio));
    const tags = document.createElement('div');
    tags.className = 'btp-prof-tags';
    for (const tag of [user.game, ...user.tags].filter(Boolean).slice(0, 6)) {
      tags.append(label('span', tag!));
    }
    if (tags.childElementCount) link.before(tags);
    return;
  }

  renderRichProfile(area, user, known, link, callbacks, () => seq === profileSeq, signal);
}

function renderRichProfile(
  area: HTMLElement,
  user: ChannelProfile,
  known: HelixStreamItem | undefined,
  link: HTMLAnchorElement,
  callbacks: ProfileCallbacks,
  isCurrent: () => boolean,
  signal: AbortSignal
): void {
  area.classList.add('is-rich');

  const hasBanner = Boolean(user.banner && user.banner.startsWith('https://'));
  area.classList.toggle('has-banner', hasBanner || Boolean(callbacks.standalone));

  const fragment = document.createDocumentFragment();
  if (hasBanner || callbacks.standalone) {
    const bannerEl = document.createElement('div');
    bannerEl.className = 'btp-prof-banner';
    if (hasBanner) {
      bannerEl.style.backgroundImage = `url("${user.banner}")`;
    }
    fragment.appendChild(bannerEl);
  }

  const body = document.createElement('div');
  body.className = 'btp-prof-body';

  const header = document.createElement('div');
  header.className = 'btp-prof-header';

  const identity = document.createElement('div');
  identity.className = 'btp-prof-identity';

  const bigAvatar = document.createElement('div');
  bigAvatar.className = 'btp-prof-avatar';
  avatar(bigAvatar, user.name || user.login, user.avatar || known?.profileImageUrl);

  const titleCol = document.createElement('div');
  titleCol.className = 'btp-prof-title-col';

  const eyebrowRow = document.createElement('div');
  eyebrowRow.className = 'btp-prof-eyebrow-row';
  eyebrowRow.appendChild(label('small', 'Profilo del canale'));

  const liveStream = callbacks.isOffline ? null : user.live || known || null;
  const statusPill = label('span', liveStream ? 'In diretta' : 'Offline');
  statusPill.className = liveStream ? 'btp-prof-status is-live' : 'btp-prof-status';
  eyebrowRow.appendChild(statusPill);

  const displayH2 = label('h2', user.name || user.login);
  if (user.type) {
    const badge = label('span', user.type === 'partner' ? 'Partner' : 'Affiliato');
    badge.className = 'btp-prof-badge';
    displayH2.append(badge);
  }

  const joined = formatJoinedDate(user.joined);
  const submeta = label(
    'span',
    joined ? `@${user.login} · Su Twitch dal ${joined}` : `@${user.login}`
  );
  submeta.className = 'btp-prof-submeta';

  titleCol.append(eyebrowRow, displayH2, submeta);
  identity.append(bigAvatar, titleCol);

  const actions = document.createElement('div');
  actions.className = 'btp-prof-actions';
  if (callbacks.onRetryLive && !liveStream) {
    const retryBtn = button('Riprova live', () => callbacks.onRetryLive?.(user.login));
    retryBtn.className = 'btp-btn-secondary';
    actions.appendChild(retryBtn);
  }
  if (user.game && user.gameId && callbacks.onSelectCategory) {
    const gameBtn = button(user.game, () => {
      callbacks.onSelectCategory?.({
        id: user.gameId!,
        name: user.game!,
        boxArtUrl: '',
        igdbId: '',
      });
    });
    gameBtn.className = 'btp-prof-cat-chip';
    actions.appendChild(gameBtn);
  }
  actions.appendChild(link);
  header.append(identity, actions);

  const tabsEl = document.createElement('div');
  tabsEl.className = 'btp-prof-tabs';
  tabsEl.setAttribute('role', 'tablist');

  const panelEl = document.createElement('div');
  panelEl.className = 'btp-prof-panel';

  let activeTab: ProfileTab = 'info';
  let mediaSort: CategoryMediaSort = 'time';
  let mediaPeriod = 'all';
  let mediaItems: HelixVideoItem[] = [];
  let mediaCursor: string | undefined;
  let mediaSeq = 0;

  const tabs: Array<[ProfileTab, string]> = [
    ['info', 'Info'],
    ['archive', 'VOD'],
    ['highlight', 'Highlight'],
    ['clips', 'Clip'],
  ];

  const tabBtns = new Map<ProfileTab, HTMLButtonElement>();
  for (const [keyTab, text] of tabs) {
    const btn = button(text, () => {
      if (activeTab === keyTab) return;
      activeTab = keyTab;
      if (activeTab === 'clips' && mediaSort === 'trending') {
        mediaSort = 'views';
      }
      syncTabButtons();
      renderPanel();
    });
    btn.setAttribute('role', 'tab');
    tabBtns.set(keyTab, btn);
    tabsEl.appendChild(btn);
  }

  function syncTabButtons() {
    for (const [k, b] of tabBtns) {
      const selected = k === activeTab;
      b.classList.toggle('is-active', selected);
      b.setAttribute('aria-selected', String(selected));
    }
  }

  function renderOverview() {
    const overview = document.createElement('div');
    overview.className = 'btp-prof-overview';

    if (liveStream) {
      const liveBox = document.createElement('div');
      liveBox.className = 'btp-prof-live-box';
      if (liveStream.thumbnailUrl?.startsWith('https://')) {
        const thumb = document.createElement('img');
        thumb.className = 'btp-prof-live-thumb';
        thumb.src = liveStream.thumbnailUrl;
        thumb.alt = liveStream.title || user.name;
        liveBox.appendChild(thumb);
      }
      const copy = document.createElement('div');
      copy.className = 'btp-prof-live-copy';
      copy.appendChild(label('strong', liveStream.title || `${user.name} è in diretta`));
      const metaText = [
        liveStream.gameName,
        `${liveStream.viewerCount.toLocaleString('it-IT')} spettatori`,
      ]
        .filter(Boolean)
        .join(' · ');
      if (metaText) copy.appendChild(label('span', metaText));
      liveBox.appendChild(copy);
      if (callbacks.onWatchLive) {
        const watchBtn = button('Guarda diretta', () => callbacks.onWatchLive?.(user.login));
        watchBtn.className = 'btp-btn-primary';
        liveBox.appendChild(watchBtn);
      }
      overview.appendChild(liveBox);
    }

    if (user.bio) {
      overview.appendChild(label('p', user.bio));
    } else {
      const noBio = label('p', 'Nessuna descrizione pubblica inserita dallo streamer.');
      overview.appendChild(noBio);
    }

    const tags = document.createElement('div');
    tags.className = 'btp-prof-tags';
    for (const tag of [user.game, ...user.tags].filter(Boolean).slice(0, 10)) {
      const span = label('span', tag!);
      span.className = 'btp-prof-tag';
      tags.append(span);
    }
    if (tags.childElementCount) {
      overview.appendChild(tags);
    }
    panelEl.replaceChildren(overview);
  }

  async function renderMediaTab(after?: string) {
    const reqId = ++mediaSeq;
    const isClip = activeTab === 'clips';
    const isAppend = Boolean(after);

    if (!isAppend) {
      mediaItems = [];
      mediaCursor = undefined;

      const bar = document.createElement('div');
      bar.className = 'btp-prof-media-bar';

      const sortSel = document.createElement('select');
      sortSel.className = 'btp-dir-select';
      sortSel.setAttribute('aria-label', 'Ordina contenuti canale');
      const sortOpts: Array<[CategoryMediaSort, string]> = [
        ['time', 'Più recenti'],
        ['views', 'Più visti'],
        ...(isClip ? [] : ([['trending', 'In tendenza']] as Array<[CategoryMediaSort, string]>)),
        ['duration-desc', 'Durata maggiore'],
        ['duration-asc', 'Durata minore'],
      ];
      for (const [val, text] of sortOpts) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        if (val === mediaSort) opt.selected = true;
        sortSel.appendChild(opt);
      }
      sortSel.addEventListener('change', () => {
        const next = sortSel.value as CategoryMediaSort;
        const prevSrv = mediaSort === 'views' || mediaSort === 'trending' ? mediaSort : 'time';
        const nextSrv = next === 'views' || next === 'trending' ? next : 'time';
        mediaSort = next;
        if (prevSrv !== nextSrv && !isClip) {
          void renderMediaTab();
        } else {
          drawMediaGrid();
        }
      });

      const periodSel = document.createElement('select');
      periodSel.className = 'btp-dir-select';
      periodSel.setAttribute('aria-label', 'Periodo contenuti canale');
      for (const [val, text] of [
        ['all', 'Sempre'],
        ['1', 'Ultime 24h'],
        ['7', 'Ultimi 7 giorni'],
        ['30', 'Ultimi 30 giorni'],
      ]) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        if (val === mediaPeriod) opt.selected = true;
        periodSel.appendChild(opt);
      }
      periodSel.addEventListener('change', () => {
        mediaPeriod = periodSel.value;
        void renderMediaTab();
      });

      bar.append(sortSel, periodSel);

      const grid = document.createElement('div');
      grid.className = 'btp-prof-media-grid';
      grid.appendChild(createMediaCardSkeletonGrid(8));

      const emptyWrap = document.createElement('div');
      emptyWrap.className = 'btp-prof-empty-wrap';
      emptyWrap.hidden = true;

      const moreWrap = document.createElement('div');
      moreWrap.className = 'btp-prof-more-wrap';
      const moreBtn = button('Carica altri', () => {
        if (mediaCursor) void renderMediaTab(mediaCursor);
      });
      moreBtn.className = 'btp-btn-secondary btp-dir-more-btn';
      moreBtn.hidden = true;
      moreWrap.appendChild(moreBtn);

      panelEl.replaceChildren(bar, emptyWrap, grid, moreWrap);
    }

    const emptyWrap = panelEl.querySelector<HTMLElement>('.btp-prof-empty-wrap');
    const moreBtn = panelEl.querySelector<HTMLButtonElement>('.btp-dir-more-btn');
    if (isAppend && moreBtn) {
      setButtonLoading(moreBtn, true, 'Carica altri');
    }

    function drawMediaGrid() {
      const grid = panelEl.querySelector<HTMLElement>('.btp-prof-media-grid');
      const status = panelEl.querySelector<HTMLElement>('.btp-prof-empty-wrap');
      const nextBtn = panelEl.querySelector<HTMLButtonElement>('.btp-dir-more-btn');
      if (!grid || !status) return;
      const sorted = sortCategoryVideos(mediaItems, mediaSort);
      if (sorted.length === 0) {
        grid.replaceChildren();
        status.replaceChildren(
          createEmptyState(
            isClip ? 'Nessuna clip disponibile' : 'Nessun contenuto disponibile',
            isClip
              ? 'Nessuna clip trovata per il periodo selezionato.'
              : 'Lo streamer non ha contenuti in questa sezione.',
            'video'
          )
        );
        status.hidden = false;
      } else {
        status.hidden = true;
        status.replaceChildren();
        grid.replaceChildren(...sorted.map((v) => callbacks.renderVideo!(v, isClip)));
      }
      if (nextBtn) {
        nextBtn.hidden = !mediaCursor;
        setButtonLoading(nextBtn, false, 'Carica altri');
      }
    }

    try {
      const serverOrder =
        mediaSort === 'views' || mediaSort === 'trending' ? mediaSort : 'time';
      const page = await fetchMedia(
        {
          broadcaster_id: user.id!,
          kind: activeTab,
          order: serverOrder,
          period: mediaPeriod,
          ...(after ? { after } : {}),
        },
        signal
      );
      if (!isCurrent() || reqId !== mediaSeq) return;
      mediaItems = isAppend ? [...mediaItems, ...page.videos] : page.videos;
      mediaCursor = page.cursor;
      drawMediaGrid();
    } catch (err) {
      if (!isCurrent() || reqId !== mediaSeq || (err as Error)?.name === 'AbortError') return;
      const grid = panelEl.querySelector<HTMLElement>('.btp-prof-media-grid');
      if (!isAppend) grid?.replaceChildren();
      if (emptyWrap) {
        emptyWrap.hidden = false;
        const msg =
          err instanceof Error ? err.message : 'Impossibile caricare i contenuti del canale.';
        emptyWrap.replaceChildren(createEmptyState('Errore caricamento', msg, 'video'));
      }
      if (moreBtn) {
        setButtonLoading(moreBtn, false, 'Carica altri');
      }
    }
  }

  function renderPanel() {
    if (activeTab === 'info') renderOverview();
    else void renderMediaTab();
  }

  syncTabButtons();
  renderPanel();
  body.append(header, tabsEl, panelEl);
  fragment.appendChild(body);
  area.replaceChildren(fragment);
}

export function preferredChannels(recent: string[]) {
  for (const timer of activeTimers) timer.flush();
  const counts = totals();
  const ranked = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  const fallback = recent
    .map((login) => login.toLowerCase())
    .filter((login) => validLogin.test(login));
  return { logins: [...new Set(ranked.length ? ranked : fallback)].slice(0, 8), counts };
}

export function favorites(
  logins: string[],
  counts: Record<string, number>,
  profiles: ChannelProfile[],
  followed: HelixStreamItem[],
  launch: (login: string) => void
) {
  const area = byId('favorites');
  area.hidden = !logins.length;
  area.querySelector('h2')!.textContent = Object.keys(counts).length
    ? 'I più guardati'
    : 'Visti di recente';
  const list = area.querySelector('div')!;
  list.replaceChildren();
  for (const login of logins) {
    const profile = profiles.find((p) => p.login === login);
    const live = followed.find((s) => s.userLogin === login);
    const name = profile?.name || live?.userName || login;
    const b = button('', () => launch(login));
    const icon = document.createElement('strong');
    avatar(icon, name, profile?.avatar || live?.profileImageUrl);
    const minutes = Math.floor(counts[login] / 60);
    const caption = minutes
      ? (minutes >= 60 ? Math.floor(minutes / 60) + ' h ' : '') + (minutes % 60) + ' min'
      : live
        ? 'In diretta'
        : profile?.game || 'Canale';
    b.classList.toggle('online', !!live);
    b.append(icon, label('b', name), label('small', caption));
    list.append(b);
  }
}
