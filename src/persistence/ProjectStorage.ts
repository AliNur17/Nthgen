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
// Each tab keeps one copy of its unsaved work under its own key, so tabs never overwrite each other's.
// A tab holds a lock while it is open: a copy whose lock is gone was left behind by a reload, close or crash.

export interface RecoveryCopy { key: string; /** When it was written. */ at: number; /** The save it was based on. */ base?: number; project: Project; /** Saved runs did not fit. */ noRuns: boolean; repairs: string[] }
const TAB = Math.random().toString(36).slice(2, 10), MINE = `${RECOVERY}.${TAB}`;

/** Mark this tab as open. The lock ends with the page, also after a crash. */
export function holdTab() {
  const hold = () => { navigator.locks?.request(MINE, () => new Promise<void>(gone => window.addEventListener('pagehide', () => gone(), { once: true }))).catch(() => { /* no locks here: copies of open tabs are offered too */ }); };
  hold(); window.addEventListener('pageshow', e => { if (e.persisted) hold(); });
}

/** Keep a copy of unsaved work. Says what fitted: everything, everything but the saved runs, or nothing new. */
export function writeRecovery(p: Project, base?: number): 'all' | 'noRuns' | 'none' {
  const text = (project: Project, noRuns: boolean) => JSON.stringify({ at: Date.now(), base, noRuns, project });
  const runs = looseRuns(p); // the others are safe already
  if (local.put(MINE, text({ ...p, runs }, false))) return 'all';
  return runs.length && local.put(MINE, text({ ...p, runs: [] }, true)) ? 'noRuns' : 'none';
}
/** Copies left behind by tabs that are gone, newest first. */
export async function leftRecoveries(): Promise<RecoveryCopy[]> {
  let open: (string | undefined)[] = [];
  try { open = (await navigator.locks.query()).held?.map(l => l.name) ?? []; } catch { /* no locks here */ }
  const out: RecoveryCopy[] = [];
  for (const key of local.keys()) {
    if (!key.startsWith(RECOVERY) || key === MINE || open.includes(key)) continue;
    try {
      const x = JSON.parse(local.get(key)!);
      // older versions kept one copy for all tabs: the bare project, with the time of the save it was based on
      const old = !x.project, repairs: string[] = [], project = migrate(old ? x : x.project, repairs);
      out.push({ key, project, at: old ? project.meta.modified : x.at, base: old ? project.meta.modified : x.base, noRuns: !!x.noRuns, repairs });
    } catch { /* unreadable: leave it */ }
  }
  return out.sort((a, b) => b.at - a.at);
}
export const dropRecovery = (key = MINE) => local.remove(key);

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
