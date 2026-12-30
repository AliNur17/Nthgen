// Where objects stand relative to each other: their sizes, resting on what is below, lining up, even gaps and rows of
// copies. All of it reads the scene as it is drawn at one frame and says how far each object has to go.
import type { Project, SceneObject, Vec3 } from '../model/types';
import { placeAt } from '../animation/Timeline';
import { bounds, primitiveMesh, triangulate } from '../geometry/MeshData';
import { hasSeed, MAX_SEED, newObject } from '../model/defaults';
import { DEG, quat, rng, v3 } from '../util/math';
import { branch, copyBranch } from './Tree';
import { isShown, toParent, toWorld, worldTransform, type WorldTf } from './SceneUtil';

export type Box = { min: Vec3; max: Vec3 };
export type Axis = 0 | 1 | 2;
const none: WorldTf = { p: [0, 0, 0], q: quat.id(), s: [1, 1, 1] };
const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

/** The project as it stands at a frame: animated objects are where their keys put them. */
export const posed = (p: Project, frame: number): Project => ({ ...p, objects: p.objects.map(o => ({ ...o, transform: placeAt(p.animation, o, frame) })) });
const find = (p: Project, id: string) => p.objects.find(o => o.id === id)!;

/** The points that make up an object, in its own units; nothing for a light, an emitter or a group. */
function points(o: SceneObject): Vec3[] {
  if (o.mesh?.V.length) return o.mesh.V;
  const z = o.zone; if (!z) return [];
  if (z.shape === 'polygon' || z.shape === 'polyline') return z.points.flatMap(q => [[q[0], 0, q[2]], [q[0], z.shape === 'polygon' ? z.height : 0, q[2]]] as Vec3[]);
  return [-0.5, 0.5].flatMap(x => [-0.5, 0.5].flatMap(y => [-0.5, 0.5].map(w => [x, y, w] as Vec3)));
}
const inWorld = (p: Project, o: SceneObject) => { const tf = worldTransform(p, o); return points(o).map(v => toWorld(tf, v)); };

/** The box along the axes of the world around objects and what is inside them. */
export function boxOf(p: Project, ids: string[]): Box {
  const all = ids.flatMap(id => branch(p, find(p, id))), pts = all.flatMap(o => inWorld(p, o));
  return bounds(pts.length ? pts : ids.map(id => worldTransform(p, find(p, id)).p));
}
/** How big objects are: one alone along its own axes, several as the box around them. Null for what has no size. */
export function sizeOf(p: Project, ids: string[]): Vec3 | null {
  const one = ids.length === 1 ? find(p, ids[0]) : null, own = one && points(one);
  if (own?.length) { const b = bounds(own), s = worldTransform(p, one!).s; return b.max.map((v, i) => Math.abs((v - b.min[i]) * s[i])) as Vec3; }
  if (!ids.some(id => branch(p, find(p, id)).some(o => points(o).length))) return null;
  const b = boxOf(p, ids); return v3.sub(b.max, b.min);
}

/** The place an object gets under its parent when it goes `d` further in the world. */
export function shifted(p: Project, id: string, d: Vec3): Vec3 {
  const o = find(p, id), w = worldTransform(p, o), up = o.parentId ? p.objects.find(x => x.id === o.parentId) : null;
  return toParent(up ? worldTransform(p, up) : none, { ...w, p: v3.add(w.p, d) }).p.map(r6) as Vec3;
}

/** Height of the triangles over (x, z): the highest, or the lowest with `lowest`. Null where there are none. */
function heightAt(tris: Vec3[][], x: number, z: number, lowest = false): number | null {
  let out: number | null = null;
  for (const [a, b, c] of tris) {
    const n = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]); if (Math.abs(n) < 1e-12) continue; // upright
    const u = ((x - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (z - a[2])) / n, v = ((b[0] - a[0]) * (z - a[2]) - (x - a[0]) * (b[2] - a[2])) / n;
    if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
    const y = a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]); if (out === null || (lowest ? y < out : y > out)) out = y;
  }
  return out;
}

type Solid = { V: Vec3[]; tris: Vec3[][] };
/** How far down an object can go until it rests on what is below it, or on the ground. Negative: it is below the ground and has to come up.
 *  `known` keeps the shapes of the others from one call to the next, for as long as they stay where they are. */
export function fall(p: Project, id: string, known = new Map<string, Solid>()): number {
  const own = branch(p, find(p, id)), box = boxOf(p, [id]), near = 1e-4;
  const solid = (o: SceneObject): Solid => { const V = inWorld(p, o); return { V, tris: triangulate(o.mesh!).map(t => [V[t[0]], V[t[1]], V[t[2]]]) }; };
  let down = box.min[1]; if (down <= 0) return down;
  let mine: Solid[] | null = null;
  for (const o of p.objects) {
    if (own.includes(o) || o.type !== 'mesh' || !o.mesh?.V.length || !isShown(p, o)) continue;
    const b = bounds(inWorld(p, o));
    if (b.min[1] > box.min[1] || [0, 2].some(i => b.max[i] <= box.min[i] + near || b.min[i] >= box.max[i] - near)) continue; // not under it
    mine ??= own.filter(x => x.mesh?.V.length).map(solid);
    let under = known.get(o.id); if (!under) known.set(o.id, under = solid(o));
    // a point of the one over a face of the other, both ways; two edges that cross without either are told by the boxes
    const gaps: number[] = [];
    for (const m of mine) {
      if (m.V.length * under.tris.length + under.V.length * m.tris.length > 4e6) continue; // big imported models: the boxes have to do
      for (const v of m.V) { const y = heightAt(under.tris, v[0], v[2]); if (y !== null) gaps.push(v[1] - y); }
      for (const v of under.V) { const y = heightAt(m.tris, v[0], v[2], true); if (y !== null) gaps.push(y - v[1]); }
    }
    const gap = gaps.length ? Math.min(...gaps) : box.min[1] - b.max[1];
    if (gap >= -near) down = Math.min(down, Math.max(0, gap)); // what already reaches into it is not resting on it
  }
  return down;
}

const side = (b: Box, k: Axis, at: -1 | 0 | 1) => (at < 0 ? b.min[k] : at > 0 ? b.max[k] : (b.min[k] + b.max[k]) / 2);
const along = (k: Axis, d: number) => [0, 1, 2].map(i => (i === k ? d : 0)) as Vec3;
export type Moves = { id: string; d: Vec3 }[];

/** Bring one side, or the middle, of each object to that of `to`. */
export const aligned = (p: Project, ids: string[], to: string, k: Axis, at: -1 | 0 | 1): Moves => {
  const goal = side(boxOf(p, [to]), k, at);
  return ids.filter(id => id !== to).map(id => ({ id, d: along(k, goal - side(boxOf(p, [id]), k, at)) }));
};

/** The same gap between neighbors along an axis. Without a given gap the two at the ends stay, with one only the first does. */
export function spaced(p: Project, ids: string[], k: Axis, gap: number | null): Moves {
  const all = ids.map(id => ({ id, b: boxOf(p, [id]) })).sort((a, b) => side(a.b, k, 0) - side(b.b, k, 0));
  const long = all.reduce((s, x) => s + x.b.max[k] - x.b.min[k], 0), first = all[0].b.min[k], last = Math.max(...all.map(x => x.b.max[k]));
  const g = gap ?? (last - first - long) / (all.length - 1);
  let at = first;
  return all.map(({ id, b }) => { const d = along(k, at - b.min[k]); at += b.max[k] - b.min[k] + g; return { id, d }; });
}

/** Copies in a row, each `gap` after the one before, not yet added to the project. `n` counts the original too. */
export function rowOf(p: Project, ids: string[], n: number, k: Axis, dir: 1 | -1, gap: number): SceneObject[] {
  const b = boxOf(p, ids), step = (b.max[k] - b.min[k] + gap) * dir;
  return Array.from({ length: n - 1 }, (_, i) => ids.flatMap(id => {
    const all = numbered(p, id, i + 1); all[0].transform.p = shifted(p, id, along(k, step * (i + 1)));
    return all;
  })).flat();
}
/** The copy that comes `by` places after an object: "Hurdle 1" goes on with "Hurdle 2". */
function numbered(p: Project, id: string, by: number): SceneObject[] {
  const o = find(p, id), all = copyBranch(p, o), m = /^(.*\S)\s+(\d{1,6})$/.exec(o.name);
  all[0].name = `${m?.[1] ?? o.name} ${(m ? +m[2] : 1) + by}`;
  for (const c of all) c.locked = false; // a copy is made to be changed
  return all;
}

export interface Scatter { n: number; width: number; depth: number; /** Degrees about the vertical, either way. */ turn: number; /** Share by which the size differs, either way. */ size: number; seed: number }
/** Copies all over an area around the objects, not yet added to the project: first the group that holds them, then the copies. The objects take turns.
 *  Each copy comes down from above everything onto what is there; those of a shape with variations get one of their own, and mass goes with the size. */
export function scatterOf(p: Project, ids: string[], { n, width, depth, turn, size, seed }: Scatter): SceneObject[] {
  const r = rng(seed), b = boxOf(p, ids), g = newObject('group', `${find(p, ids[0]).name} × ${n}`, [side(b, 0, 0), b.min[1], side(b, 2, 0)].map(r6) as Vec3);
  const now = { ...p, objects: [...p.objects, g] }, high = Math.max(b.max[1], boxOf(p, p.objects.filter(o => o.type === 'mesh').map(o => o.id)).max[1]), known = new Map<string, Solid>();
  const round = (b: Box) => ({ x: side(b, 0, 0) - g.transform.p[0], z: side(b, 2, 0) - g.transform.p[2], r: Math.hypot(b.max[0] - b.min[0], b.max[2] - b.min[2]) / 2 }), taken = ids.map(id => round(boxOf(p, [id])));
  g.collection = find(p, ids[0]).collection;
  for (let i = 0; i < n; i++) {
    const id = ids[i % ids.length], w = worldTransform(p, find(p, id)), all = numbered(p, id, i + 1), c = all[0], k = 1 + r.range(-size, size);
    for (const o of all) { o.physics.mass = +(o.physics.mass * k ** 3).toPrecision(3); if (o.primitive && hasSeed(o.primitive.kind)) { o.primitive.seed = 1 + Math.floor(r.range(0, MAX_SEED)); o.mesh = primitiveMesh(o.primitive); } }
    c.parentId = g.id; c.transform = { p: [0, 0, 0], r: quat.toEulerDeg(quat.mul(quat.axisAngle([0, 1, 0], r.range(-turn, turn) * DEG), w.q)).map(r6) as Vec3, s: w.s.map(v => r6(v * k)) as Vec3 };
    now.objects.push(...all);
    const own = boxOf(now, [c.id]), at = round(own);
    // the first free place of 30, or else the least crowded of them
    for (let t = 0, free = -Infinity; t < 30 && free < 0; t++) {
      const x = r.range(-width / 2, width / 2), z = r.range(-depth / 2, depth / 2), room = Math.min(0, ...taken.map(o => Math.hypot(o.x - x, o.z - z) - o.r - at.r));
      if (room > free) { free = room; at.x = x; at.z = z; }
    }
    taken.push(at);
    c.transform.p = shifted(now, c.id, [g.transform.p[0] + at.x - side(own, 0, 0), high + 0.01 - own.min[1], g.transform.p[2] + at.z - side(own, 2, 0)]);
    c.transform.p = shifted(now, c.id, [0, -fall(now, c.id, known), 0]);
  }
  return now.objects.slice(p.objects.length);
}
