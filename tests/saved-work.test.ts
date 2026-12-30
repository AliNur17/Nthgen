// Work must never be lost or damaged silently: refused edits, grouping loops, recovery copies.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedRun } from '../src/model/types';

const data = new Map<string, string>();
let refuse = (_value: string) => false; // a browser that is out of storage
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { if (refuse(v)) throw new Error('quota'); data.set(k, String(v)); }, removeItem: (k: string) => { data.delete(k); },
  key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
});
vi.stubGlobal('matchMedia', undefined);
// the scene panel builds its elements when it is created, not when it is imported, so no DOM is needed here
const { store, Store } = await import('../src/app/Store');
const { groupSelection } = await import('../src/ui/Hierarchy');
const { newObject, newProject } = await import('../src/model/defaults');
const { deserialize, serialize } = await import('../src/persistence/Serializer');
const { looseRuns, mergeRuns } = await import('../src/persistence/RunStorage');
const { addRun, deletedRuns, deleteRun, forgetDeletedRuns } = await import('../src/app/Runs');
const { ChangedElsewhere, discardRecovery, leftRecoveries, loadProject, readRecovery, saveProject, writeRecovery } = await import('../src/persistence/ProjectStorage');

const scene = (...links: [name: string, parent: string | null][]) => {
  const p = newProject();
  p.objects = links.map(([name, parentId]) => ({ ...newObject('mesh', name), id: name, parentId }));
  return p;
};
/** Names from an object up to the top level; throws when the parents form a loop. */
const chain = (p: ReturnType<typeof newProject>, id: string) => {
  const out: string[] = [];
  for (let o = p.objects.find(x => x.id === id); o; o = p.objects.find(x => x.id === o!.parentId)) { if (out.includes(o.name)) throw new Error('loop at ' + o.name); out.push(o.name); }
  return out;
};

beforeEach(() => { refuse = () => false; data.clear(); store.load(newProject()); forgetDeletedRuns(); });

describe('a refused edit', () => {
  it('is rolled back and the panels are told, so they stop editing the discarded copy', () => {
    store.load(scene(['Cube', null]));
    let field = store.project.objects[0]; // what a panel holds on to between redraws
    const off = store.on('project', () => { field = store.project.objects[0]; });
    expect(() => store.commit('Bad', () => { field.name = 'half done'; throw new Error('refused'); })).toThrow('refused');
    expect(store.project.objects[0].name).toBe('Cube');
    expect(store.dirty).toBe(false);
    store.commit('Good', () => { field.name = 'Box'; });
    expect(store.project.objects[0].name).toBe('Box');
    off();
  });
});

describe('grouping', () => {
  const group = (...ids: string[]) => { store.selection = ids.map(id => ({ kind: 'object' as const, id })); groupSelection(); };
  it('keeps a child under its parent when both are selected, in either order', () => {
    for (const order of [['Sphere', 'Cube'], ['Cube', 'Sphere']]) {
      store.load(scene(['Cube', null], ['Sphere', 'Cube']));
      group(...order);
      expect(chain(store.project, 'Sphere')).toEqual(['Sphere', 'Cube', 'Group']);
    }
  });
  it('makes the group where the topmost selected object was', () => {
    store.load(scene(['Base', null], ['Cube', 'Base'], ['Mid', 'Cube'], ['Sphere', 'Mid']));
    group('Sphere', 'Cube'); // Mid sits between them and is not selected
    expect(chain(store.project, 'Sphere')).toEqual(['Sphere', 'Mid', 'Cube', 'Group', 'Base']);
  });
  it('still groups unrelated objects', () => {
    store.load(scene(['A', null], ['B', null]));
    group('A', 'B');
    expect([chain(store.project, 'A'), chain(store.project, 'B')]).toEqual([['A', 'Group'], ['B', 'Group']]);
  });
});

describe('loading a project with a parent loop', () => {
  it('opens the loop and keeps every object', () => {
    const p = deserialize(serialize(scene(['Cube', 'Group'], ['Sphere', 'Group'], ['Group', 'Cube'], ['Self', 'Self'], ['Free', 'Base'], ['Base', null])));
    expect(p.objects).toHaveLength(6);
    expect(chain(p, 'Sphere')).toEqual(['Sphere', 'Group', 'Cube']); // the layout from before the bad grouping
    expect(chain(p, 'Self')).toEqual(['Self']);
    expect(chain(p, 'Free')).toEqual(['Free', 'Base']);
  });
});

describe('undo and saved runs', () => {
  const run = (name: string, created = 1) => ({ id: name, name, created, stats: [], champion: null }) as unknown as SavedRun;
  const names = () => store.project.runs.map(r => r.name);
  it('do not touch each other: undo takes back edits, never a run', async () => {
    store.commit('Edit', p => { p.meta.description = 'edited'; });
    await addRun(run('A'));
    store.undo();
    expect([store.project.meta.description, names()]).toEqual(['', ['A']]);
  });
  it('bring a deleted run back, in its place, until another project opens', async () => {
    const a = run('A', 1); await addRun(a); await addRun(run('B', 2));
    await deleteRun(a); expect([names(), deletedRuns()]).toEqual([['B'], [a]]);
    await addRun(deletedRuns()[0]); expect([names(), deletedRuns()]).toEqual([['A', 'B'], []]);
  });
  it('stay in the project and ask for a save when there is no database', async () => {
    store.savedAt = 1;
    expect(await addRun(run('A'))).toBe(false);
    expect([store.dirty, looseRuns(store.project).length]).toEqual([true, 1]);
    const at = await saveProject(store.project);
    expect([at > 0, (await loadProject(store.project.id)).runs.map(r => r.name)]).toEqual([true, ['A']]);
  });
  it('take the later of two copies, and leave deleted ones out', () => {
    const at = (r: SavedRun, changed: number, name: string) => ({ ...r, changed, name });
    const held = [at(run('A', 1), 5, 'renamed later'), run('B', 2)], old = [run('A', 1), at(run('B', 2), 9, 'newer in the file'), run('C', 0), run('D', 3)];
    expect(mergeRuns(held, old, new Set(['D'])).map(r => r.name)).toEqual(['C', 'renamed later', 'newer in the file']);
  });
});

describe('saving (without a database, in the second store)', () => {
  const at = (id: string) => JSON.parse(data.get('nthgen.project.' + id)!).meta.modified;
  it('stores the project and gives back the time of the save', async () => {
    const p = scene(['Cube', null]), t = await saveProject(p);
    expect(t).toBe(at(p.id));
    expect((await loadProject(p.id)).objects.map(o => o.name)).toEqual(['Cube']);
  });
  it('refuses to replace a version it did not start from, unless told to', async () => {
    const p = newProject(), t1 = await saveProject(p), t2 = await saveProject(p, t1); // another tab saved at t2
    await expect(saveProject(p, t1)).rejects.toBeInstanceOf(ChangedElsewhere);
    expect(at(p.id)).toBe(t2);
    expect(await saveProject(p, t1, true)).toBe(at(p.id));
  });
  it('says so when nothing could be stored', async () => {
    refuse = () => true;
    await expect(saveProject(newProject())).rejects.toThrow(/out of storage/);
  });
  it('stays unsaved when the project changed while it was being written', () => {
    const edit = () => store.commit('Edit', p => { p.meta.description += '.'; });
    edit(); const rev = store.rev; edit();
    store.markSaved(rev); expect(store.dirty).toBe(true);
    store.markSaved(store.rev); expect(store.dirty).toBe(false);
  });
});

describe('recovery copies', () => {
  const mine = () => [...data.keys()].find(k => k.startsWith('nthgen.recovery.'))!;
  const leaveBehind = (key: string) => { data.set(key, data.get(mine())!); data.delete(mine()); };
  it('are offered only when the tab that wrote them is gone, with the save they were based on', async () => {
    writeRecovery(scene(['Cube', null]), 1000);
    expect(await leftRecoveries()).toEqual([]); // this tab's own
    leaveBehind('nthgen.recovery.gone');
    const [w] = await leftRecoveries(), c = (await readRecovery(w.key))!;
    expect([w.key, w.base, c.base, c.noRuns, c.project.objects[0].name]).toEqual(['nthgen.recovery.gone', 1000, 1000, false, 'Cube']);
    expect(w.at).toBeGreaterThan(1000);
    expect(await discardRecovery(w.key, '')).toBe(true); expect(await leftRecoveries()).toEqual([]); expect(await readRecovery(w.key)).toBe(null);
  });
  it('of older versions are still read', async () => {
    const p = scene(['Old', null]); p.meta.modified = 1234; data.set('nthgen.recovery', serialize(p));
    const [w] = await leftRecoveries();
    expect([(await readRecovery(w.key))!.project.objects[0].name, w.base]).toEqual(['Old', 1234]);
  });
  it('leave out the saved runs when storage is nearly full, and say so', async () => {
    const p = scene(['Cube', null]); p.runs = [{ id: 'r', name: 'x'.repeat(5000), stats: [] } as unknown as SavedRun];
    refuse = v => v.length > 5000;
    expect(writeRecovery(p)).toBe('noRuns');
    leaveBehind('nthgen.recovery.gone');
    expect(await readRecovery((await leftRecoveries())[0].key)).toMatchObject({ noRuns: true, project: { runs: [] } });
    refuse = () => true; expect(writeRecovery(p)).toBe('none');
  });
});

describe('preferences', () => {
  it('fall back to their defaults when they are damaged or of the wrong kind', () => {
    data.set('nthgen.prefs', '{broken'); expect(new Store().prefs.gridSize).toBe(0.25);
    data.set('nthgen.prefs', '{"gridSize":"wide","snap":false}'); expect(new Store().prefs).toMatchObject({ gridSize: 0.25, snap: false });
  });
});
