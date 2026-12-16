import { ordered } from './search-order';
import { button } from './shell';
import {
  createCategorySkeletonGrid,
  createEmptyState,
  createStreamSkeletonGrid,
  setButtonLoading,
} from './skeletons';
import {
  fetchTopGamesPage,
  fetchTopStreamsPage,
  type HelixGameItem,
  type HelixStreamItem,
  type HelixVideoItem,
} from './twitch-client';

export type CategoryListOrder = 'popular' | 'viewers-desc' | 'name-asc' | 'name-desc';
export type CategoryMediaSort = 'time' | 'views' | 'trending' | 'duration-desc' | 'duration-asc';

export interface DirectoryHooks {
  stream: (stream: HelixStreamItem) => HTMLElement;
  game: (game: HelixGameItem) => HTMLElement;
  video?: (video: HelixVideoItem, clip?: boolean) => HTMLElement;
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
  if (order === 'viewers-desc') {
    return [...games].sort((a, b) => (b.viewerCount ?? -1) - (a.viewerCount ?? -1));
  }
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

function formatCategoryViewers(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M spettatori`;
  }
  if (count >= 10_000) {
    return `${Math.round(count / 1000)}K spettatori`;
  }
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}K spettatori`;
  }
  return `${Math.max(0, Math.floor(count)).toLocaleString('it-IT')} spettatori`;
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
      ['viewers-desc', 'Più spettatori'],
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
    hooks.status(null);
    loadMoreBtn.hidden = !cursor;
    if (visible.length === 0 && loadedGames.length > 0) {
      grid.replaceChildren(
        createEmptyState(
          `Nessuna categoria trovata per "${currentQuery.trim()}"`,
          'Prova a cercare un altro gioco o rimuovi il filtro.',
          'category'
        )
      );
      return;
    }
    grid.replaceChildren(...visible.map((g) => hooks.game(g)));
  }

  async function loadPage(after?: string): Promise<void> {
    const seq = ++requestSeq;
    const signal = nextSignal();
    const isAppend = Boolean(after);
    hooks.status(null);
    if (!isAppend) {
      loadMoreBtn.hidden = true;
      grid.replaceChildren(createCategorySkeletonGrid(18));
    } else {
      setButtonLoading(loadMoreBtn, true, 'Carica altre categorie');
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
        grid.replaceChildren(
          createEmptyState(
            currentQuery.trim()
              ? `Nessuna categoria trovata per "${currentQuery.trim()}"`
              : 'Nessuna categoria disponibile',
            'Prova un altro termine di ricerca o ricarica la sezione.',
            'category'
          )
        );
        loadMoreBtn.hidden = true;
        return;
      }
      renderGames();
    } catch (err) {
      if (isDisposed() || seq !== requestSeq || (err as Error)?.name === 'AbortError') return;
      if (!isAppend) grid.replaceChildren();
      hooks.status(err instanceof Error ? err.message : 'Errore caricamento categorie.', true);
    } finally {
      setButtonLoading(loadMoreBtn, false, 'Carica altre categorie');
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
  let liveLanguage = '';
  let liveOrder = 'default';
  let liveItems: HelixStreamItem[] = [];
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
    hero.style.setProperty('--hero-art', `url("${category.boxArtUrl.replace(/"/g, "%22")}")`);
  }

  const heroText = document.createElement('div');
  heroText.className = 'btp-dir-hero-copy';
  const eyebrow = document.createElement('small');
  eyebrow.textContent = 'Categoria Twitch · Solo canali live';
  const title = document.createElement('h2');
  title.textContent = category.name || `Categoria ${category.id}`;
  heroText.append(eyebrow, title);

  if (typeof category.viewerCount === 'number' && Number.isFinite(category.viewerCount)) {
    const viewerBadge = document.createElement('span');
    viewerBadge.className = 'btp-dir-hero-viewers';
    viewerBadge.textContent = formatCategoryViewers(category.viewerCount);
    heroText.appendChild(viewerBadge);
  } else {
    const subtitle = document.createElement('p');
    subtitle.textContent = 'Canali attualmente in diretta in questa categoria.';
    heroText.appendChild(subtitle);
  }

  heroMain.append(heroText);
  hero.append(backBtn, heroMain);

  const controls = document.createElement('div');
  controls.className = 'btp-dir-controls';

  const liveHeading = document.createElement('span');
  liveHeading.className = 'btp-dir-live-heading';
  liveHeading.textContent = 'Canali in diretta';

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
      void loadStreams();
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

  filtersWrap.append(liveLangSelect, liveOrderSelect);
  controls.append(liveHeading, filtersWrap);

  const grid = document.createElement('div');
  grid.className = 'btp-dir-media-grid';

  const footer = document.createElement('div');
  footer.className = 'btp-dir-footer';
  const loadMoreBtn = button('Carica altri canali', () => {
    if (cursor) void loadStreams(cursor);
  });
  loadMoreBtn.className = 'btp-btn-secondary btp-dir-more-btn';
  loadMoreBtn.hidden = true;
  footer.appendChild(loadMoreBtn);

  shell.append(hero, controls, grid, footer);

  function renderResults(): void {
    const sorted = ordered(liveItems, liveOrder);
    grid.replaceChildren(...sorted.map((s) => hooks.stream(s)));
    loadMoreBtn.hidden = !cursor;
  }

  async function loadStreams(after?: string): Promise<void> {
    const seq = ++requestSeq;
    const signal = nextSignal();
    const isAppend = Boolean(after);
    hooks.status(null);
    if (!isAppend) {
      loadMoreBtn.hidden = true;
      grid.replaceChildren(createStreamSkeletonGrid(8));
    } else {
      setButtonLoading(loadMoreBtn, true, 'Carica altri canali');
    }

    try {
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
        grid.replaceChildren(
          createEmptyState(
            `Nessun canale live in ${category.name}`,
            liveLanguage ? 'Prova a cambiare il filtro lingua.' : 'Torna più tardi o cambia categoria.',
            'live'
          )
        );
        loadMoreBtn.hidden = true;
        return;
      }
      renderResults();
    } catch (err) {
      if (isDisposed() || seq !== requestSeq || (err as Error)?.name === 'AbortError') return;
      if (!isAppend) grid.replaceChildren();
      hooks.status(err instanceof Error ? err.message : 'Errore caricamento categoria.', true);
    } finally {
      setButtonLoading(loadMoreBtn, false, 'Carica altri canali');
    }
  }

  void loadStreams();
}
