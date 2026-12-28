// Work must never be lost or damaged silently: refused edits, grouping loops, recovery copies.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const data = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, String(v)); }, removeItem: (k: string) => { data.delete(k); },
  key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
});
vi.stubGlobal('matchMedia', undefined);
// the scene panel builds its elements when it is created, not when it is imported, so no DOM is needed here
const { store } = await import('../src/app/Store');
const { groupSelection } = await import('../src/ui/Hierarchy');
const { newObject, newProject } = await import('../src/model/defaults');
const { deserialize, serialize } = await import('../src/persistence/Serializer');
const { isStaleRecovery, readRecovery, writeRecovery } = await import('../src/persistence/ProjectStorage');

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

beforeEach(() => { data.clear(); store.load(newProject()); });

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

describe('the recovery copy', () => {
  it('counts as newer than the save it was made after, and leaves the open project alone', () => {
    const p = scene(['Cube', null]); p.meta.modified = 1000;
    writeRecovery(p);
    expect(p.meta.modified).toBe(1000);
    expect(isStaleRecovery(readRecovery()!, 1000)).toBe(false);
  });
  it('is stale only when a later save exists', () => {
    const p = newProject(); p.meta.modified = 1000;
    expect(isStaleRecovery(p, undefined)).toBe(false); // never saved
    expect(isStaleRecovery(p, 1000)).toBe(false);      // copies written before the stamp was added
    expect(isStaleRecovery(p, 1001)).toBe(true);
  });
});
