// Application shell: layout, mode switching, commands & shortcuts, top bar, floating viewport chrome, menus.
import { LIMITS, roleName } from '../model/defaults';
import { fixButton } from '../ui/Cards';
import { store, type Sel } from './Store';
import { Commands, type Command } from './Commands';
import { ProjectManager, CHECKLIST } from './ProjectManager';
import { SimController } from './SimController';
import * as Ops from './Ops';
import { h, btn, icon, modal, toast, guard, checkField, selectField, numField, openSection, numInput, listen, patch, say } from '../ui/dom';
import { menuItem, menuSep, popover, closeMenu } from '../ui/menu';
import { Viewport, type DrawPlane, type Shading, type ViewName } from '../editor/Viewport';
import { AxisBall } from '../editor/AxisBall';
import type { LayerId } from '../editor/layers';
import { Tools, type ToolId } from '../editor/Tools';
import { Toolbar } from '../ui/Toolbar';
import { Hierarchy, groupSelection } from '../ui/Hierarchy';
import { Inspector } from '../ui/Inspector';
import { TimelinePanel, keySelection } from '../ui/TimelinePanel';
import { ExperimentPanel, TestPanel } from '../ui/ExperimentPanel';
import { importBrain } from './Brains';
import { TrainController, TrainPanel } from '../ui/TrainPanel';
import { AnalyzePanel } from '../ui/AnalyzePanel';
import { Home, newProjectWizard } from '../ui/Home';
import { startTour } from '../ui/Onboarding';
import { nextStep } from './guide';
import { ops as meshOps, setSelectMode, toggleEditMode, exitEditMode } from '../editor/MeshEditOps';
import { EdgePanel } from '../ui/EdgePanel';
import { arrangePanel, rowDialog, scatterDialog } from '../ui/Arrange';
import { posed, sizeOf } from '../scene/Arrange';
import { canKeep, openLibrary, saveToLibrary } from '../ui/Library';
import { Sheet, STOPS, type SheetTab } from '../ui/Sheet';
import { isPhone, isTouch, largerScreen, onPhone } from '../ui/phone';
import { PRECISE } from '../ui/dock';
import { setupIssues, winningRules } from '../agents/Setup';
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
const modeTip = (m: AppMode) => { const i = MODES.findIndex(x => x[0] === m); return `${MODES[i][2]} (Alt+${i + 1})`; };
const VIEWS: [string, ViewName][] = [['Front', 'front'], ['Right', 'right'], ['Top', 'top'], ['Back', 'back'], ['Left', 'left'], ['3D', 'persp']];

export class App {
  readonly cmds = new Commands();
  readonly pm = new ProjectManager();
  vp!: Viewport; tools!: Tools; sim!: SimController; tc!: TrainController;
  private root = h('div', { id: 'app' });
  private side = h('div', { id: 'side', role: 'complementary', 'aria-label': 'Properties' });
  private vpWrap = h('div', { id: 'viewport-wrap' });
  private options = h('div', { class: 'tool-options', role: 'toolbar', 'aria-label': 'Tool options' });
  private guide = h('div', { class: 'guide' });
  private guideSaid = '';
  private point = [0, 1, 2].map(i => h('input', { type: 'number', step: '0.25', value: '0', 'aria-label': 'XYZ'[i] + ' coordinate', title: 'XYZ'[i] })); // kept, so that typed coordinates survive a redraw
  private alerts = h('div', { class: 'alerts' });
  private stats = h('div', { class: 'menu-stats' });
  private bottom = h('div', { id: 'bottom' });
  private tree = new Hierarchy();
  private left = new EdgePanel('left', this.tree.el, 'Scene'); private right = new EdgePanel('right', this.side, 'Properties');
  private leftSide = h('div', { id: 'left' }, this.left.el);
  private sheet = new Sheet(() => this.layoutSide(true)); // on a phone, instead of the panels at the edges
  private ran = false;
  private sideTab: 'inspector' | 'mode' = 'inspector';
  private sideShown = '';
  private stepsHidden = false;
  private waiting = false;
  private inspector!: Inspector; private exp!: ExperimentPanel; private train!: TrainPanel; private analyze!: AnalyzePanel; private home!: Home; private timeline!: TimelinePanel; private test!: TestPanel;

  mount(host: HTMLElement) {
    host.append(this.root);
    const main = h('div', { id: 'main', role: 'main' }, this.vpWrap);
    this.vp = new Viewport(this.vpWrap, store);
    this.tools = new Tools(this.vp);
    this.sim = new SimController(this.vp);
    this.tc = new TrainController(this.sim);
    this.inspector = new Inspector(this.sim, this.vp);
    this.exp = new ExperimentPanel(this.sim, this.inspector);
    this.train = new TrainPanel(this.tc);
    this.analyze = new AnalyzePanel(this.tc, this.sim);
    this.pm.draw = (p, w, h) => this.vp.thumbnail(p, w, h);
    this.home = new Home(this.pm, () => this.tour());
    this.timeline = new TimelinePanel(this.sim);
    this.test = new TestPanel(this.sim);
    this.bottom.append(this.timeline.el);
    this.registerCommands();
    this.cmds.things = q => this.findThings(q);
    const toolbar = new Toolbar(this.cmds, () => 'tool.' + this.tools.tool);
    const viewBtn = btn('View', () => popover(viewBtn, this.viewMenu(), { label: 'View options', right: true }), { icon: 'eye', cls: 'ghost small', title: 'Snap, shading, overlays and statistics' });
    this.vp.insets = () => [this.left.width, this.right.width, this.sheet.height];
    main.append(
      this.leftSide, this.test.caption, new AxisBall(this.vp).el, this.right.el,
      h('div', { id: 'dock' }, this.options, toolbar.el));
    const top = this.topBar(); new ResizeObserver(() => document.documentElement.style.setProperty('--top', `${top.offsetHeight}px`)).observe(top); // messages keep below it
    this.root.append(top, main, this.bottom, this.sheet.el,
      h('div', { id: 'status', role: 'contentinfo', 'aria-label': 'Status' }, this.guide, this.runEl, this.trainPill, h('span', { class: 'view-only' }, this.selEl, this.sizeEl, this.snapBtn, this.alerts, viewBtn)));
    this.cmds.add(...this.timeline.commands()); this.cmds.bindKeyboard();

    // viewport <-> store
    store.on('project', () => { this.vp.sync(); this.tools.attachGizmo(); this.refreshChrome(); });
    store.on('selection', () => {
      this.vp.updateSelection(); this.vp.updateOverlays(); this.tools.attachGizmo();
      const k = store.active?.kind;
      if (k === 'agent' || k === 'joint' || k === 'part') store.check('agent');
      if (k === 'object' && Ops.objectOf(store.active!.id)?.zone) store.check('objective');
      if (!k) this.sideTab = 'mode';
      else if (['object', 'joint', 'part', 'agent', 'range', 'marker'].includes(k)) this.sideTab = 'inspector';
      // a list the person is working in stays; otherwise the sheet follows, at the height it has
      if (k && !(this.sheet.tab === 'scene' && this.sheet.isOpen)) this.sheet.tab = 'props'; else if (!k && this.sheet.tab === 'props' && this.modePanel) this.sheet.tab = 'run';
      this.layoutSide();
      this.refreshChrome();
    });
    store.on('frame', () => { if (!this.sim.active) this.vp.updatePose(); });
    store.on('meshsel', () => { this.vp.updateMeshEdit(); this.tools.attachGizmo(); this.refreshChrome(); });
    store.on('mode', () => { this.layout(); this.vp.updatePose(); this.vp.updateOverlays(); });
    store.on('sim', () => {
      const on = this.sim.active; this.placePlot(); if (on === this.ran) { this.refreshChrome(); return; }
      this.ran = on; if (!isPhone()) { this.refreshChrome(); return; }
      // a preview is there to be watched; driven by hand, it needs its sliders
      if (on && this.sim.kind === 'preview') this.sheet.show('run', this.sim.brainLabel === 'Manual control' ? STOPS[1] : STOPS[0]); else this.layoutSide(true);
      this.refreshChrome();
    });
    let phase = '';
    store.on('training', () => { this.refreshStatus(); const now = `${this.tc.state}|${this.tc.session.lastGeneration.length > 0}`; if (now !== phase) { phase = now; this.renderGuide(); } });
    store.on('saved', () => { this.refreshTop(); });
    store.on('prefs', () => { this.applyPrefs(); this.placePlot(); });
    store.on('tool', () => this.refreshChrome());
    this.tools.onChange = () => this.refreshChrome();
    this.tools.onContext = e => this.contextMenu(e);
    this.pm.onBeforeLoad = () => { this.sim.stop(); if (this.tc.session.running || this.tc.state === 'paused') this.tc.session.stop(); this.tc.forget(); this.analyze.reset(); this.tools.setTool('select'); };
    this.pm.onLoaded = fresh => { const frame = fresh && !this.vp.ownView; this.stepsHidden = false; this.vp.restoreCamera(); this.vp.sync(); if (frame) this.vp.frameAgents(true); this.tc.recover(); };
    this.pm.unsavedTraining = () => [this.tc.unsaved, this.analyze.unsaved].filter(Boolean).join(' ');
    this.analyze.openCopy = async p => { if (await this.pm.confirmDiscard()) { this.pm.load(p, 'new'); toast(`Opened “${p.meta.name}”. It is a new project: save it to keep it.`, 'success', 6000); } };
    this.pm.onBeforeSave = () => this.vp.saveCamera();
    setInterval(() => this.refreshStatus(), 1000);
    this.applyPrefs();
    onPhone(() => this.arrange()); this.arrange();
    this.vp.sync();
  }

  tour() { if (store.mode === 'project') store.setMode('build'); setTimeout(() => { startTour(t => this.reveal(t), () => this.renderGuide()); this.renderGuide(); }, 50); }

  // ---------------- layout ----------------
  /** A phone has one sheet where a larger window has panels at both edges. */
  private arrange() {
    const phone = isPhone(); document.body.classList.toggle('phone', phone);
    this.left.lend(phone); this.right.lend(phone); if (!phone) this.leftSide.append(this.test.el);
    else { if (store.meshSel) exitEditMode(); if (PRECISE.includes(this.tools.tool)) this.tools.setTool('select'); }
    this.layout();
  }
  /** The plot of a run: in the run's panel, or large below the view where the timeline is in Animate. */
  private placePlot() {
    const { plot, slot } = this.test, wide = plot.wide && !isPhone() && this.sim.single && ['build', 'rig', 'experiment', 'train'].includes(store.mode);
    if ((plot.el.parentElement === this.bottom) !== wide) { (wide ? this.bottom : slot).append(plot.el); plot.update(true); }
    this.bottom.hidden = store.mode !== 'animate' && !wide;
  }
  private reveal(what: SheetTab) { if (isPhone()) this.sheet.show(what); else (what === 'scene' ? this.left : this.right).open(); }
  private showOrHide(what: SheetTab, edge: EdgePanel) { if (!isPhone()) edge.open(!edge.isOpen); else if (this.sheet.tab === what && this.sheet.isOpen) this.sheet.open(STOPS[0]); else this.sheet.show(what); }
  private get modePanel() { return store.mode === 'experiment' ? this.exp : store.mode === 'train' ? this.train : null; }
  private layout() {
    const m = store.mode;
    closeMenu();
    // a preview waits while a page covers the view, and goes on afterwards unless it was paused already
    const covered = m === 'project' || m === 'analyze';
    if (this.sim.active && covered && !this.sim.paused) { this.waiting = this.sim.paused = true; store.emit('sim'); }
    else if (!covered) { if (this.waiting && this.sim.active) { this.sim.paused = false; store.emit('sim'); } this.waiting = false; }
    this.root.dataset.mode = m; // the stylesheet hides the floating panels where there is no 3D view
    const left = !covered && !!document.activeElement?.closest('.home, .analyze'); // the keyboard goes on in the view
    this.vpWrap.querySelectorAll('.home, .analyze').forEach(e => e.remove()); if (left) this.vp.renderer.domElement.focus({ preventScroll: true });
    if (m === 'project') { this.vpWrap.append(this.home.el); this.home.render(); }
    if (m === 'analyze') { this.vpWrap.append(this.analyze.el); this.analyze.render(); }
    this.timeline.el.hidden = m !== 'animate'; this.placePlot();
    if (m !== 'build' && store.meshSel) exitEditMode();
    this.sideTab = this.modePanel ? 'mode' : 'inspector';
    if (this.modePanel) this.sheet.tab = 'run'; else if (this.sheet.tab === 'run' && !this.sim.active) this.sheet.tab = store.active ? 'props' : 'scene';
    this.layoutSide(true);
    this.refreshTop();
    this.refreshChrome();
    requestAnimationFrame(() => { this.vp.resize(); this.timeline.draw(); });
  }
  /** The side panel shows the mode's own panel, the selection's inspector, both as tabs, or nothing. On a phone the tabs are those of the sheet. */
  private layoutSide(force = false) {
    const m = store.mode, modePanel = this.modePanel, sel = store.selection.length > 0, at = isPhone() ? this.sheet.tab : null;
    const showMode = !!modePanel && (at ? at === 'run' : this.sideTab === 'mode' || !sel), key = `${m}|${showMode}|${sel}|${at}`;
    if (key === this.sideShown && !force) return; // the panels redraw themselves
    this.sideShown = key;
    this.right.el.hidden = !modePanel && !sel;
    this.right.rename(!showMode ? 'Properties' : m === 'experiment' ? 'Experiment' : 'Training');
    const tab = (id: 'inspector' | 'mode', label: string) => { const on = showMode === (id === 'mode'); return h('button', { class: 'side-tab' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: () => { this.sideTab = id; this.layoutSide(); } }, label); };
    const panel = showMode ? modePanel : sel && at !== 'run' ? this.inspector : null;
    if (at) {
      patch(this.side, panel?.el ?? h('div', { class: 'empty' }, at === 'run' ? (this.sim.active ? '' : ['Nothing is running.', h('br'), btn('Run preview', () => this.cmds.run('sim.preview'), { cls: 'primary', icon: 'play' }), ' ', btn('Go to Train', () => store.setMode('train'))]) : 'Nothing is selected. Tap something in the view, or in Scene.'));
      this.sheet.put(at === 'scene' ? [this.tree.el] : at === 'run' ? [this.test.el, this.side] : [this.side], this.sim.active ? () => this.sim.stop() : null);
    } else patch(this.side, modePanel && sel ? h('div', { class: 'side-tabs', role: 'group', 'aria-label': 'Side panel' }, tab('mode', m === 'experiment' ? 'Experiment' : 'Training'), tab('inspector', 'Selection')) : null, panel?.el);
    panel?.render();
  }

  // ---------------- top bar ----------------
  private nameEl = h('button', { class: 'proj-name', title: 'Project menu', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
  private modesEl = h('nav', { class: 'modes', 'aria-label': 'Modes' });
  private titleEl = h('h1', { class: 'sr-only' }); // Home has a visible one
  private undoBtn!: HTMLButtonElement; private redoBtn!: HTMLButtonElement; private saveBtn!: HTMLButtonElement; private playBtn!: HTMLButtonElement;
  private topBar() {
    const run = (id: string) => () => this.cmds.run(id), cmd = (label: string, id: string, ic?: string) => menuItem(label, run(id), { icon: ic, keys: this.cmds.get(id)?.keys });
    this.nameEl.onclick = () => popover(this.nameEl, [
      cmd('New experiment…', 'file.new', 'plus'), cmd('Open…', 'file.open', 'open'), menuSep(),
      cmd('Save', 'file.save', 'save'), cmd('Save as…', 'file.saveAs'), cmd('Rename…', 'file.rename'), cmd('Project settings…', 'file.settings', 'gear'), menuSep(),
      cmd('Import project file…', 'file.import', 'upload'), cmd('Export project file', 'file.export', 'download')], { label: 'Project menu' });
    this.undoBtn = btn('', run('edit.undo'), { icon: 'undo', iconOnly: true, cls: 'ghost', title: 'Undo', shortcut: 'Ctrl+Z' });
    this.undoBtn.addEventListener('contextmenu', e => { e.preventDefault(); this.historyMenu(); });
    this.redoBtn = btn('', run('edit.redo'), { icon: 'redo', iconOnly: true, cls: 'ghost', title: 'Redo', shortcut: 'Ctrl+Y' });
    this.saveBtn = btn('Save', run('file.save'), { cls: 'small keep', title: 'Save your changes', shortcut: 'Ctrl+S' });
    this.playBtn = btn('', run('sim.play'), { icon: 'play', iconOnly: true, title: 'Play / pause', shortcut: 'Space' });
    const more: HTMLButtonElement = btn('', () => popover(more, [
      cmd('Find a command or an object…', 'app.palette', 'cmd'), cmd('Undo history…', 'edit.history', 'undo'), cmd('Preferences…', 'app.prefs', 'gear'), menuSep(), cmd('Help & shortcuts', 'app.help', 'help'), cmd('Take the tour', 'app.tour')], { label: 'More', right: true }), { icon: 'dots', iconOnly: true, cls: 'ghost', title: 'Commands, preferences and help' });
    for (const [m, label] of MODES) if (m !== 'project') this.modesEl.append(h('button', { 'data-mode': m, title: modeTip(m), onclick: () => store.setMode(m) }, label));
    return h('div', { id: 'topbar', role: 'banner' }, this.titleEl,
      h('div', { class: 'top-group' }, h('button', { class: 'brand', 'data-mode': 'project', title: modeTip('project'), 'aria-label': 'Home', onclick: () => store.setMode('project') }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' })), this.nameEl, this.undoBtn, this.redoBtn, this.saveBtn),
      this.modesEl, h('div', { class: 'top-group end' }, this.playBtn, more));
  }
  private refreshTop() {
    const p = store.project, live = (this.sim.active && !this.sim.paused) || !!store.playing;
    this.nameEl.replaceChildren(h('span', {}, p.meta.name), icon('down', 12));
    document.title = store.mode === 'project' ? 'Nthgen Lab' : `${p.meta.name} · Nthgen Lab`;
    this.modesEl.querySelectorAll('button').forEach(b => { const on = b.dataset.mode === store.mode; b.classList.toggle('active', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); });
    this.titleEl.hidden = store.mode === 'project'; this.titleEl.textContent = `${p.meta.name}, ${MODES.find(x => x[0] === store.mode)![1]}`;
    this.saveBtn.hidden = !store.dirty;
    this.undoBtn.disabled = !store.canUndo(); this.undoBtn.title = store.canUndo() ? `Undo ${store.undoLabel()} (Ctrl+Z). Right-click for all steps.` : 'Nothing to undo';
    this.redoBtn.disabled = !store.canRedo(); this.redoBtn.title = store.canRedo() ? `Redo ${store.redoLabel()} (Ctrl+Y)` : 'Nothing to redo';
    this.playBtn.hidden = (store.mode === 'project' || store.mode === 'analyze') && !this.sim.active;
    this.playBtn.querySelector('svg')!.replaceWith(icon(live ? 'pause' : 'play'));
  }

  // ---------------- viewport chrome ----------------
  private chromePending = false;
  private refreshChrome() {
    if (this.chromePending) return;
    this.chromePending = true;
    requestAnimationFrame(() => { this.chromePending = false; this.refreshTop(); this.renderOptions(); this.renderGuide(); this.refreshStatus(); });
  }
  /** Settings of the current drawing tool, above the dock; nothing for the other tools. */
  private renderOptions() {
    const t = this.tools, out: (Node | string)[] = [];
    const sel = <T extends string>(label: string, value: T, opts: [T, string][], on: (v: T) => void, title = label) => { const s = h('select', { 'aria-label': label, title }, opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l))); listen(s, 'change', e => on((e.currentTarget as HTMLSelectElement).value as T)); return s; };
    if (t.tool === 'objective') out.push(h('span', { class: 'lbl' }, 'Role'), sel<ZoneRole>('Objective role', t.objectiveRole, [['goal', 'Goal'], ['hazard', 'Hazard'], ['reward', 'Reward zone'], ['penalty', 'Penalty zone'], ['boundary', 'Boundary'], ['finish', 'Finish line'], ['spawn', 'Spawn area'], ['path', 'Path'], ['air', 'Wind']], v => { t.objectiveRole = v; this.refreshChrome(); }));
    if (t.isDrawing) {
      out.push(h('span', { class: 'lbl' }, 'Plane'), sel<DrawPlane>('Drawing plane', t.plane, [['ground', 'Ground'], ['top', 'Top (XZ at height)'], ['front', 'Front (XY)'], ['side', 'Side (ZY)'], ['camera', 'Camera-facing']], v => { t.plane = v; this.refreshChrome(); }, 'Plane that clicks are projected onto'));
      if (t.plane !== 'ground' && t.plane !== 'camera') { out.push(numInput('Plane offset', t.planeLevel, v => { t.planeLevel = v; }, { step: 0.25, title: 'Plane offset along its normal' })); }
      if (t.tool === 'polygon' && !store.meshSel) out.push(h('span', { class: 'lbl' }, 'Height'), numInput('Height of the block', t.height, v => { t.height = v; }, { step: 0.25, min: 0, title: 'How far the outline is raised into a block. 0 draws a flat face.' }));
      out.push(h('span', { class: 'lbl' }, 'Point'), ...this.point,
        btn('Add', () => guard(() => { const v = this.point.map(x => parseFloat(x.value)); if (v.some(x => !Number.isFinite(x))) throw new Error('Enter numbers for X, Y and Z.'); t.addTypedPoint(v as Vec3); }), { cls: 'small', title: 'Add a point at exact coordinates' }));
      if (t.draft.length) out.push(btn('Finish', () => guard(() => t.finishDraft(false)), { cls: 'small primary', shortcut: 'Enter' }), btn('Close loop', () => guard(() => t.finishDraft(true)), { cls: 'small', shortcut: 'Shift+Enter', title: 'Join the last point to the first and fill the shape' }), btn('Cancel', () => t.cancelDraft(), { cls: 'small', shortcut: 'Esc' }));
    }
    if (!isPhone() && t.hasHandle) {
      const pr = store.prefs, turns = t.tool !== 'scale';
      if (turns) out.push(h('span', { class: 'lbl' }, 'Axes'), sel('Axes of the handles', pr.ownAxes ? 'own' : 'world', [['world', 'World'], ['own', 'Own']], v => { pr.ownAxes = v === 'own'; store.savePrefs(); }, 'World: along the grid. Own: along the axes of the object itself, so a turned wall slides along its length.'));
      if (store.selection.length > 1 && !store.meshSel) out.push(h('span', { class: 'lbl' }, 'Around'), sel('Turn and scale around', pr.pivotMiddle ? 'middle' : 'active', [['active', 'Last selected'], ['middle', 'Middle']], v => { pr.pivotMiddle = v === 'middle'; store.savePrefs(); }, 'What several selected things turn and grow around'));
    }
    if (!out.length && !this.options.hidden) this.options.hidden = true;
    if (out.length) { this.options.hidden = false; patch(this.options, ...out); }
  }

  /** Objects, agents and joints by name; choosing one selects it and brings it into view. */
  private findThings(q: string): Command[] {
    const p = store.project, out: Command[] = [], add = (group: string, name: string, sel: Sel) => { if (name.toLowerCase().includes(q)) out.push({ id: sel.id, label: name, group, run: () => { if (store.mode === 'project' || store.mode === 'analyze') store.setMode('build'); store.select(sel); if (!this.sim.active) this.vp.frameSelected(); } }); };
    for (const o of p.objects) add('Select object', o.name, { kind: 'object', id: o.id });
    for (const a of p.agents) { add('Select agent', a.name, { kind: 'agent', id: a.id }); for (const j of a.joints) add(`Select joint of ${a.name}`, j.name, { kind: 'joint', id: j.id, agentId: a.id }); }
    return out.sort((a, b) => a.label.length - b.label.length).slice(0, 50);
  }

  /** Every step that can be undone or done again, the newest on top; a click goes there. */
  private historyMenu() {
    const { steps, at } = store.history(), go = (i: number) => { if (i < at) store.undo(at - i); else store.redo(i - at); };
    const item = (label: string, i: number) => { const b = menuItem(label, () => go(i), { on: i === at, title: i === at ? 'The project is here now' : i < at ? 'Go back to here' : 'Do it again up to here' }); if (i > at) b.classList.add('undone'); if (i === at) b.setAttribute('aria-current', 'true'); return b; };
    popover(this.undoBtn, [h('p', { class: 'menu-title' }, 'Go to a step'), h('div', { class: 'menu-long' }, ...steps.map((l, i) => item(l, i + 1)).reverse(), item(steps.length ? 'Before all of these' : 'Nothing has been changed yet', 0))], { label: 'Undo history' });
    document.querySelector('.menu-long [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  private viewMenu() {
    const vp = this.vp, pr = store.prefs;
    const check = (label: string, on: boolean, set: (v: boolean) => void) => { const cb = h('input', { type: 'checkbox', checked: on }); cb.addEventListener('change', () => set(cb.checked)); return h('label', { class: 'menu-item' }, cb, h('span', {}, label)); };
    const size = numInput('Grid size', pr.gridSize, v => { pr.gridSize = v; store.savePrefs(); }, { step: 0.05, min: 0.01, title: 'Grid snap size (m)' });
    const shade = ([['material', 'Material'], ['solid', 'Solid'], ['wire', 'Wire']] as [Shading, string][]).map(([v, l]) => { const b: HTMLButtonElement = h('button', { class: vp.shading === v ? 'active' : '', onclick: () => { vp.shading = v; vp.sync(); shade.forEach(x => x.classList.toggle('active', x === b)); } }, l); return b; });
    const own = pr.layers[store.mode], layers: [LayerId, string][] = [['grid', 'Grid'], ['axes', 'Axes'], ['edges', 'Edges'], ['skeleton', 'Skeleton'], ['limits', 'Joint limits'], ['collision', 'Physics shapes'], ['sensors', 'Sensors'], ['rewards', 'Rewards'], ['particles', 'Particles'], ['paths', 'Trails'], ['names', 'Zone names']];
    return [
      h('div', { class: 'menu-split' }, check('Snap', pr.snap, v => { pr.snap = v; store.savePrefs(); }), h('span', { class: 'with-unit' }, size, h('span', { class: 'unit' }, 'm'))),
      Object.assign(check('Snap to objects too', pr.snapObjects, v => { pr.snapObjects = v; store.savePrefs(); }), { title: 'With Snap on, a moved object catches on the corners, edges and faces of others, and on the ground' }),
      check('Orthographic', vp.isOrtho, v => { vp.setOrtho(v); }),
      check('Follow the running agent', vp.follow, v => { vp.follow = v; vp.request(); }),
      h('div', { class: 'modes', role: 'group', 'aria-label': 'Shading' }, shade), menuSep(),
      h('div', { class: 'menu-grid' }, layers.map(([k, l]) => {
        const v = vp.overlays[k], row = check(l, v === true, on => { pr.layers[store.mode] = { ...pr.layers[store.mode], [k]: on }; store.savePrefs(); row.title = ''; });
        if (v === 'auto') { row.querySelector('input')!.indeterminate = true; row.title = k === 'edges' ? 'Shown in Solid' : 'Shown for what is selected or pointed at'; }
        return row;
      })),
      own && Object.keys(own).length ? menuItem('Use the standard marks', () => { delete pr.layers[store.mode]; store.savePrefs(); }, { icon: 'undo' }) : null, menuSep(),
      menuItem('Frame selected', () => this.cmds.run('view.frame'), { icon: 'frame', keys: 'F' }), menuItem('Fit all', () => this.cmds.run('view.fit'), { icon: 'fit', keys: 'Home' }), menuSep(),
      Object.assign(check('Always redraw', pr.alwaysDraw, v => { pr.alwaysDraw = v; store.savePrefs(); }), { title: 'Normally the picture is only drawn when something changes, which saves power. Turn this on if it ever fails to update.' }),
      this.stats,
    ];
  }

  /** Right-click: what can be done with the thing under the cursor, and where to look. */
  private contextMenu(e: PointerEvent) {
    const hit = store.meshSel ? null : this.vp.pick(e), at = { x: e.clientX, y: e.clientY }, spot = { clientX: e.clientX, clientY: e.clientY };
    if (hit && !store.isSelected(hit.kind, hit.id)) store.select(hit);
    const cmd = (label: string, id: string, ic: string, danger = false) => { const c = this.cmds.get(id)!; return menuItem(label, () => this.cmds.run(id), { icon: ic, keys: c.keys?.split(' / ')[0], danger }); };
    const s = hit && store.active, obj = s?.kind === 'object' ? Ops.objectOf(s.id) : null;
    popover(at, [
      ...(s ? [
        cmd('Focus', 'view.frame', 'frame'),
        obj?.type === 'mesh' && store.selection.length === 1 && !isPhone() ? cmd('Edit mesh', 'mesh.toggle', 'edit') : null,
        s.kind !== 'part' ? cmd('Duplicate', 'edit.duplicate', 'copy') : null,
        s.kind === 'object' || s.kind === 'agent' ? cmd('Save to library…', 'library.save', 'folder') : null,
        s.kind === 'object' || s.kind === 'agent' ? cmd('Hide', 'edit.hide', 'eyeoff') : null,
        ...(s.kind === 'object' && Ops.arrangeable() ? [menuSep(), cmd('Drop to ground', 'arrange.drop', 'drop'), cmd('Row of copies…', 'arrange.row', 'row'), cmd('Scatter copies…', 'arrange.scatter', 'scatter'), Ops.arrangeable() > 1 ? menuItem('Align and space…', () => arrangePanel(at), { icon: 'align' }) : null, menuSep()] : []),
        cmd('Delete', 'edit.delete', 'trash', true), menuSep(),
      ] : [menuItem('Focus here', () => this.vp.focusAt(spot), { icon: 'frame' })]),
      cmd('Fit all', 'view.fit', 'fit'),
      h('div', { class: 'menu-views', role: 'group', 'aria-label': 'Views' }, VIEWS.map(([l, v]) => btn(l, () => { closeMenu(); this.vp.setView(v); }, { cls: 'small', title: `${l} view` }))),
    ], { label: 'Scene menu' });
  }

  /** One line above the dock: how the current tool works, a problem to fix, or the next getting-started step. The tour replaces it. */
  private renderGuide() {
    const t = this.tools, p = store.project, a = Ops.currentAgent();
    let text = '', error = false, action: HTMLElement | null = null, progress: HTMLElement | null = null;
    const errs = store.mode !== 'project' && store.mode !== 'build' ? setupIssues(p, a, store.mode === 'train' ? 'train' : 'preview').filter(i => i.level === 'error') : [];
    if (document.querySelector('.tour-card')) text = '';
    else if (store.meshSel) text = 'Editing points: click or drag a box to select, then use the panel on the right. Press Tab or Done to finish.';
    else if (t.isDrawing && t.draft.length) text = `${t.draft.length} point${t.draft.length > 1 ? 's' : ''}. ${t.draft.length > 2 ? 'Click the first point to close the shape, or Finish.' : 'Go on, or Finish.'}`;
    else if (t.tool === 'points') text = 'Click to place points, or type exact coordinates.';
    else if (t.tool === 'lines') text = 'Click to place connected points.';
    else if (t.tool === 'polygon') text = 'Click the corners of a shape, then the first point again to make a face.';
    else if (t.tool === 'freehand') text = 'Drag to draw. You choose what the stroke becomes when you release.';
    else if (t.tool === 'objective') text = t.objectiveRole === 'path' ? 'Drag along the ground to draw a straight path. For a curved one, open Draw and choose Freehand.' : `Drag a rectangle on the ground to create a ${roleName(t.objectiveRole)} zone.`;
    else if (t.tool === 'joint') text = a ? 'Click an object to connect it to the selected body, or empty space for a bare joint. Click a joint to build from it.' : 'Click an object to make it the first body, or empty space for a bare joint.';
    else if (t.tool === 'measure') text = 'Click two points to measure between them. Corners and edges close to the pointer are caught.';
    else if (this.sim.active) text = ''; // the preview panel says it all
    else if (errs.length) { text = errs[0].text; error = true; if (errs[0].fix) action = fixButton(errs[0]); }
    else if (!this.stepsHidden && store.mode === 'train' && this.tc.session.lastGeneration.length) {
      text = 'Watch the best agent of the last generation.'; action = btn('Watch best', () => this.tc.watch('best'), { cls: 'small', icon: 'eye' });
    } else if (!this.stepsHidden) {
      const steps = CHECKLIST.filter(([k]) => k in p.editor.checklist), done = steps.filter(([k]) => p.editor.checklist[k]).length, next = nextStep(store.mode, p.editor.checklist);
      const zone = p.objects.find(o => o.zone && o.zone.role !== 'air'), rule = winningRules(p)[0], hints: Record<string, [string, () => void, string]> = {
        agent: ['Click the agent to see its joints.', () => { if (p.agents[0]) store.select({ kind: 'agent', id: p.agents[0].id }); }, 'Select it'],
        objective: !zone && !rule && isPhone() ? [`The agent has no goal yet. ${largerScreen('Drawing one')}`, () => {}, '']
          : !zone && rule ? [`The goal here is a rule: “${rule.name}”.`, () => { store.setMode('experiment'); this.reveal('run'); store.check('objective'); }, 'Open rewards']
          : ['Select or draw an objective: the goal the agent should reach.', () => { if (zone) { store.select({ kind: 'object', id: zone.id }); this.vp.frameSelected(); } else this.tools.setTool('objective'); }, 'Show it'],
        // where the panel has the button itself, the hint only names it
        preview: store.mode === 'experiment' ? ['Press Run preview to watch the untrained agent.', () => {}, ''] : ['Run a preview to watch the untrained agent.', () => { store.setMode('experiment'); this.sim.preview('auto'); }, 'Run preview'],
        changeObject: ['Move or change an object.', () => this.tools.setTool('move'), 'Move tool'],
        reward: ['Adjust a reward so the agent knows what “good” means.', () => { store.setMode('experiment'); this.reveal('run'); }, 'Open rewards'],
        training: store.mode !== 'train' ? ['Train for at least one generation.', () => { store.setMode('train'); this.reveal('run'); }, 'Go to Train']
          : this.tc.state === 'running' ? ['Training. The best agent appears here after the first generation.', () => {}, ''] : ['Press Start. The best agent appears here after the first generation.', () => {}, ''],
      };
      if (next) { const [tx, fn, lbl] = hints[next]; text = tx; action = lbl ? btn(lbl, fn, { cls: 'small primary' }) : null; progress = h('span', { class: 'guide-step', title: steps.map(([k, l]) => `${p.editor.checklist[k] ? '✓' : '○'} ${l}`).join('\n') }, `${done + 1}/${steps.length}`); }
      else if (!p.agents.length && isPhone()) { text = 'There is no agent yet. Start from a template.'; action = btn('Templates', () => this.cmds.run('file.new'), { cls: 'small' }); }
      else if (!p.agents.length) { text = 'Next, build an agent.'; action = btn('Joint tool', () => { store.setMode('rig'); this.tools.setTool('joint'); }, { cls: 'small' }); }
    }
    if (isTouch()) text = text.replace(/\bClick\b/g, 'Tap').replace(/\bclick\b/g, 'tap');
    this.guide.className = 'guide' + (error ? ' error' : '');
    this.guide.hidden = !text;
    if (text && text !== this.guideSaid) say(this.guideSaid = text); // only when it is new: this is drawn again after every change
    patch(this.guide, error ? icon('warn', 16) : progress ?? '', h('span', { class: 'guide-text' }, text), action ?? '',
      !error && (action || progress) ? h('button', { class: 'node-btn on', title: 'Hide these hints', 'aria-label': 'Hide these hints', onclick: () => { this.stepsHidden = true; this.renderGuide(); } }, icon('x', 12)) : '');
  }

  /** Once a second: training state, warnings, and the statistics in the View menu. */
  // the status bar: what runs, what is selected, whether positions snap, and what is wrong
  private runEl = h('span', { class: 'st-run' });
  private trainPill = h('button', { class: 'st-item', hidden: true, onclick: () => store.setMode('train') });
  private selEl = h('span', { class: 'st-sel' });
  private sizeEl = h('span', { class: 'st-size' });
  private snapBtn = h('button', { class: 'st-item st-snap', onclick: () => { store.prefs.snap = !store.prefs.snap; store.savePrefs(); } });
  /** What is selected, in a few words. */
  private selText() {
    const l = store.selection, s = l[l.length - 1], p = store.project, a = Ops.agentOf(s?.agentId), pts = store.meshSel?.verts.size;
    if (pts !== undefined) return `${pts} point${pts === 1 ? '' : 's'} selected`;
    if (!s) return 'Nothing selected';
    if (l.length > 1) return `${l.length} selected`;
    const all: Record<string, { id: string; name: string }[] | undefined> = { object: p.objects, agent: p.agents, joint: a?.joints, part: a?.parts, range: p.animation.ranges, marker: p.animation.markers };
    const name = all[s.kind]?.find(x => x.id === s.id)?.name;
    return name ? `${name} (${s.kind})` : `1 ${s.kind} selected`;
  }
  private refreshStatus() {
    const p = store.project, s = this.tc.session, a = Ops.currentAgent(), pr = store.prefs, issues = store.mode === 'project' || store.mode === 'analyze' ? [] : setupIssues(p, a, store.mode === 'train' ? 'train' : 'preview');
    const joints = p.agents.reduce((n, x) => n + x.joints.length, 0), idle = this.vp.idle, fps = Math.round(this.vp.fps), n = (c: number, w: string) => `${c} ${w}${c === 1 ? '' : 's'}`;
    this.stats.textContent = `${idle ? 'idle' : `${fps} fps`} · ${n(p.objects.length, 'object')} · ${n(p.agents.length, 'agent')} · ${n(joints, 'joint')}`;
    const slow = !idle && fps < 25 && (this.sim.sims.length > 4 || this.vp.particles.total > 5000);
    patch(this.alerts,
      slow ? h('span', { class: 'alert', title: 'Fewer agents or particles will help.' }, icon('warn', 14), `Slow: ${fps} fps`) : '',
      issues.length ? h('button', { class: 'alert', title: issues.map(i => i.text).join('\n'), 'aria-label': `${n(issues.length, 'issue')} with the agent`, onclick: () => { if (a) store.select({ kind: 'agent', id: a.id }); this.reveal('props'); } }, icon('warn', 14), n(issues.length, 'issue')) : '');
    const busy = s.state === 'running' || s.state === 'paused';
    this.trainPill.hidden = !busy;
    if (busy) {
      this.trainPill.className = 'st-item ' + s.state;
      this.trainPill.title = `Generation ${s.shownGen}${s.champion ? `, champion ${s.champion.result.fitness.toFixed(2)}` : ''}. Click to open Train.`;
      this.trainPill.replaceChildren(h('span', { class: 'dot' }), isPhone() ? `${s.state === 'paused' ? 'Paused' : 'Training'}, gen ${s.shownGen}` : `Training ${s.state}, generation ${s.shownGen}`);
    }
    const sim = this.sim, state = sim.active ? (sim.paused ? 'paused' : 'running') : store.playing ? 'running' : '', put = (e: HTMLElement, t: string) => { if (e.textContent !== t) e.replaceChildren(h('span', { class: 'dot' }), t); };
    this.root.dataset.run = sim.active ? state : ''; // the border around the view
    this.runEl.className = 'st-run ' + state; this.runEl.hidden = busy && !state;
    put(this.runEl, sim.active ? `${sim.kind === 'watch' ? 'Replay' : 'Preview'} ${state}` : store.playing ? 'Animation playing' : 'Nothing is running');
    this.selEl.textContent = this.selEl.title = this.selText();
    const ids = store.meshSel || isPhone() ? [] : store.selection.flatMap(s => (s.kind === 'object' && Ops.objectOf(s.id) ? s.id : [])), size = ids.length ? sizeOf(ids.length > 1 ? posed(p, store.frame) : p, ids) : null;
    this.sizeEl.hidden = !size; this.sizeEl.textContent = size ? size.map(v => v.toFixed(3)).join(' × ') + ' m' : '';
    this.sizeEl.title = ids.length > 1 ? 'Size of the box around the selection: X × Y × Z' : 'Size along its own axes: X × Y × Z';
    this.snapBtn.textContent = pr.snap ? `Snap ${pr.gridSize} m` : 'Snap off';
    this.snapBtn.title = pr.snap ? `Positions snap to the grid${pr.snapObjects ? ' and to other objects' : ''}. Click to turn it off; more is in the View menu.` : 'Positions do not snap. Click to snap them to the grid.';
    this.snapBtn.setAttribute('aria-pressed', String(pr.snap));
  }

  private applyPrefs() {
    document.documentElement.style.setProperty('--ui', String(store.prefs.uiScale)); // every text and control size is a multiple of it
    document.body.classList.toggle('high-contrast', store.prefs.highContrast);
    document.body.classList.toggle('reduced-motion', store.reducedMotion);
    if (this.vp) this.vp.controls.enableDamping = !store.reducedMotion;
    this.refreshChrome();
  }

  // ---------------- dialogs ----------------
  private prefsDialog() {
    const pr = store.prefs, save = () => store.savePrefs();
    modal('Preferences', [
      selectField('Interface size', String(pr.uiScale), [['1', 'Normal'], ['1.15', 'Large'], ['1.3', 'Larger']], v => { pr.uiScale = +v; save(); this.timeline.draw(); }, { help: 'Makes text, buttons and panels bigger. The 3D view stays the same.' }),
      checkField('High contrast', pr.highContrast, v => { pr.highContrast = v; save(); }, { help: 'Stronger borders and text for readability.' }),
      selectField('Motion', pr.motion, [['system', 'Same as the system'], ['full', 'Full'], ['reduced', 'Reduced']], v => { pr.motion = v; save(); }, { help: 'Reduced turns off camera easing and animated signal flow.' }),
      checkField('Show tooltips', pr.showTips, v => { pr.showTips = v; save(); }),
      checkField('Watch the best', pr.autoWatch, v => { pr.autoWatch = v; save(); }, { help: 'In Train mode, replay the best agent as soon as the first generation is done, and change to a clearly better one soon after it is found. Turn this off if training or the picture is slow on your computer.' }),
      checkField('Snap', pr.snap, v => { pr.snap = v; save(); }, { help: 'Positions land on the grid.' }),
      checkField('Snap to objects too', pr.snapObjects, v => { pr.snapObjects = v; save(); }, { help: 'Moved objects also catch on corners, edges and faces of others.' }),
      numField('Grid size', pr.gridSize, v => { pr.gridSize = v; save(); }, { min: 0.01, step: 0.05, unit: 'm' }),
      numField('Max particles', pr.maxParticles, v => { pr.maxParticles = v; save(); }, { min: 100, max: LIMITS.particles[1], int: true, step: 500, help: 'Global cap on live particles for performance.' }),
      checkField('Single-key shortcuts', pr.singleKeys, v => { pr.singleKeys = v; save(); }, { help: 'Letters and digits work in the 3D view, such as G for Move. Ctrl, Alt and function keys always work.' }),
      checkField('Recovery copy', pr.autosave, v => { pr.autosave = v; save(); }, { help: 'Keep a recovery copy of unsaved changes in case the page closes unexpectedly.' }),
    ], [{ label: 'Close', cls: 'primary' }]);
  }
  private settingsDialog() { modal('Project settings', this.inspector.projectFields(), [{ label: 'Close', cls: 'primary' }]); }
  private helpDialog() {
    const groups = new Map<string, Command[]>();
    for (const c of this.cmds.all()) if (c.keys) (groups.get(c.group) ?? groups.set(c.group, []).get(c.group)!).push(c);
    const m = modal('Help & shortcuts', [
      h('p', {}, 'Nthgen Lab lets you build an environment and an agent, give it sensors, actions and rewards, then evolve a neural network brain. Work left to right through the modes in the top bar.'),
      h('div', { class: 'btn-row', style: 'margin-bottom:12px' }, btn('Take the tour', () => { m.close(); this.tour(); }, { icon: 'help', cls: 'primary' }), btn('Command palette', () => { m.close(); this.cmds.palette(); }, { icon: 'cmd' })),
      h('h3', { style: 'margin:8px 0 4px' }, 'Mouse'),
      h('table', { class: 'data-table' }, h('tbody', {}, [['Left click', 'Select (Shift adds to selection)'], ['Left drag / middle drag', 'Orbit'], ['Typing while a handle is dragged', 'An exact value, such as 1.5, 25 cm, 90 or 50%; Enter takes it, Esc cancels'], ['Right drag', 'Pan'], ['Wheel', 'Zoom toward the cursor'], ['Double-click', 'Fly to an object, or to a spot on the ground'], ['Double-click, but hold the second click and drag', 'Move through the scene along the ground; in a straight view, slide the picture (with Select, Move, Rotate and Scale)'], ['Right-click', 'Menu: focus, views, duplicate, hide, delete'], ['Axis ball', 'Drag to orbit; click an axis to look along it, again for the other side'], ['Left drag (Box select tool, mesh edit mode)', 'Box select'], ['Alt + left drag', 'Orbit in any tool'], ['Ctrl while dragging a handle', 'Turns Snap off, or on if it is off'], ['Timeline: Ctrl + wheel', 'Zoom time; Shift + wheel scrolls']].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b))))),
      h('h3', { style: 'margin:12px 0 4px' }, 'Touch'),
      h('table', { class: 'data-table' }, h('tbody', {}, [['Tap', 'Select'], ['One finger', 'Orbit; draws with a drawing tool'], ['Two fingers', 'Zoom, and move sideways'], ['Hold still', 'Menu: focus, views, duplicate, hide, delete'], ['Tap twice', 'Fly to an object, or to a spot on the ground'], ['Tap twice, but hold the second tap and drag', 'Move through the scene along the ground'], ['Timeline: two fingers', 'Zoom and move the time']].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b))))),
      ...[...groups].map(([g, cs]) => h('div', {}, h('h3', { style: 'margin:12px 0 4px' }, g), h('table', { class: 'data-table' }, h('tbody', {}, cs.map(c => h('tr', {}, h('td', {}, c.label), h('td', {}, h('kbd', {}, c.keys!)))))))),
      h('p', { style: 'margin-top:12px;color:var(--text-2)' }, `Nthgen Lab · project schema v${SCHEMA_VERSION} · projects are stored in this browser (IndexedDB). Export files to back them up or move them.`),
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
      if (size > 50 || size < 0.05) toast(`The model is ${size.toFixed(2)} m across, so it may use other units (e.g. centimeters). Scale it with S if needed.`, 'warn');
      if (faces > 20000) toast('This model is detailed. Editing and collision hulls may be slow; consider a simplified version.', 'warn');
    } catch (e) { toast((e as Error).message, 'error'); }
  }

  private groundTarget(): Vec3 { const t = this.vp.controls.target; const g = store.prefs.snap ? store.prefs.gridSize : 0; const s = (v: number) => (g ? Math.round(v / g) * g : v); return [s(t.x), 0, s(t.z)]; }

  private registerCommands() {
    const inView = () => store.mode !== 'project' && store.mode !== 'analyze'; // Home and Analyze cover the scene: what nobody sees must not be deleted
    const c = this.cmds, edit = () => !!store.meshSel, notEdit = () => !store.meshSel;
    const tool = (id: ToolId, label: string, keys?: string, enabled?: () => boolean): Command => ({ id: 'tool.' + id, label, group: 'Tools', keys, run: () => { if (store.mode === 'project' || store.mode === 'analyze') store.setMode('build'); this.tools.setTool(id); }, enabled: PRECISE.includes(id) ? () => !isPhone() && (!enabled || enabled()) : enabled });
    const add = (k: PrimitiveKind, label: string): Command => ({ id: 'add.' + k, label: `Add ${label}`, group: 'Add', run: () => { if (store.mode === 'project' || store.mode === 'analyze') store.setMode('build'); Ops.addPrimitive(k, this.groundTarget()); store.check('changeObject'); } });
    // mesh-edit commands first so their keys win while editing
    c.add(...Object.entries(meshOps).map(([k, o]) => ({ id: 'mesh.' + k, label: o.label, group: 'Mesh edit', keys: o.keys, run: o.run, enabled: edit })));
    c.add(
      { id: 'mesh.toggle', label: 'Toggle edit mode', group: 'Mesh edit', keys: 'Tab', where: 'view', run: toggleEditMode, enabled: () => !!store.meshSel || (!isPhone() && store.active?.kind === 'object' && Ops.objectOf(store.active.id)?.type === 'mesh') },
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
      { id: 'file.settings', label: 'Project settings…', group: 'File', run: () => this.settingsDialog() },
      { id: 'file.export', label: 'Export project file', group: 'File', run: () => this.pm.exportFile() },
      { id: 'brain.import', label: 'Import a brain into the agent…', group: 'File', enabled: () => !!Ops.currentAgent(), run: () => { importBrain(Ops.currentAgent()!.id); } },
      { id: 'file.import', label: 'Import project file…', group: 'File', run: () => { this.pm.importFile(); } },
      { id: 'edit.undo', label: 'Undo', group: 'Edit', keys: 'Ctrl+Z', run: () => { const l = store.undo(); if (l) toast(`Undid: ${l}`, 'info', 1500); }, enabled: () => store.canUndo() },
      { id: 'edit.redo', label: 'Redo', group: 'Edit', keys: 'Ctrl+Y / Ctrl+Shift+Z', run: () => { const l = store.redo(); if (l) toast(`Redid: ${l}`, 'info', 1500); }, enabled: () => store.canRedo() },
      { id: 'edit.history', label: 'Undo history…', group: 'Edit', run: () => this.historyMenu() },
      { id: 'edit.delete', label: 'Delete selection', group: 'Edit', keys: 'X / Delete', run: Ops.deleteSelection, enabled: () => inView() && store.selection.length > 0 },
      { id: 'edit.duplicate', label: 'Duplicate selection', group: 'Edit', keys: 'Shift+D', run: Ops.duplicateSelection, enabled: () => inView() && store.selection.length > 0 },
      { id: 'edit.selectAll', label: 'Select all', group: 'Edit', keys: 'A', run: () => { const p = store.project; store.selection = [...p.objects.filter(o => !o.locked).map(o => ({ kind: 'object' as const, id: o.id })), ...p.agents.map(a => ({ kind: 'agent' as const, id: a.id }))]; store.emit('selection'); }, enabled: notEdit },
      { id: 'edit.deselect', label: 'Deselect all', group: 'Edit', keys: 'Alt+A', run: () => store.select(null) },
      { id: 'edit.group', label: 'Group selected objects', group: 'Edit', keys: 'Ctrl+G', run: groupSelection },
      { id: 'edit.hide', label: 'Hide selected', group: 'Edit', keys: 'H', run: () => store.commit('Hide', () => { for (const s of store.selection) { const o = s.kind === 'object' ? Ops.objectOf(s.id) : s.kind === 'agent' ? Ops.agentOf(s.id) : null; if (o) o.visible = false; } }), enabled: () => inView() && store.selection.length > 0 && notEdit() },
      { id: 'library.save', label: 'Save selection to library…', group: 'Edit', run: () => { void saveToLibrary(); }, enabled: () => canKeep() && notEdit() },
      { id: 'library.open', label: 'Add from library…', group: 'Add', run: () => { if (store.mode === 'project' || store.mode === 'analyze') store.setMode('build'); void openLibrary((p, w, h) => this.vp.thumbnail(p, w, h), () => this.groundTarget()); }, enabled: notEdit },
      { id: 'arrange.drop', label: 'Drop to ground', group: 'Arrange', run: Ops.dropSelection, enabled: () => Ops.arrangeable() > 0 && notEdit() },
      { id: 'arrange.row', label: 'Row of copies…', group: 'Arrange', run: rowDialog, enabled: () => Ops.arrangeable() > 0 && notEdit() },
      { id: 'arrange.scatter', label: 'Scatter copies…', group: 'Arrange', run: scatterDialog, enabled: () => Ops.arrangeable() > 0 && notEdit() },
      { id: 'arrange.align', label: 'Align and space…', group: 'Arrange', run: () => arrangePanel({ x: innerWidth / 2 - 130, y: innerHeight / 3 }), enabled: () => Ops.arrangeable() > 1 && notEdit() },
      { id: 'edit.unhide', label: 'Show everything', group: 'Edit', keys: 'Alt+H', run: () => store.commit('Show all', p => { for (const o of p.objects) o.visible = true; for (const a of p.agents) a.visible = true; }) },
      tool('select', 'Select', 'Q'), tool('boxselect', 'Box select', 'B'), tool('move', 'Move', 'G'), tool('rotate', 'Rotate', 'R'), tool('scale', 'Scale', 'S'), tool('measure', 'Measure', 'Shift+M'),
      tool('points', 'Points', 'P'), tool('lines', 'Lines', 'Shift+L'), tool('polygon', 'Polygon', 'Shift+P'), tool('freehand', 'Freehand draw', 'D'), tool('objective', 'Objective / boundary', 'O', notEdit), tool('joint', 'Joint', 'J', notEdit),
      add('cube', 'cube'), add('sphere', 'sphere'), add('cylinder', 'cylinder'), add('cone', 'cone'), add('capsule', 'capsule'), add('plane', 'plane'), add('roundedBox', 'rounded box'), add('ramp', 'ramp'), add('curve', 'curved ramp'), add('stairs', 'stairs'), add('gap', 'gap'), add('terrain', 'rough ground'), add('rock', 'rock'), add('letterN', 'letter n'),
      { id: 'add.obj', label: 'Import model (OBJ, glTF, GLB)…', group: 'Add', run: () => this.importModel() },
      { id: 'add.agent', label: 'Add agent skeleton', group: 'Add', run: () => { const t = this.groundTarget(); Ops.addAgent([t[0], 1, t[2]]); store.check('agent'); store.setMode('rig'); if (!isPhone()) this.tools.setTool('joint'); } },
      { id: 'add.sensor', label: 'Add sensor', group: 'Add', run: () => { Ops.addSensor('raycast'); openSection('sensors'); store.setMode('experiment'); this.sideTab = 'mode'; this.layoutSide(true); this.reveal('run'); } },
      { id: 'add.emitter', label: 'Add particle emitter', group: 'Add', run: () => { const t = this.groundTarget(); Ops.addEmitter([t[0], 0.5, t[2]]); } },
      { id: 'add.air', label: 'Add wind zone', group: 'Add', run: () => { Ops.addZone('air', this.groundTarget(), [4, 3, 4]); } },
      { id: 'add.groundlight', label: 'Add ground light', group: 'Add', run: () => { Ops.addLight('ground'); } },
      { id: 'add.spotlight', label: 'Add spotlight', group: 'Add', run: () => { Ops.addLight('spot'); } },
      { id: 'add.light', label: 'Add bulb light', group: 'Add', run: () => { Ops.addLight('point'); } },
      { id: 'add.camera', label: 'Add camera', group: 'Add', run: () => { Ops.addCamera(); } },
      { id: 'anim.key', label: 'Insert keyframe', group: 'Animate', keys: 'K / I', run: keySelection, enabled: () => notEdit() && !isPhone() },
      { id: 'anim.start', label: 'Go to start', group: 'Animate', keys: 'Shift+ArrowLeft', run: () => store.setFrame(store.project.animation.start) },
      { id: 'anim.end', label: 'Go to end', group: 'Animate', keys: 'Shift+ArrowRight', run: () => store.setFrame(store.project.animation.end) },
      { id: 'anim.prev', label: 'Previous frame', group: 'Animate', keys: 'ArrowLeft', run: () => store.setFrame(store.frame - 1) },
      { id: 'anim.next', label: 'Next frame', group: 'Animate', keys: 'ArrowRight', run: () => store.setFrame(store.frame + 1) },
      { id: 'sim.play', label: 'Play / pause', group: 'Simulation', keys: 'Space', run: () => {
        const m = store.mode;
        if (this.sim.active) this.sim.togglePause();
        else if (m === 'project' || m === 'analyze') return;
        // without keyframes there is nothing to see outside Animate, where the timeline is: preview the agent instead
        else if (m === 'experiment' || m === 'train' || (m !== 'animate' && !store.project.animation.tracks.length)) this.sim.preview('auto');
        else this.sim.play(store.playing ? 0 : 1);
      } },
      { id: 'sim.stop', label: 'Stop simulation', group: 'Simulation', run: () => { this.sim.stop(); store.playing = 0; store.emit('sim'); }, enabled: () => this.sim.active || !!store.playing },
      { id: 'sim.back', label: 'Step back in the run', group: 'Simulation', enabled: () => this.sim.single, run: () => this.sim.stepBack() },
      { id: 'sim.step', label: 'Step the run forward', group: 'Simulation', enabled: () => this.sim.active, run: () => this.sim.stepOnce() },
      { id: 'sim.preview', label: 'Run preview', group: 'Simulation', run: () => this.sim.preview('auto') },
      { id: 'sim.manual', label: 'Manual test (drive actions yourself)', group: 'Simulation', run: () => this.sim.preview('manual') },
      { id: 'train.start', label: 'Start training', group: 'Training', run: () => { store.setMode('train'); const st = this.tc.state; if (st === 'running' || st === 'paused') toast(`Training is already ${st}. Stop it first to start again.`, 'info'); else this.tc.start(false); } },
      { id: 'train.pause', label: 'Pause / resume training', group: 'Training', run: () => (this.tc.state === 'running' ? this.tc.session.pause() : this.tc.session.resume()), enabled: () => ['running', 'paused'].includes(this.tc.state) },
      { id: 'train.stop', label: 'Stop training', group: 'Training', run: () => this.tc.session.stop(), enabled: () => ['running', 'paused'].includes(this.tc.state) },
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
      { id: 'view.left-panel', label: 'Show or hide the scene panel', group: 'View', run: () => this.showOrHide('scene', this.left) },
      { id: 'view.right-panel', label: 'Show or hide the panel on the right', group: 'View', run: () => this.showOrHide(this.modePanel && this.sideTab === 'mode' ? 'run' : 'props', this.right) },
      { id: 'view.ortho', label: 'Toggle orthographic', group: 'View', keys: 'Numpad5', run: () => { this.vp.setOrtho(!this.vp.isOrtho); this.refreshChrome(); } },
      { id: 'app.palette', label: 'Command palette', group: 'Help', keys: 'Ctrl+K / F3', run: () => this.cmds.palette() },
      { id: 'app.help', label: 'Help & shortcuts', group: 'Help', keys: 'F1', run: () => this.helpDialog() },
      { id: 'app.tour', label: 'Take the tour', group: 'Help', run: () => this.tour() },
      { id: 'app.prefs', label: 'Preferences', group: 'Help', run: () => this.prefsDialog() },
      ...MODES.map(([m, l], i) => ({ id: 'mode.' + m, label: `${l} mode`, group: 'Modes', keys: `Alt+${i + 1}`, run: () => store.setMode(m) })),
    );
  }
}
