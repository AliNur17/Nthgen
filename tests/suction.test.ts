// Curved ramps, suction fans, propellant that runs out, and damage: each in a scene of its own.
import { beforeAll, describe, expect, it } from 'vitest';
import { newAction, newPrimitive, newReward, newSensor } from '../src/model/defaults';
import type { ActionDef } from '../src/model/types';
import { primitiveMesh } from '../src/geometry/MeshData';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics } from '../src/physics/Sim';
import { cube, looseBody, play } from './scenes';

beforeAll(() => initPhysics());

const G = 9.81;
function box(type: ActionDef['type'], more: Partial<ActionDef>, gravity = 0) {
  const x = looseBody([0, 1, 0], gravity), act = Object.assign(newAction(type, [x.a.joints[0].id]), more); x.a.actions.push(act); x.p.settings.ground = false; return { ...x, act };
}
/** Output for "all of it" from an action that runs from 0 to 1. */
const FULL = 1;

describe('a curved ramp', () => {
  it('starts level at its lowest point and ends upside down, half as wide as high', () => {
    const o = newPrimitive('curve'); Object.assign(o.primitive!, { size: [10.4, 20.8, 6], segments: 60 }); const m = primitiveMesh(o.primitive!), inner = m.V.filter(v => Math.abs(Math.hypot(v[0] + 5.2, v[1]) - 10) < 0.02);
    expect(inner).toHaveLength(2 * 61); expect(Math.min(...inner.map(v => v[1]))).toBeCloseTo(-10); expect(Math.max(...inner.map(v => v[1]))).toBeCloseTo(10);
    const edges = new Map<string, number>(); for (const f of m.F) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = [a, b].sort((x, y) => x - y).join(); edges.set(k, (edges.get(k) ?? 0) + (a < b ? 1 : -1)); });
    expect([...edges.values()].every(n => n === 0)).toBe(true); // closed, and every face looks outward
  });
  it('is felt when it is touched, as other shapes are', () => {
    const { p } = looseBody([0, 0.3, 0], G); const o = newPrimitive('curve'); o.transform.p = [0.84, 2, 0]; p.objects.push(o); p.settings.ground = false;
    let felt = 0, points = 0; play(p, 1, () => 0, { each: s => { felt += +s.touches(null, o.id); for (const c of s.touching(null, o.id)) { points++; expect(Math.abs(Math.hypot(c.p[0] + 0.2, c.p[1] - 2) - 2)).toBeLessThan(0.03); } } });
    expect(felt).toBeGreaterThan(20); expect(points).toBeGreaterThan(20);
  });
});

describe('suction', () => {
  /** A box just under a ceiling, with a fan on its underside turned toward it. */
  const hang = (more: Partial<ActionDef>, u = FULL, gap = 0.02) => {
    const { p, a } = box('suction', { reach: 0.4, ...more }, G); a.spawn.r = [180, 0, 0]; cube(p, [0, 1.1 + gap + 0.5, 0]);
    return play(p, 1, s => s.rootPos()[1], { actions: [u] });
  };
  it('holds a body on a ceiling when it is stronger than the weight, and not when weaker, off, or out of reach', () => {
    expect(hang({ maxForce: 200 })).toBeGreaterThan(0.95);
    for (const y of [hang({ maxForce: 40 }), hang({ maxForce: 200 }, -1), hang({ maxForce: 200 }, FULL, 0.5)]) expect(y).toBeLessThan(0);
  });
  it('pulls a loose thing as hard as it is pulled itself', () => {
    const { p } = box('suction', { maxForce: 5 }), o = cube(p, [0, 0.75, 0], [0.2, 0.2, 0.2]); o.physics.body = 'dynamic'; o.physics.mass = 8;
    play(p, 0.1, s => { const b = s.envBodies.get(o.id)!, r = s.rootBody(); expect(b.linvel().y).toBeGreaterThan(0.01); expect(b.linvel().y * b.mass()).toBeCloseTo(-r.linvel().y * r.mass(), 1); }, { actions: [FULL] });
  });
});

it('a thruster stops when its propellant is used up, and only then', () => {
  const speed = (propellant?: number) => { const { p, a } = box('thrust', { dof: 1, min: 0, maxForce: 100, ...(propellant ? { propellant } : {}) }); a.sensors.push(newSensor('propellant')); return play(p, 1, s => [s.rootBody().linvel().y * s.rootBody().mass(), s.sensorValues[0]], { actions: [FULL] }); };
  const [J, left] = speed(40), [free, full] = speed();
  expect(J).toBeGreaterThan(37); expect(J).toBeLessThan(40.5); expect(left).toBeCloseTo(0); expect(free).toBeGreaterThan(90); expect(full).toBe(1);
});

it('an action with a dead zone ignores small outputs and still reaches its full strength', () => {
  const speed = (u: number, deadZone?: number) => { const { p } = box('thrust', { dof: 1, maxForce: 10, ...(deadZone ? { deadZone } : {}) }); return play(p, 0.5, s => s.rootBody().linvel().y, { actions: [u] }); };
  expect(speed(0.3, 0.4)).toBe(0); expect(speed(-0.4, 0.4)).toBeCloseTo(0); expect(speed(1, 0.4)).toBeCloseTo(speed(1)); expect(speed(-0.7, 0.4)).toBeCloseTo(speed(-0.5)); expect(speed(0.3)).toBeGreaterThan(0);
});

describe('damage', () => {
  const drop = (from: number, toughness?: number) => {
    const { p, a } = looseBody([0, from, 0], G); if (toughness) a.failure.toughness = toughness; a.sensors.push(newSensor('damage')); p.rewards = [Object.assign(newReward('formula', -1), { formula: 'damage', change: true })];
    return play(p, 3, s => ({ damage: s.damage, outcome: s.outcome, felt: s.sensorValues[0], paid: s.reward }));
  };
  it('comes from hitting something hard, and wrecks what stops from more than it can stand', () => {
    expect(drop(0.15, 6).damage).toBe(0); expect(drop(5, 6).outcome).toBe('Wrecked');
    const some = drop(1, 6); expect(some.damage).toBeGreaterThan(0.1); expect(some.damage).toBeLessThan(0.9); expect(some.felt).toBe(some.damage); expect(some.paid).toBeCloseTo(-some.damage);
    expect(drop(5)).toMatchObject({ damage: 0, outcome: '' }); // nothing breaks unless it is asked for
  });
  it('does not come from falling, or from the pushes the agent gives itself', () => {
    const { p, a } = box('thrust', { dof: 1, maxForce: 2000 }, G); a.failure.toughness = 1; expect(play(p, 1, s => s.damage, { actions: [1] })).toBe(0); expect(play(p, 1, s => s.damage, { actions: [0] })).toBe(0);
  });
  it('weakens what the agent does', () => {
    const { p } = box('thrust', { dof: 1, maxForce: 10 }), v = (damage: number) => play(p, 0.5, s => s.rootBody().linvel().y, { actions: [1], each: s => { s.damage = damage; } });
    expect(v(0.5) / v(0)).toBeCloseTo(0.5, 1);
  });
});

it('the settings are saved, and wrong ones are repaired', () => {
  const { p, a, act } = box('suction', { reach: 0.6, maxForce: 50 }), t = Object.assign(newAction('thrust', act.jointIds), { propellant: 9 }), o = newPrimitive('curve'); a.actions.push(t); a.failure.toughness = 7; o.primitive!.arc = 120; p.objects.push(o);
  expect(deserialize(serialize(p))).toEqual(p);
  const bad = JSON.parse(serialize(p)); const A = bad.agents ? bad : bad.project; A.agents[0].actions[0].reach = 'far'; A.agents[0].actions[1].propellant = -3; A.agents[0].failure.toughness = 0; A.objects[0].primitive.arc = 9999;
  const q = deserialize(JSON.stringify(bad)); expect([q.agents[0].actions[0].reach, q.agents[0].actions[1].propellant, q.agents[0].failure.toughness]).toEqual([undefined, undefined, undefined]); expect(q.objects[0].primitive!.arc).toBeLessThanOrEqual(330);
});
