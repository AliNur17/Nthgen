// Projects live in IndexedDB, or in localStorage while IndexedDB is unavailable (e.g. some file:// contexts).
// Every write is confirmed before it is reported, and a version saved by another tab is never replaced unasked.
import type { Project } from '../model/types';
import { deserialize, migrate, serialize } from './Serializer';
import { local } from '../util/storage';

export interface ProjectSummary { id: string; name: string; modified: number; template: string; runs: number }
const DB = 'nthgen', STORE = 'projects', RECOVERY = 'nthgen.recovery', PROJECT = 'nthgen.project.';
const OPEN_MS = 4000, WRITE_MS = 8000; // a database that never answers must not block saving for good

let conn: IDBDatabase | null = null, opening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (conn) return Promise.resolve(conn);
  return (opening ??= new Promise(res => {
    const late = setTimeout(() => res(null), OPEN_MS); // if it opens after all, `conn` is used from then on
    const lost = () => { conn = opening = null; };
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => { clearTimeout(late); conn = r.result; conn.onclose = lost; conn.onversionchange = () => { conn?.close(); lost(); }; res(conn); };
      r.onerror = () => { clearTimeout(late); res(null); };
    } catch { clearTimeout(late); res(null); }
  }));
}
/** Resolves when the transaction has really completed, not when a request in it succeeded. */
function inTx<T = void>(mode: IDBTransactionMode, fn: (s: IDBObjectStore, result: (v: T) => void) => void): Promise<T> {
  return db().then(d => new Promise<T>((res, rej) => {
    if (!d) return rej(new Error('the browser’s database is not available'));
    const t = d.transaction(STORE, mode); let out: T;
    const late = setTimeout(() => { rej(new Error('the browser’s database did not answer')); try { t.abort(); } catch { /* already over */ } }, WRITE_MS);
    t.oncomplete = () => { clearTimeout(late); res(out); };
    t.onabort = () => { clearTimeout(late); rej(t.error ?? new Error('the browser refused the write')); };
    fn(t.objectStore(STORE), v => { out = v; });
  }));
}

const lsKey = (id: string) => PROJECT + id;
const stampOf = (text: string) => { try { return Number(JSON.parse(text).meta?.modified) || 0; } catch { return 0; } };
/** The most recently saved of the copies in the two stores. */
const newest = (texts: (string | null | undefined)[]) => texts.filter((t): t is string => !!t).map(text => ({ text, at: stampOf(text) })).sort((a, b) => b.at - a.at)[0];

/** The stored version is not the one this tab opened or saved last. */
export class ChangedElsewhere extends Error { constructor(readonly at: number) { super('the project was saved in another tab'); } }

/** Store a project and return the time of this save. `base` is the time of the version this tab started from; `replace` overwrites whatever is there. */
export async function saveProject(p: Project, base?: number, replace = false): Promise<number> {
  const at = Math.max(Date.now(), (base ?? 0) + 1), text = serialize({ ...p, meta: { ...p.meta, modified: at } });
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

/** Read a stored project. What had to be repaired in it is added to `repairs`. */
export async function loadProject(id: string, repairs?: string[]): Promise<Project> {
  let inDb: string | undefined;
  try { inDb = await inTx<string | undefined>('readonly', (s, result) => { const q = s.get(id); q.onsuccess = () => result(q.result); }); } catch { /* the other store may have it */ }
  const s = newest([inDb, local.get(lsKey(id))]);
  if (!s) throw new Error('That project no longer exists in this browser.');
  return deserialize(s.text, repairs);
}

export async function deleteProject(id: string) {
  local.remove(lsKey(id));
  try { await inTx('readwrite', s => { s.delete(id); }); } catch (e) { if (conn) throw e; }
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const texts: string[] = [];
  try { texts.push(...(await inTx<string[]>('readonly', (s, result) => { const q = s.getAll(); q.onsuccess = () => result(q.result); }))); } catch { /* the other store may have some */ }
  for (const k of local.keys()) if (k.startsWith(PROJECT)) texts.push(local.get(k)!);
  const byId = new Map<string, ProjectSummary>();
  for (const t of texts) {
    try {
      const p = JSON.parse(t), s: ProjectSummary = { id: p.id, name: p.meta?.name ?? 'Untitled', modified: p.meta?.modified ?? 0, template: p.meta?.template ?? '', runs: p.runs?.length ?? 0 };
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
  if (local.put(MINE, text(p, false))) return 'all';
  return p.runs.length && local.put(MINE, text({ ...p, runs: [] }, true)) ? 'noRuns' : 'none';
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
