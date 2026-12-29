// Command registry, keyboard shortcuts and the command palette (Ctrl+K / F3).
import { h, icon, guard } from '../ui/dom';
import { closeMenu } from '../ui/menu';
import { store } from './Store';

export interface Command { id: string; label: string; group: string; keys?: string; run: () => void; enabled?: () => boolean; hidden?: boolean; /** Its keys work only while this has the focus. */ where?: 'view' | 'timeline' }

const TEXT = 'textarea, select, [contenteditable=true], input:not([type=range], [type=checkbox], [type=radio], [type=color], [type=file])';

export class Commands {
  private list = new Map<string, Command>();
  add(...cs: Command[]) { for (const c of cs) this.list.set(c.id, c); }
  get(id: string) { return this.list.get(id); }
  all() { return [...this.list.values()].filter(c => !c.hidden); }
  run(id: string) { const c = this.list.get(id); if (c && (!c.enabled || c.enabled())) guard(c.run); }

  /** Keys look like "Ctrl+Shift+Z", "Shift+D", "Delete", "G", "Numpad1". What has the focus decides which of them are shortcuts:
   *  - a text field: Ctrl and function keys, but undo belongs to typing that is not applied yet
   *  - the timeline: its own keys, then those of the scene
   *  - any other control reached with the keyboard: Ctrl, Alt and function keys and Escape; the rest belongs to the control
   *  - the 3D view, nothing at all, or a control clicked with the mouse: all of them (Tab only in the first two) */
  bindKeyboard() {
    let byKeys = false, typed: EventTarget | null = null; // the focus was moved with the keyboard; a field with typing that is not applied
    window.addEventListener('pointerdown', () => { byKeys = false; }, true);
    window.addEventListener('input', e => { typed = e.target; }, true);
    for (const done of ['change', 'focusout']) window.addEventListener(done, () => { typed = null; }, true);
    window.addEventListener('keydown', e => {
      if (e.isComposing || e.getModifierState('AltGraph')) return; // writing a character
      const t = e.target instanceof HTMLElement ? e.target : document.body, combo = keyName(e);
      if (this.press(combo, t, byKeys, typed === t)) e.preventDefault();
      else if (/^(Shift\+)?(Tab|Enter|Space)$/.test(combo)) byKeys = true;
    });
  }
  /** True when the key was used. */
  private press(combo: string, t: HTMLElement, byKeys: boolean, typing: boolean): boolean {
    const hits = [...this.list.values()].filter(c => c.keys?.split(' / ').includes(combo)), able = (c: Command) => !c.enabled || c.enabled();
    const scene = t.matches('body, #viewport-wrap canvas'), place = t.matches(TEXT) ? 'text' : t.matches('.tl-canvas-wrap canvas') ? 'timeline' : byKeys && !scene ? 'control' : 'view';
    const mod = /Ctrl\+|Alt\+/.test(combo), editing = /^Ctrl\+(Shift\+)?[ZYACVX]$/.test(combo), dialog = document.querySelector('.modal-back, .palette, .tour-card');
    if (combo === 'Space' && (byKeys || dialog) && t.matches('div[role=button], div[role=treeitem]')) { t.click(); return true; }
    if (dialog) return /Ctrl\+/.test(combo) && !editing && hits.length > 0; // nothing acts behind a dialog, nor does the browser's own Save or Open
    if (!mod && document.querySelector('.popover')) return false;
    if (!store.prefs.singleKeys && /^(Shift\+)?(.|Numpad\d)$/.test(combo)) return false;
    if (combo === 'Tab' && (byKeys || !scene)) return false; // someone moving through the page must not get stuck in the view
    if (place === 'text' && (typing && editing || !/Ctrl\+|F\d+$/.test(combo))) return false;
    if (place === 'control' && !mod && !/F\d+$|^Escape$/.test(combo) && !(combo === 'Space' && t.matches('[type=range]')) && !(combo === 'Delete' && t.matches('[aria-selected=true]'))) return false;
    if (t.matches('[type=range], [type=radio]') && /Arrow|Home|End|Page/.test(combo) || t.matches('[type=checkbox], [type=radio], [type=color]') && combo === 'Space') return false;
    const own = hits.filter(c => c.where === place), c = own.find(able) ?? (place === 'timeline' && own.length ? undefined : hits.find(x => !x.where && able(x)));
    if (c) { closeMenu(); guard(c.run); }
    return !!c || (place === 'timeline' && own.length > 0); // the scene never hears the timeline's keys
  }

  palette() {
    if (document.querySelector('.palette')) return;
    const inp = h('input', { type: 'text', placeholder: 'Type a command…', 'aria-label': 'Command search' });
    const ul = h('ul', { role: 'listbox' });
    let idx = 0, shown: Command[] = [];
    const close = () => { el.remove(); back.remove(); };
    const render = () => {
      const q = inp.value.toLowerCase().trim();
      shown = this.all().filter(c => !q || (c.group + ' ' + c.label).toLowerCase().includes(q)).slice(0, 60);
      idx = Math.min(idx, Math.max(0, shown.length - 1));
      ul.replaceChildren(...shown.map((c, i) => h('li', { class: (i === idx ? 'on ' : '') + (c.enabled && !c.enabled() ? 'dis' : ''), role: 'option', onmousedown: (e: Event) => { e.preventDefault(); close(); this.run(c.id); } }, h('span', {}, h('small', {}, c.group + ' › '), c.label), c.keys ? h('kbd', {}, c.keys) : null)));
    };
    inp.addEventListener('input', () => { idx = 0; render(); });
    inp.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { idx = Math.min(shown.length - 1, idx + 1); render(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); render(); e.preventDefault(); }
      else if (e.key === 'Enter') { const c = shown[idx]; close(); if (c) this.run(c.id); }
      else if (e.key === 'Escape') close();
    });
    const back = h('div', { class: 'modal-back', style: 'background:rgba(0,0,0,.3)', onmousedown: close });
    const el = h('div', { class: 'palette', role: 'dialog', 'aria-label': 'Command palette' }, h('div', { style: 'display:flex;align-items:center;padding-left:10px' }, icon('cmd', 16), inp), ul);
    document.body.append(back, el);
    render(); inp.focus();
  }
}

export function keyName(e: KeyboardEvent) {
  const mods = [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.shiftKey ? 'Shift' : '', e.altKey ? 'Alt' : ''].filter(Boolean);
  // the letter that is typed, as long as it is a Latin one; else the key's place on the keyboard, as other programs do
  let k = /^Numpad\d$/.test(e.code) ? e.code : /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : /^(Key.|Digit\d)$/.test(e.code) ? e.code.slice(-1) : e.key;
  if (k === ' ') k = 'Space';
  if (k === 'Del') k = 'Delete';
  return [...mods, k].join('+');
}
