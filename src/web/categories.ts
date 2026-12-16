import { ordered } from './search-order';
import { button } from './shell';
import {
  fetchMedia,
  fetchTopGamesPage,
  fetchTopStreamsPage,
  type HelixGameItem,
  type HelixStreamItem,
  type HelixVideoItem,
} from './twitch-client';

export type CategoryListOrder = 'popular' | 'name-asc' | 'name-desc';
export type CategoryMediaTab = 'live' | 'archive' | 'highlight' | 'clips';
export type CategoryMediaSort = 'time' | 'views' | 'trending' | 'duration-desc' | 'duration-asc';

export interface DirectoryHooks {
  stream: (stream: HelixStreamItem) => HTMLElement;
  game: (game: HelixGameItem) => HTMLElement;
  video: (video: HelixVideoItem, clip?: boolean) => HTMLElement;
  close: () => void;
  status: (text: string | null, error?: boolean) => void;
}

export function parseDurationToSeconds(raw: string): number {
  if (!raw) return 0;
  let total = 0;
  const h = /(\d+)h/i.exec(raw);
  const m = /(\d+)m/i.exec(raw);
  const s = /(\d+)s/i.exec(raw);
  if (h) total += Number(h[1]) * 3600;
  if (m) total += Number(m[1]) * 60;
  if (s) total += Number(s[1]);
  if (total === 0 && /^\d+$/.test(raw.trim())) {
    total = Number(raw.trim());
  }
  return Number.isFinite(total) ? total : 0;
}

export function sortGames(games: HelixGameItem[], order: CategoryListOrder): HelixGameItem[] {
  if (order === 'popular') return [...games];
  return [...games].sort((a, b) => {
    const cmp = a.name.localeCompare(b.name, 'it', { sensitivity: 'base' });
    return order === 'name-desc' ? -cmp : cmp;
  });
}

export function filterGames(games: HelixGameItem[], query: string): HelixGameItem[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return games;
  return games.filter((g) => g.name.toLowerCase().includes(clean));
}

export function sortCategoryVideos(
  videos: HelixVideoItem[],
  order: CategoryMediaSort
): HelixVideoItem[] {
  if (order === 'duration-desc') {
    return [...videos].sort(
      (a, b) => parseDurationToSeconds(b.duration) - parseDurationToSeconds(a.duration)
    );
  }
  if (order === 'duration-asc') {
    return [...videos].sort(
      (a, b) => parseDurationToSeconds(a.duration) - parseDurationToSeconds(b.duration)
    );
  }
  if (order === 'views') {
    return [...videos].sort((a, b) => b.viewCount - a.viewCount);
  }
  return [...videos];
}

function makeSelect(
  label: string,
  options: Array<[string, string]>,
  initial: string,
  onChange: (value: string) => void
): HTMLSelectElement {
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  select.className = 'btp-dir-select';
  for (const [value, text] of options) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    if (value === initial) opt.selected = true;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => onChange(select.value));
  return select;
}

export function mountDirectory(
  category: HelixGameItem | null,
  host: HTMLElement,
  hooks: DirectoryHooks
): () => void {
  let disposed = false;
  let controller = new AbortController();
  let searchTimer = 0;

  const resetController = () => {
    controller.abort();
    controller = new AbortController();
    return controller.signal;
  };

  const shell = document.createElement('div');
  shell.className = 'btp-dir-shell';
  host.replaceChildren(shell);

  if (!category) {
    mountGamesDirectory(shell, hooks, () => disposed, resetController, (id) => {
      clearTimeout(searchTimer);
      searchTimer = id;
    });
  } else {
    mountCategoryDetail(category, shell, hooks, () => disposed, resetController);
  }

  return () => {
    disposed = true;
    clearTimeout(searchTimer);
    controller.abort();
  };
}

function mountGamesDirectory(
  shell: HTMLElement,
  hooks: DirectoryHooks,
  isDisposed: () => boolean,
  nextSignal: () => AbortSignal,
  setTimer: (id: number) => void
): void {
  let loadedGames: HelixGameItem[] = [];
  let cursor: string | undefined;
  let currentQuery = '';
  let currentOrder: CategoryListOrder = 'popular';
  let requestSeq = 0;

  const toolbar = document.createElement('div');
  toolbar.className = 'btp-dir-toolbar';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'btp-dir-search';
  searchInput.placeholder = 'Filtra o cerca una categoria...';
  searchInput.setAttribute('aria-label', 'Cerca categoria');

  const orderSelect = makeSelect(
    'Ordina categorie',
    [
      ['popular', 'Popolarità Twitch'],
      ['name-asc', 'Nome A–Z'],
      ['name-desc', 'Nome Z–A'],
    ],
    currentOrder,
    (value) => {
      currentOrder = value as CategoryListOrder;
      renderGames();
    }
  );

  toolbar.append(searchInput, orderSelect);

  const grid = document.createElement('div');
  grid.className = 'btp-dir-games-grid';

  const footer = document.createElement('div');
  footer.className = 'btp-dir-footer';
  const loadMoreBtn = button('Carica altre categorie', () => {
    if (cursor) void loadPage(cursor);
  });
  loadMoreBtn.className = 'btp-btn-secondary btp-dir-more-btn';
  loadMoreBtn.hidden = true;
  footer.appendChild(loadMoreBtn);

  shell.append(toolbar, grid, footer);

  function renderGames(): void {
    const visible = sortGames(filterGames(loadedGames, currentQuery), currentOrder);
    grid.replaceChildren(...visible.map((g) => hooks.game(g)));
    loadMoreBtn.hidden = !cursor;
    if (visible.length === 0 && loadedGames.length > 0) {
      hooks.status(`Nessuna categoria trovata per "${currentQuery.trim()}".`);
    } else if (loadedGames.length > 0) {
      hooks.status(null);
    }
  }

  async function loadPage(after?: string): Promise<void> {
    const seq = ++requestSeq;
    const signal = nextSignal();
    const isAppend = Boolean(after);
    if (!isAppend) {
      hooks.status('Caricamento categorie Twitch...');
      loadMoreBtn.hidden = true;
    } else {
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = 'Caricamento...';
    }
    try {
      const page = await fetchTopGamesPage(
        {
          first: 36,
          query: currentQuery.trim() || undefined,
          after,
        },
        signal
      );
      if (isDisposed() || seq !== requestSeq) return;
      loadedGames = isAppend ? [...loadedGames, ...page.games] : page.games;
      cursor = page.cursor;
      if (loadedGames.length === 0) {
        grid.replaceChildren();
        hooks.status(
          currentQuery.trim()
            ? `Nessuna categoria trovata per "${currentQuery.trim()}".`
            : 'Nessuna categoria disponibile al momento.'
        );
        loadMoreBtn.hidden = true;
        return;
      }
      renderGames();
    } catch (err) {
      if (isDisposed() || seq !== requestSeq || (err as Error)?.name === 'AbortError') return;
      hooks.status(err instanceof Error ? err.message : 'Errore caricamento categorie.', true);
    } finally {
      loadMoreBtn.disabled = false;
      loadMoreBtn.textContent = 'Carica altre categorie';
    }
  }

  searchInput.addEventListener('input', () => {
    currentQuery = searchInput.value;
    renderGames();
    const q = currentQuery.trim();
    const id = window.setTimeout(() => {
      if (q.length === 0 || q.length >= 2) {
        void loadPage();
      }
    }, 260);
    setTimer(id);
  });

  void loadPage();
}

function mountCategoryDetail(
  category: HelixGameItem,
  shell: HTMLElement,
  hooks: DirectoryHooks,
  isDisposed: () => boolean,
  nextSignal: () => AbortSignal
): void {
  let activeTab: CategoryMediaTab = 'live';
  let liveLanguage = '';
  let liveOrder = 'default';
  let mediaSort: CategoryMediaSort = 'time';
  let mediaPeriod = 'all';
  let liveItems: HelixStreamItem[] = [];
  let mediaItems: HelixVideoItem[] = [];
  let cursor: string | undefined;
  let requestSeq = 0;

  const hero = document.createElement('div');
  hero.className = 'btp-dir-hero';

  const backBtn = button('← Tutte le categorie', () => hooks.close());
  backBtn.className = 'btp-btn-secondary btp-dir-back';

  const heroMain = document.createElement('div');
  heroMain.className = 'btp-dir-hero-main';

  if (category.boxArtUrl?.startsWith('https://')) {
    const art = document.createElement('img');
    art.className = 'btp-dir-hero-art';
    art.src = category.boxArtUrl;
    art.alt = category.name;
    heroMain.appendChild(art);
  }

  const heroText = document.createElement('div');
  heroText.className = 'btp-dir-hero-copy';
  const eyebrow = document.createElement('small');
  eyebrow.textContent = 'Categoria Twitch';
  const title = document.createElement('h2');
  title.textContent = category.name || `Categoria ${category.id}`;
  const subtitle = document.createElement('p');
  subtitle.textContent = 'Esplora dirette live, VOD, highlight e clip della categoria.';
  heroText.append(eyebrow, title, subtitle);
  heroMain.append(heroText);
  hero.append(backBtn, heroMain);

  const controls = document.createElement('div');
  controls.className = 'btp-dir-controls';

  const tabBar = document.createElement('div');
  tabBar.className = 'btp-dir-tabs';
  tabBar.setAttribute('role', 'tablist');

  const tabs: Array<[CategoryMediaTab, string]> = [
    ['live', 'In diretta'],
    ['archive', 'VOD'],
    ['highlight', 'Highlight'],
    ['clips', 'Clip'],
  ];

  const tabButtons = new Map<CategoryMediaTab, HTMLButtonElement>();
  for (const [key, label] of tabs) {
    const btn = button(label, () => {
      if (activeTab === key) return;
      activeTab = key;
      if (activeTab === 'clips' && mediaSort === 'trending') {
        mediaSort = 'views';
      }
      syncControls();
      void loadTab();
    });
    btn.setAttribute('role', 'tab');
    tabButtons.set(key, btn);
    tabBar.appendChild(btn);
  }

  const filtersWrap = document.createElement('div');
  filtersWrap.className = 'btp-dir-filters';

  const liveLangSelect = makeSelect(
    'Filtra lingua',
    [
      ['', 'Tutte le lingue'],
      ['it', 'Italiano'],
      ['en', 'English'],
      ['es', 'Español'],
      ['fr', 'Français'],
      ['de', 'Deutsch'],
    ],
    liveLanguage,
    (value) => {
      liveLanguage = value;
      void loadTab();
    }
  );

  const liveOrderSelect = makeSelect(
    'Ordina dirette',
    [
      ['default', 'Ordine Twitch'],
      ['high', 'Più spettatori'],
      ['low', 'Meno spettatori'],
      ['new', 'Live più recenti'],
      ['old', 'Live da più tempo'],
      ['name', 'Canale A–Z'],
    ],
    liveOrder,
    (value) => {
      liveOrder = value;
      renderResults();
    }
  );

  const mediaSortSelect = makeSelect(
    'Ordina contenuti',
    [
      ['time', 'Più recenti'],
      ['views', 'Più visti'],
      ['trending', 'In tendenza'],
      ['duration-desc', 'Durata maggiore'],
      ['duration-asc', 'Durata minore'],
    ],
    mediaSort,
    (value) => {
      const next = value as CategoryMediaSort;
      const prevServerOrder = mediaSort === 'views' || mediaSort === 'trending' ? mediaSort : 'time';
      const nextServerOrder = next === 'views' || next === 'trending' ? next : 'time';
      mediaSort = next;
      if (prevServerOrder !== nextServerOrder && activeTab !== 'clips') {
        void loadTab();
      } else {
        renderResults();
      }
    }
  );

  const mediaPeriodSelect = makeSelect(
    'Periodo',
    [
      ['all', 'Sempre'],
      ['1', 'Ultime 24h'],
      ['7', 'Ultimi 7 giorni'],
      ['30', 'Ultimi 30 giorni'],
    ],
    mediaPeriod,
    (value) => {
      mediaPeriod = value;
      void loadTab();
    }
  );

  filtersWrap.append(liveLangSelect, liveOrderSelect, mediaSortSelect, mediaPeriodSelect);
  controls.append(tabBar, filtersWrap);

  const grid = document.createElement('div');
  grid.className = 'btp-dir-media-grid';

  const footer = document.createElement('div');
  footer.className = 'btp-dir-footer';
  const loadMoreBtn = button('Carica altri', () => {
    if (cursor) void loadTab(cursor);
  });
  loadMoreBtn.className = 'btp-btn-secondary btp-dir-more-btn';
  loadMoreBtn.hidden = true;
  footer.appendChild(loadMoreBtn);

  shell.append(hero, controls, grid, footer);

  function syncControls(): void {
    for (const [key, btn] of tabButtons) {
      const selected = key === activeTab;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-selected', String(selected));
    }
    const isLive = activeTab === 'live';
    liveLangSelect.hidden = !isLive;
    liveOrderSelect.hidden = !isLive;
    mediaSortSelect.hidden = isLive;
    mediaPeriodSelect.hidden = isLive;

    const trendingOpt = mediaSortSelect.querySelector<HTMLOptionElement>('option[value="trending"]');
    if (trendingOpt) trendingOpt.hidden = activeTab === 'clips';
  }

  function renderResults(): void {
    if (activeTab === 'live') {
      const sorted = ordered(liveItems, liveOrder);
      grid.replaceChildren(...sorted.map((s) => hooks.stream(s)));
    } else {
      const sorted = sortCategoryVideos(mediaItems, mediaSort);
      const isClip = activeTab === 'clips';
      grid.replaceChildren(...sorted.map((v) => hooks.video(v, isClip)));
    }
    loadMoreBtn.hidden = !cursor;
  }

  async function loadTab(after?: string): Promise<void> {
    const seq = ++requestSeq;
    const signal = nextSignal();
    const isAppend = Boolean(after);
    if (!isAppend) {
      grid.replaceChildren();
      loadMoreBtn.hidden = true;
      hooks.status(
        activeTab === 'live'
          ? `Caricamento stream live per ${category.name}...`
          : `Caricamento contenuti per ${category.name}...`
      );
    } else {
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = 'Caricamento...';
    }

    try {
      if (activeTab === 'live') {
        const page = await fetchTopStreamsPage(
          {
            gameId: category.id,
            language: liveLanguage || undefined,
            first: 24,
            after,
          },
          signal
        );
        if (isDisposed() || seq !== requestSeq) return;
        liveItems = isAppend ? [...liveItems, ...page.streams] : page.streams;
        cursor = page.cursor;
        if (liveItems.length === 0) {
          hooks.status(`Nessuna diretta trovata in ${category.name}.`);
          loadMoreBtn.hidden = true;
          return;
        }
      } else {
        const serverOrder =
          mediaSort === 'views' || mediaSort === 'trending' ? mediaSort : 'time';
        const page = await fetchMedia(
          {
            game_id: category.id,
            kind: activeTab,
            order: serverOrder,
            period: mediaPeriod,
            ...(after ? { after } : {}),
          },
          signal
        );
        if (isDisposed() || seq !== requestSeq) return;
        mediaItems = isAppend ? [...mediaItems, ...page.videos] : page.videos;
        cursor = page.cursor;
        if (mediaItems.length === 0) {
          hooks.status(`Nessun contenuto disponibile in questa sezione per ${category.name}.`);
          loadMoreBtn.hidden = true;
          return;
        }
      }

      hooks.status(null);
      renderResults();
    } catch (err) {
      if (isDisposed() || seq !== requestSeq || (err as Error)?.name === 'AbortError') return;
      hooks.status(err instanceof Error ? err.message : 'Errore caricamento categoria.', true);
    } finally {
      loadMoreBtn.disabled = false;
      loadMoreBtn.textContent = 'Carica altri';
    }
  }

  syncControls();
  void loadTab();
}
