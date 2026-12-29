// Sizes, resting on what is below, lining up, even gaps, rows of copies, and what the pointer catches.
import { describe, expect, it } from 'vitest';
import { newObject, newPrimitive, newProject } from '../src/model/defaults';
import { setKey } from '../src/animation/Timeline';
import { aligned, boxOf, fall, posed, rowOf, shifted, sizeOf, spaced, type Moves } from '../src/scene/Arrange';
import { store } from '../src/app/Store';
import { solid, stick } from '../src/editor/stick';
import { box, triangulate } from '../src/geometry/MeshData';
import { catchLine, nearestOnEdge, type Eye } from '../src/editor/catch';
import type { Project, SceneObject, Vec3 } from '../src/model/types';

const add = (p: Project, name: string, at: Vec3, s: Vec3 = [1, 1, 1], r: Vec3 = [0, 0, 0], parent: SceneObject | null = null) => { const o = newPrimitive('cube', at, s); o.name = name; o.transform.r = r; o.parentId = parent?.id ?? null; p.objects.push(o); return o; };
const go = (p: Project, moves: Moves) => { const now = posed(p, 0); for (const m of moves) p.objects.find(o => o.id === m.id)!.transform.p = shifted(now, m.id, m.d); };
const near = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 5));

describe('size', () => {
  it('is that of the object itself when it is turned, and of the box around several', () => {
    const p = newProject('x'), a = add(p, 'A', [0, 0.5, 0], [1, 1, 1], [0, 30, 0]), b = add(p, 'B', [3, 1, 0], [1, 2, 1]);
    near(sizeOf(p, [a.id])!, [1, 1, 1]); near(sizeOf(p, [b.id, add(p, 'C', [6, 0.5, 0]).id])!, [4, 2, 1]);
    const light = newObject('light', 'Lamp', [0, 3, 0]); p.objects.push(light); expect(sizeOf(p, [light.id])).toBeNull();
  });
});

describe('drop to ground', () => {
  it('goes to the ground, up out of it, or onto what is below', () => {
    const p = newProject('x'), a = add(p, 'A', [0, 5, 0]); expect(fall(p, a.id)).toBeCloseTo(4.5, 6);
    a.transform.p = [0, 0.2, 0]; expect(fall(p, a.id)).toBeCloseTo(-0.3, 6);
    a.transform.p = [0, 5, 0]; const table = add(p, 'Table', [0.5, 1, 0], [2, 2, 2]); expect(fall(p, a.id)).toBeCloseTo(2.5, 6);
    table.visible = false; expect(fall(p, a.id)).toBeCloseTo(4.5, 6); table.visible = true;
    table.transform.p = [1.5, 1, 0]; expect(fall(p, a.id)).toBeCloseTo(4.5, 6); // side by side is not on top
  });
  it('rests on a slope, and across a beam where no corner meets a face', () => {
    const p = newProject('x'), slope = add(p, 'Slope', [0, 0, 0], [4, 1, 4], [0, 0, 30]), a = add(p, 'A', [0, 5, 0], [0.2, 0.2, 0.2]), top = 0.5 / Math.cos(Math.PI / 6);
    expect(5 - 0.1 - fall(p, a.id)).toBeCloseTo(top + 0.1 * Math.tan(Math.PI / 6), 4); p.objects.splice(p.objects.indexOf(slope), 1);
    add(p, 'Beam', [0, 0.5, 0], [0.2, 1, 6]); const plank = add(p, 'Plank', [0, 4, 0], [6, 0.2, 0.2]); p.objects.splice(p.objects.indexOf(a), 1); expect(fall(p, plank.id)).toBeCloseTo(2.9, 6);
  });
});

describe('lining up and spacing', () => {
  it('brings sides and middles together, under a turned parent too', () => {
    const p = newProject('x'), up = add(p, 'Up', [5, 0, 5], [2, 2, 2], [0, 90, 0]), a = add(p, 'A', [0.3, 1, 0], [1, 1, 1], [0, 0, 0], up), b = add(p, 'B', [0, 0.5, 0]);
    go(p, aligned(p, [a.id, b.id], b.id, 0, -1)); expect(boxOf(p, [a.id]).min[0]).toBeCloseTo(-0.5, 5); go(p, aligned(p, [a.id, b.id], b.id, 1, 1)); expect(boxOf(p, [a.id]).max[1]).toBeCloseTo(1, 5); expect(b.transform.p).toEqual([0, 0.5, 0]);
  });
  it('gives equal gaps between the ends, or a gap that was typed', () => {
    const p = newProject('x'), a = add(p, 'A', [0, 0, 0]), b = add(p, 'B', [1.2, 0, 0], [0.4, 1, 1]), c = add(p, 'C', [9, 0, 0], [2, 1, 1]), ids = [c.id, a.id, b.id], gaps = () => { const x = [a, b, c].map(o => boxOf(p, [o.id])); return [x[1].min[0] - x[0].max[0], x[2].min[0] - x[1].max[0]]; };
    go(p, spaced(p, ids, 0, null)); near(gaps(), [3.55, 3.55]); near([a.transform.p[0], c.transform.p[0]], [0, 9]); go(p, spaced(p, ids, 0, 1.5)); near(gaps(), [1.5, 1.5]); expect(a.transform.p[0]).toBeCloseTo(0, 6);
  });
  it('makes ten hurdles with gaps of exactly 1.5 m, with what is inside them', () => {
    const p = newProject('x'), one = add(p, 'Hurdle 1', [0, 0.25, 0], [0.1, 0.5, 2]), bar = add(p, 'Bar', [0, 0.6, 0], [1, 0.1, 1], [0, 0, 0], one); one.locked = true;
    const made = rowOf(p, [one.id], 10, 0, -1, 1.5), tops = made.filter(o => !o.parentId || o.parentId !== one.id && o.name !== 'Bar'); expect(made).toHaveLength(18); expect(tops.map(o => o.name)).toEqual(Array.from({ length: 9 }, (_, i) => `Hurdle ${i + 2}`)); expect(made.some(o => o.locked)).toBe(false);
    p.objects.push(...made); const all = [one, ...tops].map(o => boxOf(p, [o.id])); for (let i = 1; i < 10; i++) expect(all[i - 1].min[0] - all[i].max[0]).toBeCloseTo(1.5, 6); expect(new Set(made.filter(o => o.name === bar.name).map(o => o.parentId)).size).toBe(9);
  });
  it('reads animated objects where they are drawn', () => { const p = newProject('x'), a = add(p, 'A', [0, 0.5, 0]); setKey(p.animation, `obj:${a.id}:position`, 0, [0, 3.5, 0]); expect(fall(posed(p, 0), a.id)).toBeCloseTo(3, 6); });
});

describe('what the pointer catches', () => {
  // looking down −Z from far away; one metre is 100 pixels
  const eye = (x: number, y: number, sees: Eye['sees'] = () => true): Eye => ({ from: [x, y, 100], dir: [0, 0, -1], screen: p => [p[0] * 100, p[1] * 100], sees }), lines: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 1, 0]];
  it('prefers a corner, then an edge, then nothing', () => { expect(catchLine(lines, eye(0.95, 0.05), [95, 5], 12)).toEqual({ p: [1, 0, 0], kind: 'corner' }); const e = catchLine(lines, eye(0.5, 0.06), [50, 6], 12)!; expect(e.kind).toBe('edge'); near(e.p, [0.5, 0, 0]); expect(catchLine(lines, eye(0.5, 0.5), [50, 50], 12)).toBeNull(); });
  it('leaves out what is hidden', () => { expect(catchLine(lines, eye(1, 0, p => p[0] < 0.99), [100, 0], 12)).toBeNull(); expect(catchLine(lines, eye(0.95, 0, p => p[0] < 0.99), [95, 0], 12)?.kind).toBe('edge'); });
  it('keeps to the ends of an edge, also when it is seen along its length', () => { near(nearestOnEdge([0, 0, 0], [1, 0, 0], [5, 1, 9], [0, 0, -1]), [1, 0, 0]); near(nearestOnEdge([0, 0, 0], [0, 0, -3], [0, 0, 9], [0, 0, -1]), [0, 0, 0]); });
});

describe('the undo list', () => {
  it('jumps several steps back and forward, and lists them all', () => {
    store.load(newProject('x')); const n = () => store.project.objects.length;
    for (const l of ['A', 'B', 'C']) store.commit(l, p => { p.objects.push(newPrimitive('cube', [0, 0, 0])); });
    expect(store.history()).toEqual({ steps: ['A', 'B', 'C'], at: 3 }); expect(store.undo(2)).toBe('B'); expect(n()).toBe(1); expect(store.history()).toEqual({ steps: ['A', 'B', 'C'], at: 1 });
    expect(store.redo()).toBe('B'); expect(n()).toBe(2); store.undo(9); expect(n()).toBe(0); expect(store.redo(9)).toBe('C'); expect(n()).toBe(3);
  });
});

describe('meeting other objects while moving', () => {
  const cube = (c: Vec3, s: Vec3 = [1, 1, 1], yaw = 0) => { const m = box(...s), a = yaw * Math.PI / 180; return solid(m.V.map(v => [v[0] * Math.cos(a) + v[2] * Math.sin(a) + c[0], v[1] + c[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a) + c[2]] as Vec3), triangulate(m)); };
  const wall = cube([0, 0.5, 0], [4, 1, 0.15]);
  it('two walls meet with no gap', () => {
    const a = stick([cube([5, 0.5, 0], [4, 1, 0.15])], [wall], [-0.93, 0, 0], [0], 0.1, null); expect(a.on).toEqual([true, false, false]); expect(a.d[0]).toBeCloseTo(-1, 9);
    const far = stick([cube([5, 0.5, 0], [4, 1, 0.15])], [wall], [-0.5, 0, 0], [0], 0.1, null); expect(far.on[0]).toBe(false); expect(far.d).toEqual([-0.5, 0, 0]);
    const beside = stick([cube([5, 0.5, 9], [4, 1, 0.15])], [wall], [-0.93, 0, 0], [0], 0.1, null); expect(beside.on[0]).toBe(false); // nothing there to meet
  });
  it('a corner reaches a turned face, and a face a turned corner', () => {
    const turned = cube([0, 0.5, 0], [4, 1, 1], 45), b = stick([cube([5, 0.5, -0.2], [1, 0.5, 0.2])], [turned], [-3.6, 0, 0], [0], 0.15, null); // the face is at x = √½ − z
    expect(b.on[0]).toBe(true); expect(4.5 + b.d[0]).toBeCloseTo(Math.SQRT1_2 + 0.3, 6);
    const post = cube([0, 0.5, 0], [1, 1, 1], 45), c = stick([cube([5, 0.5, 0], [1, 2, 3])], [post], [-3.75, 0, 0], [0], 0.1, null); expect(4.5 + c.d[0]).toBeCloseTo(Math.SQRT1_2, 6);
  });
  it('settles corner on corner when it can go more ways, and meets the ground', () => {
    const e = stick([cube([1.04, 0.5, 1.05])], [cube([0, 0.5, 0])], [0, 0, 0], [0, 2], 0.1, null); expect(e.on).toEqual([true, false, true]); [1.04 + e.d[0], 1.05 + e.d[2]].forEach(x => expect(x).toBeCloseTo(1, 9));
    const g = stick([cube([0, 3, 0])], [], [0, -2.46, 0], [1], 0.1, 0); expect(g.d[1]).toBeCloseTo(-2.5, 9); expect(stick([cube([0, 3, 0])], [], [0, -2.46, 0], [1], 0.1, null).on[1]).toBe(false);
  });
});
