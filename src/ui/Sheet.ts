// The one panel of the phone layout. It slides up from the bottom and holds, as tabs, what stands at the edges of a larger window.
// The 3D view gets the room that is left, so the sheet never covers it.
import { h, btn, patch } from './dom';

export type SheetTab = 'scene' | 'props' | 'run';
const TABS: [SheetTab, string][] = [['scene', 'Scene'], ['props', 'Properties'], ['run', 'Run']];
/** How tall its content can be, as a share of the window: only the tabs show; about half; nearly all. */
export const STOPS = [0, 0.38, 0.66] as const;
/** Where it comes to rest when it is let go: the nearest stop, a little further on in the direction it was moved. */
export const restAt = (share: number, dir: number) => STOPS.reduce<number>((a, b) => (Math.abs(b - share - dir * 0.1) < Math.abs(a - share - dir * 0.1) ? b : a), STOPS[0]);

export class Sheet {
  private grip = h('button', { class: 'sheet-grip', onclick: () => this.open(STOPS[(STOPS.indexOf(this.share as 0) + 1) % STOPS.length]) });
  private tabs = h('div', { class: 'sheet-tabs', role: 'group', 'aria-label': 'Panel' });
  private head = h('div', { class: 'sheet-head', role: 'region', 'aria-label': 'Panel tabs' }, this.grip, this.tabs);
  private body = h('div', { class: 'sheet-body' });
  readonly el = h('div', { id: 'sheet' }, this.head, this.body);
  private share: number = STOPS[0];
  private stop: (() => void) | null = null;
  tab: SheetTab = 'scene';

  /** `changed` is called when another tab was picked, and answers with `put`. */
  constructor(private changed: () => void) {
    let dragged = false;
    this.head.addEventListener('pointerdown', e => {
      dragged = false; if (e.button) return;
      const y = e.clientY, from = this.height, all = this.el.parentElement!.clientHeight; let last = y, dir = 0;
      const move = (m: PointerEvent) => {
        if (!dragged) { if (Math.abs(m.clientY - y) < 8) return; dragged = true; this.head.setPointerCapture(m.pointerId); }
        dir = Math.sign(last - m.clientY) || dir; last = m.clientY; this.size(Math.min(STOPS[2], Math.max(0, (from + y - m.clientY) / all)));
      };
      const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); if (dragged) this.open(restAt(this.height / all, dir)); };
      addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
    });
    this.head.addEventListener('click', e => { if (dragged) { e.stopPropagation(); e.preventDefault(); } dragged = false; }, true); // letting go of the sheet presses nothing
    this.head.addEventListener('keydown', e => {
      const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0; if (!d) return;
      e.preventDefault(); e.stopPropagation(); this.open(STOPS[Math.min(2, Math.max(0, STOPS.indexOf(this.share as 0) + d))]);
    });
    this.open(STOPS[0]);
  }
  /** What its content takes from the 3D view, in CSS pixels. */
  get height() { return this.body.offsetHeight; }
  get isOpen() { return this.share > 0; }

  private size(share: number) { this.share = share; this.el.style.setProperty('--open', String(share)); this.body.inert = !share; }
  open(share: number) {
    if (!share && this.body.contains(document.activeElement)) (this.tabs.querySelector('[aria-pressed=true]') as HTMLElement | null)?.focus({ preventScroll: true });
    this.size(share);
    this.grip.title = share === STOPS[2] ? 'Lower the panel' : 'Raise the panel'; this.grip.setAttribute('aria-label', this.grip.title); this.grip.setAttribute('aria-expanded', String(share > 0));
  }
  /** Show a tab, raised unless told otherwise. */
  show(tab: SheetTab, share: number = Math.max(this.share, STOPS[1])) { this.tab = tab; this.changed(); this.open(share); }
  /** The content of the current tab, and how to stop what runs, if something does. */
  put(content: HTMLElement[], stop: (() => void) | null) {
    if (content.length !== this.body.children.length || content.some((e, i) => e !== this.body.children[i])) { patch(this.body, ...content); this.body.scrollTop = 0; }
    this.stop = stop;
    patch(this.tabs, ...TABS.map(([id, label]) => h('button', { class: 'side-tab' + (id === this.tab ? ' on' : ''), 'data-key': id, 'aria-pressed': String(id === this.tab), onclick: () => (id === this.tab && this.isOpen ? this.open(STOPS[0]) : this.show(id)) }, label)),
      stop ? btn('', () => this.stop?.(), { icon: 'stop', iconOnly: true, title: 'Stop the simulation', cls: 'ghost' }) : null);
  }
}
