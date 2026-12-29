// What the pointer catches in the view: a corner, an edge, or the surface under it. Pure, so that it can be tested.
import type { Vec3 } from '../model/types';
import { v3 } from '../util/math';

export interface Caught { p: Vec3; kind: 'corner' | 'edge' | 'surface' }
export interface Eye {
  /** The line of sight through the pointer. */
  from: Vec3; dir: Vec3;
  /** Where a point is on the screen, in pixels; null behind the camera. */
  screen(p: Vec3): [number, number] | null;
  /** Whether nothing stands before a point. */
  sees(p: Vec3): boolean;
}

/** The point of the edge a–b that is nearest to a line of sight. */
export function nearestOnEdge(a: Vec3, b: Vec3, from: Vec3, dir: Vec3): Vec3 {
  const u = v3.sub(b, a), w = v3.sub(a, from), uu = v3.dot(u, u), ud = v3.dot(u, dir), dd = v3.dot(dir, dir), n = uu * dd - ud * ud;
  const t = n > 1e-12 * uu * dd ? (ud * v3.dot(w, dir) - dd * v3.dot(w, u)) / n : 0; // seen along its length, any point will do
  return v3.add(a, v3.mul(u, Math.max(0, Math.min(1, t))));
}

/** The nearest visible corner within `reach` pixels of `at`, or else the nearest visible edge. `lines` holds the two ends of each edge in turn. */
export function catchLine(lines: Vec3[], eye: Eye, at: [number, number], reach: number): Caught | null {
  const near = (ps: Vec3[]) => {
    const all = ps.flatMap(p => { const s = eye.screen(p), d = s ? Math.hypot(s[0] - at[0], s[1] - at[1]) : Infinity; return d <= reach ? [{ p, d }] : []; }).sort((a, b) => a.d - b.d);
    return all.slice(0, 24).find(x => eye.sees(x.p))?.p; // many hidden ones close together are not worth the wait
  };
  const corner = near(lines); if (corner) return { p: corner, kind: 'corner' };
  const edge = near(Array.from({ length: lines.length >> 1 }, (_, i) => nearestOnEdge(lines[2 * i], lines[2 * i + 1], eye.from, eye.dir)));
  return edge ? { p: edge, kind: 'edge' } : null;
}
