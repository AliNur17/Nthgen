// Checkpoints of trainings have a database of their own. The one of a run lets it go on; one that is still marked as open
// after its tab is gone belongs to a training that was interrupted.
import type { Snapshot } from '../training/Checkpoint';
import { Database } from './database';

const STATES = 'states', OPEN = 'open'; // keys: project id/run id
const db = new Database('nthgen-checkpoints', [STATES, OPEN]);
const key = (pid: string, id: string) => `${pid}/${id}`, all = (pid: string) => IDBKeyRange.bound(`${pid}/`, `${pid}/\uffff`), lock = (id: string) => `nthgen-training.${id}`;
/** A training that is under way, with the project as it was at its start. */
export interface OpenTraining { id: string; at: number; project: string; of?: string }

/** Runs of the open project that can go on. */
const there = new Set<string>();
export const hasCheckpoint = (id: string) => there.has(id);

/** Nobody else touches a training until this is called, or until its tab is gone. */
export function holdTraining(id: string): () => void {
  let free = () => {}; navigator.locks?.request(lock(id), () => new Promise<void>(done => { free = done; })).catch(() => { /* no locks here: its time tells whether it is alive */ });
  return () => free();
}
export async function openTraining(pid: string, t: OpenTraining) { try { await db.tx('readwrite', s => { s(OPEN).put(t, key(pid, t.id)); }); } catch { /* then it cannot go on after a crash */ } }
export async function closeTraining(pid: string, id: string) { try { await db.tx('readwrite', s => { s(OPEN).delete(key(pid, id)); }); } catch { /* nothing was written */ } }

export async function keepCheckpoint(pid: string, id: string, s: Snapshot): Promise<boolean> {
  try { await db.tx('readwrite', st => { st(STATES).put(s, key(pid, id)); const q = st(OPEN).get(key(pid, id)); q.onsuccess = () => { if (q.result) st(OPEN).put({ ...q.result, at: Date.now() }, key(pid, id)); }; }); there.add(id); return true; } catch { return false; }
}
export async function readCheckpoint(pid: string, id: string): Promise<Snapshot | null> {
  try { const s = await db.tx<Snapshot | undefined>('readonly', (st, result) => { const q = st(STATES).get(key(pid, id)); q.onsuccess = () => result(q.result); }); return s?.v === 1 && Array.isArray(s.stats) && s.evolver ? s : null; } catch { return null; }
}
export async function dropCheckpoints(pid: string, ids?: string[]) {
  if (ids) for (const id of ids) there.delete(id);
  try { await db.tx('readwrite', s => { for (const n of [STATES, OPEN]) if (ids) for (const id of ids) s(n).delete(key(pid, id)); else s(n).delete(all(pid)); }); } catch { /* nothing refers to them */ }
}
/** The project gets a copy under another id. Trainings that are under way stay with the first one. */
export async function copyCheckpoints(from: string, to: string) {
  try { await db.tx('readwrite', s => { const v = s(STATES).getAll(all(from)), k = s(STATES).getAllKeys(all(from)); k.onsuccess = () => k.result.forEach((x, i) => { s(STATES).put(v.result[i], to + String(x).slice(from.length)); }); }); } catch { /* the runs are there, but cannot go on */ }
}
export async function sizeOfCheckpoints(pid: string): Promise<number> {
  const size = (x: unknown): number => (ArrayBuffer.isView(x) ? x.byteLength : typeof x === 'string' ? x.length : x && typeof x === 'object' ? Object.values(x).reduce<number>((n, v) => n + 8 + size(v), 0) : 8);
  try { return await db.tx<number>('readonly', (s, result) => { const q = s(STATES).getAll(all(pid)); q.onsuccess = () => result(q.result.reduce<number>((n, v) => n + size(v), 0)); }); } catch { return 0; }
}
/** A project was opened: which of its runs can go on, and which trainings were interrupted. */
export async function findCheckpoints(pid: string): Promise<OpenTraining[]> {
  there.clear();
  try {
    const [keys, open] = await db.tx<[string[], OpenTraining[]]>('readonly', (s, result) => { const a = s(STATES).getAllKeys(all(pid)), b = s(OPEN).getAll(all(pid)); b.onsuccess = () => result([a.result.map(String), b.result]); });
    for (const k of keys) there.add(k.slice(pid.length + 1));
    if (!open.length) return [];
    const held = new Set((await navigator.locks?.query())?.held?.map(l => l.name));
    return open.filter(t => (navigator.locks ? !held.has(lock(t.id)) : Date.now() - t.at > 120_000));
  } catch { return []; }
}
