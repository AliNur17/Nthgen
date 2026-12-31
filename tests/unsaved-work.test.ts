// Work left without saving waits on Home: nothing overwrites it, and it goes only when it is saved or thrown away on purpose.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../src/model/types';

const kept = new Map<string, string>(), locks = new Set<string>(), firsts = new Set<string>() /* the lock each page takes when it loads */, db = new Map<string, Map<unknown, unknown>>();
let room = Infinity; // characters this browser gives the site
let answer = ''; // the button pressed in the next dialog
const told: string[] = [];
const used = (but: string) => [...kept].reduce((n, [k, v]) => n + (k === but ? 0 : v.length), 0);
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null, removeItem: (k: string) => { kept.delete(k); }, key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
  setItem: (k: string, v: string) => { if (used(k) + v.length > room) throw new Error('quota'); kept.set(k, v); },
});
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('matchMedia', undefined);
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout: () => 0 });
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('navigator', { locks: { request: async (k: string) => { locks.add(k); }, query: async () => ({ held: [...locks].map(name => ({ name })) }) } });
vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => ({ from, to }) });
vi.mock('../src/persistence/database', () => ({
  Database: class {
    open = true;
    constructor(private name: string) {}
    async tx(_mode: string, fn: (store: (n: string) => unknown, result: (v: unknown) => void) => void) {
      let out: unknown;
      const reply = (result: unknown) => ({ result, set onsuccess(f: () => void) { f(); } });
      fn(n => {
        const id = `${this.name}/${n}`, m = db.get(id) ?? db.set(id, new Map()).get(id)!;
        const keys = (r?: { from: string; to: string }) => [...m.keys()].filter(k => !r || (String(k) >= r.from && String(k) <= r.to));
        return {
          get: (k: string) => reply(m.get(k)), count: (k: string) => reply(+m.has(k)), put: (v: unknown, k: string) => { m.set(k, v); return reply(k); },
          getAll: (r?: never) => reply(keys(r).map(k => m.get(k))), getAllKeys: (r?: never) => reply(keys(r)),
          delete: (k: string | { from: string; to: string }) => { for (const x of typeof k === 'string' ? [k] : keys(k)) m.delete(x); },
        };
      }, v => { out = v; });
      return out;
    }
  },
}));
vi.mock('../src/ui/dom', () => ({
  h: () => ({}), btn: () => ({}), icon: () => ({}), patch: () => {}, guard: (f: () => unknown) => f(), confirmDialog: async () => true, promptDialog: async () => null,
  toast: (t: string) => { told.push(t); }, say: (t: string) => { told.push(t); },
  modal: (title: string, _body: unknown, buttons: { label: string; onClick?: () => void }[], opts: { onClose?: () => void } = {}) => { told.push(title); buttons.find(b => b.label === answer)?.onClick?.(); opts.onClose?.(); },
}));

/** Load the page: it shares the storage with the others, and nothing else. */
async function page() {
  vi.resetModules();
  const [{ store }, { ProjectManager }, storage, { newProject }] = await Promise.all([import('../src/app/Store'), import('../src/app/ProjectManager'), import('../src/persistence/ProjectStorage'), import('../src/model/defaults')]);
  const before = new Set(locks), pm = new ProjectManager(), lock = [...locks].find(k => !before.has(k))!; firsts.add(lock);
  const list = async () => (await storage.leftRecoveries()).map(w => w.name), item = async (name: string) => (await storage.leftRecoveries()).find(w => w.name === name)!;
  const start = (name: string, p: Project = newProject(name)) => { pm.load(p, 'new'); keep(); return p; };
  const keep = () => storage.writeRecovery(store.project, store.savedAt, store.changedAt); // what the page does a moment after each change
  const edit = (text: string) => { store.commit('Edit', p => { p.meta.description = text; }); return keep(); };
  return { store, pm, storage, list, item, start, edit, newProject, leave: () => { firsts.delete(lock); for (const k of [...locks]) if (!firsts.has(k)) locks.delete(k); } };
}
type Page = Awaited<ReturnType<typeof page>>;
/** Leave a project without saving it. */
async function left(name: string, more: (p: Page) => unknown = () => {}) { const p = await page(), project = p.start(name); await more(p); p.leave(); return project; }
const runs = () => db.get('nthgen-runs/runs') ?? db.set('nthgen-runs/runs', new Map()).get('nthgen-runs/runs')!;

beforeEach(() => { kept.clear(); locks.clear(); firsts.clear(); db.clear(); told.length = 0; room = Infinity; answer = ''; vi.useRealTimers(); });

describe('work that was left', () => {
  it('is copied while changes go on without a pause', async () => {
    vi.useFakeTimers(); vi.stubGlobal('window', { addEventListener: () => {}, setTimeout: (...x: Parameters<typeof setTimeout>) => setTimeout(...x) });
    const p = await page(); p.pm.load(p.newProject('Alpha'), 'new'); const change = (i: number) => { p.store.commit('Edit', q => { q.meta.description = `step ${i}`; }); vi.advanceTimersByTime(500); };
    for (let i = 1; i <= 30; i++) change(i); // 15 s, never still for 1.5 s
    p.leave(); vi.useRealTimers(); vi.stubGlobal('window', { addEventListener: () => {}, setTimeout: () => 0 });
    const q = await page(), copy = await q.storage.readRecovery((await q.item('Alpha')).key);
    expect(+copy!.project.meta.description.slice(5)).toBeGreaterThan(18);
  });
  it('stays while other projects are started, opened and imported', async () => {
    await left('Alpha'); await left('Beta');
    const p = await page();
    expect((await p.list()).sort()).toEqual(['Alpha', 'Beta']);
    p.start('Gamma'); p.edit('x'); expect((await p.list()).sort()).toEqual(['Alpha', 'Beta']); // its own is not left, it is open
    await p.pm.save(); const saved = p.store.project.id;
    p.start('Delta'); answer = 'Discard changes'; expect(await p.pm.confirmDiscard()).toBe(true); expect(await p.pm.openStored(saved)).toBe(true); p.edit('y');
    p.leave();
    expect((await (await page()).list()).sort()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });
  it('is recovered as unsaved work with its changes, and leaves the list when it is saved', async () => {
    const project = await left('Alpha', p => p.edit('my change')); await left('Beta');
    const p = await page(); await p.pm.recover(await p.item('Alpha'));
    expect([p.store.project.id, p.store.project.meta.description, p.store.dirty, p.store.savedAt]).toEqual([project.id, 'my change', true, undefined]);
    expect(kept.size).toBe(2); // moved, not doubled
    p.leave(); expect((await (await page()).list()).sort()).toEqual(['Alpha', 'Beta']); // not saved yet: still there after another reload
    const q = await page(); await q.pm.recover(await q.item('Alpha')); await q.pm.save();
    expect([await q.list(), q.store.dirty]).toEqual([['Beta'], false]); q.leave();
    expect(await (await page()).list()).toEqual(['Beta']);
  });
  it('is shown per copy, the last changed first, with the time of the change and not of the writing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_000_000);
    const p = await page(), project = p.start('Alpha'); vi.setSystemTime(2_000_000); p.edit('one'); vi.setSystemTime(9_000_000); p.storage.writeRecovery(p.store.project, undefined, p.store.changedAt); p.leave();
    const q = await page(); vi.setSystemTime(3_000_000); q.start('Alpha', { ...structuredClone(project), meta: { ...project.meta, description: 'two' } }); q.leave();
    const r = await page(); expect((await r.storage.leftRecoveries()).map(w => [w.id, w.at])).toEqual([[project.id, 3_000_000], [project.id, 2_000_000]]);
    await r.pm.recover((await r.storage.leftRecoveries())[1]); expect([r.store.project.meta.description, r.store.changedAt]).toEqual(['one', 2_000_000]);
  });
  it('asks about the open project first, and keeps everything when that is cancelled', async () => {
    await left('Alpha'); const p = await page(); p.start('Open');
    answer = 'Cancel'; await p.pm.recover(await p.item('Alpha'));
    expect([p.store.project.meta.name, await p.list(), told]).toEqual(['Open', ['Alpha'], ['Unsaved changes']]);
  });
  it('is not touched when another tab took it meanwhile', async () => {
    await left('Alpha'); const a = await page(), b = await page(), seen = await b.item('Alpha');
    await a.pm.recover(await a.item('Alpha')); runs().set(`${seen.id}/r`, { id: 'r' });
    await b.pm.discard(seen); await b.pm.recover(seen);
    expect(told.slice(-2).every(t => t.includes('another tab'))).toBe(true);
    expect([runs().size, b.store.dirty, await b.list()]).toEqual([1, false, []]);
    a.leave(); expect(await b.list()).toEqual(['Alpha']);
  });
  it('of older versions, one copy for all tabs, is listed, recovered and moved', async () => {
    const p = await page(), old = p.newProject('Old'); old.meta.modified = 1234; kept.set('nthgen.recovery', JSON.stringify(old));
    const w = await p.item('Old'); expect([w.at, w.base]).toEqual([1234, 1234]);
    await p.pm.recover(w); expect([p.store.project.meta.name, p.store.dirty, kept.has('nthgen.recovery')]).toEqual(['Old', true, false]);
    p.leave(); expect(await (await page()).list()).toEqual(['Old']);
  });
  it('that this version cannot read is listed, and stays when recovering it fails', async () => {
    const p = await page(); kept.set('nthgen.recovery.new', JSON.stringify({ at: 5, project: { ...p.newProject('Future'), schemaVersion: 999 } })); kept.set('nthgen.recovery.bad', '{broken');
    expect(await p.list()).toEqual(['Future']); await p.pm.recover(await p.item('Future'));
    expect([told.at(-1)?.startsWith('“Future” could not be opened'), await p.list()]).toEqual([true, ['Future']]);
  });
});

describe('throwing work away', () => {
  it('deletes the runs of a project only when nothing else has it', async () => {
    const never = await left('Never saved'), p = await page(), stored = p.start('Stored'); await p.pm.save(); p.edit('x'); p.leave();
    for (const id of [never.id, stored.id]) runs().set(`${id}/r`, { id: 'r' });
    const q = await page(); await q.pm.discard(await q.item('Stored')); expect(runs().size).toBe(2);
    await q.pm.discard(await q.item('Never saved')); expect([[...runs().keys()], await q.list()]).toEqual([[`${stored.id}/r`], []]);
  });
  it('keeps the runs while another copy of the project is left, also when the open one is let go', async () => {
    const project = await left('Alpha'), q = await page(); q.start('Alpha', structuredClone(project)); q.leave(); runs().set(`${project.id}/r`, { id: 'r' });
    const p = await page(), [one, two] = await p.storage.leftRecoveries();
    await p.pm.recover(one); answer = 'Discard changes'; await p.pm.recover(two);
    expect([runs().size, await p.list()]).toEqual([1, []]);
    await p.pm.discardOpen(); await vi.waitFor(() => expect(runs().size).toBe(0)); // the last copy is gone
    expect([p.store.dirty, p.store.mode, [...kept.keys()].filter(k => k.startsWith('nthgen.recovery'))]).toEqual([false, 'project', []]);
  });
  it('keeps the runs of a project that is open in another tab, or was saved from another copy', async () => {
    const project = await left('Alpha'); for (let i = 0; i < 2; i++) { const q = await page(); q.start('Alpha', structuredClone(project)); q.leave(); } runs().set(`${project.id}/r`, { id: 'r' });
    const a = await page(), b = await page(), [one, two, three] = await b.storage.leftRecoveries();
    await a.pm.recover(one); await b.pm.discard(two); expect([runs().size, (await b.list()).length]).toEqual([1, 1]);
    await a.pm.save(); await b.pm.discard(three); expect([runs().size, await b.list()]).toEqual([1, []]);
  });
  it('brings the open project back to its saved version', async () => {
    const p = await page(); p.start('Alpha'); p.edit('saved'); await p.pm.save(); p.edit('not saved'); await p.pm.discardOpen();
    expect([p.store.project.meta.description, p.store.dirty, p.store.mode]).toEqual(['saved', false, 'project']); p.leave();
    expect(await (await page()).list()).toEqual([]);
  });
});

describe('full storage', () => {
  it('leaves the old copy where it is, says so, and lets go of it when the project is saved', async () => {
    await left('Alpha', p => p.edit('x'.repeat(3000))); await left('Beta'); room = used('') + 100;
    const p = await page(); await p.pm.recover(await p.item('Alpha'));
    expect([p.store.project.meta.name, p.store.dirty, told.at(-1)?.includes('nearly full'), await p.list()]).toEqual(['Alpha', true, true, ['Beta']]);
    expect(await (await page()).list()).toEqual(['Beta']); // open here, so not offered to others
    p.edit('y'.repeat(2990)); p.leave(); // what still fits replaces it
    const q = await page(); expect((await q.list()).sort()).toEqual(['Alpha', 'Beta']);
    await q.pm.recover(await q.item('Alpha')); expect(q.store.project.meta.description[0]).toBe('y');
    await q.pm.save(); expect(await q.list()).toEqual(['Beta']); q.leave(); expect(await (await page()).list()).toEqual(['Beta']);
  });
});

describe('starting the app', () => {
  it('opens the last project behind Home while work is left, unless that work is its own', async () => {
    const p = await page(); p.start('Last'); await p.pm.save(); p.leave(); await left('Alpha');
    const q = await page(), work = await q.storage.leftRecoveries();
    await q.pm.start(work, () => { throw new Error('no sample is needed'); }); expect([q.store.project.meta.name, q.store.mode, told.length]).toEqual(['Last', 'project', 1]); // 1: “Project saved.”
    q.edit('x'); q.leave();
    const r = await page(); expect([await r.pm.openLast(await r.storage.leftRecoveries()), r.store.mode]).toEqual([false, 'project']);
  });

  it('opens on Home, on a first run and with a last project, and a reload stays where you were', async () => {
    const tab = new Map<string, string>(); vi.stubGlobal('sessionStorage', { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void tab.set(k, v), removeItem: (k: string) => void tab.delete(k) });
    const { newProject } = await import('../src/model/defaults'), open = async () => { const p = await page(); await p.pm.start([], () => newProject('Sample')); return p; };
    const a = await open(); expect([a.store.project.meta.name, a.store.mode]).toEqual(['Sample', 'project']);
    const b = await open(); expect(b.store.mode).toBe('project');
    b.store.setMode('rig'); await b.pm.save();
    expect((await open()).store.mode).toBe('rig');
    tab.clear(); const c = await open(); expect([c.store.project.meta.name, c.store.mode]).toEqual(['Sample', 'project']);
    vi.unstubAllGlobals();
  });
});

it('tabs move with the arrow keys, Home and End; time is told in words', async () => {
  vi.resetModules(); vi.doUnmock('../src/ui/dom');
  const { ago, tabAt } = await import('../src/ui/Home');
  expect(['ArrowRight', 'ArrowLeft', 'Home', 'End', 'Enter'].map(k => tabAt(k, 1, 2))).toEqual([0, 0, 0, 1, undefined]);
  const s = 1000, now = 1e12;
  expect([5 * s, -5 * s, 60 * s, 12.5 * 60 * s, 3 * 3600 * s, 49 * 3600 * s].map(d => ago(now - d, now))).toEqual(['just now', 'just now', '1 minute ago', '12 minutes ago', '3 hours ago', '2 days ago']);
});
