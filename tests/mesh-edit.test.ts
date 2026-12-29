// Shape operations leave clean, closed meshes, and refuse what would leave none.
import { describe, expect, it } from 'vitest';
import * as M from '../src/geometry/MeshData';
import { layPath, newZone, setRole } from '../src/model/defaults';
import type { MeshData, Vec3 } from '../src/model/types';

const all = (m: MeshData) => m.V.map((_, i) => i);
/** Every edge is shared by two faces that run along it in opposite directions: closed, and all faces look the same way. */
const closed = (m: MeshData) => { const ways = m.F.flatMap(f => f.map((a, i) => a + '>' + f[(i + 1) % f.length])); return new Set(ways).size === ways.length && ways.every(w => ways.includes(w.split('>').reverse().join('>'))); };
const volume = (m: MeshData) => M.triangulate(m).reduce((s, [a, b, c]) => { const [A, B, C] = [m.V[a], m.V[b], m.V[c]]; return s + (A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6; }, 0);
const corner = (m: MeshData, p: Vec3) => m.V.findIndex(v => v.every((c, i) => Math.abs(c - p[i]) < 1e-9));

describe('mirror', () => {
  it('leaves a cube as it is', () => { for (const a of [0, 1, 2] as const) { const m = M.mirror(M.box(1, 1, 1), a); expect([m.V.length, m.F.length]).toEqual([8, 6]); expect(M.validate(m)).toEqual([]); expect(volume(m)).toBeCloseTo(1); } });
  it('joins two halves into one closed shape', () => { const m = M.mirror(M.box(1, 1, 1, [0.5, 0, 0]), 0); expect([m.V.length, m.F.length]).toEqual([12, 10]); expect(M.validate(m)).toEqual([]); expect(closed(m)).toBe(true); expect(volume(m)).toBeCloseTo(2); });
  it('keeps a sheet that lies on the mirror, and loose points', () => { expect(M.mirror({ V: [[0, 0, 0], [0, 1, 0], [0, 1, 1]], E: [], F: [[0, 1, 2]] }, 0).F).toHaveLength(1); expect(M.mirror({ V: [[1, 0, 0], [0, 0, 0]], E: [], F: [] }, 0).V).toHaveLength(3); });
});
it('fill closes a cube whichever corner comes first', () => {
  for (let s = 0; s < 4; s++) for (const back of [false, true]) { const m = M.box(1, 1, 1), top = [2, 3, 7, 6]; m.F.splice(3, 1); const pick = [...top.slice(s), ...top.slice(0, s)]; M.fill(m, back ? pick.reverse() : pick); expect(closed(m)).toBe(true); expect(volume(m)).toBeCloseTo(1); }
  for (const l of [[0, 1, 2, 3], [3, 2, 1, 0]]) { const m: MeshData = { V: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], E: [], F: [] }; M.fill(m, l); expect(M.faceNormal(m, m.F[0])[1]).toBeGreaterThan(0.9); }
});
describe('extrude', () => {
  it('refuses a whole closed shape', () => { const m = M.box(1, 1, 1); expect(() => M.extrude(m, all(m), 1)).toThrow(/whole closed shape/); });
  it('pulls a group of faces out as one clean block', () => {
    const m = M.subdivide(M.box(1, 1, 1), null), top = all(m).filter(i => m.V[i][1] > 0.49), out = M.extrude(m, top, 1);
    expect(M.validate(m)).toEqual([]); expect(closed(m)).toBe(true); expect(volume(m)).toBeCloseTo(2); expect(out).toHaveLength(9); for (const i of out) expect(m.V[i][1]).toBeCloseTo(1.5);
  });
});
describe('dissolve', () => {
  it('a corner leaves the cube closed', () => { const m = M.box(1, 1, 1); M.dissolve(m, [0]); expect([m.V.length, m.F.length]).toEqual([7, 4]); expect(closed(m)).toBe(true); });
  it('the middle of an edge or a face changes nothing else', () => {
    const m = M.subdivide(M.box(1, 1, 1), null), mid = corner(m, [0, 0.5, 0]); M.dissolve(m, [mid]); expect(closed(m)).toBe(true); expect(volume(m)).toBeCloseTo(1);
    const e: MeshData = { V: [[0, 0, 0], [0.5, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 0, -1]], E: [], F: [[0, 4, 3, 2, 1], [0, 1, 2, 5]] }; M.dissolve(e, [1]); expect(e.F).toHaveLength(2); expect(e.V).toHaveLength(5);
  });
  it('several points at once stay closed', () => { const m = M.subdivide(M.box(1, 1, 1), null); M.dissolve(m, [corner(m, [0.5, 0.5, 0.5]), corner(m, [0.5, 0.5, 0]), corner(m, [-0.5, 0.5, 0.5])]); expect(closed(m)).toBe(true); expect(M.validate(m)).toEqual([]); });
});
describe('merge by distance', () => {
  it('gives the same points as comparing each with each, and is quick', () => {
    let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647), V = Array.from({ length: 1500 }, () => [r(), r() - 0.5, -r()].map(c => c * 0.3) as Vec3), eps = 0.02;
    const rep: number[] = []; V.forEach((p, i) => { if (!rep.some(j => Math.hypot(...p.map((c, k) => c - V[j][k])) < eps)) rep.push(i); });
    expect(M.mergeByDistance({ V: V.map(v => [...v]), E: [], F: [] }, eps).V).toEqual(rep.map(i => V[i]));
    const n = 200, G: Vec3[] = [], F: number[][] = []; for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) { const b = G.length; G.push([x, 0, z], [x + 1, 0, z], [x + 1, 0, z + 1], [x, 0, z + 1]); F.push([b, b + 3, b + 2, b + 1]); }
    const t = performance.now(), m = M.mergeByDistance({ V: G, E: [], F }, 0.001); expect(m.V).toHaveLength((n + 1) ** 2); expect(m.F).toHaveLength(n * n); expect(performance.now() - t).toBeLessThan(60000); // comparing each with each takes minutes; a busy computer does not
  }, 90000);
  it('drops a doubled face but keeps both sides of a sheet', () => { const V: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 0, 1]]; expect(M.mergeByDistance({ V: [...V, ...V], E: [], F: [[0, 1, 2], [3, 4, 5]] }).F).toHaveLength(1); expect(M.mergeByDistance({ V: [...V, ...V], E: [], F: [[0, 1, 2], [5, 4, 3]] }).F).toHaveLength(2); });
});
it('spin refuses what would make the page stand still', () => { const m = M.subdivide(M.box(1, 1, 1), null, 4); expect(() => M.spin(m, all(m), 1, 360)).toThrow(/would make .* faces/); });
it('a wall follows a stroke in every direction', () => {
  for (const [a, b] of [[[0, 0, 0], [3, 0, 2]], [[1, 0, 1], [-2, 0, 3]], [[0, 0, 0], [0, 0, 4]], [[2, 0, 0], [-2, 0, 0]]] as [Vec3, Vec3][]) {
    const m = M.wallFromPolyline([a, b], 1, 0.2, false), len = Math.hypot(b[0] - a[0], b[2] - a[2]), d = [(b[0] - a[0]) / len, (b[2] - a[2]) / len];
    for (const v of m.V) expect(Math.abs((v[0] - a[0]) * -d[1] + (v[2] - a[2]) * d[0])).toBeCloseTo(0.1); expect(volume(m)).toBeCloseTo((len + 0.2) * 0.2);
  }
});
it('a stroke that ends exactly where it began keeps its shape', () => { const ring = Array.from({ length: 41 }, (_, i) => [Math.cos((i % 40) * Math.PI / 20) * 2, 0, Math.sin((i % 40) * Math.PI / 20) * 2] as Vec3), s = M.simplifyStroke(ring, 0.08); expect(s.length).toBeGreaterThan(8); expect(s[0]).toEqual(s.at(-1)); });
it('a zone that becomes a path gets a line along its longer side', () => { const z = newZone('goal', [1, 0.5, 2]); z.transform.s = [1, 1, 6]; setRole(z, 'path'); expect([z.zone!.shape, z.zone!.points, z.zone!.pathWidth, z.transform.s]).toEqual(['polyline', [[0, 0, -3], [0, 0, 3]], 1, [1, 1, 1]]); expect(z.transform.p[1]).toBeCloseTo(0.02); void layPath; });
