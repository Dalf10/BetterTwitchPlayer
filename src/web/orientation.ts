import { button } from './shell';

type Direction = 'landscape' | 'portrait';
type LockableOrientation = ScreenOrientation & { lock?: (type: Direction) => Promise<void> };
type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

const doc = document as WebkitDocument;
const POINTER_EVENTS = ['pointerdown','pointermove','pointerup','pointercancel','mousemove','click'];
// Elements whose pointer math reads both event coordinates and their own rectangle.
const MEASURED = '.btp-timeline-track,.btp-click-surface,.btp-chat-layer,.btp-chat-layer > *';

const fullscreenElement = () => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;

/**
 * Mobile web button that switches the player between landscape and portrait.
 * Uses the Screen Orientation API where available. iOS has no orientation lock,
 * so there the CSS fullscreen stage is turned by 90 degrees instead.
 */
export class OrientationControl {
  private control?: HTMLButtonElement;
  private host?: Element;
  private locked = false;
  private rotated = false;
  private openedFullscreen = false;
  private busy = false;
  private readonly mobile = matchMedia('(hover:none) and (pointer:coarse)');
  private readonly landscape = matchMedia('(orientation:landscape)');

  constructor(
    private readonly stage: HTMLElement,
    private readonly setCssFullscreen: (active: boolean) => void
  ) {
    new MutationObserver(this.sync).observe(document.body,{attributes:true,attributeFilter:['class']});
    document.addEventListener('fullscreenchange',this.sync);
    document.addEventListener('webkitfullscreenchange',this.sync);
    this.mobile.addEventListener('change',this.sync);
    this.landscape.addEventListener('change',() => {
      // The phone itself was turned: the page now has the right shape without help.
      if (this.rotated) this.setRotated(false);
      this.sync();
    });
    for (const type of POINTER_EVENTS) window.addEventListener(type,this.mapPointer,true);
  }

  /** Adds the button to a newly created player. */
  attach(shadow: ShadowRoot) {
    this.host = shadow.host;
    const control = button('',() => void this.toggle());
    control.className = 'rotate-btn';
    control.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="9" height="15" rx="2"/><path d="M16 12h3a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-9M16 3a5 5 0 0 1 5 5M18.5 6 21 8l2-2.5"/></svg>';
    shadow.querySelector('.btp-root')!.append(control);
    this.control = control;
    for (const element of shadow.querySelectorAll<HTMLElement>(MEASURED)) {
      const measure = element.getBoundingClientRect.bind(element);
      element.getBoundingClientRect = () => {
        const r = measure();
        return this.rotated ? new DOMRect(r.top,innerWidth - r.right,r.height,r.width) : r;
      };
    }
    this.sync();
  }

  private readonly sync = () => {
    const {classList} = document.body;
    const cssFullscreen = classList.contains('btp-web-fullscreen');
    const theater = classList.contains('btp-web-theater');
    const native = fullscreenElement();
    // Fullscreen on the whole page only exists to allow the lock in theater mode.
    if (native === document.documentElement && !theater && !cssFullscreen) void this.exitNative();
    const playerFullscreen = Boolean(native && this.host && native !== document.documentElement && native.contains(this.host));
    const active = theater || cssFullscreen || playerFullscreen;
    if (this.rotated && !cssFullscreen) this.setRotated(false);
    if (!active && this.locked) {
      this.locked = false;
      screen.orientation.unlock();
    }
    if (!this.control) return;
    this.control.hidden = !active || !this.mobile.matches;
    const label = this.isLandscape() ? 'Passa in verticale' : 'Passa in orizzontale';
    if (this.control.title !== label) {
      this.control.title = label;
      this.control.setAttribute('aria-label',label);
    }
  };

  private isLandscape() {
    return this.landscape.matches !== this.rotated;
  }

  private async toggle() {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.rotated) {
        const close = this.openedFullscreen;
        this.setRotated(false);
        if (close) this.setCssFullscreen(false);
      } else if (!await this.lock(this.isLandscape() ? 'portrait' : 'landscape')) {
        await this.rotateStage();
      }
    } finally {
      this.busy = false;
      this.sync();
    }
  }

  private async lock(direction: Direction): Promise<boolean> {
    const orientation = screen.orientation as LockableOrientation | undefined;
    if (typeof orientation?.lock !== 'function') return false;
    const attempt = () => orientation.lock!(direction).then(() => this.locked = true,() => false);
    if (await attempt()) return true;
    // Browser tabs only allow the lock in fullscreen. Use the page to keep theater chat visible.
    if (fullscreenElement() || !document.documentElement.requestFullscreen) return false;
    try {
      await document.documentElement.requestFullscreen();
    } catch {
      return false;
    }
    if (await attempt()) return true;
    await this.exitNative();
    return false;
  }

  private async rotateStage() {
    const opened = !document.body.classList.contains('btp-web-fullscreen') && !fullscreenElement();
    this.setCssFullscreen(true);
    if (fullscreenElement()) await this.exitNative();
    this.setRotated(true);
    this.openedFullscreen = opened;
  }

  private async exitNative() {
    try {
      await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
    } catch {
      // Already closed by the browser.
    }
  }

  private setRotated(active: boolean) {
    this.rotated = active;
    this.openedFullscreen = false;
    document.body.classList.toggle('btp-rotated',active);
  }

  /** Converts screen coordinates to the coordinates of the turned stage. */
  private readonly mapPointer = (event: Event) => {
    if (!this.rotated || !(event instanceof MouseEvent) || !this.stage.contains(event.target as Node)) return;
    const {clientX,clientY} = event;
    Object.defineProperties(event,{clientX:{value:clientY},clientY:{value:innerWidth - clientX}});
  };
}
