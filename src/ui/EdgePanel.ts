// A solid panel at the edge of the window, as tall as its content. Its inner edge changes the width, its tab folds it into a narrow strip.
import { h, icon } from './dom';
import { store } from '../app/Store';

/** Narrowest, widest and standard (tokens.css), in pixels at the normal interface size. */
const WIDTHS = { left: [180, 420, 240], right: [260, 560, 300] } as const;

export class EdgePanel {
  readonly el: HTMLElement;
  private tab = h('button', { class: 'edge-tab', onclick: () => this.open(!this.isOpen) });
  private grip = h('div', { class: 'edge-grip', role: 'separator', 'aria-orientation': 'vertical', tabIndex: 0, title: 'Drag to change the width, double-click for the standard width' });
  private name = '';
  private lent = false;

  constructor(private at: 'left' | 'right', private body: HTMLElement, name: string) {
    this.el = h('div', { class: 'edge ' + at }, body, this.grip, this.tab);
    const [min, max] = WIDTHS[at], out = at === 'left' ? 1 : -1; // which way is wider
    const set = (w: number) => { this.own = Math.round(Math.min(max, Math.max(min, w))); this.apply(); };
    this.grip.addEventListener('pointerdown', e => {
      if (e.button) return;
      e.preventDefault(); this.grip.focus({ preventScroll: true }); this.grip.setPointerCapture(e.pointerId);
      const x = e.clientX, w = this.width / store.prefs.uiScale;
      const move = (m: PointerEvent) => set(w + (out * (m.clientX - x)) / store.prefs.uiScale);
      const end = () => { this.grip.removeEventListener('pointermove', move); this.grip.removeEventListener('lostpointercapture', end); store.savePrefs(); };
      this.grip.addEventListener('pointermove', move); this.grip.addEventListener('lostpointercapture', end);
    });
    this.grip.addEventListener('dblclick', () => { this.own = 0; store.savePrefs(); });
    this.grip.addEventListener('keydown', e => {
      const d = e.key === 'ArrowRight' ? out : e.key === 'ArrowLeft' ? -out : 0; if (!d) return;
      e.preventDefault(); e.stopPropagation(); set(this.width / store.prefs.uiScale + d * 10); store.savePrefs();
    });
    this.grip.addEventListener('focus', () => this.apply()); // the window may have changed the width
    store.on('prefs', () => this.apply());
    this.rename(name);
  }
  private get own() { return store.prefs[`${this.at}Width`]; }
  private set own(w: number) { store.prefs[`${this.at}Width`] = w; }
  get isOpen() { return store.prefs[`${this.at}Open`]; }
  /** What it covers of the view's width, in CSS pixels. */
  get width() { return this.el.offsetWidth; }

  open(on = true) { if (on !== this.isOpen) { store.prefs[`${this.at}Open`] = on; store.savePrefs(); } }
  /** The phone layout shows the content in its sheet instead; back here, it is put in again. */
  lend(on: boolean) { this.lent = on; if (!on) this.el.prepend(this.body); this.apply(); }
  rename(name: string) { if (name !== this.name) { this.name = name; this.apply(); } }

  private apply() {
    const on = this.isOpen, [min, max, usual] = WIDTHS[this.at], root = document.documentElement.style, prop = this.at === 'left' ? '--left-w' : '--side-w', what = this.name.toLowerCase();
    // a width of the person's own; in a small window the scene comes first
    if (this.own > 0) root.setProperty(prop, `min(${Math.min(max, Math.max(min, this.own))}px * var(--ui), ${this.at === 'left' ? 32 : 40}vw)`); else root.removeProperty(prop);
    this.el.classList.toggle('folded', !on); this.grip.hidden = !on; this.body.hidden = !on && !this.lent;
    this.tab.title = on ? `Hide the ${what} panel` : `Show the ${what} panel`;
    this.tab.setAttribute('aria-label', this.tab.title); this.tab.setAttribute('aria-expanded', String(on));
    this.tab.replaceChildren(icon('chevron', 14), on ? '' : h('span', {}, this.name));
    this.grip.setAttribute('aria-label', `Width of the ${what} panel`);
    const now = Math.round((on ? this.width : 0) / store.prefs.uiScale) || this.own || usual; // it has no width before the page is built, or where it is not shown
    for (const [k, v] of [['now', now], ['min', Math.min(min, now)], ['max', max]]) this.grip.setAttribute(`aria-value${k}`, String(v));
  }
}
