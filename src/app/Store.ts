// Application state: the open project, selection, mode, timeline frame, undo/redo.
// Undo is snapshot-based (projects are small JSON). Saved training runs are no part of it (see Runs.ts).
import type { AppMode, Project } from '../model/types';
import { newProject } from '../model/defaults';
import { local, session } from '../util/storage';
import type { OwnLayers } from '../editor/layers';

export type SelKind = 'object' | 'agent' | 'joint' | 'part' | 'sensor' | 'action' | 'reward' | 'range' | 'marker';
export interface Sel { kind: SelKind; id: string; agentId?: string; pivot?: boolean } // pivot: a joint's pivot handle rather than its node
export type Topic = 'project' | 'selection' | 'mode' | 'frame' | 'sim' | 'training' | 'prefs' | 'tool' | 'meshsel' | 'saved' | 'hover';

export interface MeshSel { objectId: string; mode: 'vertex' | 'edge' | 'face'; verts: Set<number> }

export interface Prefs { /** The plot of a run is below the view, not in the run's panel. */ widePlot: boolean; /** With Snap on, moved objects also catch on corners, edges and faces of others. */ snapObjects: boolean; /** The handles follow the axes of the active object instead of those of the world. */ ownAxes: boolean; /** Several selected things turn and grow around their middle instead of the active one. */ pivotMiddle: boolean; /** Panels at the edges: their widths (0: the standard one), and whether they are open or folded into a strip. */ leftWidth: number; rightWidth: number; leftOpen: boolean; rightOpen: boolean; highContrast: boolean; /** Animation: as the system asks, or a choice of the person's own. */ motion: 'system' | 'full' | 'reduced'; /** Letters and digits as shortcuts. */ singleKeys: boolean; snap: boolean; gridSize: number; showTips: boolean; tutorialDone: boolean; maxParticles: number; autosave: boolean; /** Replay the best agent as soon as training has one. */ autoWatch: boolean; /** Text and control size: 1, 1.15 or 1.3. */ uiScale: number; /** Draw all the time, also when nothing changes. */ alwaysDraw: boolean; /** Marks in the 3D view that were turned on or off, per mode. */ layers: OwnLayers }
const PREFS_KEY = 'nthgen.prefs';
const defaultPrefs = (): Prefs => ({ widePlot: false, snapObjects: true, ownAxes: false, pivotMiddle: false, highContrast: false, motion: 'system', singleKeys: true, snap: true, gridSize: 0.25, showTips: true, tutorialDone: false, maxParticles: 20000, autosave: true, autoWatch: true, uiScale: 1, alwaysDraw: false, layers: {}, leftWidth: 0, rightWidth: 0, leftOpen: true, rightOpen: true });

/** Stored preferences over the defaults; anything damaged or of the wrong kind falls back to its default. */
function readPrefs(): Prefs {
  const d = defaultPrefs() as unknown as Record<string, unknown>;
  let s: Record<string, unknown> | null = null;
  try { s = JSON.parse(local.get(PREFS_KEY) ?? '{}'); } catch { /* damaged */ }
  // older versions stored on or off without saying who chose it: on is kept, off follows the system
  if (s && s.motion === undefined && s.reducedMotion === true) s.motion = 'reduced';
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof s?.[k] === typeof v && s![k] !== null ? s![k] : v])) as unknown as Prefs;
}

interface Snap { json: string; /** The points selected in mesh editing, so undo can select them again. */ points: { objectId: string; verts: number[] } | null }
interface Step { label: string; snap: Snap }
const json = (p: Project) => JSON.stringify({ ...p, runs: undefined });

/** The locked objects and agents (or those in `ids`), without what may still change: hiding, unlocking, and what an agent has learned. */
const locks = (p: Project, ids?: Map<string, unknown>) => new Map([...p.objects, ...p.agents].filter(x => (ids ? ids.has(x.id) : x.locked)).map(x => [x.id, { name: x.name, as: JSON.stringify({ ...x, locked: 0, visible: 0, savedBrain: 0 }) }]));

export class Store {
  project: Project = newProject();
  selection: Sel[] = [];
  /** Sensors, actions and rewards whose cards are open; the view shows their marks at full strength. */
  readonly openCards = new Set<string>();
  /** What the pointer is on, in the 3D view, the scene list or the Experiment panel; the view and the list show it. */
  hover: Sel | null = null;
  setHover(s: Sel | null) { if (s?.id !== this.hover?.id || s?.kind !== this.hover?.kind) { this.hover = s; this.emit('hover'); } }
  mode: AppMode = 'project';
  frame = 0;
  playing = 0;            // timeline playback direction: -1, 0, 1
  dirty = false;
  /** When unsaved work was last changed. */
  changedAt = 0;
  /** When the stored version this tab started from was saved; undefined for a project that was never stored. Kept outside the project, so undo cannot turn it back. */
  savedAt: number | undefined;
  meshSel: MeshSel | null = null;
  prefs: Prefs = readPrefs();
  private systemMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') as MediaQueryList | undefined;
  get reducedMotion() { return this.prefs.motion === 'system' ? !!this.systemMotion?.matches : this.prefs.motion === 'reduced'; }
  /** Counts changes, so a save can tell whether the project changed while it was being written. */
  rev = 0;
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private listeners = new Map<Topic, Set<() => void>>();
  constructor() { this.systemMotion?.addEventListener?.('change', () => this.emit('prefs')); }

  on(t: Topic, fn: () => void) { (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(fn); return () => this.listeners.get(t)!.delete(fn); }
  emit(t: Topic) { for (const fn of this.listeners.get(t) ?? []) fn(); }

  private snap(): Snap { const ms = this.meshSel; return { json: json(this.project), points: ms && { objectId: ms.objectId, verts: [...ms.verts] } }; }
  /** Apply a change as one undoable step; nothing is recorded when nothing changed. Throwing inside `fn` rolls the change back. */
  commit(label: string, fn: (p: Project) => void) {
    const before = this.snap(), held = locks(this.project);
    try {
      fn(this.project);
      const now = locks(this.project, held);
      for (const [id, x] of held) if (now.get(id)?.as !== x.as) throw new Error(`“${x.name}” is locked. Unlock it in the Scene panel first.`);
    }
    catch (e) { this.restore(before); this.emit('project'); throw e; } // the panels still hold the discarded copy: redraw them
    if (json(this.project) === before.json) { this.emit('project'); return; } // still redrawn: a field may hold what was not taken
    this.undoStack.push({ label, snap: before });
    if (this.undoStack.length > 150) this.undoStack.shift();
    this.redoStack = [];
    this.touch();
    const edited = this.meshSel, pruned = this.pruneSelection();
    this.emit('project');
    if (pruned) this.emit('selection');
    if (edited && !this.meshSel) this.emit('meshsel');
  }
  private touch() { this.dirty = true; this.rev++; this.changedAt = Date.now(); }
  private restore(s: Snap) {
    const ms = this.meshSel, count = () => this.project.objects.find(o => o.id === ms?.objectId)?.mesh?.V.length, n = count();
    this.project = { ...JSON.parse(s.json), runs: this.project.runs };
    if (ms) { if (s.points?.objectId === ms.objectId) ms.verts = new Set(s.points.verts); else if (count() !== n) ms.verts.clear(); }
    this.pruneSelection();
  }
  /** Go some steps back or forward: each state on the way goes onto the other stack. Returns the label of the last one. */
  private step(from: Step[], to: Step[], n: number) {
    if (!from.length || n < 1) return '';
    const edited = this.meshSel; let now = this.snap(), label = '';
    for (; n > 0 && from.length; n--) { const e = from.pop()!; to.push({ label: e.label, snap: now }); now = e.snap; label = e.label; }
    this.restore(now); this.touch();
    this.emit('project'); this.emit('selection'); if (edited) this.emit('meshsel');
    return label;
  }
  /** The steps that can be taken back and done again, oldest first, and how many of them are done now. */
  history() { return { steps: [...this.undoStack, ...[...this.redoStack].reverse()].map(s => s.label), at: this.undoStack.length }; }
  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undoLabel() { return this.undoStack[this.undoStack.length - 1]?.label ?? ''; }
  redoLabel() { return this.redoStack[this.redoStack.length - 1]?.label ?? ''; }
  undo(n = 1) { return this.step(this.undoStack, this.redoStack, n); }
  redo(n = 1) { return this.step(this.redoStack, this.undoStack, n); }

  load(p: Project) {
    this.halt(); this.project = p; this.rev++; this.undoStack = []; this.redoStack = []; this.dirty = false; this.savedAt = undefined; this.selection = []; this.meshSel = null; this.frame = p.animation.start;
    this.emit('project'); this.emit('selection'); this.emit('frame'); this.emit('saved');
  }
  /** `rev` is the change that was written; anything later is still unsaved. */
  markSaved(rev = this.rev) { this.dirty = rev !== this.rev; this.emit('saved'); }
  markUnsaved() { this.touch(); this.emit('saved'); }

  /** Stop the timeline: whoever leaves it could not see it play, nor stop it. */
  private halt() { if (this.playing) { this.playing = 0; this.emit('sim'); } }
  setMode(m: AppMode) { if (this.mode === m) return; this.halt(); this.mode = m; this.project.editor.mode = m; session.set('nthgen.mode', m); if (m !== 'build') this.meshSel = null; this.emit('mode'); this.emit('meshsel'); }
  setFrame(f: number) { const a = this.project.animation; this.frame = Math.max(a.start, Math.min(a.end, f)); this.emit('frame'); }

  select(s: Sel | null, additive = false) {
    if (!s) this.selection = [];
    else if (additive) { const i = this.selection.findIndex(x => x.kind === s.kind && x.id === s.id); if (i >= 0) this.selection.splice(i, 1); else this.selection.push(s); }
    else this.selection = [s];
    if (this.meshSel && !this.selection.some(x => x.kind === 'object' && x.id === this.meshSel!.objectId)) { this.meshSel = null; this.emit('meshsel'); }
    this.emit('selection');
  }
  get active(): Sel | null { return this.selection[this.selection.length - 1] ?? null; }
  isSelected(kind: SelKind, id: string) { return this.selection.some(s => s.kind === kind && s.id === id); }
  /** Drop what no longer exists from the selection. Returns whether anything selected went. */
  pruneSelection(): boolean {
    const p = this.project, n = this.selection.length;
    this.selection = this.selection.filter(s => {
      if (s.kind === 'object') return p.objects.some(o => o.id === s.id);
      if (s.kind === 'agent') return p.agents.some(a => a.id === s.id);
      const a = p.agents.find(x => x.id === s.agentId);
      if (s.kind === 'joint') return !!a?.joints.some(j => j.id === s.id);
      if (s.kind === 'part') return !!a?.parts.some(j => j.id === s.id);
      if (s.kind === 'sensor') return !!a?.sensors.some(j => j.id === s.id);
      if (s.kind === 'action') return !!a?.actions.some(j => j.id === s.id);
      if (s.kind === 'reward') return p.rewards.some(r => r.id === s.id);
      if (s.kind === 'range') return p.animation.ranges.some(r => r.id === s.id);
      if (s.kind === 'marker') return p.animation.markers.some(r => r.id === s.id);
      return false;
    });
    const ms = this.meshSel, mesh = ms && p.objects.find(o => o.id === ms.objectId)?.mesh;
    if (!mesh) this.meshSel = null;
    else for (const i of ms.verts) if (i >= mesh.V.length) ms.verts.delete(i);
    return n !== this.selection.length;
  }
  savePrefs() { local.set(PREFS_KEY, JSON.stringify(this.prefs)); this.emit('prefs'); }

  /** Mark a guided-checklist item done. */
  check(item: string) {
    if (this.project.editor.checklist[item] === false) { this.project.editor.checklist[item] = true; this.emit('project'); }
  }
}

export const store = new Store();
