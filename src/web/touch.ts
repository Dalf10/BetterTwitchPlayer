import type { HlsDvrEngine } from '../player/hls-dvr-engine';
import { button } from './shell';

// Only the web host receives these overrides. Keep the shared controls and timeline.
export function enhanceControls(shadow: ShadowRoot, engine: Pick<HlsDvrEngine, "setPlaybackRate">, video: HTMLVideoElement, minimize: () => void) {
  const style = document.createElement('style');
  style.textContent = `
    .btp-root { container-type:size }
    * {scrollbar-width:thin;scrollbar-color:#776c98 transparent}
    @container (max-width:355px) { .btp-controls-right > :nth-child(3) {display:none} }
    .btp-timeline-vod-range {background:#a697ca70}
    .btp-timeline-local-dvr {background:color-mix(in srgb,var(--btp-accent) 60%,white)}
    .btp-live-pill.btp-is-behind {font-weight:700}
    .btp-popover {border-radius:16px; background:#141420ee; max-height:min(65cqh,360px)}
    .btp-controls-bar {background:linear-gradient(transparent,#070710ed);padding-top:48px}
    .btp-icon-btn:hover {background:#ffffff24;border-radius:12px}
    :host(.mini) .btp-controls-bar,:host(.mini) .btp-chat-layer {display:none}
    .btp-icon-btn .seek-icon {display:none}
    .touch-lock,:host(.mini) .touch-lock {display:none}
    .rotate-btn {position:absolute;z-index:8;top:calc(10px + var(--player-top,0px));
      right:calc(max(8px,env(safe-area-inset-right)) + 66px);width:44px;height:26px;padding:0;
      display:grid;place-items:center;background:#0006;color:white;border:0;border-radius:18px}
    .rotate-btn::after {content:"";position:absolute;inset:-9px 0}
    .rotate-btn[hidden],.btp-idle .rotate-btn,.locked .rotate-btn {display:none}
    .touch-feedback {position:absolute;top:24%;left:50%;transform:translateX(-50%);pointer-events:none;
      z-index:9;background:#080812c9;padding:5px 12px;border-radius:20px;font-weight:bold}
    @media (pointer:coarse), (max-width:680px) {
      .btp-seek-btn .seek-label {display:none}
      .btp-icon-btn .seek-icon {display:block;width:23px;height:23px}
      .btp-controls-left > .btp-icon-btn:first-child {width:44px;height:44px}
      .btp-controls-left > .btp-icon-btn:first-child svg {width:21px;height:21px}
      .btp-click-surface {touch-action:none}
      .btp-timeline {height:28px}
      .btp-error-overlay {overflow:auto}
      .btp-error-card {max-height:100%;overflow:auto;padding:12px}
      .btp-gear-popover {right:-38px;max-width:80cqw}
      .btp-controls-bar:has(.btp-open) .btp-controls-left > .btp-icon-btn {display:none}
      .btp-controls-bar {height:100%;justify-content:end;pointer-events:none; padding:0 10px 4px;
        background:linear-gradient(#0005,transparent 30%,transparent 55%,#000b)}
      .btp-root:not(.btp-idle) .btp-controls-bar > * {pointer-events:auto}
      .btp-controls-left > .btp-icon-btn {position:absolute;top:44%;left:50%;transform:translate(-50%,-50%);
        background:#09091199;backdrop-filter:blur(8px);border:1px solid #ffffff24;border-radius:50%;width:38px;height:38px;min-width:38px;min-height:38px;padding:0}
      .btp-controls-left > :nth-child(2) {left:calc(50% - 62px)}
      .btp-controls-left > :nth-child(3) {left:calc(50% + 62px)}
      .btp-controls-row {gap:0}
      .btp-volume-group {min-width:44px}
      .btp-live-pill {box-shadow:0 2px 10px #0003}
      .btp-controls-right {gap:3px}
      .btp-icon-btn,.btp-text-btn,.touch-lock {min-width:44px;min-height:44px}
      .btp-volume-slider,.btp-time-display,.btp-btn-label {display:none}
      .btp-controls-bar .btp-live-pill {
        position:absolute;inset:calc(10px + var(--player-top,0px)) auto auto max(10px,env(safe-area-inset-left));
        transform:none;height:26px;white-space:nowrap;font-size:10px;padding:0 9px;gap:4px;
      }
      .btp-live-pill::after,.touch-lock::after,.btp-seek-btn::after {content:"";position:absolute;inset:-8px 0}
      .btp-controls-right svg,.btp-volume-group svg {width:18px;height:18px}
      .btp-controls-right {gap:0}
      .btp-root .touch-lock {top:calc(10px + var(--player-top,0px));min-height:26px;font-size:11px;padding:0 9px}
      .btp-popover {bottom:100%;right:-40px;max-width:75cqw}
      .touch-lock {display:block;position:absolute;right:max(8px,env(safe-area-inset-right));top:max(4px,env(safe-area-inset-top));
        background:#0006;color:white;border:0;border-radius:18px;padding:0 12px}
      .locked .btp-controls-bar,.locked .btp-click-surface {display:none}
      .btp-idle:not(.locked) .touch-lock {display:none}
    }
    @media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
  `;
  shadow.append(style);
  const surface = shadow.querySelector<HTMLElement>('.btp-click-surface')!;
  const root = shadow.querySelector<HTMLElement>('.btp-root')!;
  root.querySelectorAll<HTMLButtonElement>('.btp-seek-btn').forEach((btn, index) => {
    const label = document.createElement('span');
    label.className = 'seek-label';
    label.textContent = btn.textContent;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox','0 0 32 32');
    icon.setAttribute('aria-hidden','true');
    icon.classList.add('seek-icon');
    icon.innerHTML = '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M12 2 7 7l5 4M8 7a12 12 0 1 1-3 15"/><text x="16" y="22" text-anchor="middle" fill="currentColor" font-size="12" font-weight="700">10</text>';
    if (index) icon.firstElementChild!.setAttribute('transform','translate(32 0) scale(-1 1)');
    btn.replaceChildren(label, icon);
  });
  const lock = button('Blocca', () => {
    lock.textContent = root.classList.toggle('locked') ? 'Sblocca' : 'Blocca';
  });
  lock.className = 'touch-lock';
  lock.style.zIndex = '8';
  const feedback = document.createElement('span');
  feedback.className = 'touch-feedback';
  feedback.hidden = true;
  root.append(lock, feedback);
  let fade = 0;
  function showFeedback(text: string, left: string) {
    clearTimeout(fade);
    feedback.textContent = text;
    feedback.style.left = left;
    feedback.hidden = false;
    fade = window.setTimeout(() => { feedback.hidden = true; }, 750);
  }
  let x = 0, y = 0, last = 0, side = 0, held = false, rate = 1, timer = 0;
  let touch = false;
  surface.addEventListener('pointerdown', e => {
    touch = e.pointerType === 'touch' && !root.querySelector('.btp-open');
    surface.onpointerup = null;
    if (!touch || root.classList.contains('locked')) return;
    x = e.clientX;
    y = e.clientY;
    const wasIdle = root.classList.contains('btp-idle');
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!root.isConnected || video.paused) return;
      rate = video.playbackRate;
      showFeedback('2×','50%');
      engine.setPlaybackRate(2);
      held = true;
    },450);
    surface.onpointerup = up => {
      surface.onpointerup = null;
      clearTimeout(timer);
      if (held) {
        held = false;
        engine.setPlaybackRate(rate);
        return;
      }
      if (up.clientY - y > 72 && !document.fullscreenElement && !document.body.classList.contains('mini')) {
        minimize();
        return;
      }
      const rect = surface.getBoundingClientRect();
      const direction = x - rect.left < rect.width / 2 ? -1 : 1;
      if (side === direction && performance.now() - last < 300) {
        root.querySelectorAll<HTMLButtonElement>('.btp-seek-btn')[direction === -1 ? 0 : 1]?.click();
        showFeedback(direction === -1 ? '−10 s' : '+10 s',direction === -1 ? '24%' : '76%');
        side = 0;
      } else {
        side = direction;
        last = performance.now();
        root.classList.toggle('btp-idle', !wasIdle);
      }
    };
  });
  surface.onpointercancel = () => {
    clearTimeout(timer);
    surface.onpointerup = null;
    if (held) engine.setPlaybackRate(rate);
    held = false;
  };
  for (const event of ['click','dblclick']) surface.addEventListener(event, e => {
    if (touch) e.stopImmediatePropagation();
  }, true);
}
