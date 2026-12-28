// IndexedDB project store (falls back to localStorage if IndexedDB is unavailable, e.g. some file:// contexts).
import type { Project } from '../model/types';
import { deserialize, serialize } from './Serializer';

export interface ProjectSummary { id: string; name: string; modified: number; template: string; runs: number }
const DB = 'nthgen', STORE = 'projects', RECOVERY = 'nthgen.recovery';

let dbp: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  return (dbp ??= new Promise(res => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  }));
}
function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(d => new Promise<T>((res, rej) => {
    if (!d) return rej(new Error('IndexedDB unavailable'));
    const r = fn(d.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}

const lsKey = (id: string) => 'nthgen.project.' + id;

export async function saveProject(p: Project): Promise<void> {
  p.meta.modified = Date.now();
  const text = serialize(p);
  try { await tx('readwrite', s => s.put(text, p.id)); }
  catch { localStorage.setItem(lsKey(p.id), text); }
}

export async function loadProject(id: string): Promise<Project> {
  let text: string | undefined;
  try { text = await tx<string>('readonly', s => s.get(id)); } catch { /* fall through */ }
  text ??= localStorage.getItem(lsKey(id)) ?? undefined;
  if (!text) throw new Error('That project no longer exists in this browser.');
  return deserialize(text);
}

export async function deleteProject(id: string) {
  try { await tx('readwrite', s => s.delete(id)); } catch { /* ignore */ }
  localStorage.removeItem(lsKey(id));
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const texts: string[] = [];
  try { texts.push(...(await tx<string[]>('readonly', s => s.getAll() as IDBRequest<string[]>))); } catch { /* ignore */ }
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (k.startsWith('nthgen.project.')) texts.push(localStorage.getItem(k)!); }
  const out: ProjectSummary[] = [];
  for (const t of texts) { try { const p = JSON.parse(t); out.push({ id: p.id, name: p.meta?.name ?? 'Untitled', modified: p.meta?.modified ?? 0, template: p.meta?.template ?? '', runs: p.runs?.length ?? 0 }); } catch { /* skip corrupt */ } }
  return out.sort((a, b) => b.modified - a.modified);
}

/** Crash/close recovery copy of the open project, written on every change (debounced by the caller). It carries the time it was written, so it counts as newer than the last save. */
export const writeRecovery = (p: Project) => { try { localStorage.setItem(RECOVERY, serialize({ ...p, meta: { ...p.meta, modified: Date.now() } })); } catch { /* quota: recovery is best effort */ } };
export const readRecovery = (): Project | null => { try { const t = localStorage.getItem(RECOVERY); return t ? deserialize(t) : null; } catch { return null; } };
/** True when the project was saved after the copy was written. Equal times are not stale: copies from older versions carry the time of the save they were based on. */
export const isStaleRecovery = (copy: Project, savedAt: number | undefined) => savedAt !== undefined && savedAt > copy.meta.modified;
export const clearRecovery = () => localStorage.removeItem(RECOVERY);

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
