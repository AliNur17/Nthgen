import type { Project, SceneObject, Vec3, ZoneProps } from '../model/types';
import { quat, v3, type Quat } from '../util/math';
import { bounds } from '../geometry/MeshData';

export interface WorldTf { p: Vec3; q: Quat; s: Vec3 }

/** Compose an object's transform with its parents (non-uniform parent scale under rotation is approximated). `moved`: what else happens to it and to each of its parents. */
export function worldTransform(p: Project, o: SceneObject, override?: Partial<{ p: Vec3; r: Vec3; s: Vec3 }>, moved: (o: SceneObject, w: WorldTf) => WorldTf = (_, w) => w): WorldTf {
  const t = { p: override?.p ?? o.transform.p, r: override?.r ?? o.transform.r, s: override?.s ?? o.transform.s };
  const local: WorldTf = { p: t.p, q: quat.fromEulerDeg(t.r), s: t.s };
  const parent = o.parentId ? p.objects.find(x => x.id === o.parentId) : null;
  if (!parent) return moved(o, local);
  const pw = worldTransform(p, parent, undefined, moved);
  return moved(o, { p: v3.add(pw.p, quat.rotate(pw.q, [local.p[0] * pw.s[0], local.p[1] * pw.s[1], local.p[2] * pw.s[2]])), q: quat.mul(pw.q, local.q), s: [local.s[0] * pw.s[0], local.s[1] * pw.s[1], local.s[2] * pw.s[2]] });
}

/** An object shows, and is part of a run, when neither it nor a group it is in is hidden. */
export function isShown(p: Project, o: SceneObject): boolean {
  for (let x: SceneObject | undefined = o, i = 0; x && i < 100; i++) { if (!x.visible) return false; const up: string | null = x.parentId; x = up ? p.objects.find(y => y.id === up) : undefined; }
  return true;
}

/** The inverse: the transform an object needs under `parent` to stand at `w`. */
export function toParent(parent: WorldTf, w: WorldTf): WorldTf {
  const inv = quat.inv(parent.q), l = quat.rotate(inv, v3.sub(w.p, parent.p)), by = (v: Vec3) => v.map((c, i) => c / (parent.s[i] || 1)) as Vec3;
  return { p: by(l), q: quat.mul(inv, w.q), s: by(w.s) };
}
/** Where dragging a handle `from` → `to` takes `x`: it keeps its place, turn and size relative to the handle. */
export function follow(from: WorldTf, to: WorldTf, x: WorldTf): WorldTf {
  const k = to.s.map((c, i) => c / (from.s[i] || 1)), l = quat.rotate(quat.inv(from.q), v3.sub(x.p, from.p));
  return { p: v3.add(to.p, quat.rotate(to.q, l.map((c, i) => c * k[i]) as Vec3)), q: quat.mul(quat.mul(to.q, quat.inv(from.q)), x.q), s: x.s.map((c, i) => c * k[i]) as Vec3 };
}

export const toWorld = (tf: WorldTf, v: Vec3): Vec3 => v3.add(tf.p, quat.rotate(tf.q, [v[0] * tf.s[0], v[1] * tf.s[1], v[2] * tf.s[2]]));

/** World-aligned box around a mesh object, grown by margin on every side: a hazard zone for it. Zones test each body's
 *  centre, and a body pressed against a solid object keeps its centre outside it, so the zone must stick out. */
export function hazardBox(p: Project, o: SceneObject, margin: number): { center: Vec3; size: Vec3 } {
  const tf = worldTransform(p, o), b = bounds(o.mesh!.V.map(v => toWorld(tf, v)));
  return { center: v3.mul(v3.add(b.min, b.max), 0.5), size: [0, 1, 2].map(i => b.max[i] - b.min[i] + 2 * margin) as Vec3 };
}
export const toLocal = (tf: WorldTf, p: Vec3): Vec3 => { const l = quat.rotate(quat.inv(tf.q), v3.sub(p, tf.p)); return [l[0] / (tf.s[0] || 1), l[1] / (tf.s[1] || 1), l[2] / (tf.s[2] || 1)]; };

export function pointInPolygonXZ(pts: Vec3[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, , zi] = pts[i], [xj, , zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from (x,z) to a polyline and the arc length of the closest point. */
export function polylineInfo(pts: Vec3[], x: number, z: number, closed = false) {
  let best = Infinity, arc = 0, acc = 0, total = 0;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dz = b[2] - a[2], L2 = dx * dx + dz * dz, L = Math.sqrt(L2);
    const u = L2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / L2)) : 0;
    const d = Math.hypot(a[0] + dx * u - x, a[2] + dz * u - z);
    if (d < best) { best = d; arc = acc + u * L; }
    acc += L;
  }
  total = acc;
  return { dist: best, arc, total };
}

/** Is world point p inside a zone? Zones are unit-sized in local space and scaled by the transform. */
export function zoneContains(z: ZoneProps, tf: WorldTf, p: Vec3): boolean {
  const l = toLocal(tf, p);
  if (z.shape === 'box') return Math.abs(l[0]) <= 0.5 && Math.abs(l[1]) <= 0.5 && Math.abs(l[2]) <= 0.5;
  if (z.shape === 'sphere') return v3.len(l) <= 0.5;
  if (z.shape === 'polygon') return l[1] >= -0.05 && l[1] <= z.height && z.points.length >= 3 && pointInPolygonXZ(z.points, l[0], l[2]);
  if (z.shape === 'polyline') return z.points.length >= 2 && polylineInfo(z.points, l[0], l[2]).dist <= z.pathWidth / 2;
  return false;
}

/** Distance in metres from world point p to the nearest point of a zone; 0 inside it. For a squashed sphere: along the line to its middle. */
export function zoneGap(z: ZoneProps, tf: WorldTf, p: Vec3): number {
  const l = quat.rotate(quat.inv(tf.q), v3.sub(p, tf.p)), s = tf.s.map(k => Math.abs(k) || 1e-9) as Vec3;
  if (z.shape === 'box') return Math.hypot(...l.map((x, i) => Math.max(0, Math.abs(x) - s[i] / 2)));
  if (z.shape === 'sphere') { const unit = Math.hypot(l[0] / s[0], l[1] / s[1], l[2] / s[2]); return unit <= 0.5 ? 0 : v3.len(l) * (1 - 0.5 / unit); }
  if (z.points.length < 2) return Infinity;
  const line = polylineInfo(z.points.map(q => [q[0] * tf.s[0], 0, q[2] * tf.s[2]]), l[0], l[2], z.shape === 'polygon').dist;
  if (z.shape === 'polyline') return Math.max(0, line - z.pathWidth / 2);
  const over = z.points.length >= 3 && pointInPolygonXZ(z.points, l[0] / tf.s[0], l[2] / tf.s[2]);
  return Math.hypot(over ? 0 : line, Math.max(0, -l[1], l[1] - z.height * s[1]));
}

/** Horizontal distance in metres from world point p to the edge of a zone; 0 outside it. For a drawn path: to its line. */
export function edgeDistance(z: ZoneProps, tf: WorldTf, p: Vec3): number {
  const l = quat.rotate(quat.inv(tf.q), v3.sub(p, tf.p)), [sx, sy, sz] = tf.s.map(Math.abs);
  if (z.shape === 'polygon' || z.shape === 'polyline') {
    if (z.points.length < 2) return Infinity;
    if (z.shape === 'polygon' && !zoneContains(z, tf, p)) return 0;
    return polylineInfo(z.points.map(q => [q[0] * tf.s[0], 0, q[2] * tf.s[2]]), l[0], l[2], z.shape === 'polygon').dist;
  }
  if (z.shape === 'box') return Math.max(0, Math.min(sx / 2 - Math.abs(l[0]), sz / 2 - Math.abs(l[2])));
  // a slice through the sphere at the height of p; exact when it is not squashed
  const slice = Math.sqrt(Math.max(0, 1 - (2 * l[1] / (sy || 1)) ** 2)) / 2, flat = Math.hypot(l[0], l[2]), unit = Math.hypot(l[0] / (sx || 1), l[2] / (sz || 1));
  return Math.max(0, unit > 1e-9 ? slice * flat / unit - flat : slice * Math.min(sx, sz));
}

export function zoneCenter(z: ZoneProps, tf: WorldTf): Vec3 {
  if ((z.shape === 'polygon' || z.shape === 'polyline') && z.points.length) {
    const c = v3.mul(z.points.reduce<Vec3>((s, q) => v3.add(s, q), [0, 0, 0]), 1 / z.points.length);
    return v3.add(tf.p, quat.rotate(tf.q, [c[0] * tf.s[0], 0, c[2] * tf.s[2]]));
  }
  return tf.p;
}

export const findObject = (p: Project, id: string | null) => (id ? p.objects.find(o => o.id === id) ?? null : null);
export const findAgent = (p: Project, id: string | null) => (id ? p.agents.find(a => a.id === id) ?? null : p.agents[0] ?? null);
