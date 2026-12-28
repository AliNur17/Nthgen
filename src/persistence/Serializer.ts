// Project (de)serialization with schema versioning. Imported files are untrusted: they are
// shape-checked and filled with defaults before they reach the app.
import type { Project } from '../model/types';
import { SCHEMA_VERSION } from '../model/types';
import { defaultTraining, newProject, defaultPhysics, emitterDefaults } from '../model/defaults';

export class ImportError extends Error {}

/** Migrations from version N to N+1. Add an entry when SCHEMA_VERSION is bumped. */
const MIGRATIONS: Record<number, (p: Record<string, unknown>) => Record<string, unknown>> = {
  // 0 → 1: pre-release files had no schemaVersion and kept rewards inside the training config.
  0: p => { const t = (p.training ?? {}) as Record<string, unknown>; return { ...p, rewards: p.rewards ?? t.rewards ?? [], schemaVersion: 1 }; },
  // 1 → 2: joint kinds (ball, slider), joint pivots and per-axis actions. Older joints are hinges pivoting at their node; normalize fills the fields.
  1: p => ({ ...p, schemaVersion: 2 }),
};

export function migrate(raw: unknown): Project {
  if (!raw || typeof raw !== 'object') throw new ImportError('This file is not an Nthgen Lab project (expected a JSON object).');
  let p = raw as Record<string, unknown>;
  let v = typeof p.schemaVersion === 'number' ? p.schemaVersion : 0;
  if (v > SCHEMA_VERSION) throw new ImportError(`The imported file uses an unsupported project version (${v}). This app supports up to version ${SCHEMA_VERSION}; update Nthgen Lab to open it.`);
  while (v < SCHEMA_VERSION) {
    const m = MIGRATIONS[v];
    if (!m) throw new ImportError(`No migration exists from project version ${v}.`);
    p = m(p); v++;
  }
  return normalize(p);
}

const arr = <T>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);
const fill = <T extends object>(d: T, x: unknown): T => ({ ...d, ...((x ?? {}) as Partial<T>) });
const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

/** Fill missing fields with defaults so older/partial files load safely. */
function normalize(p: Record<string, unknown>): Project {
  const d = newProject();
  const meta = (p.meta ?? {}) as Partial<Project['meta']>;
  const out: Project = {
    ...d,
    id: typeof p.id === 'string' ? p.id : d.id,
    meta: { ...d.meta, ...meta, name: String(meta.name ?? 'Imported project') },
    settings: { ...d.settings, ...((p.settings ?? {}) as object) },
    objects: arr<Project['objects'][number]>(p.objects).filter(o => o && typeof o.id === 'string').map(o => ({
      ...o, parentId: o.parentId ?? null, collection: o.collection ?? 'Scene', visible: o.visible !== false, locked: !!o.locked,
      transform: { p: o.transform?.p ?? [0, 0, 0], r: o.transform?.r ?? [0, 0, 0], s: o.transform?.s ?? [1, 1, 1] },
      material: fill({ color: '#8a94a6', opacity: 1, emissive: 0, wireframe: false }, o.material),
      physics: fill(defaultPhysics(o.type === 'mesh' ? 'static' : 'none'), o.physics),
      emitter: o.emitter ? fill(emitterDefaults(), o.emitter) : undefined,
      rangeId: o.rangeId ?? null, meta: o.meta ?? {},
    })),
    agents: arr<Project['agents'][number]>(p.agents).filter(a => a && typeof a.id === 'string').map(a => ({
      ...a, joints: arr<Project['agents'][number]['joints'][number]>(a.joints).map(j => ({ ...j, kind: j.kind ?? 'hinge', pivot: j.pivot ?? null })), parts: arr(a.parts), sensors: arr(a.sensors),
      actions: arr<Project['agents'][number]['actions'][number]>(a.actions).map(x => ({ ...x, dof: x.dof ?? 0, mount: Array.isArray(x.mount) && x.mount.length === 3 ? x.mount.map(v => num(v, 0)) as typeof x.mount : undefined })),
      brain: fill<Project['agents'][number]['brain']>({ hidden: [12], activation: 'tanh' }, a.brain), savedBrain: a.savedBrain ?? null,
      failure: fill<Project['agents'][number]['failure']>({ fallHeight: 0, maxTilt: 0, tiltJointId: null, hazardEnds: true, boundaryEnds: true, goalEnds: true }, a.failure),
      spawn: fill<Project['agents'][number]['spawn']>({ p: [0, 1, 0], r: [0, 0, 0], jitter: 0 }, a.spawn), visible: a.visible !== false, locked: !!a.locked, meta: a.meta ?? {},
    })),
    rewards: arr(p.rewards),
    animation: { ...d.animation, ...((p.animation ?? {}) as object) },
    training: { ...defaultTraining(), ...((p.training ?? {}) as object) },
    runs: arr(p.runs),
    editor: { ...d.editor, ...((p.editor ?? {}) as object) },
    schemaVersion: SCHEMA_VERSION,
  };
  out.animation.tracks = arr(out.animation.tracks); out.animation.ranges = arr(out.animation.ranges); out.animation.markers = arr(out.animation.markers);
  out.animation.fps = num(out.animation.fps, 30);
  openParentLoops(out.objects);
  for (const o of out.objects) if (o.mesh && (!Array.isArray(o.mesh.V) || !Array.isArray(o.mesh.F))) throw new ImportError(`Object "${o.name}" has invalid mesh data.`);
  return out;
}

/** Objects that are their own ancestor cannot be drawn or simulated (older versions could save such a loop when grouping). The first one in each loop moves to the top level. */
function openParentLoops(objects: Project['objects']) {
  const byId = new Map(objects.map(o => [o.id, o]));
  for (const o of objects) {
    const seen = new Set<string>();
    for (let id = o.parentId; id && !seen.has(id); id = byId.get(id)?.parentId ?? null) {
      if (id === o.id) { o.parentId = null; break; }
      seen.add(id);
    }
  }
}

export const serialize = (p: Project) => JSON.stringify(p);
export const deserialize = (text: string): Project => {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new ImportError('This file is not valid JSON.'); }
  return migrate(raw);
};
