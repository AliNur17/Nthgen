// Changing parents keeps everything where it stands, copies are whole, and new objects find free space.
import { describe, expect, it } from 'vitest';
import { newObject, newPrimitive, newProject } from '../src/model/defaults';
import type { Project, SceneObject, Vec3 } from '../src/model/types';
import { setKey, trackValue } from '../src/animation/Timeline';
import { worldTransform } from '../src/scene/SceneUtil';
import { branch, copyBranch, freePlace, moveUnder, releaseChildren, tops } from '../src/scene/Tree';
import { templateById } from '../src/templates/templates';
import { quat } from '../src/util/math';
import { store } from '../src/app/Store';
import { agentFromObject } from '../src/skeleton/Skeleton';

const add = (p: Project, name: string, at: Vec3, r: Vec3 = [0, 0, 0], s: Vec3 = [1, 1, 1], parent: SceneObject | null = null) => {
  const o = newPrimitive('cube', at, s); o.name = name; o.transform.r = r; o.parentId = parent?.id ?? null; p.objects.push(o); return o;
};
/** Where an object stands: position, the directions of its axes, and size. */
const place = (p: Project, o: SceneObject) => { const w = worldTransform(p, o); return [...w.p, ...quat.rotate(w.q, [1, 0, 0]), ...quat.rotate(w.q, [0, 1, 0]), ...w.s]; };
const same = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 3));

describe('changing the parent', () => {
  it('keeps the place, turn and size under a turned and stretched parent, and back', () => {
    const p = newProject('x'), box = add(p, 'Box', [2, 0.5, 0], [10, 40, 5], [2, 2, 2]), ball = add(p, 'Ball', [4, 0.5, 2], [0, 30, 60], [1, 0.5, 1]), was = place(p, ball);
    moveUnder(p, ball, box.id); same(place(p, ball), was); expect(ball.parentId).toBe(box.id);
    moveUnder(p, ball, null); same(place(p, ball), was); same(ball.transform.p, [4, 0.5, 2]);
  });
  it('leaves typed angles alone when nothing is turned', () => { const p = newProject('x'), a = add(p, 'A', [1, 0, 0]), b = add(p, 'B', [3, 0, 0], [100, 170, -20]); moveUnder(p, b, a.id); expect(b.transform).toEqual({ p: [2, 0, 0], r: [100, 170, -20], s: [1, 1, 1] }); });
  it('takes the keys on the timeline along', () => {
    const p = newProject('x'), a = add(p, 'A', [5, 0, 0], [0, 90, 0]), b = add(p, 'B', [1, 0, 0]); setKey(p.animation, `obj:${b.id}:position`, 0, [1, 0, 0]); setKey(p.animation, `obj:${b.id}:position`, 10, [1, 0, 4]);
    moveUnder(p, b, a.id); b.transform.p = trackValue(p.animation, `obj:${b.id}:position`, 10) as Vec3; same(worldTransform(p, b).p, [1, 0, 4]);
  });
  it('refuses to put something inside itself', () => { const p = newProject('x'), a = add(p, 'A', [0, 0, 0]), b = add(p, 'B', [1, 0, 0], undefined, undefined, a); expect(() => moveUnder(p, a, b.id)).toThrow(/inside itself/); });
  it('what is inside a removed object stays where it is', () => {
    const p = newProject('x'), g = add(p, 'G', [1, 2, 3], [0, 45, 0]), m = add(p, 'M', [2, 0, 0], [0, 45, 0], [3, 1, 1], g), c = add(p, 'C', [1, 0, 0], undefined, undefined, m), was = place(p, c);
    releaseChildren(p, m); expect(c.parentId).toBe(g.id); same(place(p, c), was);
  });
});

it('a copy has everything that is inside, and points into itself', () => {
  const p = newProject('x'), g = newObject('group', 'G', [1, 0, 0]); p.objects.push(g);
  const a = add(p, 'A', [1, 0, 0], undefined, undefined, g), b = add(p, 'B', [0, 1, 0], undefined, undefined, a), e = newObject('emitter', 'E'); e.parentId = g.id; e.emitter = { attach: { kind: 'object', id: b.id } } as SceneObject['emitter']; p.objects.push(e);
  const c = copyBranch(p, g); expect(c.map(o => o.name).sort()).toEqual(['A', 'B', 'E', 'G']);
  expect(new Set([...c, ...p.objects].map(o => o.id)).size).toBe(8);
  const by = (n: string) => c.find(o => o.name === n)!; expect([by('A').parentId, by('B').parentId, by('E').emitter!.attach.id]).toEqual([by('G').id, by('A').id, by('B').id]);
  expect(tops(p, [b, g, a])).toEqual([g]); expect(branch(p, a)).toEqual([a, b]);
});

it('a new object goes to the nearest free place, beside the walker and beside the one before', () => {
  const p = templateById('quadruped').build('x'), walker = p.agents[0].spawn.p, spots: Vec3[] = [];
  for (let i = 0; i < 6; i++) { const at = freePlace(p, [0, 0, 0], [1, 1, 1]); add(p, 'Cube', [at[0], 0.5, at[2]]); spots.push(at); }
  for (const [i, a] of spots.entries()) { expect(Math.max(Math.abs(a[0] - walker[0]), Math.abs(a[2] - walker[2]))).toBeGreaterThan(0.5); for (const b of spots.slice(0, i)) expect(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[2] - b[2]))).toBeGreaterThanOrEqual(1); }
  expect(Math.max(...spots.flat().map(Math.abs))).toBeLessThan(5);
  const empty = newProject('y'); expect(freePlace(empty, [1, 0, 2], [1, 1, 1])).toEqual([1, 0, 2]);
  const floor = add(empty, 'Floor', [0, -0.05, 0], undefined, [20, 0.1, 20]); void floor; expect(freePlace(empty, [1, 0, 2], [1, 1, 1])).toEqual([1, 0, 2]);
});

it('angles survive the way through a quaternion', () => {
  for (const r of [[10, 40, 5], [-170, 80, 120], [0, 90, 30], [45, -90, 0], [0, 0, 180]] as Vec3[]) { const a = quat.fromEulerDeg(r), b = quat.fromEulerDeg(quat.toEulerDeg(a)); expect(Math.abs(a.reduce((s, x, i) => s + x * b[i], 0))).toBeCloseTo(1, 6); }
});
it('what is inside an object that becomes a body stays where it is', () => {
  const p = newProject('x'), box = add(p, 'Box', [3, 1, 2], [0, 30, 0]), ball = add(p, 'Ball', [1, 1, 0], undefined, undefined, box), was = place(p, ball);
  agentFromObject(p, box); expect(ball.parentId).toBeNull(); same(place(p, ball), was);
});

describe('a locked thing', () => {
  const open = () => { const p = templateById('car').build('x'), o = add(p, 'Held', [9, 1, 9]); o.locked = true; p.agents[0].locked = true; store.load(p); return { o: () => store.project.objects.find(x => x.name === 'Held')!, a: () => store.project.agents[0] }; };
  it('refuses every change, and nothing of the step remains', () => {
    const { o, a } = open(), before = structuredClone(store.project);
    for (const f of [() => { o().material.color = '#ffffff'; }, () => { o().name = 'New'; }, () => { store.project.objects = []; }, () => { a().sensors.pop(); }, () => { store.project.settings.gravity = 1; a().spawn.p = [1, 1, 1]; }]) expect(() => store.commit('change', f)).toThrow(/is locked/);
    expect(store.project).toEqual(before); expect(store.canUndo()).toBe(false);
  });
  it('can be hidden, unlocked and trained', () => {
    const { o, a } = open(); store.commit('Hide', () => { o().visible = false; }); store.commit('Brain', () => { a().savedBrain = { activation: 'tanh', nodes: [], conns: [] }; });
    store.commit('Unlock', () => { o().locked = false; }); store.commit('Color', () => { o().material.color = '#ffffff'; }); expect(o().material.color).toBe('#ffffff');
  });
});
