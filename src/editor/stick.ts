// While something is moved: the place close by where it meets a corner, an edge or a face of what stands still.
// Everything is given in the frame of the handles, so that the ways it can go are the axes. Pure, so that it can be tested.
import type { Vec3 } from '../model/types';
import type { Axis } from '../scene/Arrange';
import { bounds } from '../geometry/MeshData';
import { v3 } from '../util/math';

export interface Solid { V: Vec3[]; T: [Vec3, Vec3, Vec3][]; min: Vec3; max: Vec3 }
export const solid = (V: Vec3[], faces: number[][]): Solid => {
  const b = bounds(V); if (V.length <= 3000) return { V, T: faces.map(t => [V[t[0]], V[t[1]], V[t[2]]]), ...b };
  const box = [b.min, b.max]; return { V: [0, 1].flatMap(x => [0, 1].flatMap(y => [0, 1].map(z => [box[x][0], box[y][1], box[z][2]] as Vec3))), T: [], ...b }; // a big imported model: its box has to do
};
export interface Stuck { d: Vec3; /** Which ways something was met. */ on: [boolean, boolean, boolean]; /** A point where the two meet. */ at: Vec3 | null }

/** How far a point goes along axis k, forward or back, until it is on a triangle; null where it never is. */
function along(q: Vec3, [a, b, c]: [Vec3, Vec3, Vec3], k: Axis): number | null {
  const i = (k + 1) % 3, j = (k + 2) % 3, n = (b[i] - a[i]) * (c[j] - a[j]) - (c[i] - a[i]) * (b[j] - a[j]); if (Math.abs(n) < 1e-9) return null;
  const u = ((q[i] - a[i]) * (c[j] - a[j]) - (c[i] - a[i]) * (q[j] - a[j])) / n, v = ((b[i] - a[i]) * (q[j] - a[j]) - (q[i] - a[i]) * (b[j] - a[j])) / n;
  return u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6 ? null : a[k] + u * (b[k] - a[k]) + v * (c[k] - a[k]) - q[k];
}

/** `d` is how far the pointer has moved things along the free `axes`; the answer is where they catch within `reach`. `floor`: the height of the ground, if up is up. */
export function stick(moving: Solid[], still: Solid[], d: Vec3, axes: Axis[], reach: number, floor: number | null): Stuck {
  const out: Stuck = { d: [...d], on: [false, false, false], at: null };
  const pairs = () => moving.flatMap(m => still.filter(s => [0, 1, 2].every(i => m.min[i] + out.d[i] <= s.max[i] + reach && m.max[i] + out.d[i] >= s.min[i] - reach)).map(s => [m, s] as const)), first = pairs();
  if (axes.length > 1) { // corner on corner settles every way at once
    let best = reach, by: Vec3 | null = null;
    for (const [m, s] of first) for (const p of m.V) for (const q of s.V) {
      const e = v3.sub(q, v3.add(p, d)), way = Math.hypot(...axes.map(k => e[k])); if (way >= best || v3.len(e) > 2 * reach) continue;
      best = way; by = e; out.at = q;
    }
    if (by) { for (const k of axes) { out.d[k] += by[k]; out.on[k] = true; } return out; }
  }
  for (const k of axes) {
    let best = reach, by: number | null = null, at: Vec3 | null = null;
    const take = (o: number, where: Vec3) => { if (Math.abs(o) < best) { best = Math.abs(o); by = o; at = where; } };
    for (const [m, s] of pairs()) {
      for (const p of m.V) { const x = p[k] + out.d[k]; for (const q of s.V) if (Math.abs(q[k] - x) < best) take(q[k] - x, q); } // sides in line, or side against side
      // corners on faces, both ways. Just touching, from the one side or the other, is where the farthest of them meet
      let lo = Infinity, hi = -Infinity, atLo: Vec3 | null = null, atHi: Vec3 | null = null;
      const touch = (o: number, where: () => Vec3) => { if (o < lo) { lo = o; atLo = where(); } if (o > hi) { hi = o; atHi = where(); } };
      for (const p of m.V) { const q = v3.add(p, out.d); for (const t of s.T) { const o = along(q, t, k); if (o !== null) touch(o, () => q.map((v, i) => (i === k ? v + o : v)) as Vec3); } }
      for (const q of s.V) { const p = v3.sub(q, out.d); for (const t of m.T) { const o = along(p, t, k); if (o !== null) touch(-o, () => q); } }
      if (atLo) take(lo, atLo); if (atHi) take(hi, atHi);
    }
    if (k === 1 && floor !== null) for (const m of moving) take(floor - m.min[1] - out.d[1], [(m.min[0] + m.max[0]) / 2 + out.d[0], floor, (m.min[2] + m.max[2]) / 2 + out.d[2]]);
    if (by !== null) { out.d[k] += by; out.on[k] = true; out.at = at; }
  }
  return out;
}
