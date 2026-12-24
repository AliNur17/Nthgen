import { describe, expect, it } from 'vitest';
import * as M from '../src/geometry/MeshData';
import { compileExpr, ExprError } from '../src/rewards/Expr';
import { createMLP, Network, mutateAddNode, mutateAddConnection, Innovations, crossover } from '../src/training/NeuralNetwork';
import { createEvolver } from '../src/training/Evolution';
import { rng } from '../src/util/math';
import { defaultTraining, newAgent, newJoint, newProject } from '../src/model/defaults';
import { deserialize, serialize, migrate, ImportError } from '../src/persistence/Serializer';
import { evaluateTrack, setKey, shiftKeys, copyKeys, pasteKeys, rangeActive, scaleKeys, deleteKeys } from '../src/animation/Timeline';
import { reparent, duplicateBranch, forwardKinematics, meshToSkeleton, validateSkeleton, SkeletonError, deleteJoint } from '../src/skeleton/Skeleton';
import { TEMPLATES } from '../src/templates/templates';
import { zoneContains, polylineInfo } from '../src/scene/SceneUtil';
import { quat } from '../src/util/math';

describe('mesh editing', () => {
  it('builds valid primitives', () => {
    for (const kind of ['cube', 'sphere', 'cylinder', 'cone', 'capsule', 'plane', 'roundedBox'] as const) {
      const m = M.primitiveMesh({ kind, size: [1, 1, 1], segments: 12 });
      expect(M.validate(m), kind).toEqual([]);
      expect(M.triangulate(m).length).toBeGreaterThan(0);
    }
  });
  it('points → loop → face → extrude → inset → subdivide', () => {
    const m: ReturnType<typeof M.box> = { V: [], E: [], F: [] };
    const ids = [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]].map(p => M.addVertex(m, p as [number, number, number]));
    M.connect(m, ids[0], ids[1]); M.connect(m, ids[1], ids[2]); M.connect(m, ids[2], ids[3]); M.connect(m, ids[3], ids[0]);
    expect(m.E.length).toBe(4);
    M.fill(m, ids);
    expect(m.F.length).toBe(1); expect(m.E.length).toBe(0);
    const top = M.extrude(m, ids, 1, [0, 1, 0]);
    expect(top.length).toBe(4); expect(m.F.length).toBe(6);
    expect(M.validate(m)).toEqual([]);
    expect(top.every(i => Math.abs(m.V[i][1] - 1) < 1e-9)).toBe(true);
    const inner = M.inset(m, top, 0.25);
    expect(inner.length).toBe(4); expect(m.F.length).toBe(10);
    M.subdivide(m, null);
    expect(M.validate(m)).toEqual([]);
  });
  it('rejects bad fills and loops', () => {
    const m = M.box(1, 1, 1);
    expect(() => M.fill(m, [0, 1])).toThrow(/at least three/);
    const l: ReturnType<typeof M.box> = { V: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], E: [[0, 1], [1, 2], [2, 3]], F: [] };
    expect(() => M.fill(l, [0, 1, 2, 3])).toThrow(/valid loop/);
  });
  it('merges, deletes, dissolves, mirrors, flips and spins', () => {
    const m = M.box(1, 1, 1);
    M.merge(m, [2, 3]); expect(M.validate(m)).toEqual([]); expect(m.V.length).toBe(7);
    const c = M.box(1, 1, 1); M.deleteVerts(c, [0]); expect(c.V.length).toBe(7); expect(c.F.length).toBe(3);
    const d = M.subdivide(M.box(1, 1, 1), null); const n = d.V.length; M.dissolve(d, [n - 1]); expect(d.V.length).toBe(n - 1);
    const h = M.box(1, 1, 1, [0.5, 0, 0]); M.mirror(h, 0); expect(h.V.length).toBe(12); expect(h.F.length).toBe(12);
    const f = M.box(1, 1, 1); const before = [...f.F[0]]; M.flip(f, [0]); expect(f.F[0]).toEqual(before.reverse());
    const prof: ReturnType<typeof M.box> = { V: [[0.5, 0, 0], [0.5, 1, 0]], E: [[0, 1]], F: [] };
    M.spin(prof, [0, 1], 1, 8); expect(prof.F.length).toBe(8); expect(M.validate(prof)).toEqual([]);
  });
  it('recalculates normals outward', () => {
    const m = M.box(2, 2, 2); M.flip(m, [0, 2]); M.orient(m);
    for (const f of m.F) { const n = M.faceNormal(m, f), c = M.centroid(m, f); expect(n[0] * c[0] + n[1] * c[1] + n[2] * c[2]).toBeGreaterThan(0); }
  });
  it('triangulates concave polygons', () => {
    const m = { V: [[0, 0, 0], [2, 0, 0], [2, 0, 2], [1, 0, 1], [0, 0, 2]] as [number, number, number][], E: [], F: [[0, 1, 2, 3, 4]] };
    expect(M.triangulate(m).length).toBe(3);
  });
});

describe('reward formulas', () => {
  it('evaluates safely', () => {
    expect(compileExpr('2 + 3 * 4')({})).toBe(14);
    expect(compileExpr('-x ^ 2 + max(1, y)')({ x: 3, y: 5 })).toBe(-4);
    expect(compileExpr('clamp(vx, 0, 1) * (height > 0.5)')({ vx: 3, height: 1 })).toBe(1);
    expect(compileExpr('1 / 0')({})).toBe(0);
    expect(() => compileExpr('alert(1)')).toThrow(ExprError);
    expect(() => compileExpr('constructor')({})).not.toThrow();
    expect(() => compileExpr('foo', new Set(['x']))).toThrow(/Unknown variable/);
    expect(() => compileExpr('(1 + 2')).toThrow(ExprError);
  });
});

describe('neural network and evolution', () => {
  it('forward pass matches a hand computation', () => {
    const g = createMLP(['a'], ['o'], [], 'tanh', rng(1));
    g.conns.forEach(c => (c.w = c.from === 0 ? 0.5 : 2)); // bias 0.5, input 2
    expect(new Network(g).forward([1])[0]).toBeCloseTo(Math.tanh(2.5));
    g.conns.find(c => c.from !== 0)!.on = false;
    expect(new Network(g).forward([1])[0]).toBeCloseTo(Math.tanh(0.5));
  });
  it('NEAT mutations keep the network feed-forward and runnable', () => {
    const r = rng(3), inn = new Innovations(), g = createMLP(['a', 'b'], ['o'], [], 'tanh', r, inn);
    for (let i = 0; i < 30; i++) { mutateAddNode(g, r, inn); mutateAddConnection(g, r, inn); }
    const byId = new Map(g.nodes.map(n => [n.id, n]));
    for (const c of g.conns) expect(byId.get(c.from)!.layer).toBeLessThan(byId.get(c.to)!.layer);
    expect(Number.isFinite(new Network(g).forward([0.3, -0.2])[0])).toBe(true);
    const child = crossover(g, g, r); expect(child.conns.length).toBe(g.conns.length);
  });
  for (const algorithm of ['ga', 'es', 'neat'] as const) {
    it(`${algorithm} improves on a toy objective`, () => {
      const cfg = { ...defaultTraining(), algorithm, populationSize: 40, seed: 7, mutationRate: algorithm === 'es' ? 0.3 : 0.3, mutationAmount: 0.5 };
      const ev = createEvolver(cfg, { inputs: ['x'], outputs: ['y'], hidden: [4], activation: 'tanh' });
      const score = (g: ConstructorParameters<typeof Network>[0]) => { const n = new Network(g); let s = 0; for (const x of [-1, -0.5, 0, 0.5, 1]) s -= (n.forward([x])[0] - x * 0.8) ** 2; return s; };
      const first = Math.max(...ev.population.map(score));
      let best = first;
      for (let i = 0; i < 40; i++) { const f = ev.population.map(score); best = Math.max(best, ...f); ev.tell(f); }
      expect(best).toBeGreaterThan(first);
      expect(best).toBeGreaterThan(-0.2);
    });
  }
});

describe('persistence', () => {
  it('round-trips every template', () => {
    for (const t of TEMPLATES) { const p = t.build('x'); expect(deserialize(serialize(p))).toEqual(JSON.parse(serialize(p))); }
  });
  it('migrates old files and rejects future/invalid ones', () => {
    const old = migrate({ meta: { name: 'Old' }, training: { rewards: [{ id: 'r', type: 'survival' }] } });
    expect(old.rewards.length).toBe(1); expect(old.schemaVersion).toBe(2); expect(old.meta.name).toBe('Old');
    // v1 joints were all hinges pivoting at their node; v1 actions drove a single axis
    const v1 = migrate({ schemaVersion: 1, agents: [{ id: 'a', joints: [{ id: 'j', parentId: null }], actions: [{ id: 'x', type: 'jointTarget', jointIds: ['j'] }] }] });
    expect(v1.agents[0].joints[0]).toMatchObject({ kind: 'hinge', pivot: null }); expect(v1.agents[0].actions[0].dof).toBe(0);
    expect(() => migrate({ schemaVersion: 99 })).toThrow(/unsupported project version/);
    expect(() => deserialize('{nope')).toThrow(ImportError);
    expect(() => migrate(42)).toThrow(ImportError);
  });
});

describe('timeline', () => {
  it('interpolates, moves, copies, scales and deletes keys', () => {
    const p = newProject(), a = p.animation;
    const t = setKey(a, 'x', 0, [0]); setKey(a, 'x', 10, [10]);
    expect(evaluateTrack(t, 5)).toEqual([5]);
    expect(evaluateTrack(t, 20)).toEqual([10]);
    const moved = shiftKeys(a, [{ trackId: t.id, frame: 10 }], 10);
    expect(moved[0].frame).toBe(20); expect(evaluateTrack(t, 10)).toEqual([5]);
    pasteKeys(a, copyKeys(a, [{ trackId: t.id, frame: 0 }]), 40);
    expect(t.keys.map(k => k.frame)).toEqual([0, 20, 40]);
    scaleKeys(a, [{ trackId: t.id, frame: 20 }, { trackId: t.id, frame: 40 }], 0.5, 0);
    expect(t.keys.map(k => k.frame)).toEqual([0, 10, 20]);
    deleteKeys(a, [{ trackId: t.id, frame: 10 }]); expect(t.keys.length).toBe(2);
    t.keys[0].interp = 'step'; expect(evaluateTrack(t, 15)).toEqual([0]);
  });
  it('honours time ranges', () => {
    const p = newProject(); p.animation.ranges.push({ id: 'r', name: 'R', start: 10, end: 20, color: '#fff', active: true });
    expect(rangeActive(p, 'r', 5)).toBe(false); expect(rangeActive(p, 'r', 15)).toBe(true); expect(rangeActive(p, null, 5)).toBe(true);
    p.animation.ranges[0].active = false; expect(rangeActive(p, 'r', 15)).toBe(false);
  });
});

describe('skeleton', () => {
  it('validates, reparents, mirrors and runs FK', () => {
    const a = newAgent(); const r = newJoint('Root', null, [0, 0, 0]); const h = newJoint('Hip Left', r.id, [0, 0, 0.2]); const k = newJoint('Knee Left', h.id, [0, -0.5, 0.2]);
    a.joints.push(r, h, k);
    expect(() => reparent(a, h.id, k.id)).toThrow(SkeletonError);
    const id = duplicateBranch(a, h.id, true);
    const m = a.joints.find(j => j.id === id)!;
    expect(m.name).toBe('Hip Right'); expect(m.position[2]).toBeCloseTo(-0.2);
    expect(a.joints.length).toBe(5);
    a.spawn.p = [0, 1, 0];
    const fk = forwardKinematics(a, { [h.id]: [90] });
    const kp = fk.get(k.id)!.p; // hip swung 90° about Z: knee moves from below to +X
    expect(kp[0]).toBeCloseTo(0.5); expect(kp[1]).toBeCloseTo(1);
    expect(validateSkeleton(a).some(s => s.includes('no controllable'))).toBe(false);
    expect(() => deleteJoint(a, r.id)).toThrow(SkeletonError);
    deleteJoint(a, h.id); expect(a.joints.find(j => j.id === k.id)!.parentId).toBe(r.id);
  });
  it('converts line structures and rejects disconnected ones', () => {
    const a = newAgent();
    meshToSkeleton(a, { V: [[0, 0, 0], [0, 1, 0], [1, 1, 0]], E: [[0, 1], [1, 2]], F: [] });
    expect(a.joints.length).toBe(3);
    expect(() => meshToSkeleton(a, { V: [[0, 0, 0], [0, 1, 0], [5, 5, 5]], E: [[0, 1]], F: [] })).toThrow(/disconnected/);
  });
});

describe('zones', () => {
  it('tests containment for every shape', () => {
    const tf = { p: [0, 0, 0] as [number, number, number], q: quat.id(), s: [2, 2, 2] as [number, number, number] };
    const base = { role: 'goal' as const, points: [], height: 1, value: 1, endEpisode: true, pathWidth: 1, checkpoints: 4, timeLimit: 0 };
    expect(zoneContains({ ...base, shape: 'box' }, tf, [0.9, 0, 0])).toBe(true);
    expect(zoneContains({ ...base, shape: 'box' }, tf, [1.1, 0, 0])).toBe(false);
    expect(zoneContains({ ...base, shape: 'sphere' }, tf, [0.75, 0.75, 0])).toBe(false);
    const poly = { ...base, shape: 'polygon' as const, points: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] as [number, number, number][] };
    expect(zoneContains(poly, { ...tf, s: [1, 1, 1] }, [0.5, 0.2, 0.5])).toBe(true);
    expect(polylineInfo([[0, 0, 0], [10, 0, 0]], 4, 1).arc).toBeCloseTo(4);
  });
});
