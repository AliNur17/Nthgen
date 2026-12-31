// Polygon mesh primitives and editing operations. Pure functions over MeshData {V, E, F};
// selections are vertex index lists (face/edge selections are converted to their vertices).
import type { MeshData, PrimitiveParams, Vec3 } from '../model/types';
import { quat, rng, v3 } from '../util/math';

export class MeshError extends Error {}

export const cloneMesh = (m: MeshData): MeshData => ({ V: m.V.map(p => [...p] as Vec3), E: m.E.map(e => [e[0], e[1]]), F: m.F.map(f => [...f]) });
const key = (a: number, b: number) => (a < b ? a + '_' + b : b + '_' + a);
/** What one operation may add, so that the page stays quick. */
const MOST_FACES = 20000;

// ---------------- primitives ----------------

export function primitiveMesh(pr: PrimitiveParams): MeshData {
  const [w, h, d] = pr.size, n = Math.max(3, pr.segments | 0);
  switch (pr.kind) {
    case 'cube': return box(w, h, d);
    case 'terrain': return ground(pr.size, n, pr.seed ?? 1);
    case 'rock': return stone(pr.size, pr.seed ?? 1);
    case 'plane': return { V: [[-w / 2, 0, -d / 2], [w / 2, 0, -d / 2], [w / 2, 0, d / 2], [-w / 2, 0, d / 2]], E: [], F: [[0, 3, 2, 1]] };
    case 'sphere': return uvSphere(w / 2, n, Math.max(2, n >> 1), w ? h / w : 0);
    case 'cylinder': return lathe([[0, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [0, h / 2]], n);
    case 'cone': return lathe([[0, -h / 2], [w / 2, -h / 2], [0, h / 2]], n);
    case 'capsule': {
      const r = w / 2, half = Math.max(0, h / 2 - r), prof: [number, number][] = [], k = Math.max(2, n >> 2);
      for (let i = 0; i <= k; i++) { const a = -Math.PI / 2 + (i / k) * (Math.PI / 2); prof.push([Math.cos(a) * r, -half + Math.sin(a) * r]); }
      for (let i = 0; i <= k; i++) { const a = (i / k) * (Math.PI / 2); prof.push([Math.cos(a) * r, half + Math.sin(a) * r]); }
      return lathe(prof, n);
    }
    case 'ramp': return standing([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2]], d);
    case 'curve': { // a bent plate that begins level at its lowest point and bends up toward +X; its thickness is 4% of the radius
      const turn = ((pr.arc ?? 180) * Math.PI) / 180, at = (r: number) => Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * turn; return [Math.sin(a) * r, 1 - Math.cos(a) * r] as [number, number]; });
      const out = [...at(1.04), ...at(1).reverse()], xs = out.map(p => p[0]), ys = out.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), kx = w / (Math.max(...xs) - x0), ky = h / (Math.max(...ys) - y0);
      const m = standing(out.map(([x, y]) => [(x - x0) * kx - w / 2, (y - y0) * ky - h / 2]), d), k = 2 * (n + 1);
      m.F.splice(0, 2, ...Array.from({ length: n }, (_, i) => [[i, i + 1, k - 2 - i, k - 1 - i], [k + i, 2 * k - 1 - i, 2 * k - 2 - i, k + i + 1]]).flat()); // the two sides in quads: one face each would be far from convex
      return m;
    }
    case 'letterN': { // a small n that stands on its two feet, front toward +Z. The first faces, two and two, are the convex pieces it is made of
      const t = 0.26, arc = (cx: number, rx: number, ry: number, from: number) => Array.from({ length: n + 1 }, (_, i) => { const a = from * (1 - i / n); return [cx + rx * Math.cos(a), 0.55 + ry * Math.sin(a)] as [number, number]; });
      const under = arc(0.5, 0.5 - t, 0.23, Math.PI), over = arc(0.52, 0.48, 0.45, Math.acos((t - 0.52) / 0.48)), k = n + 1;
      const m = standing([[0, 0], [t, 0], ...under, [1 - t, 0], [1, 0], ...over.reverse(), [t, 1], [0, 1]].map(([x, y]) => [(x - 0.5) * w, (y - 0.5) * h]), d), all = 2 * k + 6, I = (i: number) => 2 + i, O = (i: number) => 2 * k + 3 - i;
      const front = [[0, 1, I(0), O(0), all - 2, all - 1], ...Array.from({ length: n }, (_, i) => [I(i), I(i + 1), O(i + 1), O(i)]), [2 + k, 3 + k, O(n), I(n)]];
      m.F.splice(0, 2, ...front.flatMap(f => [f, f.map(i => i + all).reverse()]));
      return m;
    }
    case 'stairs': {
      const n = Math.max(1, pr.segments | 0), out: [number, number][] = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2]], x = (i: number) => -w / 2 + (i / n) * w, y = (i: number) => -h / 2 + (i / n) * h;
      for (let i = n - 1; i > 0; i--) out.push([x(i), y(i + 1)], [x(i), y(i)]);
      out.push([x(0), y(1)]); return standing(out, d);
    }
    case 'gap': {
      const g = Math.max(0, Math.min(pr.gap ?? 0.5, w * 0.9)), side = (w - g) / 2, a = box(side, h, d, [-(g + side) / 2, 0, 0]), b = box(side, h, d, [(g + side) / 2, 0, 0]);
      return { V: [...a.V, ...b.V], E: [], F: [...a.F, ...b.F.map(f => f.map(i => i + a.V.length))] };
    }
    case 'roundedBox': {
      const m = subdivide(box(w, h, d), null, Math.max(1, Math.min(3, pr.segments | 0)));
      const r = Math.min(w, h, d) * 0.2, inner: Vec3 = [w / 2 - r, h / 2 - r, d / 2 - r];
      m.V = m.V.map(p => { const c: Vec3 = [Math.max(-inner[0], Math.min(inner[0], p[0])), Math.max(-inner[1], Math.min(inner[1], p[1])), Math.max(-inner[2], Math.min(inner[2], p[2]))]; return v3.add(c, v3.mul(v3.norm(v3.sub(p, c)), r)); });
      return m;
    }
  }
}

/** An outline in the XY plane, counterclockwise, given a depth along Z. */
function standing(outline: [number, number][], d: number): MeshData {
  const n = outline.length, at = (z: number) => outline.map(([x, y]) => [x, y, z] as Vec3), ids = outline.map((_, i) => i);
  return { V: [...at(d / 2), ...at(-d / 2)], E: [], F: [ids, ids.map(i => 2 * n - 1 - i), ...ids.map(i => { const j = (i + 1) % n; return [i, i + n, j + n, j]; })] };
}

/** The corners of the convex pieces that make up a shape with a hollow; null for a shape that is one piece. */
export const convexPieces = (o: { mesh?: MeshData; primitive?: PrimitiveParams }): Vec3[][] | null =>
  (o.mesh && o.primitive?.kind === 'letterN' ? Array.from({ length: o.primitive.segments + 2 }, (_, i) => [...o.mesh!.F[2 * i], ...o.mesh!.F[2 * i + 1]].map(v => o.mesh!.V[v])) : null);

/** Rough ground: a few broad waves under finer roughness, on a solid block. The lowest place keeps 2% of the height, so that the block is nowhere
 *  without thickness. Sizes are rounded to six digits, because each of the many points is stored. */
function ground([w, h, d]: Vec3, n: number, seed: number): MeshData {
  const r = rng(seed), long = Math.min(w, d) || 1, m = n + 1, round = (v: number) => +v.toPrecision(6);
  const waves = Array.from({ length: 5 }, () => { const a = r.range(0, Math.PI * 2), k = (Math.PI * 2) / (long * r.range(0.3, 1.2)); return [Math.cos(a) * k, Math.sin(a) * k, r.range(0, Math.PI * 2), r.range(0.5, 1)]; });
  const at = (i: number, size: number) => (i / n - 0.5) * size;
  const up = Array.from({ length: m * m }, (_, i) => waves.reduce((s, [x, z, t, a]) => s + a * Math.sin(at(i % m, w) * x + at(Math.floor(i / m), d) * z + t), r.range(-0.6, 0.6)));
  const low = Math.min(...up), high = Math.max(...up), V = up.map((y, i) => [round(at(i % m, w)), round((((y - low) / (high - low)) * 0.98 + 0.02 - 0.5) * h), round(at(Math.floor(i / m), d))] as Vec3), F: number[][] = [];
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const a = z * m + x; F.push([a, a + m, a + m + 1, a + 1]); }
  const c = V.length; for (const i of [0, n, m * m - 1, n * m]) V.push([V[i][0], round(-h / 2), V[i][2]]);
  const side = (from: number, step: number) => Array.from({ length: m }, (_, i) => from + i * step);
  F.push([c, c + 1, c + 2, c + 3], [...side(0, 1), c + 1, c], [...side(n, m), c + 2, c + 1], [...side(m * m - 1, -1), c + 3, c + 2], [...side(n * m, -m), c, c + 3]);
  return { V, E: [], F };
}

/** An irregular stone: 8 to 12 corners spread over a ball, moved about a little and stretched to the size. Every corner is one of its hull. */
function stone(size: Vec3, seed: number): MeshData {
  const r = rng(seed), n = 8 + Math.floor(r.range(0, 5)), any = (k: number): Vec3 => [r.range(-k, k), r.range(-k, k), r.range(-k, k)], turn = quat.axisAngle(any(1), r.range(0, Math.PI * 2));
  const P = Array.from({ length: n }, (_, i) => { const y = 1 - (2 * i + 1) / n, a = i * 2.39996, q = Math.sqrt(1 - y * y); return v3.mul(v3.norm(v3.add(quat.rotate(turn, [q * Math.cos(a), y, q * Math.sin(a)]), any(0.22))), r.range(0.8, 1)); });
  const b = bounds(P), F: number[][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
    const N = v3.cross(v3.sub(P[j], P[i]), v3.sub(P[k], P[i])), off = P.map((p, x) => (x === i || x === j || x === k ? 0 : v3.dot(N, v3.sub(p, P[i]))));
    if (off.every(v => v <= 0)) F.push([i, j, k]); else if (off.every(v => v >= 0)) F.push([i, k, j]); // all others on one side: a face
  }
  return { V: P.map(p => p.map((v, x) => ((v - b.min[x]) / (b.max[x] - b.min[x]) - 0.5) * size[x]) as Vec3), E: [], F };
}

export function box(w: number, h: number, d: number, c: Vec3 = [0, 0, 0]): MeshData {
  const x = w / 2, y = h / 2, z = d / 2;
  const V: Vec3[] = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]].map(p => v3.add(p as Vec3, c));
  return { V, E: [], F: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 4, 7, 3]] };
}

/** Revolve an (r, y) profile around Y. Profile endpoints with r=0 collapse into poles. */
function lathe(prof: [number, number][], n: number): MeshData {
  const V: Vec3[] = [], F: number[][] = [], ring: number[][] = [];
  for (const [r, y] of prof) {
    if (r < 1e-9) { V.push([0, y, 0]); ring.push(Array(n).fill(V.length - 1)); continue; }
    const row: number[] = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; V.push([Math.cos(a) * r, y, -Math.sin(a) * r]); row.push(V.length - 1); }
    ring.push(row);
  }
  for (let k = 0; k + 1 < ring.length; k++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, q = [ring[k][i], ring[k][j], ring[k + 1][j], ring[k + 1][i]];
    const u = q.filter((v, idx) => q.indexOf(v) === idx);
    if (u.length >= 3) F.push(u);
  }
  return orient({ V, E: [], F });
}

function uvSphere(r: number, n: number, rings: number, ySquash = 1): MeshData {
  const prof: [number, number][] = [];
  for (let i = 0; i <= rings; i++) { const a = -Math.PI / 2 + (i / rings) * Math.PI; prof.push([Math.cos(a) * r, Math.sin(a) * r * ySquash]); }
  prof[0][0] = 0; prof[rings][0] = 0;
  return lathe(prof, n);
}

// ---------------- queries ----------------

export function edges(m: MeshData): [number, number][] {
  const s = new Map<string, [number, number]>();
  for (const f of m.F) f.forEach((a, i) => { const b = f[(i + 1) % f.length]; s.set(key(a, b), [a, b]); });
  for (const e of m.E) s.set(key(e[0], e[1]), [e[0], e[1]]);
  return [...s.values()];
}

export function faceNormal(m: MeshData, f: number[]): Vec3 {
  const n: Vec3 = [0, 0, 0]; // Newell's method handles concave n-gons
  f.forEach((a, i) => { const p = m.V[a], q = m.V[f[(i + 1) % f.length]]; n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1]); });
  return v3.norm(n);
}

export const centroid = (m: MeshData, ids: number[]): Vec3 => v3.mul(ids.reduce<Vec3>((s, i) => v3.add(s, m.V[i]), [0, 0, 0]), 1 / Math.max(1, ids.length));

/** Ear-clipping triangulation. Returns [a, b, c, faceIndex] tuples. */
/** Axis-aligned bounds (a loop, not Math.min(...V): imported meshes can exceed the argument limit). */
export function bounds(V: Vec3[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of V) for (let i = 0; i < 3; i++) { if (v[i] < min[i]) min[i] = v[i]; if (v[i] > max[i]) max[i] = v[i]; }
  return { min, max };
}

/** Centre of mass of the enclosed volume (uniform density), from signed tetrahedra. Open, flat or inconsistently
 *  wound meshes fall back to the average of their points. */
export function centerOfMass(m: MeshData): Vec3 {
  const avg = v3.mul(m.V.reduce<Vec3>((s, p) => v3.add(s, p), [0, 0, 0]), 1 / Math.max(1, m.V.length));
  let vol = 0, c: Vec3 = [0, 0, 0];
  for (const [a, b, d] of triangulate(m)) {
    const A = v3.sub(m.V[a], avg), B = v3.sub(m.V[b], avg), D = v3.sub(m.V[d], avg), w = v3.dot(A, v3.cross(B, D));
    vol += w; c = v3.add(c, v3.mul(v3.add(A, v3.add(B, D)), w));
  }
  if (Math.abs(vol) < 1e-12) return avg;
  const out = v3.add(avg, v3.mul(c, 1 / (4 * vol)));
  const b = bounds(m.V), inBox = [0, 1, 2].every(i => out[i] >= b.min[i] - 1e-6 && out[i] <= b.max[i] + 1e-6);
  return inBox ? out : avg;
}

export function triangulate(m: MeshData): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  m.F.forEach((f, fi) => {
    if (f.length < 3) return;
    if (f.length === 3) { out.push([f[0], f[1], f[2], fi]); return; }
    const n = faceNormal(m, f), u = v3.norm(Math.abs(n[1]) < 0.9 ? v3.cross(n, [0, 1, 0]) : v3.cross(n, [1, 0, 0])), w = v3.cross(n, u);
    const P = f.map(i => [v3.dot(m.V[i], u), v3.dot(m.V[i], w)]);
    const area = (a: number, b: number, c: number) => (P[b][0] - P[a][0]) * (P[c][1] - P[a][1]) - (P[c][0] - P[a][0]) * (P[b][1] - P[a][1]);
    const inside = (p: number, a: number, b: number, c: number) => area(a, b, p) >= 0 && area(b, c, p) >= 0 && area(c, a, p) >= 0;
    let sign = 0; for (let i = 0; i < f.length; i++) sign += area(0, i, (i + 1) % f.length);
    const L = f.map((_, i) => i); let guard = f.length * f.length + 10;
    while (L.length > 3 && guard-- > 0) {
      let cut = -1;
      for (let i = 0; i < L.length && cut < 0; i++) {
        const a = L[(i + L.length - 1) % L.length], b = L[i], c = L[(i + 1) % L.length];
        if (area(a, b, c) * Math.sign(sign || 1) <= 1e-12) continue;
        let ok = true;
        for (const p of L) if (p !== a && p !== b && p !== c && (sign >= 0 ? inside(p, a, b, c) : inside(p, c, b, a))) { ok = false; break; }
        if (ok) cut = i;
      }
      if (cut < 0) cut = 1;
      out.push([f[L[(cut + L.length - 1) % L.length]], f[L[cut]], f[L[(cut + 1) % L.length]], fi]);
      L.splice(cut, 1);
    }
    out.push([f[L[0]], f[L[1]], f[L[2]], fi]);
  });
  return out;
}

export function selectLinked(m: MeshData, start: number[]): number[] {
  const adj = new Map<number, number[]>();
  for (const [a, b] of edges(m)) { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); (adj.get(b) ?? adj.set(b, []).get(b)!).push(a); }
  const seen = new Set(start), q = [...start];
  while (q.length) for (const n of adj.get(q.pop()!) ?? []) if (!seen.has(n)) { seen.add(n); q.push(n); }
  return [...seen];
}

export const facesInside = (m: MeshData, verts: number[]) => { const s = new Set(verts); return m.F.map((f, i) => (f.every(v => s.has(v)) ? i : -1)).filter(i => i >= 0); };

export function validate(m: MeshData): string[] {
  const issues: string[] = [];
  const bad = m.F.filter(f => f.some(i => i < 0 || i >= m.V.length) || new Set(f).size < 3).length;
  if (bad) issues.push(`${bad} face(s) are degenerate or reference missing points.`);
  const cnt = new Map<string, number>();
  for (const f of m.F) f.forEach((a, i) => { const k = key(a, f[(i + 1) % f.length]); cnt.set(k, (cnt.get(k) ?? 0) + 1); });
  const nm = [...cnt.values()].filter(c => c > 2).length;
  if (nm) issues.push(`${nm} non-manifold edge(s): more than two faces share an edge.`);
  const used = new Set([...m.F.flat(), ...m.E.flat()]);
  const loose = m.V.length - used.size;
  if (loose > 0) issues.push(`${loose} loose point(s) not connected to anything.`);
  if (m.V.some(p => p.some(c => !Number.isFinite(c)))) issues.push('Some points have invalid coordinates.');
  return issues;
}

export function isConnected(m: MeshData): boolean {
  if (!m.V.length) return false;
  return selectLinked(m, [0]).length === m.V.length;
}

// ---------------- operations (mutate and return the mesh) ----------------

export function addVertex(m: MeshData, p: Vec3): number { m.V.push([...p]); return m.V.length - 1; }

/** Remove points and everything that used them. */
export function deleteVerts(m: MeshData, ids: number[]): MeshData {
  const gone = new Set(ids), map: number[] = []; let n = 0;
  m.V.forEach((_, i) => map.push(gone.has(i) ? -1 : n++));
  m.V = m.V.filter((_, i) => !gone.has(i));
  m.F = m.F.filter(f => !f.some(i => gone.has(i))).map(f => f.map(i => map[i]));
  m.E = m.E.filter(e => !gone.has(e[0]) && !gone.has(e[1])).map(e => [map[e[0]], map[e[1]]] as [number, number]);
  return m;
}

export function deleteFaces(m: MeshData, faces: number[]): MeshData {
  const s = new Set(faces);
  m.F = m.F.filter((_, i) => !s.has(i));
  return removeUnused(m);
}

export function removeUnused(m: MeshData): MeshData {
  const used = new Set([...m.F.flat(), ...m.E.flat()]);
  return deleteVerts(m, m.V.map((_, i) => i).filter(i => !used.has(i)));
}

/** How many points belong to no edge and no face: drawn on purpose, so cleaning up must leave them. */
const looseCount = (m: MeshData) => m.V.length - new Set([...m.F.flat(), ...m.E.flat()]).size;

/** Drop loose edges that duplicate face edges, and duplicate loose edges. */
function tidy(m: MeshData) {
  const fe = new Set<string>(); for (const f of m.F) f.forEach((a, i) => fe.add(key(a, f[(i + 1) % f.length])));
  const seen = new Set<string>();
  m.E = m.E.filter(([a, b]) => { const k = key(a, b); if (a === b || fe.has(k) || seen.has(k)) return false; seen.add(k); return true; });
}

/** Connect two points: splits a face they share, otherwise adds a loose edge. */
export function connect(m: MeshData, a: number, b: number): MeshData {
  if (a === b) throw new MeshError('Select two different points to connect.');
  const fi = m.F.findIndex(f => f.includes(a) && f.includes(b));
  if (fi >= 0) {
    const f = m.F[fi], i = f.indexOf(a), j = f.indexOf(b), lo = Math.min(i, j), hi = Math.max(i, j);
    if (hi - lo === 1 || (lo === 0 && hi === f.length - 1)) throw new MeshError('These points are already connected by an edge.');
    m.F.splice(fi, 1, f.slice(lo, hi + 1), [...f.slice(hi), ...f.slice(0, lo + 1)]);
  } else m.E.push([a, b]);
  tidy(m);
  return m;
}

/** Order selected points into a loop using existing edges, or by angle if they have none. */
export function orderLoop(m: MeshData, verts: number[]): number[] {
  const s = new Set(verts), adj = new Map<number, number[]>();
  for (const [a, b] of edges(m)) if (s.has(a) && s.has(b)) { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); (adj.get(b) ?? adj.set(b, []).get(b)!).push(a); }
  if (adj.size === verts.length && [...adj.values()].every(l => l.length === 2)) {
    const loop = [verts[0]]; let prev = -1, cur = verts[0];
    for (;;) { const nx = adj.get(cur)!.find(x => x !== prev)!; if (nx === verts[0]) break; loop.push(nx); prev = cur; cur = nx; if (loop.length > verts.length) break; }
    if (loop.length === verts.length) return loop;
  }
  if (adj.size > 0) throw new MeshError('The selected edges do not form a valid loop.');
  const c = centroid(m, verts), n = newell(verts.map(i => m.V[i]));
  const u = v3.norm(Math.abs(n[1]) < 0.9 ? v3.cross(n, [0, 1, 0]) : v3.cross(n, [1, 0, 0])), w = v3.cross(n, u);
  return [...verts].sort((a, b) => { const pa = v3.sub(m.V[a], c), pb = v3.sub(m.V[b], c); return Math.atan2(v3.dot(pa, w), v3.dot(pa, u)) - Math.atan2(v3.dot(pb, w), v3.dot(pb, u)); });
}

function newell(P: Vec3[]): Vec3 {
  const n: Vec3 = [0, 0, 0];
  P.forEach((p, i) => { const q = P[(i + 1) % P.length]; n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1]); });
  return v3.len(n) < 1e-12 ? [0, 1, 0] : v3.norm(n);
}

/** Fill: make a face from a closed loop of selected points. */
export function fill(m: MeshData, verts: number[]): number {
  if (verts.length < 3) throw new MeshError('A face requires at least three connected points.');
  const loop = orderLoop(m, verts);
  const k = [...loop].sort().join(',');
  if (m.F.some(f => [...f].sort().join(',') === k)) throw new MeshError('A face already exists on these points.');
  // neighbours run along a shared edge the other way round; without any, a flat face looks up
  const ways = new Set(m.F.flatMap(f => f.map((a, i) => a + '>' + f[(i + 1) % f.length]))), votes = loop.reduce((s, a, i) => { const b = loop[(i + 1) % loop.length]; return s + +ways.has(a + '>' + b) - +ways.has(b + '>' + a); }, 0);
  if (votes > 0 || (!votes && faceNormal(m, loop)[1] < -1e-6)) loop.reverse();
  m.F.push(loop);
  tidy(m);
  return m.F.length - 1;
}

/** Extrude selected region. Faces move along their average normal; edges/points extrude along `dir` (default normal or +Y). Returns new point indices. */
export function extrude(m: MeshData, verts: number[], dist: number, dir?: Vec3): number[] {
  if (!verts.length) throw new MeshError('Select points, edges or faces to extrude.');
  const S = new Set(verts), map = new Map<number, number>();
  const dup = (i: number) => { if (!map.has(i)) { map.set(i, m.V.length); m.V.push([...m.V[i]]); } return map.get(i)!; };
  const inF = m.F.filter(f => f.every(i => S.has(i)));
  let d: Vec3;
  if (inF.length) {
    d = dir ?? v3.norm(inF.reduce<Vec3>((s, f) => v3.add(s, faceNormal(m, f)), [0, 0, 0]));
    // rim = edges of selected faces used by exactly one selected face
    const cnt = new Map<string, [number, number, number]>();
    for (const f of inF) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = key(a, b); const c = cnt.get(k); cnt.set(k, c ? [c[0] + 1, a, b] : [1, a, b]); });
    const allCnt = new Map<string, number>(); for (const f of m.F) f.forEach((a, i) => { const k = key(a, f[(i + 1) % f.length]); allCnt.set(k, (allCnt.get(k) ?? 0) + 1); });
    const rim = [...cnt.entries()].filter(([, c]) => c[0] === 1);
    if (!rim.length) throw new MeshError('The whole closed shape is selected, so nothing can be pulled out of it. Select some of its faces.');
    const open = rim.some(([k]) => (allCnt.get(k) ?? 0) < 2); // extruding a lone face keeps a bottom cap
    m.F = m.F.filter(f => !inF.includes(f));
    if (open) for (const f of inF) m.F.push([...f].reverse());
    for (const f of inF) m.F.push(f.map(dup));
    for (const [, [, a, b]] of rim) m.F.push([a, b, dup(b), dup(a)]);
  } else {
    const E = edges(m).filter(e => S.has(e[0]) && S.has(e[1]));
    const adjN = verts.map(v => m.F.filter(f => f.includes(v)).map(f => faceNormal(m, f))).flat();
    d = dir ?? (adjN.length ? v3.norm(adjN.reduce<Vec3>((s, n) => v3.add(s, n), [0, 0, 0])) : [0, 1, 0]);
    if (E.length) for (const [a, b] of E) m.F.push([a, b, dup(b), dup(a)]);
    else for (const i of verts) m.E.push([i, dup(i)]);
  }
  for (const n of map.values()) m.V[n] = v3.add(m.V[n], v3.mul(d, dist));
  tidy(m);
  // points from the middle of the old faces hold nothing any more; all of them come before the new ones
  const used = new Set([...m.F.flat(), ...m.E.flat()]), left = inF.length ? [...map.keys()].filter(i => !used.has(i)) : [];
  if (left.length) deleteVerts(m, left);
  return [...map.values()].map(i => i - left.length);
}

/** Inset each selected face individually by `amount` (0..1 of the way to its centre). Returns new inner points. */
export function inset(m: MeshData, verts: number[], amount: number): number[] {
  const fi = facesInside(m, verts);
  if (!fi.length) throw new MeshError('Inset requires at least one selected face.');
  const out: number[] = [], keep = m.F.filter((_, i) => !fi.includes(i)), add: number[][] = [];
  for (const i of fi) {
    const f = m.F[i], c = centroid(m, f);
    const inner = f.map(v => { m.V.push(v3.lerp(m.V[v], c, amount)); return m.V.length - 1; });
    out.push(...inner);
    add.push(inner);
    f.forEach((a, k) => { const b = f[(k + 1) % f.length]; add.push([a, b, inner[(k + 1) % f.length], inner[k]]); });
  }
  m.F = [...keep, ...add];
  return out;
}

/** Subdivide selected faces (null = all) `levels` times. Neighbours get the split points inserted. */
export function subdivide(m: MeshData, verts: number[] | null, levels = 1): MeshData {
  for (let l = 0; l < levels; l++) {
    const sel = verts ? new Set(facesInside(m, verts)) : new Set(m.F.map((_, i) => i));
    if (!sel.size) throw new MeshError('Select faces to subdivide.');
    const mid = new Map<string, number>();
    const midpoint = (a: number, b: number) => { const k = key(a, b); if (!mid.has(k)) { m.V.push(v3.lerp(m.V[a], m.V[b], 0.5)); mid.set(k, m.V.length - 1); } return mid.get(k)!; };
    const next: number[][] = [], made: number[][] = [];
    m.F.forEach((f, i) => { if (sel.has(i)) f.forEach((a, k) => midpoint(a, f[(k + 1) % f.length])); });
    m.F.forEach((f, i) => {
      if (!sel.has(i)) { // insert split points to avoid T-junction cracks
        const g: number[] = []; f.forEach((a, k) => { g.push(a); const mk = mid.get(key(a, f[(k + 1) % f.length])); if (mk !== undefined) g.push(mk); });
        next.push(g); return;
      }
      if (f.length === 3) { const [a, b, c] = f, ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a); made.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]); return; }
      m.V.push(centroid(m, f)); const c = m.V.length - 1;
      f.forEach((a, k) => { const prev = f[(k + f.length - 1) % f.length], nx = f[(k + 1) % f.length]; made.push([a, midpoint(a, nx), c, midpoint(prev, a)]); });
    });
    m.F = [...next, ...made];
    if (verts) verts = [...new Set(made.flat())];
  }
  return m;
}

/** Merge selected points into one at their centre. */
export function merge(m: MeshData, verts: number[]): MeshData {
  if (verts.length < 2) throw new MeshError('Select at least two points to merge.');
  const target = verts[0], c = centroid(m, verts), s = new Set(verts), loose = looseCount(m);
  m.V[target] = c;
  const r = (i: number) => (s.has(i) ? target : i);
  m.F = m.F.map(f => f.map(r).filter((v, i, a) => v !== a[(i + 1) % a.length])).filter(f => new Set(f).size >= 3);
  m.E = m.E.map(([a, b]) => [r(a), r(b)] as [number, number]).filter(([a, b]) => a !== b);
  tidy(m);
  return loose ? deleteVerts(m, verts.slice(1)) : removeUnused(m);
}

/** Merge points closer than `eps`, and faces that become the same one. */
export function mergeByDistance(m: MeshData, eps = 1e-4): MeshData {
  // points are kept by the cell of a grid they lie in, so each is compared with those of the cells it is close to: mostly one, at most eight. Two cells that share a key do no harm
  const cells = new Map<number, number[]>(), map: number[] = [], cell = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  m.V.forEach((p, i) => {
    const at = (c: number) => Math.floor(c / (eps * 8)), [x0, y0, z0] = p.map(c => at(c - eps)), [x1, y1, z1] = p.map(c => at(c + eps)); let to = i;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (const j of cells.get(cell(x, y, z)) ?? []) if (j < to && v3.dist(m.V[j], p) < eps) to = j;
    map.push(to); if (to === i) { const k = cell(at(p[0]), at(p[1]), at(p[2])), l = cells.get(k); if (l) l.push(i); else cells.set(k, [i]); }
  });
  const r = (i: number) => map[i], loose = looseCount(m);
  m.F = m.F.map(f => f.map(r).filter((v, i, a) => v !== a[(i + 1) % a.length])).filter(f => new Set(f).size >= 3);
  m.E = m.E.map(([a, b]) => [r(a), r(b)] as [number, number]).filter(([a, b]) => a !== b);
  const seen = new Map<string, Vec3[]>(); // two faces back to back stay: they are the two sides of a sheet
  m.F = m.F.filter(f => { const k = [...f].sort((a, b) => a - b).join(), n = faceNormal(m, f), l = seen.get(k) ?? []; if (l.some(o => v3.dot(o, n) > 0)) return false; l.push(n); seen.set(k, l); return true; });
  tidy(m);
  return loose ? deleteVerts(m, map.flatMap((to, i) => (to === i ? [] : [i]))) : removeUnused(m);
}

/** Dissolve points: take them out, and join the faces around each into one, so that no hole is left. */
export function dissolve(m: MeshData, verts: number[]): MeshData {
  const loose = looseCount(m);
  for (const v of verts) {
    const around = m.F.filter(f => f.includes(v)), ends = new Set(around.flatMap(f => { const i = f.indexOf(v); return [f[(i + 1) % f.length], f[(i + f.length - 1) % f.length]]; }));
    if (ends.size > 2 && around.length > 1) {
      // each face runs from one neighbour of the point to the next: put these runs one after the other
      const runs = around.map(f => { const i = f.indexOf(v); return [...f.slice(i + 1), ...f.slice(0, i)]; }), first = runs.find(a => !runs.some(b => b.at(-1) === a[0])) ?? runs[0];
      const loop = [...first]; let left = runs.filter(x => x !== first);
      for (let next; (next = left.find(x => x[0] === loop.at(-1))); left = left.filter(x => x !== next)) loop.push(...next.slice(1));
      if (loop.length > 1 && loop[0] === loop.at(-1)) loop.pop();
      for (let i = 0; i < loop.length && loop.length > 2;) { const a = loop[(i + loop.length - 1) % loop.length], b = loop[(i + 1) % loop.length]; if (a === b) { const gone = new Set([i, (i + 1) % loop.length]), kept = loop.filter((_, k) => !gone.has(k)); loop.splice(0, loop.length, ...kept); i = 0; } else i++; } // there and back again is no edge
      if (!left.length && new Set(loop).size === loop.length) { m.F = m.F.filter(f => !around.includes(f)); if (loop.length > 2) m.F.push(loop); continue; }
    }
    m.F = m.F.map(f => f.filter(x => x !== v)).filter(f => f.length >= 3);
  }
  const s = new Set(verts); m.E = m.E.filter(([a, b]) => !s.has(a) && !s.has(b)); tidy(m);
  deleteVerts(m, verts);
  return loose ? m : removeUnused(m);
}

/** Mirror the whole mesh across a local axis plane through the origin and weld the seam. */
export function mirror(m: MeshData, axis: 0 | 1 | 2): MeshData {
  const n = m.V.length, flat = (f: number[]) => f.every(i => Math.abs(m.V[i][axis]) < 1e-5);
  if (!m.F.every(flat)) m.F = m.F.filter(f => !flat(f)); // a face on the mirror itself would end up inside the shape
  for (let i = 0; i < n; i++) { const p: Vec3 = [...m.V[i]]; p[axis] = -p[axis]; m.V.push(p); }
  for (const f of m.F.filter(f => !flat(f))) m.F.push([...f].reverse().map(i => i + n));
  for (const [a, b] of m.E.slice()) m.E.push([a + n, b + n]);
  return mergeByDistance(m, 1e-5);
}

/** Spin/revolve the selected profile (edges among selected points) around a local axis. */
export function spin(m: MeshData, verts: number[], axis: 0 | 1 | 2, steps: number, degrees = 360): MeshData {
  const S = new Set(verts), prof = edges(m).filter(([a, b]) => S.has(a) && S.has(b));
  if (!prof.length) throw new MeshError('Spin requires selected connected points (a profile of at least one edge).');
  if (prof.length * steps > MOST_FACES) throw new MeshError(`This spin would make ${(prof.length * steps).toLocaleString('en')} faces. Select a simpler profile or take fewer steps.`);
  const full = Math.abs(degrees) >= 359.999, count = full ? steps : steps + 1, ring: Map<number, number>[] = [];
  const rot = (p: Vec3, a: number): Vec3 => { const c = Math.cos(a), s = Math.sin(a), q: Vec3 = [...p]; const [i, j] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1]; q[i] = p[i] * c - p[j] * s; q[j] = p[i] * s + p[j] * c; return q; };
  for (let k = 0; k < count; k++) {
    if (k === 0) { ring.push(new Map(verts.map(v => [v, v]))); continue; }
    const a = ((degrees * Math.PI) / 180) * (k / steps), mp = new Map<number, number>();
    for (const v of verts) { m.V.push(rot(m.V[v], a)); mp.set(v, m.V.length - 1); }
    ring.push(mp);
  }
  for (let k = 0; k < (full ? count : count - 1); k++) {
    const A = ring[k], B = ring[(k + 1) % count];
    for (const [a, b] of prof) m.F.push([A.get(a)!, A.get(b)!, B.get(b)!, B.get(a)!]);
  }
  removeUnused(mergeByDistance(m, 1e-5));
  return orient(m);
}

export function flip(m: MeshData, faces?: number[]): MeshData {
  const s = faces ? new Set(faces) : null;
  m.F = m.F.map((f, i) => (!s || s.has(i) ? [...f].reverse() : f));
  return m;
}

/** Recalculate normals: make neighbouring faces agree, then point each closed part outward. */
export function orient(m: MeshData): MeshData {
  const by = new Map<string, number[]>();
  m.F.forEach((f, i) => f.forEach((a, k) => { const q = key(a, f[(k + 1) % f.length]); (by.get(q) ?? by.set(q, []).get(q)!).push(i); }));
  const seen = new Set<number>();
  const hasDir = (f: number[], a: number, b: number) => f.some((x, k) => x === a && f[(k + 1) % f.length] === b);
  m.F.forEach((_, s) => {
    if (seen.has(s)) return;
    const comp = [s]; seen.add(s);
    for (let i = 0; i < comp.length; i++) {
      const f = m.F[comp[i]];
      f.forEach((a, k) => {
        const b = f[(k + 1) % f.length];
        for (const nb of by.get(key(a, b)) ?? []) {
          if (seen.has(nb)) continue;
          if (hasDir(m.F[nb], a, b)) m.F[nb] = [...m.F[nb]].reverse(); // neighbour must traverse the shared edge the other way
          seen.add(nb); comp.push(nb);
        }
      });
    }
    const pts = [...new Set(comp.flatMap(i => m.F[i]))], c = centroid(m, pts);
    let vol = 0;
    for (const [a, b, d] of triangulate({ V: m.V, E: [], F: comp.map(i => m.F[i]) })) vol += v3.dot(v3.sub(m.V[a], c), v3.cross(v3.sub(m.V[b], c), v3.sub(m.V[d], c)));
    if (vol < -1e-12) for (const i of comp) m.F[i] = [...m.F[i]].reverse();
  });
  return m;
}

/** Thick wall along a polyline (local XZ points), one box per segment. */
export function wallFromPolyline(points: Vec3[], height: number, thickness: number, closed: boolean): MeshData {
  const out: MeshData = { V: [], E: [], F: [] };
  const segs = closed ? points.length : points.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = points[i], b = points[(i + 1) % points.length], len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (len < 1e-6) continue;
    const bx = box(len + thickness, height, thickness), c = (b[0] - a[0]) / len, s = (b[2] - a[2]) / len;
    const o = out.V.length, mx = (a[0] + b[0]) / 2, mz = (a[2] + b[2]) / 2;
    for (const p of bx.V) out.V.push([p[0] * c - p[2] * s + mx, p[1] + height / 2, p[0] * s + p[2] * c + mz]);
    for (const f of bx.F) out.F.push(f.map(x => x + o));
  }
  return out;
}

/** Flat polygon (local XZ) extruded upward into a slab. */
export function prismFromPolygon(points: Vec3[], height: number): MeshData {
  const m: MeshData = { V: points.map(p => [p[0], 0, p[2]] as Vec3), E: [], F: [points.map((_, i) => i)] };
  if (height > 0) { extrude(m, m.V.map((_, i) => i), height, [0, 1, 0]); orient(m); }
  return m;
}

/** Ramer–Douglas–Peucker simplification for freehand strokes (XZ). */
export function simplifyStroke(pts: Vec3[], eps: number): Vec3[] {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz) || 1;
    const d = Math.hypot(dx, dz) < 1e-9 ? Math.hypot(p[0] - a[0], p[2] - a[2]) : Math.abs(dz * p[0] - dx * p[2] + b[0] * a[2] - b[2] * a[0]) / L; // a loop that ends where it began has no line to measure from
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  return [...simplifyStroke(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplifyStroke(pts.slice(idx), eps)];
}
