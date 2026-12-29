// The dock at the bottom of the viewport: the tools of the current mode (see dock.ts), each with a rich tooltip.
import { h, icon, patch } from './dom';
import { menuItem, menuSep, popover } from './menu';
import { dockFor, entryItems, TOOLS, type DockEntry } from './dock';
import { store } from '../app/Store';
import type { Commands } from '../app/Commands';
import { isPhone, onPhone } from './phone';

export class Toolbar {
  readonly el = h('div', { id: 'toolbar', role: 'toolbar', 'aria-label': 'Tools' });
  private tip: HTMLElement | null = null;
  constructor(private cmds: Commands, private active: () => string) {
    for (const t of ['tool', 'mode', 'meshsel', 'prefs'] as const) store.on(t, () => this.render());
    onPhone(() => this.render()); this.render();
  }
  render() {
    this.hideTip();
    const out: HTMLElement[] = [];
    let group = '';
    for (const e of dockFor(store.mode, this.active(), isPhone())) {
      const g = typeof e === 'string' || 'primary' in e ? 'tools' : 'menus';
      if (group && g !== group) out.push(h('div', { class: 'tool-sep', role: 'separator' }));
      group = g;
      out.push(...this.entry(e));
    }
    patch(this.el, ...out);
  }
  private entry(e: DockEntry): HTMLElement[] {
    if (typeof e === 'string') return [this.tool(e)];
    const cur = entryItems(e).find(c => c === this.active());
    const caret = (cls: string, label: string, ...kids: (Node | string)[]) => {
      return h('button', { class: cls, 'data-key': label, 'aria-label': label, 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: (ev: Event) => { this.hideTip(); popover(ev.currentTarget as HTMLElement, [...e.items.map(c => (c ? this.item(c) : menuSep())), 'note' in e && e.note ? h('p', { class: 'menu-stats' }, e.note) : null], { label }); } }, ...kids, icon('down', 12));
    };
    if ('primary' in e) return [this.tool(cur ?? e.primary), caret('tool caret', 'More selection tools')];
    // a menu shows the tool picked from it, so the active tool is always visible
    return [caret('tool wide' + (cur ? ' active' : ''), e.label, icon(cur ? TOOLS[cur].icon : e.icon, 17), h('span', {}, cur ? TOOLS[cur].name : e.label))];
  }
  private item(cmd: string) {
    const c = this.cmds.get(cmd), t = TOOLS[cmd];
    return menuItem(t.name, () => this.cmds.run(cmd), { icon: t.icon, keys: c?.keys, title: `${t.desc} ${t.use}`.trim(), disabled: !!c?.enabled && !c.enabled(), on: cmd === this.active() });
  }
  private tool(cmd: string) {
    const c = this.cmds.get(cmd), t = TOOLS[cmd], on = cmd === this.active();
    return h('button', {
      class: 'tool' + (on ? ' active' : ''), 'aria-label': t.name + (c?.keys ? ` (${c.keys})` : ''), 'aria-pressed': String(on), disabled: !!c?.enabled && !c.enabled(),
      onclick: () => { this.hideTip(); this.cmds.run(cmd); },
      onmouseenter: (e: Event) => this.showTip(e.currentTarget as HTMLElement, cmd), onmouseleave: () => this.hideTip(), onfocus: (e: Event) => { const b = e.currentTarget as HTMLElement; if (b.matches(':focus-visible')) this.showTip(b, cmd); }, onblur: () => this.hideTip(),
    }, icon(t.icon, 18), h('span', { class: 'tool-label' }, t.name));
  }
  private showTip(b: HTMLElement, cmd: string) {
    if (!store.prefs.showTips) return;
    this.hideTip();
    const t = TOOLS[cmd], keys = this.cmds.get(cmd)?.keys, r = b.getBoundingClientRect();
    this.tip = h('div', { class: 'tip', role: 'tooltip' }, h('strong', {}, t.name, keys ? h('kbd', { style: 'margin-left:6px' }, keys) : null), h('div', { class: 'tip-desc' }, t.desc), h('div', { class: 'tip-meta' }, t.use));
    document.body.append(this.tip);
    this.tip.style.left = `${Math.max(8, Math.min(innerWidth - this.tip.offsetWidth - 8, r.left + r.width / 2 - this.tip.offsetWidth / 2))}px`;
    this.tip.style.top = `${r.top - this.tip.offsetHeight - 10}px`;
  }
  private hideTip() { this.tip?.remove(); this.tip = null; }
}
