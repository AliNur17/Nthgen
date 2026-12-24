// Application shell: layout, mode switching, commands & shortcuts, top bar, viewport chrome, status.
import { store } from './Store';
import { Commands, type Command } from './Commands';
import { ProjectManager, CHECKLIST } from './ProjectManager';
import { SimController } from './SimController';
import * as Ops from './Ops';
import { h, clear, btn, icon, modal, toast, guard, checkField, numField } from '../ui/dom';
import { Viewport, type DrawPlane } from '../editor/Viewport';
import { Tools, type ToolId } from '../editor/Tools';
import { Toolbar, type ToolItem } from '../ui/Toolbar';
import { Hierarchy, groupSelection } from '../ui/Hierarchy';
import { Inspector } from '../ui/Inspector';
import { TimelinePanel, keySelection } from '../ui/TimelinePanel';
import { ExperimentPanel, TestPanel } from '../ui/ExperimentPanel';
import { TrainController, TrainPanel } from '../ui/TrainPanel';
import { AnalyzePanel } from '../ui/AnalyzePanel';
import { Home, newProjectWizard } from '../ui/Home';
import { startTour } from '../ui/Onboarding';
import { ops as meshOps, setSelectMode, toggleEditMode, exitEditMode } from '../editor/MeshEditOps';
import { agentIssues } from '../agents/AgentIO';
import { pickAnyFile } from '../persistence/ProjectStorage';
import { parseGLTF, parseOBJParts } from '../persistence/ModelImport';
import { SCHEMA_VERSION, type AppMode, type PrimitiveKind, type Vec3, type ZoneRole } from '../model/types';

const MODES: [AppMode, string, string][] = [
  ['project', 'Project', 'Home: create, open and manage experiments'],
  ['build', 'Build', 'Model the environment: shapes, walls, goals, hazards'],
  ['rig', 'Rig', 'Build the agent body: joints, limits, control modes'],
  ['animate', 'Animate', 'Keyframes and time ranges'],
  ['experiment', 'Experiment', 'Sensors, actions, rewards and live preview'],
  ['train', 'Train', 'Evolve brains and watch them improve'],
  ['analyze', 'Analyze', 'Charts, run comparison and the neural network'],
];

export class App {
  readonly cmds = new Commands();
  readonly pm = new ProjectManager();
  vp!: Viewport; tools!: Tools; sim!: SimController; tc!: TrainController;
  private root = h('div', { id: 'app' });
  private side = h('div', { id: 'side', role: 'complementary', 'aria-label': 'Properties' });
  private vpWrap = h('div', { id: 'viewport-wrap' });
  private vpBar = h('div', { class: 'vp-bar', role: 'toolbar', 'aria-label': 'Viewport options' });
  private guide = h('div', { class: 'guide', role: 'status', 'aria-live': 'polite' });
  private status = h('div', { id: 'status', role: 'status' });
  private checklistEl = h('div', { class: 'checklist' });
  private bottom = h('div', { id: 'bottom' });
  private sideTab: 'inspector' | 'mode' = 'inspector';
  private checklistHidden = false;
  private inspector!: Inspector; private exp!: ExperimentPanel; private train!: TrainPanel; private analyze!: AnalyzePanel; private home!: Home; private timeline!: TimelinePanel; private test!: TestPanel;

  mount(host: HTMLElement) {
    host.append(this.root);
    const main = h('div', { id: 'main', role: 'main' }, this.vpBar, this.vpWrap, this.bottom);
    this.vp = new Viewport(this.vpWrap, store);
    this.tools = new Tools(this.vp);
    this.sim = new SimController(this.vp);
    this.tc = new TrainController(this.sim);
    this.inspector = new Inspector(this.sim, this.vp);
    this.exp = new ExperimentPanel(this.sim, this.inspector);
    this.train = new TrainPanel(this.tc);
    this.analyze = new AnalyzePanel(this.tc, this.sim);
    this.home = new Home(this.pm, () => this.tour());
    this.timeline = new TimelinePanel(this.sim);
    this.test = new TestPanel(this.sim);
    this.bottom.append(this.timeline.el);
    this.vpWrap.append(this.guide, this.viewGizmo(), this.test.el, this.checklistEl);
    this.registerCommands();
    const toolbar = new Toolbar(this.cmds, this.toolItems());
    const tree = new Hierarchy();
    this.root.append(this.topBar(), toolbar.el, tree.el, main, this.side, this.status);
    this.cmds.bindKeyboard();

    // viewport <-> store
    store.on('project', () => { this.vp.sync(); this.tools.attachGizmo(); this.refreshChrome(); });
    store.on('selection', () => {
      this.vp.updateSelection(); this.tools.attachGizmo();
      const k = store.active?.kind;
      if (k === 'agent' || k === 'joint' || k === 'part') store.check('agent');
      if (k === 'object' && Ops.objectOf(store.active!.id)?.zone) store.check('objective');
      if (k && ['object', 'joint', 'part', 'agent', 'range', 'marker'].includes(k) && this.sideTab !== 'inspector') { this.sideTab = 'inspector'; this.layoutSide(); }
      this.refreshChrome();
    });
    store.on('frame', () => { if (!this.sim.active) this.vp.updatePose(); });
    store.on('meshsel', () => { this.vp.updateMeshEdit(); this.tools.attachGizmo(); this.refreshChrome(); });
    store.on('mode', () => { this.layout(); this.vp.updateOverlays(); });
    store.on('sim', () => this.refreshChrome());
    store.on('training', () => this.refreshStatus());
    store.on('saved', () => { this.refreshTop(); });
    store.on('prefs', () => this.applyPrefs());
    store.on('tool', () => this.refreshChrome());
    this.tools.onChange = () => this.refreshChrome();
    this.vp.controls.addEventListener('end', () => this.vp.saveCamera());
    this.pm.onBeforeLoad = () => { this.sim.stop(); if (this.tc.session.running || this.tc.state === 'paused') this.tc.session.stop(); this.tools.setTool('select'); };
    store.on('saved', () => { const c = store.project.editor.camera; this.vp.camera.position.set(...c.p); this.vp.controls.target.set(...c.target); this.vp.controls.update(); this.vp.sync(); if (store.dirty) this.vp.fitAll(); });
    setInterval(() => this.refreshStatus(), 1000);
    this.applyPrefs();
    this.layout();
    this.vp.sync();
  }

  tour() { if (store.mode === 'project') store.setMode('build'); setTimeout(() => startTour(), 50); }

  // ---------------- layout ----------------
  private layout() {
    const m = store.mode;
    if (this.sim.active && (m === 'project' || m === 'analyze')) { /* keep sims; they resume when returning */ this.sim.paused = true; }
    this.vpWrap.querySelectorAll('.home, .analyze').forEach(e => e.remove());
    if (m === 'project') { this.vpWrap.append(this.home.el); this.home.render(); }
    if (m === 'analyze') { this.vpWrap.append(this.analyze.el); this.analyze.render(); }
    this.bottom.style.display = m === 'project' || m === 'analyze' ? 'none' : '';
    this.timeline.el.classList.toggle('tall', m === 'animate');
    if (m === 'rig') { this.vp.overlays.skeleton = true; this.vp.overlays.limits = true; }
    if (m !== 'build' && store.meshSel) exitEditMode();
    this.sideTab = m === 'experiment' || m === 'train' ? 'mode' : 'inspector';
    this.layoutSide();
    this.refreshTop();
    this.refreshChrome();
    requestAnimationFrame(() => { this.vp.resize(); this.timeline.draw(); });
  }
  private layoutSide() {
    const m = store.mode;
    clear(this.side);
    const modePanel = m === 'experiment' ? this.exp : m === 'train' ? this.train : null;
    if (modePanel) {
      const tab = (id: 'inspector' | 'mode', label: string) => h('button', { class: 'side-tab' + (this.sideTab === id ? ' on' : ''), role: 'tab', 'aria-selected': String(this.sideTab === id), onclick: () => { this.sideTab = id; this.layoutSide(); } }, label);
      this.side.append(h('div', { class: 'side-tabs', role: 'tablist' }, tab('mode', m === 'experiment' ? 'Experiment' : 'Training'), tab('inspector', 'Inspector')));
    }
    if (modePanel && this.sideTab === 'mode') { this.side.append(modePanel.el); modePanel.render(); }
    else { this.side.append(this.inspector.el); this.inspector.render(); }
  }

  // ---------------- top bar ----------------
  private nameEl = h('button', { class: 'proj-name', title: 'Rename project' });
  private modesEl = h('div', { class: 'modes', role: 'tablist', 'aria-label': 'Modes' });
  private undoBtn!: HTMLButtonElement; private redoBtn!: HTMLButtonElement;
  private trainPill = h('button', { class: 'train-pill', title: 'Training status: click to open Train mode', onclick: () => store.setMode('train') });
  private topBar() {
    this.nameEl.onclick = () => this.pm.rename();
    this.undoBtn = btn('', () => this.cmds.run('edit.undo'), { icon: 'undo', iconOnly: true, title: 'Undo', shortcut: 'Ctrl+Z' });
    this.redoBtn = btn('', () => this.cmds.run('edit.redo'), { icon: 'redo', iconOnly: true, title: 'Redo', shortcut: 'Ctrl+Y' });
    const playBtn = btn('', () => this.cmds.run('sim.play'), { icon: 'play', iconOnly: true, title: 'Play / pause simulation preview', shortcut: 'Space' });
    const stopBtn = btn('', () => this.cmds.run('sim.stop'), { icon: 'stop', iconOnly: true, title: 'Stop simulation', shortcut: 'Esc' });
    const speed = h('select', { 'aria-label': 'Playback speed', title: 'Simulation & playback speed', style: 'width:auto' }, [0.25, 0.5, 1, 2, 4].map(v => h('option', { value: String(v), selected: v === 1 }, `${v}×`)));
    speed.addEventListener('change', () => { this.sim.speed = +speed.value; });
    for (const [m, label, tip] of MODES) this.modesEl.append(h('button', { role: 'tab', 'data-mode': m, title: `${tip} (Alt+${MODES.findIndex(x => x[0] === m) + 1})`, onclick: () => store.setMode(m) }, label));
    store.on('sim', () => { const p = playBtn.querySelector('svg'); if (p) p.replaceWith(icon(this.sim.active && !this.sim.paused || store.playing ? 'pause' : 'play')); });
    return h('div', { id: 'topbar', role: 'banner' },
      h('span', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Nthgen'), this.nameEl,
      btn('', () => this.cmds.run('file.new'), { icon: 'plus', iconOnly: true, title: 'New experiment' }),
      btn('', () => this.cmds.run('file.open'), { icon: 'open', iconOnly: true, title: 'Open project', shortcut: 'Ctrl+O' }),
      btn('', () => this.cmds.run('file.save'), { icon: 'save', iconOnly: true, title: 'Save', shortcut: 'Ctrl+S' }),
      this.fileMenu(),
      h('span', { class: 'top-sep' }), this.undoBtn, this.redoBtn, h('span', { class: 'top-sep' }),
      this.modesEl, h('span', { class: 'spacer' }),
      playBtn, stopBtn, speed, this.trainPill, h('span', { class: 'top-sep' }),
      btn('', () => this.cmds.palette(), { icon: 'cmd', iconOnly: true, title: 'Command palette', shortcut: 'Ctrl+K' }),
      btn('', () => this.prefsDialog(), { icon: 'gear', iconOnly: true, title: 'Preferences' }),
      btn('', () => this.helpDialog(), { icon: 'help', iconOnly: true, title: 'Help & shortcuts', shortcut: 'F1' }));
  }
  private fileMenu() {
    const d = h('details', { class: 'menu' });
    const item = (label: string, id: string) => h('button', { class: 'menu-item', onclick: () => { d.open = false; this.cmds.run(id); } }, label, this.cmds.get(id)?.keys ? h('kbd', {}, this.cmds.get(id)!.keys!) : null);
    d.append(h('summary', { class: 'btn icon-only', title: 'File menu', 'aria-label': 'File menu' }, icon('dots')),
      h('div', { class: 'menu-pop' }, item('Save as…', 'file.saveAs'), item('Rename…', 'file.rename'), item('Projects…', 'file.open'), item('Export file', 'file.export'), item('Import file…', 'file.import'), item('Import OBJ mesh…', 'add.obj')));
    document.addEventListener('pointerdown', e => { if (!d.contains(e.target as Node)) d.open = false; });
    return d;
  }
  private refreshTop() {
    const p = store.project;
    this.nameEl.replaceChildren(h('span', {}, p.meta.name), store.dirty ? h('span', { class: 'dirty-dot', title: 'Unsaved changes' }) : '');
    this.modesEl.querySelectorAll('button').forEach(b => { const on = b.dataset.mode === store.mode; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
    if (this.undoBtn) { this.undoBtn.disabled = !store.canUndo(); this.undoBtn.title = store.canUndo() ? `Undo ${store.undoLabel()} (Ctrl+Z)` : 'Nothing to undo'; this.redoBtn.disabled = !store.canRedo(); this.redoBtn.title = store.canRedo() ? `Redo ${store.redoLabel()} (Ctrl+Y)` : 'Nothing to redo'; }
    document.title = `${store.dirty ? '• ' : ''}${p.meta.name} · Nthgen`;
  }

  // ---------------- viewport chrome ----------------
  private chromePending = false;
  private refreshChrome() {
    if (this.chromePending) return;
    this.chromePending = true;
    requestAnimationFrame(() => { this.chromePending = false; this.refreshTop(); this.renderVpBar(); this.renderGuide(); this.renderChecklist(); this.refreshStatus(); });
  }
  private renderVpBar() {
    const t = this.tools, vp = this.vp;
    clear(this.vpBar);
    const sel = <T extends string>(label: string, value: T, opts: [T, string][], on: (v: T) => void, title = label) => { const s = h('select', { 'aria-label': label, title }, opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l))); s.addEventListener('change', () => on(s.value as T)); return s; };
    const drawing = t.isDrawing || t.tool === 'freehand' || t.tool === 'objective' || t.tool === 'measure';
    if (drawing || t.tool === 'joint') {
      this.vpBar.append(h('span', { class: 'lbl' }, 'Plane'), sel<DrawPlane>('Drawing plane', t.plane, [['ground', 'Ground'], ['top', 'Top (XZ at height)'], ['front', 'Front (XY)'], ['side', 'Side (ZY)'], ['camera', 'Camera-facing']], v => { t.plane = v; this.refreshChrome(); }, 'Plane that clicks are projected onto'));
      if (t.plane !== 'ground' && t.plane !== 'camera') { const lv = h('input', { type: 'number', value: String(t.planeLevel), step: '0.25', 'aria-label': 'Plane offset', title: 'Plane offset along its normal' }); lv.addEventListener('change', () => { t.planeLevel = +lv.value || 0; }); this.vpBar.append(lv); }
    }
    if (t.tool === 'objective') this.vpBar.append(h('span', { class: 'lbl' }, 'Role'), sel<ZoneRole>('Objective role', t.objectiveRole, [['goal', 'Goal'], ['hazard', 'Hazard'], ['reward', 'Reward zone'], ['penalty', 'Penalty zone'], ['boundary', 'Boundary'], ['finish', 'Finish line'], ['spawn', 'Spawn area'], ['path', 'Path']], v => { t.objectiveRole = v; this.refreshChrome(); }));
    if (t.isDrawing) {
      const xyz = [0, 0, 0].map((_, i) => h('input', { type: 'number', step: '0.25', value: '0', 'aria-label': 'XYZ'[i] + ' coordinate', title: 'XYZ'[i] }));
      this.vpBar.append(h('span', { class: 'lbl' }, 'Point'), ...xyz,
        btn('Add', () => guard(() => { const v = xyz.map(x => parseFloat(x.value)); if (v.some(x => !Number.isFinite(x))) throw new Error('Enter numbers for X, Y and Z.'); t.addTypedPoint(v as Vec3); }), { cls: 'small', title: 'Add a point at exact coordinates' }));
      if (t.draft.length) this.vpBar.append(btn('Finish', () => guard(() => t.finishDraft(false)), { cls: 'small primary', shortcut: 'Enter' }), btn('Close loop', () => guard(() => t.finishDraft(true)), { cls: 'small', shortcut: 'Shift+Enter' }), btn('Cancel', () => t.cancelDraft(), { cls: 'small', shortcut: 'Esc' }));
    }
    const snap = btn('Snap', () => { store.prefs.snap = !store.prefs.snap; store.savePrefs(); this.refreshChrome(); }, { icon: 'grid', cls: 'small' + (store.prefs.snap ? ' on' : ''), title: 'Snap to grid' });
    const grid = h('input', { type: 'number', value: String(store.prefs.gridSize), step: '0.05', min: '0.01', 'aria-label': 'Grid size', title: 'Grid snap size (m)' });
    grid.addEventListener('change', () => { const v = +grid.value; if (v > 0) { store.prefs.gridSize = v; store.savePrefs(); } });
    this.vpBar.append(h('span', { class: 'spacer' }), snap, grid,
      sel('Shading', vp.shading, [['material', 'Material'], ['solid', 'Solid'], ['wire', 'Wireframe']], v => { vp.shading = v; vp.sync(); }),
      this.overlayMenu(),
      btn('', () => { vp.setOrtho(!vp.isOrtho); this.refreshChrome(); }, { icon: 'cube', iconOnly: true, cls: 'small' + (vp.isOrtho ? ' on' : ''), title: 'Orthographic view', shortcut: 'Numpad5' }),
      btn('', () => this.cmds.run('view.frame'), { icon: 'frame', iconOnly: true, cls: 'small', title: 'Frame selected', shortcut: 'F' }),
      btn('', () => this.cmds.run('view.fit'), { icon: 'fit', iconOnly: true, cls: 'small', title: 'Fit all', shortcut: 'Home' }));
  }
  private overlayMenu() {
    const vp = this.vp, d = h('details', { class: 'menu' });
    const names: [keyof typeof vp.overlays, string][] = [['grid', 'Grid'], ['axes', 'Axes'], ['skeleton', 'Skeleton & joints'], ['limits', 'Joint limits'], ['collision', 'Collision shapes'], ['sensors', 'Sensor rays'], ['rewards', 'Reward targets'], ['particles', 'Particles'], ['paths', 'Agent trails']];
    d.append(h('summary', { class: 'btn small', title: 'Overlays' }, icon('eye'), h('span', {}, 'Overlays')),
      h('div', { class: 'menu-pop right' }, names.map(([k, l]) => { const cb = h('input', { type: 'checkbox', checked: vp.overlays[k] }); cb.addEventListener('change', () => { vp.overlays[k] = cb.checked; vp.sync(); vp.updateOverlays(); }); return h('label', { class: 'menu-item' }, cb, l); })));
    return d;
  }
  private viewGizmo() {
    const b = (l: string, v: Parameters<Viewport['setView']>[0], k: string) => h('button', { title: `${l} view (${k})`, 'aria-label': `${l} view`, onclick: () => { this.vp.setView(v); this.refreshChrome(); } }, l);
    return h('div', { class: 'view-gizmo', role: 'group', 'aria-label': 'View presets' }, b('Top', 'top', 'Numpad7'), b('Front', 'front', 'Numpad1'), b('Right', 'right', 'Numpad3'), b('Left', 'left', 'Ctrl+Numpad3'), b('Back', 'back', 'Ctrl+Numpad1'), b('3D', 'persp', 'Numpad0'));
  }

  private renderGuide() {
    const t = this.tools, p = store.project, a = Ops.currentAgent();
    let text = '', level: 'info' | 'warn' | 'error' = 'info', action: HTMLElement | null = null;
    const errs = store.mode !== 'project' && store.mode !== 'build' ? agentIssues(a).filter(i => i.level === 'error') : [];
    if (store.meshSel) text = 'Edit mode: 1 / 2 / 3 select points, edges or faces. E extrude, I inset, F fill, X delete. Tab to finish.';
    else if (t.isDrawing && t.draft.length) text = `${t.draft.length} point${t.draft.length > 1 ? 's' : ''}. Click to add more, click the first point to close the shape, Enter to finish, Esc to cancel.`;
    else if (t.tool === 'points') text = 'Click on the drawing plane to place points, or type exact coordinates in the bar above. Enter finishes.';
    else if (t.tool === 'lines') text = 'Click to place connected points. Each click adds a line from the previous point. Enter to finish, click the first point to close a loop.';
    else if (t.tool === 'polygon') text = 'Click the corners of a closed shape, then click the first point (or Shift+Enter) to make a face.';
    else if (t.tool === 'freehand') text = 'Drag to draw a stroke. When you release, choose what it becomes: wall, path, region, trigger or boundary.';
    else if (t.tool === 'objective') text = `Drag a rectangle on the ground to create a ${t.objectiveRole} zone. Change the role in the bar above.`;
    else if (t.tool === 'joint') text = a ? 'Click an object to connect it, centre to centre, to the selected body (or click empty space for a bare joint). Click a joint to build from it instead.' : 'Click an object to make it the first body (its node sits at its centre of mass), or click empty space for a bare joint.';
    else if (t.tool === 'measure') text = 'Click two points to measure the distance between them.';
    else if (this.sim.active) text = this.sim.kind === 'watch' ? `Watching: ${this.sim.brainLabel}. Space pauses, Esc stops.` : `Preview with ${this.sim.brainLabel.toLowerCase()}. Space pauses, Esc stops.`;
    else if (errs.length) { text = errs[0].text; level = 'error'; }
    else if (this.tc.state === 'running' && store.mode === 'train') { text = 'Training in progress. Watch the best agent at any time, or keep editing other things.'; }
    else {
      const next = CHECKLIST.find(([k]) => p.editor.checklist[k] === false);
      const hints: Record<string, [string, () => void, string]> = {
        agent: ['Select the agent in the hierarchy (or click it in the viewport) to see its joints.', () => { if (p.agents[0]) store.select({ kind: 'agent', id: p.agents[0].id }); }, 'Select agent'],
        objective: ['Select or draw an objective: the goal the agent should reach.', () => { const z = p.objects.find(o => o.zone); if (z) store.select({ kind: 'object', id: z.id }); else this.tools.setTool('objective'); }, 'Show objective'],
        preview: ['Run a preview to watch the untrained agent with live sensors and rewards.', () => { store.setMode('experiment'); this.sim.preview('auto'); }, 'Run preview'],
        changeObject: ['Move or change an object (select it and press G, or edit its fields).', () => this.tools.setTool('move'), 'Move tool'],
        reward: ['Adjust a reward rule so the agent knows what “good” means.', () => store.setMode('experiment'), 'Open rewards'],
        training: ['Start training and let it run for at least one generation.', () => store.setMode('train'), 'Go to Train'],
      };
      if (next) { const [tx, fn, lbl] = hints[next[0]]; text = tx; action = btn(lbl, fn, { cls: 'small primary' }); }
      else if (!p.agents.length && store.mode !== 'project') { text = 'Next: build an agent. Use the Joint tool in Rig mode or start from a template.'; action = btn('Joint tool', () => { store.setMode('rig'); this.tools.setTool('joint'); }, { cls: 'small' }); }
    }
    this.guide.className = 'guide ' + level;
    this.guide.style.display = text && store.mode !== 'project' && store.mode !== 'analyze' ? '' : 'none';
    clear(this.guide);
    this.guide.append(icon(level === 'info' ? 'info' : 'warn', 16), h('span', { class: 'guide-text' }, text), action ?? '');
  }

  private renderChecklist() {
    const c = store.project.editor.checklist, keys = CHECKLIST.filter(([k]) => k in c);
    const show = keys.length && !this.checklistHidden && store.mode !== 'project' && store.mode !== 'analyze' && !this.sim.active;
    this.checklistEl.style.display = show ? '' : 'none';
    if (!show) return;
    const done = keys.filter(([k]) => c[k]).length;
    clear(this.checklistEl);
    this.checklistEl.append(h('div', { class: 'panel-head' }, `Getting started ${done}/${keys.length}`, h('span', { class: 'spacer' }), h('button', { class: 'node-btn on', title: 'Hide checklist', 'aria-label': 'Hide checklist', onclick: () => { this.checklistHidden = true; this.renderChecklist(); } }, icon('x', 12))),
      h('ul', {}, keys.map(([k, l]) => h('li', { class: c[k] ? 'done' : '' }, c[k] ? icon('check', 13) : h('span', { class: 'box' }), l))),
      done === keys.length ? h('div', { style: 'padding:0 10px 10px;color:var(--ok)' }, 'All done. You know the whole loop now.') : '');
  }

  private refreshStatus() {
    const p = store.project, s = this.tc.session;
    const joints = p.agents.reduce((n, a) => n + a.joints.length, 0);
    const issues = agentIssues(Ops.currentAgent());
    clear(this.status);
    this.status.append(
      h('span', {}, `${Math.round(this.vp?.fps ?? 0)} fps`),
      h('span', {}, `${p.objects.length} objects · ${p.agents.length} agents · ${joints} joints`),
      store.selection.length ? h('span', {}, `${store.selection.length} selected`) : '',
      this.sim.active ? h('span', {}, `sim t=${this.sim.primary?.t.toFixed(1)}s${this.sim.sims.length > 1 ? ` ×${this.sim.sims.length}` : ''}`) : '',
      s.state !== 'idle' ? h('span', {}, `training: ${s.state}, gen ${s.gen}${s.champion ? `, champion ${s.champion.result.fitness.toFixed(2)}` : ''}`) : '',
      issues.length ? h('span', { class: 'warn', title: issues.map(i => i.text).join('\n') }, `⚠ ${issues.length} issue${issues.length > 1 ? 's' : ''}`) : '',
      this.vp && this.vp.fps < 25 && (this.sim.sims.length > 4 || this.vp.particles.total > 5000) ? h('span', { class: 'warn' }, 'Low frame rate: fewer agents or particles will help') : '',
      h('span', { class: 'spacer' }), h('span', {}, store.dirty ? 'Unsaved changes' : 'Saved'));
    this.trainPill.className = 'train-pill ' + s.state;
    this.trainPill.replaceChildren(h('span', { class: 'dot' }), s.state === 'idle' ? 'Not training' : `${s.state} · gen ${s.gen}`);
  }

  private applyPrefs() {
    document.body.classList.toggle('high-contrast', store.prefs.highContrast);
    document.body.classList.toggle('reduced-motion', store.prefs.reducedMotion);
    if (this.vp) this.vp.controls.enableDamping = !store.prefs.reducedMotion;
  }

  // ---------------- dialogs ----------------
  private prefsDialog() {
    const pr = store.prefs, save = () => store.savePrefs();
    modal('Preferences', [
      checkField('High contrast', pr.highContrast, v => { pr.highContrast = v; save(); }, { help: 'Stronger borders and text for readability.' }),
      checkField('Reduce motion', pr.reducedMotion, v => { pr.reducedMotion = v; save(); }, { help: 'Turns off camera easing and animated signal flow.' }),
      checkField('Show tool tips', pr.showTips, v => { pr.showTips = v; save(); }),
      checkField('Snap to grid', pr.snap, v => { pr.snap = v; save(); }),
      numField('Grid size', pr.gridSize, v => { if (v > 0) { pr.gridSize = v; save(); } }, { step: 0.05, unit: 'm' }),
      numField('Max particles', pr.maxParticles, v => { pr.maxParticles = Math.max(100, Math.min(20000, Math.round(v))); save(); }, { step: 500, help: 'Global cap on live particles for performance.' }),
      checkField('Recovery copy', pr.autosave, v => { pr.autosave = v; save(); }, { help: 'Keep a recovery copy of unsaved changes in case the page closes unexpectedly.' }),
    ], [{ label: 'Close', cls: 'primary' }]);
  }
  private helpDialog() {
    const groups = new Map<string, Command[]>();
    for (const c of this.cmds.all()) if (c.keys) (groups.get(c.group) ?? groups.set(c.group, []).get(c.group)!).push(c);
    modal('Help & shortcuts', [
      h('p', {}, 'Nthgen lets you build an environment and an agent, give it sensors, actions and rewards, then evolve a neural network brain. Work left to right through the modes in the top bar.'),
      h('div', { class: 'btn-row', style: 'margin-bottom:12px' }, btn('Take the tour', () => { document.querySelector('.modal-back')?.remove(); this.tour(); }, { icon: 'help', cls: 'primary' }), btn('Command palette', () => { document.querySelector('.modal-back')?.remove(); this.cmds.palette(); }, { icon: 'cmd' })),
      h('h3', { style: 'margin:8px 0 4px' }, 'Mouse'),
      h('table', { class: 'data-table' }, h('tbody', {}, [['Left click', 'Select (Shift adds to selection)'], ['Left drag (Box tool)', 'Box select'], ['Left drag on empty space (Select, Joint tool) / middle drag / Alt + left drag', 'Orbit'], ['Right drag', 'Pan'], ['Wheel', 'Zoom'], ['Timeline: Ctrl + wheel', 'Zoom time; Shift + wheel scrolls']].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b))))),
      ...[...groups].map(([g, cs]) => h('div', {}, h('h3', { style: 'margin:12px 0 4px' }, g), h('table', { class: 'data-table' }, h('tbody', {}, cs.map(c => h('tr', {}, h('td', {}, c.label), h('td', {}, h('kbd', {}, c.keys!)))))))),
      h('p', { style: 'margin-top:12px;color:var(--text-2)' }, `Nthgen · project schema v${SCHEMA_VERSION} · projects are stored in this browser (IndexedDB). Export files to back them up or move them.`),
    ], [{ label: 'Close', cls: 'primary' }], { wide: true });
  }

  // ---------------- commands ----------------
  /** Import a model file; every part becomes its own object so it can be rigged part by part. */
  private async importModel() {
    const f = await pickAnyFile('.obj,.glb,.gltf'); if (!f) return;
    try {
      const parts = /\.obj$/i.test(f.name) ? parseOBJParts(await f.text()) : await parseGLTF(/\.gltf$/i.test(f.name) ? await f.text() : await f.arrayBuffer());
      const faces = parts.reduce((n, pt) => n + pt.mesh.F.length, 0);
      const { objs, size } = Ops.importParts(f.name.replace(/\.[^.]+$/, ''), parts, this.groundTarget());
      toast(`Imported ${objs.length} part(s), ${faces} faces. In Rig mode, click a part with the Joint tool to make it a body, then click the others to connect them.`, 'success');
      // shortcut: no unit conversion; big models only get a warning, scale them with the Scale tool
      if (size > 50 || size < 0.05) toast(`The model is ${size.toFixed(2)} m across, so it may use other units (e.g. centimetres). Scale it with S if needed.`, 'warn');
      if (faces > 20000) toast('This model is detailed. Editing and collision hulls may be slow; consider a simplified version.', 'warn');
    } catch (e) { toast((e as Error).message, 'error'); }
  }

  private groundTarget(): Vec3 { const t = this.vp.controls.target; const g = store.prefs.snap ? store.prefs.gridSize : 0; const s = (v: number) => (g ? Math.round(v / g) * g : v); return [s(t.x), 0, s(t.z)]; }

  private registerCommands() {
    const c = this.cmds, edit = () => !!store.meshSel, notEdit = () => !store.meshSel;
    const tool = (id: ToolId, label: string, keys?: string, enabled?: () => boolean): Command => ({ id: 'tool.' + id, label, group: 'Tools', keys, run: () => { if (store.mode === 'project' || store.mode === 'analyze') store.setMode('build'); this.tools.setTool(id); }, enabled });
    const add = (k: PrimitiveKind, label: string): Command => ({ id: 'add.' + k, label: `Add ${label}`, group: 'Add', run: () => { if (store.mode === 'project' || store.mode === 'analyze') store.setMode('build'); Ops.addPrimitive(k, this.groundTarget()); store.check('changeObject'); } });
    // mesh-edit commands first so their keys win while editing
    c.add(...Object.entries(meshOps).map(([k, o]) => ({ id: 'mesh.' + k, label: o.label, group: 'Mesh edit', keys: o.keys, run: o.run, enabled: edit })));
    c.add(
      { id: 'mesh.toggle', label: 'Toggle edit mode', group: 'Mesh edit', keys: 'Tab', run: toggleEditMode, enabled: () => !!store.meshSel || (store.active?.kind === 'object' && Ops.objectOf(store.active.id)?.type === 'mesh') },
      { id: 'mesh.vertex', label: 'Point select', group: 'Mesh edit', keys: '1', run: () => setSelectMode('vertex'), enabled: edit },
      { id: 'mesh.edge', label: 'Edge select', group: 'Mesh edit', keys: '2', run: () => setSelectMode('edge'), enabled: edit },
      { id: 'mesh.face', label: 'Face select', group: 'Mesh edit', keys: '3', run: () => setSelectMode('face'), enabled: edit },
      { id: 'draw.finish', label: 'Finish drawing', group: 'Tools', keys: 'Enter', run: () => this.tools.finishDraft(false), enabled: () => this.tools.isDrawing && this.tools.draft.length > 0 },
      { id: 'draw.close', label: 'Close shape', group: 'Tools', keys: 'Shift+Enter', run: () => this.tools.finishDraft(true), enabled: () => this.tools.isDrawing && this.tools.draft.length > 2 },
      { id: 'edit.escape', label: 'Cancel / stop / deselect', group: 'Edit', keys: 'Escape', run: () => { if (this.tools.isDrawing && this.tools.draft.length) this.tools.cancelDraft(); else if (this.sim.active) this.sim.stop(); else if (this.tools.tool !== 'select') this.tools.setTool('select'); else if (store.meshSel) exitEditMode(); else store.select(null); } },
      { id: 'file.new', label: 'New experiment…', group: 'File', run: () => newProjectWizard(this.pm) },
      { id: 'file.open', label: 'Open project…', group: 'File', keys: 'Ctrl+O', run: () => this.pm.browser() },
      { id: 'file.save', label: 'Save', group: 'File', keys: 'Ctrl+S', run: () => { this.pm.save(); } },
      { id: 'file.saveAs', label: 'Save as…', group: 'File', keys: 'Ctrl+Shift+S', run: () => { this.pm.saveAs(); } },
      { id: 'file.rename', label: 'Rename project…', group: 'File', run: () => { this.pm.rename(); } },
      { id: 'file.export', label: 'Export project file', group: 'File', run: () => this.pm.exportFile() },
      { id: 'file.import', label: 'Import project file…', group: 'File', run: () => { this.pm.importFile(); } },
      { id: 'edit.undo', label: 'Undo', group: 'Edit', keys: 'Ctrl+Z', run: () => { const l = store.undo(); if (l) toast(`Undid: ${l}`, 'info', 1500); }, enabled: () => store.canUndo() },
      { id: 'edit.redo', label: 'Redo', group: 'Edit', keys: 'Ctrl+Y / Ctrl+Shift+Z', run: () => { const l = store.redo(); if (l) toast(`Redid: ${l}`, 'info', 1500); }, enabled: () => store.canRedo() },
      { id: 'edit.delete', label: 'Delete selection', group: 'Edit', keys: 'X / Delete', run: Ops.deleteSelection, enabled: () => store.selection.length > 0 },
      { id: 'edit.duplicate', label: 'Duplicate selection', group: 'Edit', keys: 'Shift+D', run: Ops.duplicateSelection, enabled: () => store.selection.length > 0 },
      { id: 'edit.selectAll', label: 'Select all', group: 'Edit', keys: 'A', run: () => { const p = store.project; store.selection = [...p.objects.filter(o => !o.locked).map(o => ({ kind: 'object' as const, id: o.id })), ...p.agents.map(a => ({ kind: 'agent' as const, id: a.id }))]; store.emit('selection'); }, enabled: notEdit },
      { id: 'edit.deselect', label: 'Deselect all', group: 'Edit', keys: 'Alt+A', run: () => store.select(null) },
      { id: 'edit.group', label: 'Group selected objects', group: 'Edit', keys: 'Ctrl+G', run: groupSelection },
      { id: 'edit.hide', label: 'Hide selected', group: 'Edit', keys: 'H', run: () => store.commit('Hide', () => { for (const s of store.selection) { const o = s.kind === 'object' ? Ops.objectOf(s.id) : s.kind === 'agent' ? Ops.agentOf(s.id) : null; if (o) o.visible = false; } }), enabled: () => store.selection.length > 0 && notEdit() },
      { id: 'edit.unhide', label: 'Show everything', group: 'Edit', keys: 'Alt+H', run: () => store.commit('Show all', p => { for (const o of p.objects) o.visible = true; for (const a of p.agents) a.visible = true; }) },
      tool('select', 'Select', 'Q'), tool('boxselect', 'Box select', 'B'), tool('move', 'Move', 'G'), tool('rotate', 'Rotate', 'R'), tool('scale', 'Scale', 'S'), tool('measure', 'Measure', 'Shift+M'),
      tool('points', 'Points', 'P'), tool('lines', 'Lines', 'Shift+L'), tool('polygon', 'Polygon', 'Shift+P'), tool('freehand', 'Freehand draw', 'D'), tool('objective', 'Objective / boundary', 'O', notEdit), tool('joint', 'Joint', 'J', notEdit),
      add('cube', 'cube'), add('sphere', 'sphere'), add('cylinder', 'cylinder'), add('cone', 'cone'), add('capsule', 'capsule'), add('plane', 'plane'), add('roundedBox', 'rounded box'),
      { id: 'add.obj', label: 'Import model (OBJ, glTF, GLB)…', group: 'Add', run: () => this.importModel() },
      { id: 'add.agent', label: 'Add agent skeleton', group: 'Add', run: () => { const t = this.groundTarget(); Ops.addAgent([t[0], 1, t[2]]); store.check('agent'); store.setMode('rig'); this.tools.setTool('joint'); } },
      { id: 'add.sensor', label: 'Add sensor', group: 'Add', run: () => { Ops.addSensor('raycast'); store.setMode('experiment'); } },
      { id: 'add.emitter', label: 'Add particle emitter', group: 'Add', run: () => { const t = this.groundTarget(); Ops.addEmitter([t[0], 0.5, t[2]]); } },
      { id: 'add.light', label: 'Add light', group: 'Add', run: () => { Ops.addLight(); } },
      { id: 'add.camera', label: 'Add camera', group: 'Add', run: () => { Ops.addCamera(); } },
      { id: 'anim.key', label: 'Insert keyframe', group: 'Animate', keys: 'K / I', run: keySelection, enabled: notEdit },
      { id: 'anim.start', label: 'Go to start', group: 'Animate', keys: 'Shift+ArrowLeft', run: () => store.setFrame(store.project.animation.start) },
      { id: 'anim.end', label: 'Go to end', group: 'Animate', keys: 'Shift+ArrowRight', run: () => store.setFrame(store.project.animation.end) },
      { id: 'anim.prev', label: 'Previous frame', group: 'Animate', keys: 'ArrowLeft', run: () => store.setFrame(store.frame - 1) },
      { id: 'anim.next', label: 'Next frame', group: 'Animate', keys: 'ArrowRight', run: () => store.setFrame(store.frame + 1) },
      { id: 'sim.play', label: 'Play / pause', group: 'Simulation', keys: 'Space', run: () => { if (this.sim.active) this.sim.togglePause(); else if (store.mode === 'experiment' || store.mode === 'train') this.sim.preview('auto'); else { store.playing = store.playing ? 0 : 1; store.emit('sim'); } } },
      { id: 'sim.stop', label: 'Stop simulation', group: 'Simulation', run: () => { this.sim.stop(); store.playing = 0; store.emit('sim'); } },
      { id: 'sim.preview', label: 'Run preview', group: 'Simulation', run: () => this.sim.preview('auto') },
      { id: 'sim.manual', label: 'Manual test (drive actions yourself)', group: 'Simulation', run: () => this.sim.preview('manual') },
      { id: 'train.start', label: 'Start training', group: 'Training', run: () => { store.setMode('train'); this.tc.start(false); } },
      { id: 'train.pause', label: 'Pause / resume training', group: 'Training', run: () => (this.tc.state === 'running' ? this.tc.session.pause() : this.tc.session.resume()) },
      { id: 'train.stop', label: 'Stop training', group: 'Training', run: () => this.tc.session.stop() },
      { id: 'train.watch', label: 'Watch best agent', group: 'Training', run: () => this.tc.watch('best') },
      { id: 'view.frame', label: 'Frame selected', group: 'View', keys: 'F', run: () => { if (!this.vp.frameSelected()) this.vp.fitAll(); } },
      { id: 'view.fit', label: 'Fit all', group: 'View', keys: 'Home', run: () => this.vp.fitAll() },
      { id: 'view.front', label: 'Front view', group: 'View', keys: 'Numpad1', run: () => this.vp.setView('front') },
      { id: 'view.back', label: 'Back view', group: 'View', keys: 'Ctrl+Numpad1', run: () => this.vp.setView('back') },
      { id: 'view.right', label: 'Right view', group: 'View', keys: 'Numpad3', run: () => this.vp.setView('right') },
      { id: 'view.left', label: 'Left view', group: 'View', keys: 'Ctrl+Numpad3', run: () => this.vp.setView('left') },
      { id: 'view.top', label: 'Top view', group: 'View', keys: 'Numpad7', run: () => this.vp.setView('top') },
      { id: 'view.bottom', label: 'Bottom view', group: 'View', keys: 'Ctrl+Numpad7', run: () => this.vp.setView('bottom') },
      { id: 'view.persp', label: 'Perspective view', group: 'View', keys: 'Numpad0', run: () => this.vp.setView('persp') },
      { id: 'view.ortho', label: 'Toggle orthographic', group: 'View', keys: 'Numpad5', run: () => { this.vp.setOrtho(!this.vp.isOrtho); this.refreshChrome(); } },
      { id: 'app.palette', label: 'Command palette', group: 'Help', keys: 'Ctrl+K / F3', run: () => this.cmds.palette() },
      { id: 'app.help', label: 'Help & shortcuts', group: 'Help', keys: 'F1', run: () => this.helpDialog() },
      { id: 'app.tour', label: 'Take the tour', group: 'Help', run: () => this.tour() },
      { id: 'app.prefs', label: 'Preferences', group: 'Help', run: () => this.prefsDialog() },
      ...MODES.map(([m, l], i) => ({ id: 'mode.' + m, label: `${l} mode`, group: 'Modes', keys: `Alt+${i + 1}`, run: () => store.setMode(m) })),
    );
  }

  private toolItems(): (ToolItem | null)[] {
    const on = (id: ToolId) => () => this.tools.tool === id;
    return [
      { cmd: 'tool.select', icon: 'select', name: 'Select', desc: 'Pick objects, joints and zones.', use: 'Click to select, Shift+click to add. Drag empty space to orbit the view. Works in every mode.', activeWhen: on('select') },
      { cmd: 'tool.boxselect', icon: 'box', name: 'Box select', desc: 'Select everything inside a dragged rectangle.', use: 'Drag in the viewport. Shift adds to the selection. In edit mode it selects points.', activeWhen: on('boxselect') },
      { cmd: 'tool.move', icon: 'move', name: 'Move', desc: 'Translate the selection with an on-screen gizmo.', use: 'Drag an arrow to move along one axis, a square for a plane. Snaps when Snap is on.', activeWhen: on('move') },
      { cmd: 'tool.rotate', icon: 'rotate', name: 'Rotate', desc: 'Rotate the selection.', use: 'Drag a ring of the gizmo.', activeWhen: on('rotate') },
      { cmd: 'tool.scale', icon: 'scale', name: 'Scale', desc: 'Resize the selection.', use: 'Drag a handle to scale one axis, the centre for all.', activeWhen: on('scale') },
      { cmd: 'tool.measure', icon: 'measure', name: 'Measure', desc: 'Measure the distance between two points.', use: 'Click two points on surfaces or the drawing plane.', activeWhen: on('measure') },
      null,
      { cmd: 'add.cube', icon: 'cube', name: 'Add cube', desc: 'A box. Use it for floors, walls, steps and obstacles.', use: 'Added at the view centre. One-shot: the Select tool stays active.' },
      { cmd: 'add.sphere', icon: 'sphere', name: 'Add sphere', desc: 'A ball.', use: 'Added at the view centre.' },
      { cmd: 'add.cylinder', icon: 'cylinder', name: 'Add cylinder', desc: 'A cylinder (pillars, wheels, posts).', use: 'Added at the view centre.' },
      { cmd: 'add.cone', icon: 'cone', name: 'Add cone', desc: 'A cone.', use: 'Added at the view centre.' },
      { cmd: 'add.capsule', icon: 'capsule', name: 'Add capsule', desc: 'A rounded cylinder (good limb shapes).', use: 'Added at the view centre.' },
      { cmd: 'add.plane', icon: 'plane', name: 'Add plane', desc: 'A flat surface (ramps, platforms).', use: 'Added at the view centre.' },
      { cmd: 'add.obj', icon: 'mesh', name: 'Import model', desc: 'Import a model from .obj, .glb or .gltf. Each part becomes its own object.', use: 'Then, in Rig mode, click a part with the Joint tool to make it a body and click the others to connect them centre to centre.' },
      null,
      { cmd: 'tool.points', icon: 'points', name: 'Points', desc: 'Place loose points, building a mesh one point at a time.', use: 'Click on the drawing plane. Type exact coordinates in the bar above. Enter to finish.', activeWhen: on('points') },
      { cmd: 'tool.lines', icon: 'lines', name: 'Lines', desc: 'Connected points: the start of walls, paths or a skeleton.', use: 'Click points in order; click the first point to close the loop. Enter to finish.', activeWhen: on('lines') },
      { cmd: 'tool.polygon', icon: 'polygon', name: 'Polygon', desc: 'Draw a closed outline and turn it into a face.', use: 'Click corners, then click the first point (or Shift+Enter).', activeWhen: on('polygon') },
      { cmd: 'tool.freehand', icon: 'freehand', name: 'Freehand', desc: 'Sketch a wall, path, region or boundary with the mouse.', use: 'Drag to draw. The stroke is simplified, then you choose what it becomes.', activeWhen: on('freehand') },
      { cmd: 'tool.objective', icon: 'objective', name: 'Objective', desc: 'Mark goals, hazards, reward zones, boundaries and finish lines.', use: 'Pick the role in the bar above, then drag a rectangle on the ground.', activeWhen: on('objective') },
      null,
      { cmd: 'tool.joint', icon: 'joint', name: 'Joint', desc: 'Build a body from joints and objects, any shape you like.', use: 'Click an object to give it a centre-of-mass node; with a body selected, click another object to connect the two centres. Click empty space to add a bare joint. Mode: Rig.', activeWhen: on('joint') },
      { cmd: 'add.agent', icon: 'skeleton', name: 'New agent', desc: 'Start a new agent with a root body.', use: 'Then add joints with the Joint tool.' },
      { cmd: 'add.sensor', icon: 'sensor', name: 'Add sensor', desc: 'Give the current agent a way to perceive the world.', use: 'Adds a ray sensor and opens Experiment mode to configure it.' },
      { cmd: 'add.emitter', icon: 'particles', name: 'Particle emitter', desc: 'Visual particle effects triggered by events (goal, crash, spawn…).', use: 'Configure preset and trigger in the inspector.' },
      { cmd: 'add.light', icon: 'light', name: 'Light', desc: 'Add a light source.', use: 'Added above the scene.' },
      { cmd: 'add.camera', icon: 'camera', name: 'Camera', desc: 'Add a camera viewpoint you can look through.', use: 'Select it and use “Look through this camera”.' },
      null,
      { cmd: 'mesh.toggle', icon: 'edit', name: 'Edit mesh', desc: 'Edit the points, edges and faces of the selected mesh.', use: 'Select a mesh, press Tab. Extrude, inset, fill and more are in the inspector.', activeWhen: () => !!store.meshSel },
    ];
  }
}
