// A shape with a hollow that things fit through, starts that are turned any way up, and what tells how a target is turned.
import { beforeAll, describe, expect, it } from 'vitest';
import { newPrimitive, newReward, newSensor } from '../src/model/defaults';
import type { Project, Vec3 } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics } from '../src/physics/Sim';
import { quat } from '../src/util/math';
import { cube, looseBody, play } from './scenes';

beforeAll(() => initPhysics());

const letter = (p: Project, at: Vec3, size: Vec3 = [0.8, 1, 0.4]) => { const o = newPrimitive('letterN', at); o.primitive!.size = size; o.transform.s = size.map((v, i) => v / [0.8, 1, 0.4][i]) as Vec3; Object.assign(o.physics, { body: 'dynamic', mass: 2 }); p.objects.push(o); return o; };

describe('a letter with a hollow', () => {
  it('is closed, looks outward everywhere and has two feet', () => {
    const m = newPrimitive('letterN').mesh!, edges = new Map<string, number>(); for (const f of m.F) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = [a, b].sort((x, y) => x - y).join(); edges.set(k, (edges.get(k) ?? 0) + (a < b ? 1 : -1)); });
    expect([...edges.values()].every(n => n === 0)).toBe(true);
    let volume = 0; for (const f of m.F) for (let i = 2; i < f.length; i++) { const [a, b, c] = [m.V[f[0]], m.V[f[i - 1]], m.V[f[i]]]; volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; }
    expect(volume).toBeGreaterThan(0.1); expect(volume).toBeLessThan(0.8 * 0.4 * 0.8);
    expect(new Set(m.V.filter(v => Math.abs(v[1] + 0.5) < 1e-9).map(v => +v[0].toFixed(3))).size).toBe(4);
  });
  it('stands on its feet, has the mass it was given, and lets a bar through its arch but not through its top', () => {
    const run = (y: number) => { const { p } = looseBody([5, 1, 0], 9.81), o = letter(p, [0, 0.5, 0]); const bar = cube(p, [0, y, 3], [0.2, 0.2, 0.2]); bar.physics.body = 'dynamic'; bar.physics.mass = 1;
      return play(p, 1.5, s => { const b = s.envBodies.get(o.id)!, t = s.envBodies.get(bar.id)!; return { mass: b.mass(), up: s.leastUpright(o.id), z: t.translation().z, moved: Math.hypot(b.translation().x, b.translation().z) }; }, { each: (s, i) => { if (i < 45) s.envBodies.get(bar.id)!.setLinvel({ x: 0, y: 0.1, z: -6 }, true); } }); };
    const through = run(0.3), top = run(0.85); expect(through.mass).toBeCloseTo(2); expect(through.up).toBeCloseTo(1, 2); expect(through.moved).toBeLessThan(0.02); expect(through.z).toBeLessThan(-1);
    expect(top.moved > 0.1 || top.up < 0.9).toBe(true);
  });
});

it('“any way up” turns about all axes, differently in every attempt and the same for the same seed', () => {
  const { p } = looseBody([5, 1, 0]), o = letter(p, [0, 3, 0]); o.vary = { tumble: true };
  const up = (seed: number) => play(p, 0.02, s => s.leastUpright(o.id), { sim: { seed } }), all = Array.from({ length: 24 }, (_, i) => up(i + 1));
  expect(up(3)).toBe(up(3)); expect(Math.min(...all)).toBeLessThan(-0.5); expect(Math.max(...all)).toBeGreaterThan(0.5); expect(all.filter(u => Math.abs(u) < 0.5).length).toBeGreaterThan(5);
  expect(deserialize(serialize(p))).toEqual(p);
});

it('a sensor and a formula tell how a target is turned; of a team, the least upright counts', () => {
  const { p, a } = looseBody([0, 1, 0]), A = letter(p, [2, 1, 0]), B = letter(p, [4, 1, 0]); A.team = B.team = 'Letters'; B.transform.r = [0, 0, 90]; a.spawn.r = [0, 90, 0];
  a.sensors.push(Object.assign(newSensor('relativeRotation'), { targetId: B.id }));
  p.rewards = [A.id, B.id, 'team:Letters'].map(targetId => Object.assign(newReward('formula', 1, targetId), { targetId, formula: 'targetUpright' }));
  play(p, 0.5, s => {
    const paid = Object.values(s.breakdown), front = quat.rotate(quat.inv(s.bodyQuat(null)), [0, 1, 0]), up = quat.rotate(quat.inv(s.bodyQuat(null)), [-1, 0, 0]);
    expect(paid[0]).toBeGreaterThan(0.45); expect(paid[1] ?? 0).toBeCloseTo(0, 3); expect(paid[2] ?? 0).toBeCloseTo(0, 3);
    s.sensorValues.forEach((v, i) => expect(v).toBeCloseTo([...up, ...front][i], 3));
  });
});
