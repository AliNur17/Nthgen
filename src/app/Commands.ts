// Command registry, keyboard shortcuts and the command palette (Ctrl+K / F3).
import { h, icon, guard } from '../ui/dom';

export interface Command { id: string; label: string; group: string; keys?: string; run: () => void; enabled?: () => boolean; hidden?: boolean }

export class Commands {
  private list = new Map<string, Command>();
  add(...cs: Command[]) { for (const c of cs) this.list.set(c.id, c); }
  get(id: string) { return this.list.get(id); }
  all() { return [...this.list.values()].filter(c => !c.hidden); }
  run(id: string) { const c = this.list.get(id); if (c && (!c.enabled || c.enabled())) guard(c.run); }

  /** Keys look like "Ctrl+Shift+Z", "Shift+D", "Delete", "G", "Numpad1". */
  bindKeyboard() {
    window.addEventListener('keydown', e => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (document.querySelector('.modal-back, .palette')) return;
      const combo = keyName(e);
      for (const c of this.list.values()) {
        if (!c.keys) continue;
        const ks = c.keys.split(' / ');
        if (!ks.includes(combo)) continue;
        if (typing && !combo.startsWith('Ctrl+')) continue;
        if (c.enabled && !c.enabled()) continue;
        e.preventDefault(); guard(c.run); return;
      }
    });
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
  let k = e.code.startsWith('Numpad') ? e.code : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (k === ' ') k = 'Space';
  if (k === 'Del') k = 'Delete';
  return [...mods, k].join('+');
}
