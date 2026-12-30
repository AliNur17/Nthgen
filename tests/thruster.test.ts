// The thruster: a push in newtons on any body, with or without a mount, that may also turn the body against its spin.
import { beforeAll, describe, expect, it } from 'vitest';
import { newAction, newAgent, newJoint, newPart, newProject } from '../src/model/defaults';
import type { ActionDef, Vec3 } from '../src/model/types';
import { Sim, initPhysics } from '../src/physics/Sim';
import { clamp, quat, v3 } from '../src/util/math';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { looseBody, play } from './scenes';

beforeAll(() => initPhysics());

const DT = 1 / 60;
/** What one step of a thruster does to a loose 0.2 m cube, as a force (N) and a torque (N·m) on its middle. */
function pushOf(more: Partial<ActionDef>, u = 1, turn: Vec3 = [0, 0, 0]) {
  const { p, a } = looseBody([0, 3, 0]); a.spawn.r = turn; a.actions.push(Object.assign(newAction('thrust', [a.joints[0].id]), { min: -1, max: 1, ...more }));
  return play(p, DT, s => {
    const b = s.rootBody(), I = b.principalInertia(), w = quat.rotate(quat.inv(s.bodyQuat(null)), [b.angvel().x, b.angvel().y, b.angvel().z]); // a cube: the same about every axis
    return { force: v3.mul(s.bodyVel(null), b.mass() / DT), torque: v3.mul(w, I.x / DT), weight: b.mass() * 9.81 };
  }, { actions: [u] });
}
// damping takes a little off within the one step
const near = (a: Vec3, b: Vec3) => a.forEach((x, i) => expect(Math.abs(x - b[i])).toBeLessThan(0.005 * Math.max(1, v3.len(b))));

describe('the force of a thruster', () => {
  it('is its own in newtons, and the weight of the agent when it has none', () => {
    near(pushOf({ dof: 1, maxForce: 12 }).force, [0, 12, 0]); near(pushOf({ dof: 1, maxForce: 12 }, -0.5).force, [0, -6, 0]);
    near(pushOf({ dof: 0, maxForce: 12 }, 1, [0, 90, 0]).force, [0, 0, -12]); // along the body's own axis
    const old = pushOf({ dof: 1 }); near(old.force, [0, old.weight, 0]); near(old.torque, [0, 0, 0]);
    expect(pushOf({ dof: 1, maxForce: 0 }).force).toEqual([0, 0, 0]);
  });
  it('twists the body when it is mounted off its middle', () => {
    near(pushOf({ dof: 1, maxForce: 2, mount: [0.1, 0, 0] }).torque, [0, 0, 0.2]);
    near(pushOf({ dof: 1, maxForce: 2, mount: [0, 0, 0.1] }).torque, [-0.2, 0, 0]);
  });
  it('turns the body about the axis of the push by its reaction, the other way with the other sign or a push backwards', () => {
    for (const dof of [0, 1, 2]) { const want: Vec3 = [0, 0, 0]; want[dof] = 0.1; near(pushOf({ dof, maxForce: 2, reaction: 0.05 }).torque, want); }
    near(pushOf({ dof: 1, maxForce: 2, reaction: -0.05 }).torque, [0, -0.1, 0]); near(pushOf({ dof: 1, maxForce: 2, reaction: 0.05 }, -1).torque, [0, -0.1, 0]);
    near(pushOf({ dof: 1, maxForce: 2, reaction: 0.05 }, 1, [0, 0, 90]).torque, [0, 0.1, 0]); // in the body's own axes, however it lies
  });
  it('works on a body at the end of a joint, and is saved', () => {
    const { p, a } = looseBody([0, 3, 0]), tip = Object.assign(newJoint('Tip', a.joints[0].id, [0.5, 0, 0]), { controlMode: 'stiff' as const });
    a.joints.push(tip); a.parts.push(newPart(tip.id, 'box', [0.1, 0.1, 0.1])); a.actions.push(Object.assign(newAction('thrust', [tip.id]), { dof: 1, maxForce: 3, reaction: 0.2 }));
    const back = deserialize(serialize(p)); expect(back.agents[0].actions[0]).toMatchObject({ maxForce: 3, reaction: 0.2 });
    const v = play(back, 0.2, s => ({ up: [...s.bodies.values()].reduce((sum, b) => sum + b.mass() * b.linvel().y, 0), roll: s.rootBody().angvel().z }), { actions: [1] });
    expect(v.up).toBeGreaterThan(3 * 0.2 * 0.97); expect(v.up).toBeLessThanOrEqual(3 * 0.2 * 1.001); expect(v.roll).toBeGreaterThan(0.1);
  });
});

/** A frame with four rotors at its corners. Neighbours spin against each other. */
function rotorcraft() {
  const p = newProject('Any scene'), a = newAgent('Craft', [0, 2, 0]), r = newJoint('Frame', null, [0, 0, 0]);
  a.joints.push(r); a.parts.push(Object.assign(newPart(r.id, 'box', [0.24, 0.06, 0.24]), { density: 0.23 }));
  const spots = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([x, z], i) => ({ x, z, spin: i % 2 ? -1 : 1 }));
  for (const s of spots) a.actions.push(Object.assign(newAction('thrust', [r.id], `Rotor ${s.x} ${s.z}`), { dof: 1, min: 0, max: 1, maxForce: 5, reaction: 0.03 * s.spin, mount: [s.x * 0.15, 0.03, s.z * 0.15] }));
  p.agents.push(a); p.training.agentId = a.id;
  /** Holds a height and a heading by hand: every rotor gets its share of lift, tilt and turn. */
  const steer = (s: Sim, high: number, yaw: number) => {
    const q = s.bodyQuat(null), inv = quat.inv(q), up = quat.rotate(inv, [0, 1, 0]), w0 = s.rootBody().angvel(), w = quat.rotate(inv, [w0.x, w0.y, w0.z]), m = s.rootBody().mass(), v = quat.rotate(inv, s.bodyVel(null)), f = quat.rotate(q, [1, 0, 0]);
    const lift = m * (9.81 + 4 * (high - s.rootPos()[1]) - 3 * s.bodyVel(null)[1]) / 4, turn = 0.05 * (Math.atan2(-f[2], f[0]) - yaw) + 0.05 * w[1];
    const tx = 0.6 * up[2] - 0.1 * w[0] - 0.06 * v[2], tz = -0.6 * up[0] - 0.1 * w[2] + 0.06 * v[0];
    s.manualActions = spots.map(({ x, z, spin }) => clamp((lift + (-tx * z + tz * x) / 0.6 - turn * spin / 0.12) / 5, 0, 1) * 2 - 1);
  };
  return { p, a, steer };
}

describe('four rotors on one frame', () => {
  it('hover in place, and turn about the vertical by their reaction alone', () => {
    const { p, steer } = rotorcraft();
    const at = play(p, 8, s => ({ p: s.rootPos(), f: quat.rotate(s.bodyQuat(null), [1, 0, 0]), up: quat.rotate(s.bodyQuat(null), [0, 1, 0])[1], m: s.rootBody().mass() }), { each: (s, i) => steer(s, 2, i < 60 ? 0 : Math.PI / 2) });
    expect(at.m).toBeGreaterThan(0.7); expect(at.m).toBeLessThan(1.1);
    expect(Math.hypot(at.p[0], at.p[2])).toBeLessThan(0.05); expect(Math.abs(at.p[1] - 2)).toBeLessThan(0.02); expect(at.up).toBeGreaterThan(0.999);
    expect(at.f[2]).toBeLessThan(-0.99); // a quarter turn to the left
  });
  it('do not turn when nothing twists them', () => {
    const { p, a, steer } = rotorcraft(); for (const x of a.actions) delete x.reaction;
    expect(play(p, 5, s => Math.abs(quat.rotate(s.bodyQuat(null), [1, 0, 0])[2]), { each: s => steer(s, 2, Math.PI / 2) })).toBeLessThan(0.01);
  });
  it('drift with the wind when nobody steers against it, and stay upright in its gusts', () => {
    const { p, steer } = rotorcraft(); p.settings.air = { wind: [6, 0, 0], gust: 2, period: 3, turbulence: 0.7, scale: 4, dust: 0, color: '#ffffff' };
    const { x, up } = play(p, 6, s => ({ x: s.rootPos()[0], up: quat.rotate(s.bodyQuat(null), [0, 1, 0])[1] }), { each: s => steer(s, 2, 0) });
    expect(x).toBeGreaterThan(0.5); expect(up).toBeGreaterThan(0.8);
  });
});
