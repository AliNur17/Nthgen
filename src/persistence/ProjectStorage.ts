// Projects live in IndexedDB, or in localStorage while IndexedDB is unavailable (e.g. some file:// contexts).
// Every write is confirmed before it is reported, and a version saved by another tab is never replaced unasked.
import type { Project, SavedRun } from '../model/types';
import { uid } from '../model/defaults';
import { deserialize, migrate, serialize } from './Serializer';
import { local } from '../util/storage';
import { Database } from './database';
import { copyRuns, countRuns, deleteRuns, gatherRuns, looseRuns } from './RunStorage';

export interface ProjectSummary { id: string; name: string; modified: number; template: string; runs: number }
const STORE = 'projects', RECOVERY = 'nthgen.recovery', PROJECT = 'nthgen.project.';
const db = new Database('nthgen', [STORE]);
const inTx = <T = void>(mode: IDBTransactionMode, fn: (s: IDBObjectStore, result: (v: T) => void) => void) => db.tx<T>(mode, (store, result) => fn(store(STORE), result));

const lsKey = (id: string) => PROJECT + id;
const stampOf = (text: string) => { try { return Number(JSON.parse(text).meta?.modified) || 0; } catch { return 0; } };
/** The most recently saved of the copies in the two stores. */
const newest = (texts: (string | null | undefined)[]) => texts.filter((t): t is string => !!t).map(text => ({ text, at: stampOf(text) })).sort((a, b) => b.at - a.at)[0];

/** The stored version is not the one this tab opened or saved last. */
export class ChangedElsewhere extends Error { constructor(readonly at: number) { super('the project was saved in another tab'); } }

/** Store a project and return the time of this save. `base` is the time of the version this tab started from; `replace` overwrites whatever is there. */
export async function saveProject(p: Project, base?: number, replace = false): Promise<number> {
  const at = Math.max(Date.now(), (base ?? 0) + 1), text = serialize({ ...p, meta: { ...p.meta, modified: at }, runs: looseRuns(p) });
  const check = (inDb?: string) => { const s = newest([inDb, local.get(lsKey(p.id))]); if (s && s.at !== base && !replace) throw new ChangedElsewhere(s.at); };
  let changed: ChangedElsewhere | null = null; // any other failure goes on to the second store
  try {
    await inTx('readwrite', s => {
      const q = s.get(p.id) as IDBRequest<string | undefined>; // read and write in one transaction, so two tabs cannot both pass the check
      q.onsuccess = () => { try { check(q.result); s.put(text, p.id); } catch (e) { if (e instanceof ChangedElsewhere) changed = e; s.transaction.abort(); } };
    });
    local.remove(lsKey(p.id));
  } catch {
    if (changed) throw changed;
    check();
    if (!local.put(lsKey(p.id), text)) throw new Error('this browser is out of storage for the site, or blocks it');
  }
  return at;
}

/** What came with a loaded project, apart from the project itself. */
export interface Loaded { /** What had to be repaired, in words. */ repairs: string[]; /** Runs stored with the project instead of in their own database. */ withProject: SavedRun[]; /** Its other runs could not be read. */ runsFailed: boolean }
/** Read a stored project and its runs. */
export async function loadProject(id: string, info: Partial<Loaded> = {}): Promise<Project> {
  let inDb: string | undefined;
  try { inDb = await inTx<string | undefined>('readonly', (s, result) => { const q = s.get(id); q.onsuccess = () => result(q.result); }); } catch { /* the other store may have it */ }
  const s = newest([inDb, local.get(lsKey(id))]);
  if (!s) throw new Error('That project no longer exists in this browser.');
  const p = deserialize(s.text, info.repairs), { runs, failed } = await gatherRuns(id, p.runs);
  info.withProject = p.runs; info.runsFailed = failed; p.runs = runs;
  return p;
}

/** Store a copy of a project, with its runs, under a new id. */
export async function duplicateProject(id: string): Promise<Project> {
  const p = await loadProject(id); p.id = uid(); p.meta.name += ' copy'; p.meta.created = Date.now();
  await copyRuns(id, p.id); await saveProject(p);
  return p;
}

export async function deleteProject(id: string) {
  local.remove(lsKey(id));
  try { await inTx('readwrite', s => { s.delete(id); }); } catch (e) { if (db.open) throw e; }
  await deleteRuns(id);
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const texts: string[] = [];
  try { texts.push(...(await inTx<string[]>('readonly', (s, result) => { const q = s.getAll(); q.onsuccess = () => result(q.result); }))); } catch { /* the other store may have some */ }
  for (const k of local.keys()) if (k.startsWith(PROJECT)) texts.push(local.get(k)!);
  const byId = new Map<string, ProjectSummary>(), count = await countRuns();
  for (const t of texts) {
    try {
      const p = JSON.parse(t), s: ProjectSummary = { id: p.id, name: p.meta?.name ?? 'Untitled', modified: p.meta?.modified ?? 0, template: p.meta?.template ?? '', runs: count(p.id, (p.runs ?? []).map((r: { id: string }) => r.id)) };
      if (s.modified >= (byId.get(s.id)?.modified ?? 0)) byId.set(s.id, s);
    } catch { /* skip corrupt */ }
  }
  return [...byId.values()].sort((a, b) => b.modified - a.modified);
}

// ---------- recovery copies ----------
// Each page keeps one copy of its unsaved work under a key of its own, so that no page and no other project overwrites it.
// A page holds a lock while it is open: a copy whose lock is gone was left behind by a reload, close or crash.

/** Work that an earlier page left, in short. */
export interface LeftWork { key: string; id: string; name: string; /** When it was last changed. */ at: number; /** The save it started from; undefined when it was never saved. */ base?: number }
export interface RecoveryCopy { at: number; base?: number; project: Project; /** Saved runs did not fit. */ noRuns: boolean; repairs: string[] }
let mine = `${RECOVERY}.${Math.random().toString(36).slice(2, 10)}`;

/** Mark this page as open. The lock ends with the page, also after a crash. */
export function holdTab(key = mine) {
  const hold = () => { navigator.locks?.request(key, () => new Promise<void>(gone => window.addEventListener('pagehide', () => gone(), { once: true }))).catch(() => { /* no locks here: copies of open tabs are offered too */ }); };
  hold(); window.addEventListener('pageshow', e => { if (e.persisted) hold(); });
}
/** The keys of this page and of the others that are open. */
async function inUse(): Promise<string[]> {
  try { return [mine, ...((await navigator.locks.query()).held ?? []).map(l => l.name!)]; } catch { return [mine]; } // no locks here
}

/** Older versions kept one copy for all tabs: the bare project, with the time of the save it was based on. */
function unpack(text: string): Omit<RecoveryCopy, 'repairs'> {
  const x = JSON.parse(text);
  return x.project ? { at: x.at, base: x.base, noRuns: !!x.noRuns, project: x.project } : { at: x.meta.modified, base: x.meta.modified, noRuns: false, project: x };
}
/** All copies that can be read, those of open pages too. */
const copies = () => local.keys().filter(k => k.startsWith(RECOVERY)).flatMap(key => { try { return [{ key, ...unpack(local.get(key)!) }]; } catch { return []; /* unreadable: leave it */ } });

/** Keep a copy of unsaved work that was last changed `at`. Says what fitted: everything, everything but the saved runs, or nothing new. */
export function writeRecovery(p: Project, base?: number, at = Date.now()): 'all' | 'noRuns' | 'none' {
  const text = (project: Project, noRuns: boolean) => JSON.stringify({ at, base, noRuns, project });
  const runs = looseRuns(p); // the others are safe already
  if (local.put(mine, text({ ...p, runs }, false))) return 'all';
  return runs.length && local.put(mine, text({ ...p, runs: [] }, true)) ? 'noRuns' : 'none';
}
export const dropRecovery = () => local.remove(mine);

/** What pages that are gone left behind, the last changed first. */
export async function leftRecoveries(): Promise<LeftWork[]> {
  const open = await inUse();
  return copies().filter(c => !open.includes(c.key)).map(({ key, at, base, project: p }) => ({ key, id: p.id, name: String(p.meta?.name || 'Untitled'), at, base })).sort((a, b) => b.at - a.at);
}
/** One of them in full, as it is now. Null when another tab has taken or discarded it. Throws when this version of the app cannot read it. */
export async function readRecovery(key: string): Promise<RecoveryCopy | null> {
  const text = (await inUse()).includes(key) ? null : local.get(key), repairs: string[] = [];
  if (!text) return null;
  const c = unpack(text);
  return { ...c, project: migrate(c.project, repairs), repairs };
}
/** The open project was read from `key` and goes on as the copy of this page. The old copy goes once the new one is written as completely; without room for both, this page goes on under the old key. */
export function takeOverRecovery(key: string, c: RecoveryCopy): boolean {
  const fit = writeRecovery(c.project, c.base, c.at);
  if (fit === 'all' || (fit === 'noRuns' && c.noRuns)) { local.remove(key); return true; }
  dropRecovery(); mine = key; holdTab(key);
  return false;
}
/** Throw away what a page left. False when it is not there any more. `open`: the project this page has open. */
export async function discardRecovery(key: string, open: string): Promise<boolean> {
  const text = (await inUse()).includes(key) ? null : local.get(key);
  if (!text) return false;
  const { base, project } = unpack(text);
  local.remove(key);
  if (base === undefined && project.id !== open) await dropOrphanRuns(project.id);
  return true;
}

/** Whether a project is saved. When the database does not answer: yes, so that nothing is deleted by mistake. */
export async function isStored(id: string): Promise<boolean> {
  if (local.get(lsKey(id))) return true;
  try { return (await inTx<number>('readonly', (s, result) => { const q = s.count(id); q.onsuccess = () => result(q.result); })) > 0; } catch { return true; }
}
/** Delete the runs and checkpoints of a project that nobody can open any more: it was never saved, and no copy of it is left, here or in another tab. */
export async function dropOrphanRuns(id: string) {
  if (!copies().some(c => c.project.id === id) && !(await isStored(id))) await deleteRuns(id).catch(() => { /* nothing refers to them */ });
}

export function downloadText(name: string, text: string, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Open a file picker and return the chosen file (for binary formats), or null if cancelled. */
export function pickAnyFile(accept: string): Promise<File | null> {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept;
    i.onchange = () => res(i.files?.[0] ?? null);
    i.click();
  });
}

export function pickFile(accept = '.json,application/json'): Promise<string | null> {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept;
    i.onchange = () => { const f = i.files?.[0]; if (!f) return res(null); f.text().then(res, () => res(null)); };
    i.click();
  });
}
