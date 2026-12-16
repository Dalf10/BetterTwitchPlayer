import type { ChatMessage } from '../shared/types';
import { searchTwitch, type HelixStreamItem, type HelixGameItem } from './twitch-client';

export const byId = (id: string) => document.getElementById(id)!;
export type View = 'top-streams' | 'followed' | 'categories' | 'history' | 'search';

export function button(text: string, action: () => void) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.onclick = action;
  return b;
}

export function setupRailResize(rail: HTMLElement, toggle: HTMLButtonElement) {
  const key = 'btp_rail_width';
  const min = 76;
  const expanded = 204;
  const handle = document.createElement('div');
  handle.id = 'rail-resize';
  handle.tabIndex = 0;
  handle.title = 'Trascina per ridimensionare · Doppio clic per ripristinare';
  handle.setAttribute('role','separator');
  handle.setAttribute('aria-orientation','vertical');
  handle.setAttribute('aria-controls',rail.id);
  handle.setAttribute('aria-label','Larghezza del menu laterale');
  handle.setAttribute('aria-valuemin',String(min));
  rail.append(handle);

  let preferred = 0;
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved >= min && saved <= 480) preferred = saved;
  } catch { /* Storage may be disabled. */ }
  let width = expanded;
  let lastOpen = preferred >= 166 ? preferred : expanded;
  function render(value = preferred || (window.innerWidth <= 1180 ? min : expanded)) {
    // Reserve room for the video and chat when the window gets narrower.
    const max = Math.min(480, Math.max(expanded, window.innerWidth - 670));
    width = Math.min(max, Math.max(min, Math.round(value)));
    document.body.style.setProperty('--rail-width', width + 'px');
    document.body.classList.toggle('compact',width < 166);
    toggle.setAttribute('aria-expanded',String(width >= 166));
    handle.setAttribute('aria-valuemax',String(max));
    handle.setAttribute('aria-valuenow',String(width));
    handle.setAttribute('aria-valuetext',width + ' pixel');
  }
  function save() {
    preferred = width;
    if (width >= 166) lastOpen = width;
    try { localStorage.setItem(key,String(width)); } catch { /* Session only. */ }
  }
  toggle.onclick = () => {
    render(width < 166 ? lastOpen : min);
    save();
  };
  handle.ondblclick = () => { render(expanded); save(); };
  let drag: {id:number; offset:number} | undefined;
  handle.onpointerdown = e => {
    if (e.button !== 0 || drag) return;
    handle.setPointerCapture(e.pointerId);
    drag = {id:e.pointerId,offset:e.clientX-width};
    document.body.classList.add('resizing-rail');
  };
  handle.onpointermove = e => {
    if (drag?.id === e.pointerId) render(e.clientX-drag.offset);
  };
  handle.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    drag = undefined;
    document.body.classList.remove('resizing-rail');
    save();
  };
  // Capture before the player's global shortcuts so resizing never seeks.
  window.addEventListener('keydown', e => {
    if (e.target !== handle || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 32 : 8;
    switch (e.key) {
      case 'ArrowLeft': render(width-step); break;
      case 'ArrowRight': render(width+step); break;
      case 'Home': render(min); break;
      case 'End': render(480); break;
      case 'Enter': toggle.click(); break;
      default: return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    save();
  },true);
  window.addEventListener('resize', () => render());
  render();
}

export function setupShell(open: (view: View) => void, launch: (channel: string) => void, category: (game:HelixGameItem) => void) {
  const rail = byId('rail');
  const input = byId('btp-target-input') as HTMLInputElement;
  const items = [
    ['collapse','Menu','M3 6h18M3 12h18M3 18h18'],
    ['top-streams','Home','M3 10 12 3l9 7v11h-7v-7h-4v7H3z'],
    ['followed','Seguiti','M12 21 3 12C-2 4 8 0 12 7c4-7 14-3 9 5z'],
    ['categories','Esplora','M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
    ['search','Cerca','M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0'],
    ['history','Cronologia','M3 12a9 9 0 1 0 3-7L3 8M3 3v5h5M12 7v6l4 2'],
  ] as const;
  for (const [view,label,path] of items) {
    const b = button('', () => {
      if (view === 'search') input.focus();
      else if (view !== 'collapse') open(view);
    });
    b.title = label;
    b.dataset.view = view;
    b.innerHTML = `<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg><span>${label}</span>`;
    rail.append(b);
  }
  const online = document.createElement('div');
  online.id = 'online';
  const followedList = document.createElement('div');
  followedList.id = 'online-followed';
  const recommendedList = document.createElement('div');
  recommendedList.id = 'online-recommended';
  online.append(followedList, recommendedList);
  rail.append(online);
  // Desktop puts primary navigation in the topbar, like Twitch; the rail keeps it for the mobile bottom bar.
  const topnav = document.createElement('nav');
  topnav.className = 'btp-topnav';
  topnav.setAttribute('aria-label', 'Navigazione principale');
  for (const view of ['top-streams','followed','categories','history']) {
    const original = rail.querySelector<HTMLButtonElement>(`[data-view="${view}"]`)!;
    const copy = original.cloneNode(true) as HTMLButtonElement;
    delete copy.dataset.view;
    copy.onclick = () => original.click();
    new MutationObserver(() => copy.classList.toggle('selected', original.classList.contains('selected')))
      .observe(original, {attributes: true, attributeFilter: ['class']});
    topnav.append(copy);
  }
  byId('btp-brand-link').after(topnav);
  setupRailResize(rail,rail.querySelector<HTMLButtonElement>('[data-view="collapse"]')!);
  const filter = byId('btp-landing-input') as HTMLInputElement;
  byId('btp-landing-form').onsubmit = e => e.preventDefault();
  function filterHistory() {
    const chips = byId('btp-landing-recents').children;
    let found = false;
    for (const chip of chips) {
      const match = chip.textContent!.toLowerCase().includes(filter.value.trim().toLowerCase());
      (chip as HTMLElement).hidden = !match;
      found ||= match;
    }
    byId('btp-landing-error').hidden = found || !filter.value;
  }
  filter.oninput = filterHistory;
  new MutationObserver(filterHistory).observe(byId('btp-landing-recents'), {childList:true});
  document.querySelector('.btp-drawer-body')!.append(document.querySelector('.btp-install-actions')!);
  const names = ['Buffer e latenza','Qualità e audio','Durata DVR','Riproduzione','Chat e 7TV','Aspetto'];
  const body = document.querySelector('.btp-drawer-body')!;
  const tabs = document.createElement('nav');
  tabs.className = 'btp-settings-tabs';
  tabs.setAttribute('aria-label', 'Sezioni impostazioni');
  body.prepend(tabs);
  const sections: HTMLDetailsElement[] = [];
  document.querySelectorAll('.btp-drawer-body > .card').forEach((card,i) => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = names[i];
    card.before(details);
    details.append(summary, card);
    sections.push(details);
    // Desktop shows one section at a time from these tabs; mobile keeps the accordion summaries.
    const tab = button(names[i], () => {
      sections.forEach(d => d.open = d === details);
      tabs.querySelectorAll('button').forEach(b => b.classList.toggle('is-active', b === tab));
    });
    tabs.append(tab);
  });
  (tabs.firstElementChild as HTMLButtonElement | null)?.click();
  let start = 0;
  byId('browse').addEventListener('touchstart', e => {
    start = window.scrollY === 0 ? e.touches[0].clientY : -1;
  }, {passive:true});
  byId('browse').addEventListener('touchend', e => {
    if (start >= 0 && e.changedTouches[0].clientY - start > 100 && !byId('btp-browse-status').classList.contains('loading'))
      byId('btp-browse-refresh-btn').click();
    start = -1;
  });
  const updateHint = () => {
    input.placeholder = window.innerWidth <= 640 ? 'Cerca su Twitch' : 'Cerca o incolla un link Twitch';
  };
  window.addEventListener('resize',updateHint);
  updateHint();
  const results = document.createElement('div');
  results.id = 'suggestions';
  results.hidden = true;
  input.form!.append(results);
  let controller: AbortController | undefined;
  input.setAttribute('aria-controls',results.id);
  input.setAttribute('aria-expanded','false');
  input.setAttribute('role','combobox');
  input.setAttribute('aria-autocomplete','list');
  results.setAttribute('role','listbox');
  let active = -1;
  let seq = 0;
  let timer = 0;
  function hide() {
    seq++;
    controller?.abort();
    active = -1;
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
    clearTimeout(timer);
    results.hidden = true;
  }
  function suggest() {
    hide();
    const id = seq;
    const q = input.value.trim();
    results.replaceChildren();
    function row(label: string, action: () => void, subtitle = '', url = '', live = false) {
      const item = button('', () => { hide(); input.blur(); action(); });
      item.id = 'suggestion-' + results.childElementCount;
      item.setAttribute('role','option');
      item.tabIndex = -1;
      if (url.startsWith('https://')) {
        const image = new Image();
        image.src = url;
        image.alt = '';
        image.onerror = () => image.remove();
        item.append(image);
      }
      const copy = document.createElement('span');
      copy.textContent = label;
      if (subtitle) {
        const detail = document.createElement('small');
        detail.textContent = subtitle;
        copy.append(detail);
      }
      item.append(copy);
      if (live) {
        const badge = document.createElement('b');
        badge.textContent = 'LIVE';
        item.append(badge);
      }
      results.append(item);
      results.hidden = false;
      input.setAttribute('aria-expanded','true');
      return item;
    }
    if (!q) {
      byId('btp-recent-list').querySelectorAll<HTMLButtonElement>('.btp-recent-chip-main')
        .forEach(b => row(b.textContent || '', () => b.click()));
      return;
    }
    if (/^[a-zA-Z_][\w]{0,24}$/.test(q)) row('Apri canale · ' + q, () => launch(q));
    if (/twitch\.tv\/|^\d+$/.test(q)) {
      row('Apri link o VOD', () => input.form!.requestSubmit());
      return;
    }
    byId('btp-recent-list').querySelectorAll<HTMLButtonElement>('.btp-recent-chip-main').forEach(b => {
      if (b.textContent?.startsWith('VOD') && (b.textContent + b.title).toLowerCase().includes(q.toLowerCase()))
        row('VOD · ' + (b.title || b.textContent.slice(3)), () => b.click());
    });
    if (q.length < 2) return;
    const search = () => input.form!.requestSubmit();
    row('Cerca “' + q + '” su Twitch',search);
    timer = window.setTimeout(async () => {
      controller = new AbortController();
      const data = await searchTwitch(q,{signal:controller.signal}).catch(() => null);
      if (!data || id !== seq) return;
      const actions = [...results.children];
      for (const ch of data.channels.slice(0,4)) {
        const viewers = ch.viewerCount == null ? '' : ch.viewerCount.toLocaleString('it-IT') + ' spettatori';
        const description = ch.isLive ? [ch.gameName,viewers].filter(Boolean).join(' · ') : 'Offline';
        row(ch.displayName, () => launch(ch.broadcasterLogin), description,
          ch.previewUrl || ch.thumbnailUrl, ch.isLive).classList.toggle('wide',!!ch.previewUrl);
      }
      for (const game of data.categories.slice(0,2))
        row(game.name, () => category(game), 'Categoria',game.boxArtUrl).classList.add('art');
      if (active < 0) results.append(...actions);
    }, 230);
  }
  input.addEventListener('keydown', e => {
    if (results.hidden || e.isComposing) return;
    const options = results.querySelectorAll('button');
    if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      options[active]?.click();
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    active = e.key === 'ArrowDown' ? (active+1)%options.length : active <= 0 ? options.length-1 : active-1;
    options.forEach((option,i) => option.setAttribute('aria-selected',String(i===active)));
    input.setAttribute('aria-activedescendant',options[active].id);
    options[active].scrollIntoView({block:'nearest'});
  });
  input.addEventListener('focus', suggest);
  input.addEventListener('input', suggest);
  input.form!.addEventListener('submit', () => { hide(); input.blur(); });
  document.addEventListener('focusin', e => { if (!input.form!.contains(e.target as Node)) hide(); });
  document.addEventListener('pointerdown', e => { if (!input.form!.contains(e.target as Node)) hide(); });
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
      input.select();
    }
    if (e.key === 'Escape') { hide(); input.blur(); }
  });
}

let followedLogins = new Set<string>();
let recommended: {streams: HelixStreamItem[]; launch: (s: HelixStreamItem) => void} | undefined;

export function showOnline(streams: HelixStreamItem[], launch: (s: HelixStreamItem) => void) {
  byId('following-strip').replaceChildren();
  followedLogins = new Set(streams.map(s => s.userLogin));
  fillChannelList(byId('online-followed'), 'Seguiti in diretta', streams, launch, true);
  if (recommended) showRecommended(recommended.streams, recommended.launch);
}

export function showRecommended(streams: HelixStreamItem[], launch: (s: HelixStreamItem) => void) {
  recommended = {streams, launch};
  const fresh = streams.filter(s => !followedLogins.has(s.userLogin)).slice(0,8);
  fillChannelList(byId('online-recommended'), 'Canali consigliati', fresh, launch, false);
}

function fillChannelList(list: HTMLElement, title: string, streams: HelixStreamItem[], launch: (s: HelixStreamItem) => void, withStrip: boolean) {
  const strip = byId('following-strip');
  list.replaceChildren();
  if (!streams.length) return;
  const heading = document.createElement('small');
  heading.textContent = title;
  if (withStrip) {
    const count = document.createElement('b');
    count.textContent = String(streams.length);
    heading.append(count);
  }
  list.append(heading);
  for (const s of streams.slice(0,12)) {
    const b = button('', () => launch(s));
    b.title = s.userName;
    const avatar = document.createElement('strong');
    avatar.textContent = s.userName.slice(0,1).toUpperCase();
    const name = document.createElement('span');
    name.textContent = s.userName;
    const game = document.createElement('i');
    game.textContent = s.gameName;
    const viewers = document.createElement('em');
    viewers.textContent = new Intl.NumberFormat('it-IT', {notation:'compact', maximumFractionDigits:1}).format(s.viewerCount);
    b.append(avatar,name,game,viewers);
    list.append(b);
    const targets = [avatar];
    if (withStrip) {
      const compact = b.cloneNode(true) as HTMLButtonElement;
      compact.onclick = () => b.click();
      strip.append(compact);
      targets.push(compact.querySelector('strong')!);
    }
    if (s.profileImageUrl?.startsWith('https://')) {
      for (const target of targets) {
        const image = new Image();
        image.alt = '';
        image.onload = () => target.replaceChildren(image);
        image.src = s.profileImageUrl;
      }
    }
  }
}

type BadgeMap = Record<string,import('../shared/types').ChatBadge>;

export function appendMessage(msg: ChatMessage & {webBadgeKeys?:string[]}, catalog?: Promise<BadgeMap>) {
  const log = byId('messages');
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 50;
  const p = document.createElement('p');
  const author = document.createElement('b');
  author.textContent = msg.author + '  ';
  author.style.color = msg.authorColor || 'var(--btp-accent)';
  function insertBadges(badges: ChatMessage['badges']) {
    for (const badge of badges) {
      if (!badge?.src.startsWith('https://')) continue;
      const image = new Image();
      image.className = 'chat-badge';
      image.alt = image.title = badge.alt;
      image.src = badge.src;
      image.onerror = () => image.remove();
      author.before(image);
    }
  }
  p.append(author);
  insertBadges(msg.badges || []);
  if (msg.webBadgeKeys?.length && catalog) {
    void catalog.then(map => {
      if (p.isConnected) insertBadges(msg.webBadgeKeys!.map(key => map[key]));
    });
  }
  for (const f of msg.fragments) {
    if (f.type === 'text') p.append(f.text);
    else if (f.src.startsWith('https://')) {
      const image = new Image();
      image.src = f.src;
      image.alt = f.alt;
      p.append(image);
    }
  }
  log.append(p);
  if (log.childElementCount > 150) log.firstElementChild!.remove();
  if (follow) log.scrollTop = log.scrollHeight;
}

export function actionIcon(el: HTMLElement, label: string, path: string) {
  el.title = label;
  el.setAttribute('aria-label', label);
  el.innerHTML = '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
}
