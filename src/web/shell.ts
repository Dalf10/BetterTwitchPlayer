import type { ChatMessage } from '../shared/types';
import { searchTwitch, type HelixStreamItem } from './twitch-client';

export const byId = (id: string) => document.getElementById(id)!;
export type View = 'top-streams' | 'followed' | 'categories' | 'history' | 'search';

export function button(text: string, action: () => void) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.onclick = action;
  return b;
}

export function setupShell(open: (view: View) => void, launch: (channel: string) => void) {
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
      if (view === 'collapse') document.body.classList.toggle('compact');
      else if (view === 'search') input.focus();
      else open(view);
    });
    b.title = label;
    b.dataset.view = view;
    b.innerHTML = `<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg><span>${label}</span>`;
    rail.append(b);
  }
  const online = document.createElement('div');
  online.id = 'online';
  rail.append(online);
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
  document.querySelectorAll('.btp-drawer-body > .card').forEach((card,i) => {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = names[i];
    card.before(details);
    details.append(summary, card);
  });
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
  let seq = 0;
  let timer = 0;
  function hide() {
    seq++;
    clearTimeout(timer);
    results.hidden = true;
  }
  function suggest() {
    hide();
    const id = seq;
    const q = input.value.trim();
    results.replaceChildren();
    function row(label: string, action: () => void) {
      results.append(button(label, () => { hide(); input.blur(); action(); }));
      results.hidden = false;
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
    timer = window.setTimeout(async () => {
      const data = await searchTwitch(q).catch(() => null);
      if (!data || id !== seq) return;
      for (const ch of data.channels.slice(0,4))
        row((ch.isLive ? '● LIVE   ' : '') + ch.displayName, () => launch(ch.broadcasterLogin));
      for (const game of data.categories.slice(0,2))
        row('Categoria · ' + game.name, () => { input.value = game.name; input.form!.requestSubmit(); });
    }, 280);
  }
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

export function showOnline(streams: HelixStreamItem[], launch: (s: HelixStreamItem) => void) {
  const list = byId('online');
  const strip = byId('following-strip');
  strip.replaceChildren();
  list.replaceChildren();
  if (!streams.length) return;
  const heading = document.createElement('small');
  heading.textContent = 'Seguiti in diretta';
  list.append(heading);
  for (const s of streams.slice(0,12)) {
    const b = button('', () => launch(s));
    b.title = s.userName;
    const avatar = document.createElement('strong');
    avatar.textContent = s.userName.slice(0,2).toUpperCase();
    const name = document.createElement('span');
    name.textContent = s.userName;
    b.append(avatar,name);
    list.append(b);
    const compact = b.cloneNode(true) as HTMLButtonElement;
    compact.onclick = () => b.click();
    strip.append(compact);
    if (s.profileImageUrl?.startsWith('https://')) {
      for (const target of [avatar, compact.querySelector('strong')!]) {
        const image = new Image();
        image.alt = '';
        image.onload = () => target.replaceChildren(image);
        image.src = s.profileImageUrl;
      }
    }
  }
}

export function appendMessage(msg: ChatMessage) {
  const log = byId('messages');
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 50;
  const p = document.createElement('p');
  const author = document.createElement('b');
  author.textContent = msg.author + '  ';
  author.style.color = msg.authorColor || 'var(--btp-accent)';
  p.append(author);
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
