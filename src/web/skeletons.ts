export type EmptyStateKind = 'live' | 'search' | 'video' | 'history' | 'category';

function block(className: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  return el;
}

export function createStreamSkeletonGrid(count = 8): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const card = block('btp-skel-card');
    card.setAttribute('aria-hidden', 'true');

    const thumb = block('btp-skel-thumb btp-shimmer');
    const body = block('btp-skel-body');
    const avatar = block('btp-skel-avatar btp-shimmer');
    const lines = block('btp-skel-lines');
    const title = block('btp-skel-line is-title btp-shimmer');
    const sub = block('btp-skel-line is-sub btp-shimmer');
    const meta = block('btp-skel-line is-meta btp-shimmer');

    lines.append(title, sub, meta);
    body.append(avatar, lines);
    card.append(thumb, body);
    fragment.appendChild(card);
  }
  return fragment;
}

export function createMediaCardSkeletonGrid(count = 8): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const card = block('btp-skel-card is-media');
    card.setAttribute('aria-hidden', 'true');

    const thumb = block('btp-skel-thumb btp-shimmer');
    const body = block('btp-skel-media-body');
    const title = block('btp-skel-line is-title btp-shimmer');
    const meta = block('btp-skel-line is-meta btp-shimmer');

    body.append(title, meta);
    card.append(thumb, body);
    fragment.appendChild(card);
  }
  return fragment;
}

export function createCategorySkeletonGrid(count = 16): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const card = block('btp-skel-cat-card');
    card.setAttribute('aria-hidden', 'true');

    const art = block('btp-skel-cat-art btp-shimmer');
    const name = block('btp-skel-line is-title btp-shimmer');
    const viewers = block('btp-skel-line is-meta btp-shimmer');

    card.append(art, name, viewers);
    fragment.appendChild(card);
  }
  return fragment;
}

export function createHomeSkeleton(): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const hero = block('btp-skel-hero');
  hero.setAttribute('aria-hidden', 'true');
  const heroThumb = block('btp-skel-hero-thumb btp-shimmer');
  const heroCopy = block('btp-skel-hero-copy');
  heroCopy.append(
    block('btp-skel-pill btp-shimmer'),
    block('btp-skel-line is-hero-title btp-shimmer'),
    block('btp-skel-line is-title btp-shimmer'),
    block('btp-skel-line is-sub btp-shimmer')
  );
  hero.append(heroThumb, heroCopy);
  fragment.appendChild(hero);
  fragment.appendChild(createStreamSkeletonGrid(8));
  return fragment;
}

export function createCategoryDetailSkeleton(): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const shell = block('btp-dir-shell');
  shell.setAttribute('aria-hidden', 'true');

  const hero = block('btp-skel-dir-hero');
  const art = block('btp-skel-dir-art btp-shimmer');
  const copy = block('btp-skel-hero-copy');
  copy.append(
    block('btp-skel-pill btp-shimmer'),
    block('btp-skel-line is-hero-title btp-shimmer'),
    block('btp-skel-line is-meta btp-shimmer')
  );
  hero.append(art, copy);

  const grid = block('btp-dir-media-grid');
  grid.appendChild(createStreamSkeletonGrid(8));
  shell.append(hero, grid);
  fragment.appendChild(shell);
  return fragment;
}

export function createProfileSkeleton(): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const wrap = block('btp-skel-profile');
  wrap.setAttribute('aria-hidden', 'true');

  const banner = block('btp-prof-banner btp-shimmer');
  const body = block('btp-prof-body');

  const header = block('btp-prof-header');
  const idWrap = block('btp-prof-identity');
  const avatar = block('btp-prof-avatar btp-shimmer');
  const cols = block('btp-skel-prof-cols');
  cols.append(
    block('btp-skel-pill btp-shimmer'),
    block('btp-skel-line is-hero-title btp-shimmer'),
    block('btp-skel-line is-meta btp-shimmer')
  );
  idWrap.append(avatar, cols);
  header.appendChild(idWrap);

  const tabs = block('btp-skel-tabs');
  for (let i = 0; i < 4; i++) {
    tabs.appendChild(block('btp-skel-pill btp-shimmer'));
  }

  const grid = block('btp-prof-media-grid');
  grid.appendChild(createMediaCardSkeletonGrid(4));

  body.append(header, tabs, grid);
  wrap.append(banner, body);
  fragment.appendChild(wrap);
  return fragment;
}

export function createSearchSkeleton(): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const row = block('btp-skel-search-row');
  row.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 4; i++) {
    const item = block('btp-skel-search-card');
    const avatar = block('btp-skel-avatar btp-shimmer');
    const lines = block('btp-skel-lines');
    lines.append(
      block('btp-skel-line is-title btp-shimmer'),
      block('btp-skel-line is-meta btp-shimmer')
    );
    item.append(avatar, lines);
    row.appendChild(item);
  }
  fragment.appendChild(row);
  fragment.appendChild(createStreamSkeletonGrid(4));
  return fragment;
}

export function setButtonLoading(
  btn: HTMLButtonElement,
  loading: boolean,
  idleLabel: string
): void {
  btn.disabled = loading;
  btn.classList.toggle('is-loading', loading);
  if (loading) {
    btn.setAttribute('aria-busy', 'true');
    const spin = document.createElement('span');
    spin.className = 'btp-spinner';
    spin.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.textContent = 'Caricamento';
    btn.replaceChildren(spin, txt);
  } else {
    btn.removeAttribute('aria-busy');
    btn.textContent = idleLabel;
  }
}

const EMPTY_ICONS: Record<EmptyStateKind, string> = {
  live: '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/><path d="M8.5 11h5"/>',
  video: '<rect x="2" y="5" width="15" height="14" rx="2"/><path d="m17 10 5-3v10l-5-3z"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  category: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
};

export function createEmptyState(
  title: string,
  subtitle = '',
  kind: EmptyStateKind = 'live'
): HTMLElement {
  const box = document.createElement('div');
  box.className = 'btp-empty-panel';
  box.setAttribute('role', 'status');

  const badge = document.createElement('div');
  badge.className = 'btp-empty-icon';
  badge.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${EMPTY_ICONS[kind]}</svg>`;

  const heading = document.createElement('strong');
  heading.textContent = title;

  box.append(badge, heading);
  if (subtitle) {
    const p = document.createElement('p');
    p.textContent = subtitle;
    box.appendChild(p);
  }
  return box;
}
