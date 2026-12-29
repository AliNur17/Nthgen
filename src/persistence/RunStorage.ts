// Saved training runs have a database of their own: a run is safe as soon as it is saved, and an old tab that holds the
// project database cannot block it. Without a database, or when it refuses, runs are stored with the project as before.
import type { Project, SavedRun } from '../model/types';
import { Database } from './database';
import { migrate, readRun } from './Serializer';
import { copyCheckpoints, dropCheckpoints, sizeOfCheckpoints } from './Checkpoints';

const RUNS = 'runs', COPIES = 'copies', DELETED = 'deleted'; // keys: project id/run id
const db = new Database('nthgen-runs', [RUNS, COPIES, DELETED]);
const key = (pid: string, id: string) => `${pid}/${id}`, all = (pid: string) => IDBKeyRange.bound(`${pid}/`, `${pid}/\uffff`);
const stamp = (r: SavedRun) => r.changed ?? r.created;
/** What the database holds: the key of a run, and which version of it. */
const kept = new Map<string, number>();

/** The runs that are stored with the project, because the database does not hold them. */
export const looseRuns = (p: Project) => p.runs.filter(r => { const k = key(p.id, r.id); return !kept.has(k) || kept.get(k) !== stamp(r); });

/** Write a run as it is now. False when it has to be stored with the project instead. */
export async function keepRun(pid: string, run: SavedRun): Promise<boolean> {
  const k = key(pid, run.id), at = stamp(run), { project, ...rest } = run;
  try {
    // the project copy lies apart, so that listing runs does not load it
    await db.tx('readwrite', s => { s(RUNS).put(rest, k); if (project) s(COPIES).put(JSON.stringify(project), k); s(DELETED).delete(k); });
    kept.set(k, at); if (run.project === project) delete run.project;
    return true;
  } catch { kept.delete(k); return false; }
}
/** Move the runs that lie with the project into the database. Those it refuses stay where they are. */
export async function keepLoose(p: Project) { for (const r of looseRuns(p)) if (!(await keepRun(p.id, r))) return; }

/** Delete a run. Its project copy stays until the project is opened again, so that the run can be brought back. False without a database. */
export async function dropRun(pid: string, id: string): Promise<boolean> {
  const k = key(pid, id);
  try { await db.tx('readwrite', s => { s(DELETED).put(true, k); s(RUNS).delete(k); }); kept.delete(k); return true; } catch { return false; }
}

/** Of two copies of a run the later one counts; what was deleted stays away. */
export function mergeRuns(held: SavedRun[], withProject: SavedRun[], deleted: Set<string>): SavedRun[] {
  const out = new Map(held.map(r => [r.id, r]));
  for (const r of withProject) { const h = out.get(r.id); if (h ? stamp(r) > stamp(h) : !deleted.has(r.id)) out.set(r.id, r); }
  return [...out.values()].sort((a, b) => a.created - b.created);
}
/** All runs of a project: those in the database and those that came with it. `failed`: the database is there but could not be read. */
export async function gatherRuns(pid: string, withProject: SavedRun[]): Promise<{ runs: SavedRun[]; failed: boolean }> {
  try {
    const [raw, gone] = await db.tx<[unknown[], IDBValidKey[]]>('readonly', (s, result) => { const a = s(RUNS).getAll(all(pid)), b = s(DELETED).getAllKeys(all(pid)); b.onsuccess = () => result([a.result, b.result]); });
    const held = raw.map(readRun).filter(r => r !== null);
    for (const r of held) kept.set(key(pid, r.id), stamp(r));
    return { runs: mergeRuns(held, withProject, new Set(gone.map(k => String(k).slice(pid.length + 1)))), failed: false };
  } catch { return { runs: withProject, failed: db.open }; }
}
/** The project is opened anew: what was deleted before can go for good, except where an older copy with the project would bring it back. */
export async function forgetDeleted(pid: string, withProject: SavedRun[]) {
  const there = new Set(withProject.map(r => key(pid, r.id))), gone: string[] = [];
  try { await db.tx('readwrite', s => { const q = s(DELETED).getAllKeys(all(pid)); q.onsuccess = () => { for (const k of q.result) { gone.push(String(k).slice(pid.length + 1)); s(COPIES).delete(k); if (!there.has(String(k))) s(DELETED).delete(k); } }; }); if (gone.length) await dropCheckpoints(pid, gone); } catch { /* next time */ }
}

/** The project a run was trained in, as it was then; null for runs of older versions. */
export async function projectOf(pid: string, run: SavedRun): Promise<Project | null> {
  let raw: unknown = run.project;
  if (!raw) try { const text = await db.tx<string | undefined>('readonly', (s, result) => { const q = s(COPIES).get(key(pid, run.id)); q.onsuccess = () => result(q.result); }); raw = text && JSON.parse(text); } catch { return null; }
  try { return raw ? migrate(raw) : null; } catch { return null; }
}
/** The project with everything its runs need, for a file. */
export async function withCopies(p: Project): Promise<Project> {
  return { ...p, runs: await Promise.all(p.runs.map(async r => { const project = await projectOf(p.id, r); return project ? { ...r, project } : r; })) };
}

/** A project gets a copy under another id: its runs too. */
export async function copyRuns(from: string, to: string) {
  try {
    await db.tx('readwrite', s => { for (const name of [RUNS, COPIES]) { const v = s(name).getAll(all(from)), k = s(name).getAllKeys(all(from)); k.onsuccess = () => k.result.forEach((x, i) => { s(name).put(v.result[i], to + String(x).slice(from.length)); }); } });
    for (const [k, at] of [...kept]) if (k.startsWith(from + '/')) kept.set(to + k.slice(from.length), at);
  } catch { /* they are then stored with the project */ }
  await copyCheckpoints(from, to);
}
export async function deleteRuns(pid: string) {
  for (const k of [...kept.keys()]) if (k.startsWith(pid + '/')) kept.delete(k);
  await dropCheckpoints(pid);
  try { await db.tx('readwrite', s => { for (const name of [RUNS, COPIES, DELETED]) s(name).delete(all(pid)); }); } catch (e) { if (db.open) throw e; }
}
/** How many characters the runs of a project take up in the database; one is about a byte. */
export async function sizeOfRuns(pid: string): Promise<number> {
  try {
    return await sizeOfCheckpoints(pid) + await db.tx<number>('readonly', (s, result) => {
      let n = 0;
      for (const name of [RUNS, COPIES]) { const q = s(name).openCursor(all(pid)); q.onsuccess = () => { const c = q.result; if (!c) return result(n); n += (typeof c.value === 'string' ? c.value : JSON.stringify(c.value)).length; c.continue(); }; }
    });
  } catch { return 0; }
}
/** How many runs each project has, from the keys alone. `withProject` lists the ids of the runs stored with a project. */
export async function countRuns(): Promise<(pid: string, withProject: string[]) => number> {
  let held: string[] = [], gone = new Set<string>();
  try { [held, gone] = await db.tx<[string[], Set<string>]>('readonly', (s, result) => { const a = s(RUNS).getAllKeys(), b = s(DELETED).getAllKeys(); b.onsuccess = () => result([a.result.map(String), new Set(b.result.map(String))]); }); } catch { /* only those with the projects */ }
  return (pid, ids) => new Set([...held.filter(k => k.startsWith(pid + '/')), ...ids.map(id => key(pid, id)).filter(k => !gone.has(k))]).size;
}
