// Application state: the open project, selection, mode, timeline frame, undo/redo.
// Undo is snapshot-based (projects are small JSON). Runs are large and never edited in place, so a snapshot only lists them.
import type { AppMode, Project, SavedRun } from '../model/types';
import { newProject } from '../model/defaults';
import { local } from '../util/storage';

export type SelKind = 'object' | 'agent' | 'joint' | 'part' | 'sensor' | 'action' | 'reward' | 'range' | 'marker';
export interface Sel { kind: SelKind; id: string; agentId?: string; pivot?: boolean } // pivot: a joint's pivot handle rather than its node
export type Topic = 'project' | 'selection' | 'mode' | 'frame' | 'sim' | 'training' | 'prefs' | 'tool' | 'meshsel' | 'saved';

export interface MeshSel { objectId: string; mode: 'vertex' | 'edge' | 'face'; verts: Set<number> }

export interface Prefs { highContrast: boolean; reducedMotion: boolean; snap: boolean; gridSize: number; showTips: boolean; tutorialDone: boolean; maxParticles: number; autosave: boolean; /** Replay the best agent as soon as training has one. */ autoWatch: boolean; /** Text and control size: 1, 1.15 or 1.3. */ uiScale: number }
const PREFS_KEY = 'nthgen.prefs';
const defaultPrefs = (): Prefs => ({ highContrast: false, reducedMotion: matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, snap: true, gridSize: 0.25, showTips: true, tutorialDone: false, maxParticles: 20000, autosave: true, autoWatch: true, uiScale: 1 });

/** Stored preferences over the defaults; anything damaged or of the wrong kind falls back to its default. */
function readPrefs(): Prefs {
  const d = defaultPrefs() as unknown as Record<string, unknown>;
  let s: Record<string, unknown> | null = null;
  try { s = JSON.parse(local.get(PREFS_KEY) ?? '{}'); } catch { /* damaged */ }
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof s?.[k] === typeof v ? s![k] : v])) as unknown as Prefs;
}

interface Snap { json: string; runs: SavedRun[] }
interface Step { label: string; snap: Snap }
const snap = (p: Project): Snap => ({ json: JSON.stringify({ ...p, runs: undefined }), runs: p.runs.map(r => ({ ...r })) });

export class Store {
  project: Project = newProject();
  selection: Sel[] = [];
  mode: AppMode = 'project';
  frame = 0;
  playing = 0;            // timeline playback direction: -1, 0, 1
  dirty = false;
  meshSel: MeshSel | null = null;
  prefs: Prefs = readPrefs();
  /** Counts changes, so a save can tell whether the project changed while it was being written. */
  rev = 0;
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private listeners = new Map<Topic, Set<() => void>>();

  on(t: Topic, fn: () => void) { (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(fn); return () => this.listeners.get(t)!.delete(fn); }
  emit(t: Topic) { for (const fn of this.listeners.get(t) ?? []) fn(); }

  /** Apply a change as one undoable step. Throwing inside `fn` rolls the change back. */
  commit(label: string, fn: (p: Project) => void) {
    const before = snap(this.project);
    try { fn(this.project); }
    catch (e) { this.restore(before); this.emit('project'); throw e; } // the panels still hold the discarded copy: redraw them
    this.undoStack.push({ label, snap: before });
    if (this.undoStack.length > 150) this.undoStack.shift();
    this.redoStack = [];
    this.touch();
    this.emit('project');
  }
  private touch() { this.dirty = true; this.rev++; }
  private restore(s: Snap) {
    this.project = { ...JSON.parse(s.json), runs: s.runs };
    this.pruneSelection();
  }
  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undoLabel() { return this.undoStack[this.undoStack.length - 1]?.label ?? ''; }
  redoLabel() { return this.redoStack[this.redoStack.length - 1]?.label ?? ''; }
  undo() { const e = this.undoStack.pop(); if (!e) return ''; this.redoStack.push({ label: e.label, snap: snap(this.project) }); this.restore(e.snap); this.touch(); this.emit('project'); this.emit('selection'); return e.label; }
  redo() { const e = this.redoStack.pop(); if (!e) return ''; this.undoStack.push({ label: e.label, snap: snap(this.project) }); this.restore(e.snap); this.touch(); this.emit('project'); this.emit('selection'); return e.label; }

  load(p: Project) {
    this.project = p; this.rev++; this.undoStack = []; this.redoStack = []; this.dirty = false; this.selection = []; this.meshSel = null; this.frame = p.animation.start;
    this.emit('project'); this.emit('selection'); this.emit('frame'); this.emit('saved');
  }
  /** `rev` is the change that was written; anything later is still unsaved. */
  markSaved(rev = this.rev) { this.dirty = rev !== this.rev; this.emit('saved'); }
  markUnsaved() { this.touch(); this.emit('saved'); }

  setMode(m: AppMode) { if (this.mode === m) return; this.mode = m; this.project.editor.mode = m; if (m !== 'build') this.meshSel = null; this.emit('mode'); this.emit('meshsel'); }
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
  pruneSelection() {
    const p = this.project;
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
    if (this.meshSel && !p.objects.some(o => o.id === this.meshSel!.objectId)) this.meshSel = null;
  }
  savePrefs() { local.set(PREFS_KEY, JSON.stringify(this.prefs)); this.emit('prefs'); }

  /** Mark a guided-checklist item done. */
  check(item: string) {
    if (this.project.editor.checklist[item] === false) { this.project.editor.checklist[item] = true; this.emit('project'); }
  }
}

export const store = new Store();
