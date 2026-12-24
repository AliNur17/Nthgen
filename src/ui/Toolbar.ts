// Left toolbar. Every button has a rich tooltip: name, what it does, shortcut, and how to use it.
import { h, icon, clear } from './dom';
import { store } from '../app/Store';
import type { Commands } from '../app/Commands';

export interface ToolItem { cmd: string; icon: string; name: string; desc: string; use: string; activeWhen?: () => boolean }

const SEP = null;

export class Toolbar {
  readonly el = h('div', { id: 'toolbar', role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'vertical' });
  private tip: HTMLElement | null = null;
  constructor(private cmds: Commands, private items: (ToolItem | null)[]) {
    for (const t of ['tool', 'mode', 'meshsel', 'prefs'] as const) store.on(t, () => this.render());
    this.render();
  }
  render() {
    clear(this.el);
    for (const it of this.items) {
      if (it === SEP) { this.el.append(h('div', { class: 'tool-sep', role: 'separator' })); continue; }
      const c = this.cmds.get(it.cmd);
      const keys = c?.keys;
      const active = it.activeWhen?.() ?? false;
      const enabled = !c?.enabled || c.enabled();
      const b = h('button', {
        class: 'tool' + (active ? ' active' : ''), 'aria-label': it.name + (keys ? ` (${keys})` : ''), 'aria-pressed': it.activeWhen ? String(active) : undefined, disabled: !enabled,
        onclick: () => { this.hideTip(); this.cmds.run(it.cmd); },
        onmouseenter: () => this.showTip(b, it, keys), onmouseleave: () => this.hideTip(), onfocus: () => this.showTip(b, it, keys), onblur: () => this.hideTip(),
      }, icon(it.icon, 18));
      this.el.append(b);
    }
  }
  private showTip(b: HTMLElement, it: ToolItem, keys?: string) {
    if (!store.prefs.showTips) return;
    this.hideTip();
    const r = b.getBoundingClientRect();
    this.tip = h('div', { class: 'tip', role: 'tooltip', style: `left:${r.right + 8}px;top:${r.top}px` },
      h('strong', {}, it.name, keys ? h('kbd', { style: 'margin-left:6px' }, keys) : null), h('div', { class: 'tip-desc' }, it.desc), h('div', { class: 'tip-meta' }, it.use));
    document.body.append(this.tip);
    const tr = this.tip.getBoundingClientRect();
    if (tr.bottom > innerHeight - 4) this.tip.style.top = `${innerHeight - tr.height - 4}px`;
  }
  private hideTip() { this.tip?.remove(); this.tip = null; }
}
