// Scene panel: collections, parenting by drag-and-drop, search, rename, visibility, lock. Limbs start collapsed.
import { h, icon, guard, listen, patch, say } from './dom';
import { menuItem, popover } from './menu';
import { LIGHT_KINDS } from '../model/defaults';
import { store, type Sel } from '../app/Store';
import * as Ops from '../app/Ops';
import { zoneIcon } from '../editor/Labels';
import { jointFault } from '../skeleton/Skeleton';
import type { AgentDef, ControlMode, SceneObject } from '../model/types';
import { ctlColor, CTL_LETTER } from '../editor/threeUtil';

/** A joint's control mode as a coloured badge with its letter; the root has no mode, so its badge is empty. */
export const ctlDot = (m: ControlMode | null) => h('span', { class: 'ctl-dot', 'aria-hidden': 'true', 'data-letter': m ? CTL_LETTER[m] : '', style: `background:#${ctlColor[m ?? 'free'].toString(16).padStart(6, '0')}` });

const typeIcon: Record<string, string> = { mesh: 'cube', zone: 'flag', emitter: 'particles', light: 'light', camera: 'camera', group: 'folder' };

export class Hierarchy {
  readonly el = h('div', { id: 'tree', role: 'region', 'aria-label': 'Scene' });
  private body = h('div', { class: 'tree-body' });
  private headEl = h('div', { class: 'tree-head' });
  private search = h('input', { type: 'text', class: 'tree-search', placeholder: 'Search…', 'aria-label': 'Search the scene', hidden: true });
  private folded = false;
  private collapsed = new Set<string>();
  private limbs = new Set<string>(); // joints opened to show what is under them
  private renaming: string | null = null;
  private drag: Sel | null = null;
  private pending = false;
  private at = ''; // the row that Tab reaches; the arrow keys move it

  constructor() {
    this.el.append(this.headEl, this.search, this.body);
    this.search.addEventListener('input', () => this.render());
    this.search.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); this.toggleSearch(); } });
    store.on('project', () => this.queue()); store.on('selection', () => { this.reveal(); this.queue(); }); store.on('hover', () => this.markHover());
    this.body.addEventListener('dragover', e => e.preventDefault());
    this.body.addEventListener('drop', e => { e.preventDefault(); if (this.drag && (e.target as HTMLElement) === this.body) guard(() => Ops.setParent(this.drag!, null)); this.drag = null; });
    this.render();
  }
  private queue() { if (this.pending) return; this.pending = true; requestAnimationFrame(() => { this.pending = false; this.render(); }); }

  private toggleSearch() {
    this.search.hidden = !this.search.hidden; this.search.value = ''; this.folded = false;
    this.render(); if (!this.search.hidden) this.search.focus();
  }
  /** Open the limbs above the selected joint or part, so a selection made in the viewport is visible here. */
  private reveal() {
    const s = store.active, a = s?.kind === 'joint' || s?.kind === 'part' ? Ops.agentOf(s.agentId) : null; if (!s || !a) return;
    const parent = (id: string | null | undefined) => a.joints.find(j => j.id === id)?.parentId;
    this.collapsed.delete('agent:' + a.id);
    for (let id = s.kind === 'part' ? a.parts.find(x => x.id === s.id)?.jointId : parent(s.id); id; id = parent(id)) { this.limbs.add(id); this.collapsed.delete(id); }
  }

  render() {
    const p = store.project, q = this.search.value.toLowerCase().trim();
    patch(this.headEl,
      h('h2', {}, h('button', { class: 'tree-title', 'aria-expanded': String(!this.folded), title: this.folded ? 'Show the scene panel' : 'Fold the scene panel', onclick: () => { this.folded = !this.folded; this.render(); } }, icon(this.folded ? 'chevron' : 'down', 12), 'Scene')),
      store.selection.filter(s => s.kind === 'object').length > 1 ? h('button', { class: 'node-btn on', title: 'Group selected objects (Ctrl+G)', 'aria-label': 'Group selected objects', onclick: () => guard(groupSelection) }, icon('folder', 14)) : '',
      h('button', { class: 'node-btn on', title: 'Search', 'aria-label': 'Search the scene', 'aria-expanded': String(!this.search.hidden), onclick: () => this.toggleSearch() }, icon('search', 14)));
    this.body.hidden = this.folded; if (this.folded) this.search.hidden = true;
    const match = (n: string) => !q || n.toLowerCase().includes(q), out: HTMLElement[] = [];
    const tree = (name: string, rows: HTMLElement[], head = h('div', { class: 'tree-group' }, name)) => out.push(head, ...(rows.length ? [h('div', { role: 'tree', 'aria-label': name, 'aria-multiselectable': 'true', 'data-key': 'tree ' + name }, rows)] : []));
    const agents = p.agents.flatMap(a => this.agentRows(a, match, !!q));
    if (agents.length) tree('Agents', agents);
    // objects grouped by collection
    const cols = [...new Set([...p.objects.map(o => o.collection || 'Scene'), 'Lighting'])]; // Lighting is always listed: fixtures are made there
    for (const c of cols) {
      const objs = p.objects.filter(o => (o.collection || 'Scene') === c);
      const roots = objs.filter(o => !o.parentId || !p.objects.some(x => x.id === o.parentId));
      const rows: HTMLElement[] = [];
      const walk = (o: SceneObject, depth: number) => {
        const kids = p.objects.filter(x => x.parentId === o.id);
        const any = (x: SceneObject): boolean => match(x.name) || p.objects.filter(k => k.parentId === x.id).some(any);
        if (!any(o)) return;
        rows.push(this.objRow(o, depth, kids.length > 0));
        if (!this.collapsed.has(o.id) || q) for (const k of kids) walk(k, depth + 1);
      };
      roots.forEach(o => walk(o, 0));
      if (c === 'Lighting' && !q) { tree(c, rows, this.lightingHead()); if (!rows.length) out.push(h('div', { class: 'tree-hint' }, 'The scene is always lit. Add fixtures for extra light.')); }
      else if (rows.length) tree(c, rows);
    }
    const none = q && !out.length ? `Nothing matches “${this.search.value.trim()}”.` : '';
    if (none) out.push(h('div', { class: 'empty' }, none));
    if (none && document.activeElement === this.search) say(none);
    if (!p.objects.length && !p.agents.length && !q) out.push(h('div', { class: 'empty' }, 'The scene is empty.', h('br'), 'Use Add below, or start from a template.'));
    patch(this.body, ...out); this.markHover();
    const all = this.rows(); // one row is a Tab stop: the one last used, else the selected one
    this.stop(all.find(r => r.dataset.key === this.at) ?? all.find(r => r.classList.contains('active')) ?? all[0]);
  }
  /** Light up the row of what the pointer is on; when that row is folded away, the one it is under. */
  private markHover() {
    const p = store.project, s = store.hover, a = s?.agentId ? p.agents.find(x => x.id === s.agentId) : null;
    let id: string | null = s?.id ?? null, row: HTMLElement | undefined;
    for (let i = 0; id && i < 100; i++) {
      row = this.rows().find(r => r.dataset.key === id); if (row) break;
      id = a ? (a.parts.find(x => x.id === id)?.jointId ?? a.joints.find(x => x.id === id)?.parentId ?? (id === a.id ? null : a.id)) : p.objects.find(x => x.id === id)?.parentId ?? null;
    }
    for (const r of this.rows()) r.classList.toggle('hov', r === row);
  }
  private rows() { return [...this.body.querySelectorAll<HTMLElement>('.node')]; }
  private stop(row?: HTMLElement) {
    for (const r of this.rows()) { r.tabIndex = r === row ? 0 : -1; for (const b of r.querySelectorAll<HTMLElement>('.node-btn')) b.tabIndex = r.tabIndex; }
  }
  /** The keys of a tree: up and down select the next row, right and left open and close or step in and out. */
  private rowKey(e: KeyboardEvent, id: string) {
    const row = e.currentTarget as HTMLElement;
    if (e.target !== row || e.ctrlKey || e.altKey || e.metaKey) return;
    const all = this.rows(), i = all.indexOf(row), level = (r?: HTMLElement) => +(r?.getAttribute('aria-level') ?? 0), open = row.getAttribute('aria-expanded');
    const fold = () => row.querySelector<HTMLElement>('button.node-twist')!.click(), go = (r?: HTMLElement) => { if (r) { r.focus(); r.click(); } };
    if (e.key === 'ArrowDown') go(all[i + 1]);
    else if (e.key === 'ArrowUp') go(all[i - 1]);
    else if (e.key === 'Home') go(all[0]);
    else if (e.key === 'End') go(all.at(-1));
    else if (e.key === 'ArrowRight') { if (open === 'false') fold(); else if (open) go(all[i + 1]); }
    else if (e.key === 'ArrowLeft') { if (open === 'true') fold(); else go(all.slice(0, i).reverse().find(r => level(r) < level(row))); }
    else if (e.key === 'Enter') row.click();
    else if (e.key === 'F2') { this.renaming = id; this.render(); }
    else return;
    e.preventDefault(); e.stopPropagation();
  }

  private lightingHead() {
    const add = h('button', { class: 'node-btn on', title: 'Add a light fixture', 'aria-label': 'Add a light fixture', onclick: (e: Event) => popover(e.currentTarget as HTMLElement, LIGHT_KINDS.map(([k, name]) => menuItem(name, () => { Ops.addLight(k); }, { icon: 'light' })), { label: 'Add a light fixture', right: true }) }, icon('plus', 14));
    return h('div', { class: 'tree-group with-btn' }, h('span', {}, 'Lighting'), add);
  }

  private row(sel: Sel, name: string, depth: number, opts: { icon?: string; mode?: ControlMode | null; hasKids?: boolean; key?: string; limb?: boolean; title?: string; visible?: boolean; locked?: boolean; onVis?: () => void; onLock?: () => void; drag?: boolean; meta?: string; error?: string }) {
    const key = opts.key ?? sel.id, set = opts.limb ? this.limbs : this.collapsed, closed = set.has(key) !== !!opts.limb;
    const isSel = store.isSelected(sel.kind, sel.id), isAct = store.active?.id === sel.id;
    const nameEl = this.renaming === sel.id ? this.renameInput(sel, name) : h('span', { class: 'node-name' }, name, opts.meta ? [' ', h('span', { style: 'color:var(--text-2);margin-left:3px;font-size:var(--fs-s)' }, opts.meta)] : null);
    return h('div', {
      class: 'node' + (isSel ? ' sel' : '') + (isAct ? ' active' : '') + (opts.visible === false ? ' hidden-obj' : ''), role: 'treeitem', 'aria-selected': String(isSel), 'aria-level': depth + 1, 'aria-expanded': opts.hasKids ? String(!closed) : undefined, 'aria-label': [name, opts.meta, opts.title, opts.error].filter(Boolean).join(', '), 'data-key': sel.id, tabIndex: -1, title: opts.title,
      style: `padding-left:${6 + depth * 14}px`, draggable: opts.drag ? 'true' : undefined,
      onclick: (e: MouseEvent) => { store.select(sel, e.shiftKey || e.ctrlKey || e.metaKey); if (sel.kind === 'joint' || sel.kind === 'agent') store.check('agent'); if (sel.kind === 'object' && Ops.objectOf(sel.id)?.type === 'zone') store.check('objective'); },
      ondblclick: (e: Event) => { if ((e.target as Element).closest('button')) return; this.renaming = sel.id; this.render(); }, // not two quick presses of its buttons
      onmouseenter: () => store.setHover(sel), onmouseleave: () => store.setHover(null),
      onfocusin: (e: Event) => { this.at = sel.id; this.stop(e.currentTarget as HTMLElement); },
      onkeydown: (e: KeyboardEvent) => this.rowKey(e, sel.id),
      ondragstart: () => { this.drag = sel; },
      ondragover: (e: DragEvent) => { if (this.drag && this.drag.id !== sel.id) { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add('drop-target'); } },
      ondragleave: (e: Event) => (e.currentTarget as HTMLElement).classList.remove('drop-target'),
      ondrop: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); (e.currentTarget as HTMLElement).classList.remove('drop-target'); if (this.drag) guard(() => Ops.setParent(this.drag!, sel)); this.drag = null; },
    },
      opts.hasKids ? h('button', { class: 'node-twist', tabIndex: -1, 'data-key': 'fold', 'aria-label': closed ? 'Expand' : 'Collapse', onclick: (e: Event) => { e.stopPropagation(); set.has(key) ? set.delete(key) : set.add(key); this.render(); } }, icon(closed ? 'chevron' : 'down', 12)) : h('span', { class: 'node-twist' }),
      opts.mode !== undefined ? ctlDot(opts.mode) : opts.icon ? icon(opts.icon, 14) : null,
      nameEl,
      opts.error ? h('span', { class: 'node-err', title: opts.error }, icon('warn', 13)) : null,
      opts.onVis ? h('button', { class: 'node-btn' + (opts.visible === false ? ' on' : ''), 'data-key': 'eye', title: opts.visible === false ? 'Show' : 'Hide', 'aria-label': opts.visible === false ? 'Show' : 'Hide', onclick: (e: Event) => { e.stopPropagation(); opts.onVis!(); } }, icon(opts.visible === false ? 'eyeoff' : 'eye', 13)) : null,
      opts.onLock ? h('button', { class: 'node-btn' + (opts.locked ? ' on' : ''), 'data-key': 'lock', title: opts.locked ? 'Unlock' : 'Lock (prevents selection in the viewport and editing)', 'aria-label': opts.locked ? 'Unlock' : 'Lock', onclick: (e: Event) => { e.stopPropagation(); opts.onLock!(); } }, icon(opts.locked ? 'lock' : 'unlock', 13)) : null,
    );
  }

  private renameInput(sel: Sel, name: string) {
    const inp = h('input', { type: 'text', value: name, 'aria-label': 'Rename' });
    const done = (f: EventTarget | null, save: boolean) => {
      if (this.renaming !== sel.id) return;
      this.renaming = null;
      const v = (f as HTMLInputElement).value.trim();
      if (save && v && v !== name) guard(() => store.commit('Rename', () => rename(sel, v))); else this.render();
    };
    listen(inp, 'keydown', e => { const k = (e as KeyboardEvent).key; e.stopPropagation(); if (k === 'Enter' || k === 'Escape') { e.preventDefault(); done(e.currentTarget, k === 'Enter'); } });
    listen(inp, 'blur', e => done(e.currentTarget, true));
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    return h('span', { class: 'node-name' }, inp);
  }

  private objRow(o: SceneObject, depth: number, hasKids: boolean) {
    const role = o.zone && !o.name.toLowerCase().includes(o.zone.role) ? o.zone.role : undefined;
    return this.row({ kind: 'object', id: o.id }, o.name, depth, {
      icon: o.zone ? zoneIcon[o.zone.role] : typeIcon[o.type], hasKids, visible: o.visible, locked: o.locked, drag: true, meta: role,
      onVis: () => store.commit(o.visible ? 'Hide' : 'Show', () => { o.visible = !o.visible; }),
      onLock: () => store.commit(o.locked ? 'Unlock' : 'Lock', () => { o.locked = !o.locked; }),
    });
  }

  private agentRows(a: AgentDef, match: (n: string) => boolean, searching: boolean): HTMLElement[] {
    const key = 'agent:' + a.id, rows: HTMLElement[] = [];
    const own = this.row({ kind: 'agent', id: a.id }, a.name, 0, {
      icon: 'skeleton', hasKids: true, key, visible: a.visible, locked: a.locked, meta: store.project.agents.length > 1 && store.project.training.agentId === a.id ? 'training target' : undefined,
      onVis: () => store.commit(a.visible ? 'Hide agent' : 'Show agent', () => { a.visible = !a.visible; }),
      onLock: () => store.commit(a.locked ? 'Unlock agent' : 'Lock agent', () => { a.locked = !a.locked; }),
    });
    if (this.collapsed.has(key) && !searching) return [own];
    const walk = (pid: string | null, depth: number) => {
      for (const j of a.joints.filter(x => x.parentId === pid)) {
        const kids = a.joints.some(x => x.parentId === j.id) || a.parts.some(x => x.jointId === j.id);
        if (match(j.name) || !searching) rows.push(this.row({ kind: 'joint', id: j.id, agentId: a.id }, j.name, depth, { mode: j.parentId ? j.controlMode : null, hasKids: kids, drag: true, limb: !!j.parentId, title: j.parentId ? `${j.kind} joint, ${j.controlMode === 'ai' ? 'AI' : j.controlMode === 'free' ? 'passive' : j.controlMode}` : 'root joint', meta: j.parentId ? undefined : 'root', error: jointFault(a, j) }));
        if (searching || (j.parentId ? this.limbs.has(j.id) : !this.collapsed.has(j.id))) {
          for (const pt of a.parts.filter(x => x.jointId === j.id)) if (match(pt.name) || !searching) rows.push(this.row({ kind: 'part', id: pt.id, agentId: a.id }, pt.name, depth + 1, { icon: 'cube' }));
          walk(j.id, depth + 1);
        }
      }
    };
    walk(null, 1);
    return rows.length || !searching || match(a.name) ? [own, ...rows] : [];
  }
}

function rename(sel: Sel, v: string) {
  if (sel.kind === 'object') Ops.objectOf(sel.id)!.name = v;
  else if (sel.kind === 'agent') Ops.agentOf(sel.id)!.name = v;
  else { const a = Ops.agentOf(sel.agentId)!; const x = [...a.joints, ...a.parts, ...a.sensors, ...a.actions].find(e => e.id === sel.id); if (x) x.name = v; if (sel.kind === 'sensor' || sel.kind === 'joint') a.savedBrain = a.savedBrain; }
}

export function groupSelection() {
  const objs = store.selection.filter(s => s.kind === 'object').map(s => Ops.objectOf(s.id)!).filter(Boolean);
  if (!objs.length) throw new Error('Select one or more scene objects to group.');
  // an object whose parent is selected too moves along with it; moving both would put the group inside itself
  const inSelection = (o: SceneObject | null): boolean => !!o && (objs.includes(o) || inSelection(Ops.objectOf(o.parentId)));
  const tops = objs.filter(o => !inSelection(Ops.objectOf(o.parentId)));
  const g: SceneObject = { ...structuredClone(tops[0]), id: Math.random().toString(36).slice(2, 10), name: 'Group', type: 'group', mesh: undefined, primitive: undefined, zone: undefined, emitter: undefined, light: undefined, parentId: tops[0].parentId, transform: { p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] } };
  g.physics.body = 'none';
  store.commit('Group objects', p => { p.objects.push(g); for (const o of tops) o.parentId = g.id; });
  store.select({ kind: 'object', id: g.id });
}
