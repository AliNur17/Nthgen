// Rough ground, rocks, and copies scattered over them: their shape, how they stand, and that something can drive over them.
import { beforeAll, describe, expect, it } from 'vitest';
import { hasSeed, newAction, newAgent, newJoint, newPart, newPrimitive, newProject } from '../src/model/defaults';
import type { MeshData, Project, SceneObject, Vec3 } from '../src/model/types';
import { bounds, primitiveMesh, triangulate, validate } from '../src/geometry/MeshData';
import { isClosed } from '../src/editor/threeUtil';
import { migrate } from '../src/persistence/Serializer';
import { boxOf, fall, scatterOf, shifted } from '../src/scene/Arrange';
import { worldTransform } from '../src/scene/SceneUtil';
import { initPhysics, Sim } from '../src/physics/Sim';
import { store } from '../src/app/Store';
import * as Ops from '../src/app/Ops';
import { DEG, quat, v3 } from '../src/util/math';
import RAPIER from '@dimforge/rapier3d-compat';

beforeAll(initPhysics);
const volume = (m: MeshData) => triangulate(m).reduce((s, [a, b, c]) => s + v3.dot(m.V[a], v3.cross(m.V[b], m.V[c])) / 6, 0);
const shape = (kind: 'terrain' | 'rock', seed: number, size: Vec3, segments = 24) => primitiveMesh({ kind, size, segments, seed });
/** Rough ground that goes up along +X from 2 m on, its lower edge sunk into the floor. */
const slope = (p: Project, angle: number, size: Vec3 = [10, 0.35, 5]) => { const o = newPrimitive('terrain'), a = angle * DEG; o.primitive!.size = size; o.mesh = primitiveMesh(o.primitive!); o.transform = { p: [2 + size[0] / 2 * Math.cos(a), size[0] / 2 * Math.sin(a) - size[1] * 0.4, 0], r: [0, 0, angle], s: [1, 1, 1] }; o.physics.friction = 1; p.objects.push(o); return o; };
const stone = (p: Project, at: Vec3) => { const o = newPrimitive('rock', at, [0.6, 0.6, 0.6]); Object.assign(o.physics, { body: 'dynamic', friction: 1, damping: 0.5, mass: 20 }); p.objects.push(o); return o; };

describe('rough ground', () => {
  it('is a solid block that fills its size, the same for the same number', () => {
    for (const segments of [3, 24, 64]) for (const seed of [1, 2, 77]) {
      const size: Vec3 = [8, 0.5, 3], m = shape('terrain', seed, size, segments), b = bounds(m.V), tops = m.V.slice(0, (segments + 1) ** 2).map(v => v[1]);
      expect(isClosed(m)).toBe(true); expect(validate(m)).toEqual([]); [0, 1, 2].forEach(i => { expect(b.min[i]).toBeCloseTo(-size[i] / 2, 5); expect(b.max[i]).toBeCloseTo(size[i] / 2, 5); });
      expect(Math.min(...tops)).toBeCloseTo(-0.25 + 0.02 * 0.5, 5); expect(volume(m) / (8 * 0.5 * 3)).toBeGreaterThan(0.3); expect(volume(m) / (8 * 0.5 * 3)).toBeLessThan(0.7);
      expect(shape('terrain', seed, size, segments)).toEqual(m); expect(shape('terrain', seed + 1, size, segments)).not.toEqual(m);
    }
  });
  it('is stored, opened and collided with as it is drawn', () => {
    const p = newProject('x'), ground = newPrimitive('terrain'), rock = newPrimitive('rock'), repairs: string[] = []; ground.primitive!.seed = 5; ground.mesh = primitiveMesh(ground.primitive!); p.objects.push(ground, rock);
    expect(migrate(JSON.parse(JSON.stringify(p)), repairs).objects).toEqual(p.objects); expect(repairs).toEqual([]);
    const kind = (o: SceneObject) => Sim.envCollider(o, [1, 1, 1])!.shape.type;
    expect(kind(ground)).toBe(RAPIER.ShapeType.TriMesh); rock.physics.body = 'dynamic'; expect(kind(rock)).toBe(RAPIER.ShapeType.ConvexPolyhedron);
  });
});

describe('rocks', () => {
  it('are convex stones of 8 to 12 corners, never flat and without thin faces, all different', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 1000; seed++) {
      const m = shape('rock', seed, [1, 1, 1]), b = bounds(m.V), bad: string[] = [];
      if (m.V.length < 8 || m.V.length > 12 || m.F.length !== 2 * m.V.length - 4 || !isClosed(m) || validate(m).length) bad.push('corners');
      if ([0, 1, 2].some(i => Math.abs(b.max[i] - 0.5) > 1e-9 || Math.abs(b.min[i] + 0.5) > 1e-9) || volume(m) < 0.2) bad.push('flat');
      for (const f of m.F) {
        const [A, B, C] = f.map(i => m.V[i]), n = v3.cross(v3.sub(B, A), v3.sub(C, A)), long = Math.max(v3.dist(A, B), v3.dist(B, C), v3.dist(A, C));
        if (v3.len(n) / long < 0.08) bad.push('thin'); if (m.V.some(v => v3.dot(v3.norm(n), v3.sub(v, A)) > 1e-9)) bad.push('hollow');
      }
      expect(bad, `seed ${seed}`).toEqual([]); seen.add(JSON.stringify(m.V));
    }
    expect(seen.size).toBe(1000);
  });
});

describe('scattered copies', () => {
  it('come down onto a slope of rough ground and stay about where they are', () => {
    const p = newProject('x'), ground = slope(p, 18), o = stone(p, [6.5, 5, 0]);
    p.objects.push(...scatterOf(p, [o.id], { n: 40, width: 7, depth: 4, turn: 180, size: 0.4, seed: 3 })); p.objects = p.objects.filter(x => x !== o);
    const tf = worldTransform(p, ground), top = (v: Vec3) => { const l = quat.rotate(quat.inv(tf.q), v3.sub(v, tf.p)); return l[1]; }, rocks = p.objects.filter(x => x.primitive?.kind === 'rock');
    for (const r of rocks) { const b = boxOf(p, [r.id]), h = Math.min(...r.mesh!.V.map(v => top(v3.add(worldTransform(p, r).p, quat.rotate(worldTransform(p, r).q, v.map((c, i) => c * r.transform.s[i]) as Vec3))))); expect(b.min[1], r.name).toBeGreaterThan(-1e-3); expect(h, r.name).toBeLessThan(0.45); }
    p.agents.push(newAgent('Post', [-5, 1, 0])); p.agents[0].joints.push(newJoint('Post', null, [0, 0, 0]));
    const s = new Sim(p, null, null, { episodeSeconds: 60 }), at = () => [...s.envBodies.values()].map(b => { const t = b.translation(); return [t.x, t.y, t.z] as Vec3; }), first = at();
    for (let i = 0; i < 240; i++) s.step(); const then = at(); for (let i = 0; i < 60; i++) s.step(); const last = at();
    expect(first.filter((a, i) => v3.dist(a, last[i]) > 1).length).toBeLessThan(8); expect(last.every(v => v[1] > 0)).toBe(true); // settled near their place, none fell through
    expect(then.filter((a, i) => v3.dist(a, last[i]) > 0.02).length).toBeLessThan(3); expect([...s.envBodies.values()].filter(b => b.isSleeping()).length).toBeGreaterThan(30); s.dispose();
  }, 20000);
  it('keep their distance while there is room, differ in shape and size, and come out the same for the same number', () => {
    const p = newProject('x'), o = stone(p, [3, 0.105, -2]), how = { n: 30, width: 8, depth: 6, turn: 180, size: 0.5, seed: 9 }, bare = (os: SceneObject[]) => os.map(x => [x.name, x.transform, x.mesh, x.physics.mass]);
    const made = scatterOf(p, [o.id], how), [g, ...rocks] = made, all = { ...p, objects: made }, boxes = rocks.map(r => boxOf(all, [r.id]));
    expect(bare(scatterOf(p, [o.id], how))).toEqual(bare(made)); expect(bare(scatterOf(p, [o.id], { ...how, seed: 10 }))).not.toEqual(bare(made));
    expect(g.type).toBe('group'); expect(rocks.every(r => r.parentId === g.id && hasSeed(r.primitive!.kind))).toBe(true); expect(new Set(rocks.map(r => r.primitive!.seed)).size).toBeGreaterThan(25);
    boxes.forEach((b, i) => { const c = [0, 2].map(k => (b.min[k] + b.max[k]) / 2); expect(Math.abs(c[0] - 3)).toBeLessThan(4.01); expect(Math.abs(c[1] + 2)).toBeLessThan(3.01); expect(b.min[1]).toBeCloseTo(0, 4); for (const d of boxes.slice(0, i)) expect(Math.hypot(c[0] - (d.min[0] + d.max[0]) / 2, c[1] - (d.min[2] + d.max[2]) / 2)).toBeGreaterThan(0.15); });
    for (const r of rocks) { const k = r.transform.s[0]; expect(k).toBeGreaterThan(0.49); expect(k).toBeLessThan(1.51); expect(r.physics.mass / (20 * k ** 3)).toBeCloseTo(1, 2); }
  });
  it('take turns, and are one undo step', () => {
    store.load(newProject('x')); const a = Ops.addPrimitive('cube', [0, 0, 0]), b = Ops.addPrimitive('cylinder', [3, 0, 0]), was = JSON.stringify(store.project.objects);
    store.selection = [a, b].map(o => ({ kind: 'object', id: o.id })); Ops.scatterSelection({ n: 6, width: 20, depth: 20, turn: 45, size: 0, seed: 1 });
    expect(store.project.objects.slice(2).map(o => o.name)).toEqual(['Cube × 6', 'Cube 2', 'Cylinder 3', 'Cube 4', 'Cylinder 5', 'Cube 6', 'Cylinder 7']); expect(store.selection).toHaveLength(6);
    store.undo(); expect(JSON.stringify(store.project.objects)).toBe(was); store.redo(); expect(store.project.objects).toHaveLength(9);
  });
});

describe('dropping', () => {
  it('lands on rough ground, turned or not, without reaching into it', () => {
    for (const angle of [0, 20]) for (let seed = 1; seed <= 8; seed++) {
      const p = newProject('x'); slope(p, angle); const o = stone(p, [4 + seed * 0.5, 6, seed * 0.2 - 1]); o.primitive!.seed = seed; o.mesh = primitiveMesh(o.primitive!); o.transform.p = shifted(p, o.id, [0, -fall(p, o.id), 0]);
      p.agents.push(newAgent('Post', [-5, 1, 0])); p.agents[0].joints.push(newJoint('Post', null, [0, 0, 0])); p.settings.gravity = 0;
      const s = new Sim(p, null, null), y = s.envBodies.get(o.id)!.translation().y; for (let i = 0; i < 30; i++) s.step(); // without gravity only a rock that stands in the ground is pushed away
      expect(Math.abs(s.envBodies.get(o.id)!.translation().y - y), `${angle}° ${seed}`).toBeLessThan(0.02); s.dispose();
      expect(fall(p, o.id)).toBeCloseTo(0, 3);
    }
  });
});

describe('driving over it', () => {
  it('takes a cart with six wheels up a rough slope', () => {
    const p = newProject('x'); slope(p, 15);
    const a = newAgent('Cart', [0, 0.27, 0]), root = newJoint('Body', null, [0, 0, 0]); a.joints.push(root); a.parts.push(Object.assign(newPart(root.id, 'box', [1.1, 0.16, 0.5], [0, 0.1, 0]), { density: 0.3 }));
    const sides = [-0.34, 0.34].map(z => [-0.45, 0, 0.45].map(x => { const w = Object.assign(newJoint('Wheel', root.id, [x, 0, z]), { minAngle: -180, maxAngle: 180, axis: [0, 0, -1], motorStrength: 1500 }); a.joints.push(w); a.parts.push(Object.assign(newPart(w.id, 'cylinder', [0.4, 0.14, 0.4]), { rotation: [90, 0, 0], friction: 1.4, density: 0.6 })); return w.id; }));
    a.actions = sides.map(ids => Object.assign(newAction('jointSpeed', ids), { scale: 1.5 })); p.agents.push(a);
    const s = new Sim(p, null, null, { episodeSeconds: 60 });
    for (let i = 0; i < 780 && s.rootPos()[0] < 10; i++) { const f = quat.rotate(s.bodyQuat(null), [1, 0, 0]), e = Math.max(-1, Math.min(1, 0.6 * s.rootPos()[2] + 1.5 * f[2])); s.manualActions = [1 - 1.6 * Math.max(0, e), 1 - 1.6 * Math.max(0, -e)]; s.step(); }
    const at = s.rootPos(); expect(at[0]).toBeGreaterThan(9.99); expect(at[1]).toBeGreaterThan(2); expect(quat.rotate(s.bodyQuat(null), [0, 1, 0])[1]).toBeGreaterThan(0.8); s.dispose();
  }, 20000);
});
