// Own objects and agents kept for other projects, in a database of their own. An entry is a small project that holds only
// them, so that it is checked, repaired and drawn like any project. Inserting makes copies: nothing stays linked.
import type { AgentDef, Project, SceneObject, Vec3 } from '../model/types';
import { newProject, uid } from '../model/defaults';
import { cloneAgent } from '../skeleton/Skeleton';
import { boxOf } from '../scene/Arrange';
import { copyBranch, tops } from '../scene/Tree';
import { isShown, worldTransform } from '../scene/SceneUtil';
import { quat, v3 } from '../util/math';
import { Database } from './database';
import { migrate } from './Serializer';

export interface LibraryItem { id: string; name: string; at: number; /** What it holds, in words. */ what: string; project: string }
const ITEMS = 'items', db = new Database('nthgen-library', [ITEMS]);

/** A project with only these objects and agents, standing around its origin. Keys on the timeline and rules stay behind. */
export function pack(p: Project, objectIds: string[], agentIds: string[], name: string): Project {
  const out = newProject(name), picked = tops(p, p.objects.filter(o => objectIds.includes(o.id))), agents = p.agents.filter(a => agentIds.includes(a.id));
  const ids = new Map<string, string>(), b = picked.length ? boxOf(p, picked.map(o => o.id)) : null, c = b ? v3.mul(v3.add(b.min, b.max), 0.5) : agents[0].spawn.p, off: Vec3 = [-c[0], b ? -b.min[1] : 0, -c[2]];
  for (const o of picked) {
    const w = worldTransform(p, o), all = copyBranch(p, o, ids);
    Object.assign(all[0], { parentId: null, transform: { p: v3.add(w.p, off), r: quat.toEulerDeg(w.q), s: w.s }, visible: isShown(p, o) });
    if (!o.parentId) all[0].transform = { ...structuredClone(o.transform), p: v3.add(o.transform.p, off) }; // the angles as they were typed
    out.objects.push(...all);
  }
  for (const a of agents) out.agents.push({ ...cloneAgent(a, ids), name: a.name, spawn: { ...structuredClone(a.spawn), p: v3.add(a.spawn.p, off) } });
  follow(out, ids); loosen(out); return out;
}
/** What looked at one of the originals looks at its copy. */
function follow(p: Pick<Project, 'agents'>, ids: Map<string, string>) { for (const a of p.agents) for (const x of [...a.sensors, ...a.actions]) x.targetId = ids.get(x.targetId ?? '') ?? x.targetId; }
/** Forget what is not there: targets, time ranges and what particles hang on. A team is only a name, which the next project may have too. */
function loosen(p: Project) {
  const has = (id: string | null | undefined) => !!id && (id.startsWith('team:') || p.objects.some(o => o.id === id) || p.agents.some(a => a.id === id || a.joints.some(j => j.id === id)));
  for (const o of p.objects) { o.locked = false; o.rangeId = null; if (o.zone?.body && o.zone.body !== 'any' && !has(o.zone.body)) o.zone.body = null; if (o.emitter?.attach.id && !has(o.emitter.attach.id)) o.emitter.attach = { kind: 'none', id: '' }; }
  for (const a of p.agents) { a.locked = false; for (const j of a.joints) j.rangeId = null; for (const x of [...a.sensors, ...a.actions]) if (x.targetId && !has(x.targetId)) x.targetId = null; }
}
export const contents = (p: Project) => { const n = (c: number, w: string) => (c ? [`${c} ${w}${c === 1 ? '' : 's'}`] : []); return [...n(p.agents.length, 'agent'), ...n(p.objects.length, 'object')].join(', ') + (p.agents.some(a => a.savedBrain) ? ', trained' : ''); };

/** New copies of everything in an entry, moved by `at`; damaged parts are repaired as when a project is opened. */
export function unpack(text: string, at: Vec3): { objects: SceneObject[]; agents: AgentDef[] } {
  const p = migrate(JSON.parse(text)); if (!p.objects.length && !p.agents.length) throw new Error('There is nothing usable in this entry.');
  const ids = new Map<string, string>(), objects = p.objects.filter(o => !o.parentId).flatMap(o => { const all = copyBranch(p, o, ids); all[0].transform.p = v3.add(o.transform.p, at); return all; });
  const agents = p.agents.map(a => ({ ...cloneAgent(a, ids), name: a.name, spawn: { ...a.spawn, p: v3.add(a.spawn.p, at) } })); follow({ agents }, ids);
  return { objects, agents };
}

export async function keepInLibrary(p: Project): Promise<LibraryItem> {
  const item: LibraryItem = { id: uid(), name: p.meta.name, at: Date.now(), what: contents(p), project: JSON.stringify(p) };
  await db.tx('readwrite', s => { s(ITEMS).put(item, item.id); }); return item;
}
export const dropFromLibrary = (id: string) => db.tx('readwrite', s => { s(ITEMS).delete(id); });
/** Everything kept, the newest first. */
export async function listLibrary(): Promise<LibraryItem[]> {
  const all = await db.tx<LibraryItem[]>('readonly', (s, result) => { const q = s(ITEMS).getAll(); q.onsuccess = () => result(q.result); });
  return all.filter(x => x && typeof x.id === 'string' && typeof x.project === 'string').sort((a, b) => b.at - a.at);
}
