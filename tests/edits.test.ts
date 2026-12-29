import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newProject } from '../src/model/defaults';
import type { SceneObject, Vec3 } from '../src/model/types';
import { follow, toParent, worldTransform, type WorldTf } from '../src/scene/SceneUtil';
import { quat } from '../src/util/math';
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('matchMedia', () => ({ matches: false }));
const { store } = await import('../src/app/Store');
const Ops = await import('../src/app/Ops');

beforeEach(() => store.load(newProject()));
const cube = () => Ops.addPrimitive('cube') as unknown as SceneObject;

describe('one undo step per real change', () => {
  it('records nothing when nothing changed, and keeps the redo steps', () => {
    cube(); store.undo(); expect(store.canRedo()).toBe(true); store.markSaved();
    store.commit('Same', p => { p.meta.name = `${p.meta.name}`; });
    expect([store.canUndo(), store.canRedo(), store.dirty]).toEqual([false, true, false]);
  });
  it('adds particles to a zone in one step', () => {
    const z = Ops.addZone('hazard', [1, 0, 2], [1, 1, 1]) as unknown as SceneObject;
    Ops.addParticleResponse(z);
    const e = store.project.objects.at(-1)!;
    expect([e.name, e.emitter!.trigger, e.emitter!.preset, e.emitter!.attach]).toEqual([`${z.name} particles`, 'failure', 'sparks', { kind: 'zone', id: z.id }]);
    store.undo(); expect(store.project.objects.map(o => o.id)).toEqual([z.id]);
  });
});

describe('the selection only holds what exists', () => {
  it('drops an object that a change removed', () => {
    const o = cube(), seen = vi.fn(), off = store.on('selection', seen);
    store.commit('Remove', p => { p.objects = []; }); off();
    expect([store.isSelected('object', o.id), seen.mock.calls.length]).toEqual([false, 1]);
  });
  it('selects the points again that were selected before an undone mesh change', () => {
    const o = cube(); store.meshSel = { objectId: o.id, mode: 'face', verts: new Set([0, 1, 2, 3]) };
    store.commit('Extrude', p => { const m = p.objects[0].mesh!; m.V.push([0, 2, 0], [1, 2, 0]); store.meshSel!.verts = new Set([m.V.length - 2, m.V.length - 1]); });
    const after = [...store.meshSel.verts];
    store.undo(); expect([...store.meshSel!.verts]).toEqual([0, 1, 2, 3]);
    store.redo(); expect([...store.meshSel!.verts]).toEqual(after);
  });
});

describe('dragging a handle', () => {
  const tf = (p: Vec3, r: Vec3 = [0, 0, 0], s: Vec3 = [1, 1, 1]): WorldTf => ({ p, q: quat.fromEulerDeg(r), s });
  const near = (a: number[], b: number[]) => a.forEach((c, i) => expect(c).toBeCloseTo(b[i], 9));
  it('moves, turns around and sizes from the handle', () => {
    near(follow(tf([0, 0, 0]), tf([1, 2, 3]), tf([5, 0, 0])).p, [6, 2, 3]);
    const t = follow(tf([1, 0, 0]), tf([1, 0, 0], [0, 90, 0]), tf([2, 0, 0])); near(t.p, [1, 0, -1]); near(t.q, quat.fromEulerDeg([0, 90, 0]));
    const s = follow(tf([1, 0, 0]), tf([1, 0, 0], [0, 0, 0], [2, 1, 1]), tf([2, 1, 0], [0, 0, 0], [3, 1, 1])); near(s.p, [3, 1, 0]); near(s.s, [6, 1, 1]);
  });
  it('gives the dragged object itself the handle’s place', () => { const a = tf([1, 2, 3], [10, 20, 30], [2, 1, 1]), b = tf([4, 2, 3], [0, 50, 0], [1, 1, 3]), r = follow(a, b, a); near(r.p, b.p); near(r.q, b.q); near(r.s, b.s); });
  it('stores a world place under a turned and sized parent', () => {
    const g = cube(), c = cube(); g.transform = { ...g.transform, p: [1, 2, 3], r: [0, 40, 10], s: [2, 1, 0.5] }; c.parentId = g.id; c.transform = { ...c.transform, p: [1, -1, 2], r: [5, 0, 0], s: [1, 2, 1] };
    const l = toParent(worldTransform(store.project, g), worldTransform(store.project, c)); near(l.p, [1, -1, 2]); near(l.q, quat.fromEulerDeg([5, 0, 0])); near(l.s, [1, 2, 1]);
  });
});
