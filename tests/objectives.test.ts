// Rules that are met: contacts, conditions and stages; what their formulas can ask; new conditions in every attempt; and the sensors that go with them.
import { beforeAll, describe, expect, it } from 'vitest';
import { newJoint, newPart, newReward, newSensor, newZone } from '../src/model/defaults';
import type { JointDef, Project, RewardRule, SensorDef, Vec3 } from '../src/model/types';
import { initPhysics, Sim } from '../src/physics/Sim';
import { RULE_VARS } from '../src/rewards/Expr';
import { quat, v3 } from '../src/util/math';
import { cube, looseBody, moveTo, play } from './scenes';

beforeAll(async () => { await initPhysics(); });

const rule = (p: Project, type: RewardRule['type'], more: Partial<RewardRule> = {}) => { const r = Object.assign(newReward(type, 1), more); p.rewards.push(r); return r; };
/** The value of a formula after every step: a rule that pays it, taken apart again. */
const values = (p: Project, formula: string, more: Partial<RewardRule> = {}) => { const r = rule(p, 'formula', { name: formula, formula, value: 60, ...more }); let sum = 0; const out: number[] = []; return { out, each: (s: Sim) => { const now = s.breakdown[r.name] ?? 0; out.push(now - sum); sum = now; } }; };

describe('conditions and stages', () => {
  const up = (s: Sim) => moveTo(s, [0, s.t < 1 ? 1 : s.t < 1.5 ? 3 : s.t < 2 ? 1 : 3, 0]); // high for half a second, then for good

  it('a condition pays once, when it has held for long enough in a row', () => {
    const { p } = looseBody(); const r = rule(p, 'condition', { value: 5, formula: 'height > 2', hold: 0.8 }); let at = 0;
    play(p, 4, s => { expect(s.reward).toBe(5); expect(s.done).toBe(false); expect(s.met.has(r.id)).toBe(true); expect(at).toBeCloseTo(2.8, 1); }, { each: s => { if (!at && s.reward) at = s.t; if (s.t > 1.2 && s.t < 1.4) expect(s.lasting(r.id)).toBeCloseTo(s.t - 1.02, 1); up(s); } });
  });

  it('stages count in their order, one per step, whatever the order of the list', () => {
    const { p } = looseBody();
    const c = rule(p, 'condition', { name: 'C', formula: 't > 0' }), b = rule(p, 'condition', { name: 'B', formula: 'height > 2' }), a = rule(p, 'condition', { name: 'A', formula: 'x > 1' });
    b.after = a.id; c.after = b.id; const pay = rule(p, 'survival', { name: 'Then', after: c.id }); void pay;
    const met: string[][] = [];
    const run = (path: Vec3[]) => { met.length = 0; play(p, path.length / 60, s => s.reward, { each: (s, i) => { met.push([a, b, c].filter(r => s.met.has(r.id)).map(r => r.name)); if (path[i + 1]) moveTo(s, path[i + 1]); } }); };
    run([[0, 1, 0], [0, 3, 0], [0, 3, 0], [2, 1, 0], [2, 1, 0], [2, 1, 0]]); expect(met.at(-1)).toEqual(['A']); // high too early does not count
    run([[0, 1, 0], [2, 3, 0], [2, 3, 0], [2, 3, 0], [2, 3, 0]]); expect(met).toEqual([[], ['A'], ['A', 'B'], ['A', 'B', 'C'], ['A', 'B', 'C']]);
    expect(play(p, 0.1, s => s.breakdown.Then, { each: s => moveTo(s, [2, 3, 0]) })).toBeCloseTo((6 - 4) / 60, 9);
  });

  it('being met can end the attempt either way, under the name of the rule', () => {
    const { p } = looseBody(); const r = rule(p, 'condition', { name: 'Timed out', formula: 'height > 2', value: 3 }); rule(p, 'completionTime', { value: 10 });
    const end = () => play(p, 3, s => ({ done: s.done, outcome: s.outcome, success: s.success, survived: s.survived, time: s.breakdown.completionTime, goal: s.events.some(e => e.kind === 'goal'), t: s.t }), { each: up });
    expect(end()).toMatchObject({ done: false });
    r.ends = 'success'; const won = end(); expect(won).toMatchObject({ done: true, outcome: 'Timed out', success: true, survived: true, goal: true }); expect(won.time).toBeCloseTo(10 * (1 - won.t / 4), 9);
    r.ends = 'failure'; expect(end()).toMatchObject({ done: true, outcome: 'Timed out', success: false, survived: false, time: undefined });
    const wall = cube(p, [1, 1, 0]); wall.physics.friction = 0; p.rewards = [Object.assign(newReward('contact', 2), { name: 'Hit it', targetId: wall.id, ends: 'success' })];
    expect(play(p, 2, s => [s.outcome, s.success, s.reward], { each: s => { if (s.steps === 5) s.rootBody().setLinvel({ x: 2, y: 0, z: 0 }, true); } })).toEqual(['Hit it', true, 2]);
  });

  it('paying for change gives the difference between end and start, from when the rule counts', () => {
    const { p } = looseBody(); const first = rule(p, 'condition', { formula: 't > 0.5', value: 0 }); rule(p, 'formula', { name: 'Way', formula: 'x', value: 2, change: true }); rule(p, 'formula', { name: 'Later', formula: 'x', change: true, after: first.id }); const from: number[] = [];
    play(p, 1, s => { expect(s.breakdown.Way).toBeCloseTo(2 * s.rootPos()[0], 4); expect(s.breakdown.Later).toBeCloseTo(s.rootPos()[0] - from[1], 4); }, { each: s => { if (s.met.has(first.id)) from.push(s.rootPos()[0]); if (s.steps === 1) s.rootBody().setLinvel({ x: 3, y: 0, z: 0 }, true); } });
  });

  it('objects can touch objects: moved by keys, loose or fixed', () => {
    const { p } = looseBody([0, 1, 9]), a = cube(p, [0, 1, 0]), b = cube(p, [3, 1, 0]); a.physics.body = 'kinematic';
    p.animation.tracks.push({ id: 't', target: `obj:${a.id}:position`, locked: false, keys: [{ frame: 0, value: [0, 1, 0], interp: 'linear' }, { frame: 60, value: [2.05, 1, 0], interp: 'linear' }] });
    rule(p, 'contact', { jointId: a.id, targetId: b.id });
    for (const body of ['kinematic', 'dynamic', 'static'] as const) { b.physics.body = body; expect(play(p, 1, s => s.reward), body).toBe(0); expect(play(p, 2.5, s => s.reward), body).toBe(1); }
  });
});

describe('what formulas of rules can ask', () => {
  it('a gripper lifts a block: touch, held, lift, gap', () => {
    const { p, a } = looseBody([0, 0.6, 0], 9.81); a.rootFixed = true;
    const slide = (name: string, parent: string, at: Vec3, more: Partial<JointDef>, size: Vec3) => { const j = Object.assign(newJoint(name, parent, at), { kind: 'slider', minAngle: 0, ...more }); a.joints.push(j); a.parts.push(newPart(j.id, 'box', size)); return j; };
    const lift = slide('Lift', a.joints[0].id, [0, -0.4, 0], { axis: [0, 1, 0], maxAngle: 0.35, motorStrength: 300, damping: 34 }, [0.06, 0.04, 0.3]);
    const jaws = [1, -1].map(s => slide('Jaw' + s, lift.id, [0, -0.5, s * 0.07], { axis: [0, 0, -s], maxAngle: 0.08, motorStrength: 1000, damping: 63 }, [0.05, 0.14, 0.02]));
    const block = cube(p, [0, 0.03, 0], [0.06, 0.06, 0.06]); block.physics.body = 'dynamic'; block.physics.mass = 0.3; block.name = 'Block';
    const it = Object.fromEntries(['touch', 'held', 'lift', 'gap', 'targetHeight', 'targetSpeed'].map(f => [f, values(p, f, { targetId: block.id, jointId: f === 'gap' || f === 'touch' ? jaws[0].id : null })]));
    rule(p, 'condition', { name: 'Lifted', formula: 'held * (lift > 0.2)', hold: 1, targetId: block.id, ends: 'success' });
    const at = (t: number, f: string) => it[f].out[Math.round(t * 60) - 1];
    play(p, 5, s => {
      expect([at(0.4, 'touch'), at(0.4, 'held')]).toEqual([0, 0]); expect(at(0.4, 'gap')).toBeCloseTo(Math.hypot(0.04, 0.04), 3);
      expect(at(1.4, 'touch')).toBeCloseTo(1, 9); expect(at(1.4, 'held')).toBeCloseTo(0, 9); // gripped, but it still stands on the floor
      expect(at(3, 'held')).toBeCloseTo(1, 9); expect(at(3, 'lift')).toBeGreaterThan(0.25); expect(at(3, 'targetHeight') - at(3, 'lift')).toBeCloseTo(0.03, 2); expect(Math.max(...it.targetSpeed.out)).toBeGreaterThan(0.2);
      expect(s.outcome).toBe('Lifted'); expect(s.success).toBe(true); expect(s.t).toBeGreaterThan(3); expect(s.t).toBeLessThan(4);
    }, { each: s => { const shut = s.t > 0.5 ? 0.08 : 0; s.manualJoints = { [lift.id]: [s.t > 1.5 ? Math.min(0.3, (s.t - 1.5) * 0.3) : 0], [jaws[0].id]: [shut], [jaws[1].id]: [shut] }; for (const f in it) it[f].each(s); } });
  });

  it('counts full turns of a thrown box in the air, to a thousandth of a turn', () => {
    const { p, a } = looseBody([0, 1, 0], 9.81); a.parts[0].size = [0.6, 0.2, 0.3];
    const names = ['turnX', 'turnZ', 'airTurnX', 'air', 'spin'], it = names.map(n => values(p, n)); let last = quat.id(), sum = 0, best = 0, flight = 0;
    rule(p, 'condition', { name: 'Flip', formula: 'abs(airTurnX) > 0.95' });
    play(p, 3, s => {
      const [turnX, turnZ, airTurnX, air, spin] = it.map(x => x.out);
      const top = airTurnX.indexOf(Math.max(...airTurnX)); expect(best).toBeGreaterThan(1.2); expect(airTurnX[top]).toBeCloseTo(best, 3); // against the angle of the pose
      expect(Math.max(...turnX)).toBeGreaterThan(1.2); expect(Math.max(...turnZ.map(Math.abs))).toBeLessThan(0.2); expect(Math.max(...air)).toBeCloseTo(flight, 1); expect(spin[60]).toBeGreaterThan(6);
      expect([airTurnX.at(-1), air.at(-1)]).toEqual([0, 0]); expect(turnX.at(-1)).toBeGreaterThan(1); expect(s.breakdown.Flip).toBe(1); // landed
    }, { each: s => {
      it.forEach(x => x.each(s));
      if (s.steps === 30) { s.rootBody().setLinvel({ x: 0, y: 6, z: 0 }, true); s.rootBody().setAngvel({ x: 7, y: 0, z: 0 }, true); s.rootBody().setTranslation({ x: 0, y: 0.5, z: 0 }, true); s.rootBody().setRotation({ x: 0, y: 0, z: 0, w: 1 }, true); last = quat.id(); }
      const q = s.bodyQuat(null), d = quat.twist(quat.mul(quat.inv(last), q), [1, 0, 0]); last = q; if (s.standing() || s.steps <= 30) { if (sum > best) { best = sum; flight = s.t - 0.5; } sum = 0; } else sum += d / (2 * Math.PI);
    } });
  });

  it('a missing target makes no comparison true, and every name in the list is known', () => {
    const { p } = looseBody(); const a = rule(p, 'condition', { formula: 'dist < 1' }), b = rule(p, 'condition', { formula: 'gap < 1', targetId: 'team:none' }), c = rule(p, 'condition', { formula: 'targetHeight >= 0', targetId: 'team:none' }), d = rule(p, 'condition', { formula: 'gap != 0', targetId: 'team:none' });
    play(p, 0.2, s => { for (const r of [a, b, c, d]) expect(s.met.has(r.id)).toBe(false); });
    const goal = newZone('goal', [3, 1, 0]); goal.zone!.endEpisode = false; p.objects.push(goal); p.rewards = []; const gap = values(p, 'gap', { targetId: goal.id });
    play(p, 0.1, () => expect(gap.out.at(-1)).toBeCloseTo(2, 9), { each: gap.each }); // to the side of the zone
    for (const name of Object.keys(RULE_VARS)) { p.rewards = []; const x = values(p, `${name} * 0 + 1`, { targetId: goal.id }); play(p, 0.1, () => expect(x.out.at(-1), name).toBeCloseTo(1, 9), { each: x.each }); }
  });

  it('a rule can measure an object, and ask whether it is in a zone', () => {
    const { p } = looseBody([0, 1, 5]), ball = cube(p, [0, 0.5, 0], [0.2, 0.2, 0.2]), zone = newZone('reward', [2, 0.5, 0]); ball.physics.body = 'dynamic'; ball.physics.friction = 0; p.objects.push(zone);
    const r = rule(p, 'condition', { formula: 'gap == 0', jointId: ball.id, targetId: zone.id, ends: 'success' }); void r;
    play(p, 3, s => { expect(s.success).toBe(true); expect(s.bodyPos(ball.id)[0]).toBeCloseTo(1, 1); }, { each: s => { if (s.steps === 1) s.envBodies.get(ball.id)!.setLinvel({ x: 1, y: 0, z: 0 }, true); } });
  });
});

describe('new conditions in every attempt', () => {
  it('objects and zones stand elsewhere for another seed, with everything inside them', () => {
    const { p } = looseBody([0, 1, 9]), top = cube(p, [0, 1, 0]), child = cube(p, [0, 1, 0], [0.2, 0.2, 0.2]), zone = newZone('goal', [5, 0, 0]), still = cube(p, [8, 1, 0]), loose = cube(p, [-5, 1, 0]);
    top.name = 'Top'; loose.name = 'Loose'; child.parentId = top.id; child.transform.p = [2, 0, 0]; top.vary = { move: [1, 0, 0.5], turn: 30 }; zone.vary = { move: [2, 0, 0] }; p.objects.push(zone); loose.physics.body = 'dynamic'; loose.vary = { mass: 0.5, move: [0, 0, 1] };
    const at = (seed: number) => { const s = new Sim(p, null, null, { seed }), env = s.envTransforms(), r = { top: env.get(top.id)!, child: env.get(child.id)!, zone: env.get(zone.id)!, tf: s.zones[0].tf.p, still: env.get(still.id), loose: env.get(loose.id)!, mass: s.envBodies.get(loose.id)!.mass(), hit: s.nearestPoint(top.id, [0, 9, 0])!, start: s.rootPos() }; s.dispose(); return r; };
    const one = at(1), two = at(2); expect(at(1)).toEqual(one);
    for (const k of ['top', 'child', 'zone', 'loose', 'mass'] as const) expect(two[k], k).not.toEqual(one[k]);
    for (const s of [one, two]) {
      expect(s.still).toBeUndefined(); expect(s.start).toEqual([0, 1, 9]); expect(s.tf).toEqual(s.zone.p); expect(s.top.p[1]).toBe(1); expect(s.zone.p[2]).toBe(0); expect(s.hit[1]).toBeCloseTo(1.5, 5);
      expect(Math.abs(s.top.p[0])).toBeLessThanOrEqual(1); expect(Math.abs(s.top.p[2])).toBeLessThanOrEqual(0.5); expect(Math.abs(quat.toEulerDeg(s.top.q)[1])).toBeLessThanOrEqual(30); expect(s.mass).toBeGreaterThanOrEqual(0.5); expect(s.mass).toBeLessThanOrEqual(1.5);
      v3.add(s.top.p, quat.rotate(s.top.q, [2, 0, 0])).forEach((x, i) => expect(s.child.p[i]).toBeCloseTo(x, 9)); // the child keeps its place in its parent
    }
    p.objects.reverse(); expect(at(1)).toEqual(one); // the order of the list does not matter
  });

  it('what varies is followed by keys, and a pose that does not change is not copied', () => {
    const { p } = looseBody([0, 1, 9]), lift = cube(p, [0, 1, 0]); lift.physics.body = 'kinematic'; lift.vary = { move: [1, 0, 0] };
    p.animation.tracks.push({ id: 't', target: `obj:${lift.id}:position`, locked: false, keys: [{ frame: 0, value: [0, 1, 0], interp: 'linear' }, { frame: 15, value: [0, 3, 0], interp: 'linear' }] });
    play(p, 1, s => { const a = s.envTransforms().get(lift.id)!; expect(a.p[0]).not.toBe(0); expect(Math.abs(a.p[0])).toBeLessThanOrEqual(1); expect(a.p[1]).toBeCloseTo(3, 5); s.step(); expect(s.envTransforms().get(lift.id)).toBe(a); });
  });
});

describe('sensors in the axes of the body', () => {
  it('give what was worked out by hand', () => {
    const { p, a } = looseBody(); a.spawn.r = [0, 90, 0]; const block = cube(p, [0, 1, -4]); // turned a quarter: its X axis is the world's −Z
    const read = (type: SensorDef['type'], more: Partial<SensorDef> = {}) => { a.sensors = [Object.assign(newSensor(type), more)]; const s = new Sim(p, null, null); s.rootBody().setAngvel({ x: 0, y: 0, z: 2 }, true); s.rootBody().setLinvel({ x: 0, y: 0, z: -3 }, true); s.step(); const v = s.sensorValues; s.dispose(); return v; };
    const near = (v: number[], w: number[], digits = 1) => { expect(v.length).toBe(w.length); v.forEach((x, i) => expect(x).toBeCloseTo(w[i], digits)); };
    near(read('angularVelocity', { normalize: false }), [-2, 0, 0]); near(read('angularVelocity', { range: 4 }), [-0.5, 0, 0]); near(read('angularVelocity', { range: 1 }), [-1, 0, 0]);
    near(read('velocity', { normalize: false }), [0, 0, -3]); near(read('velocity', { local: true, normalize: false }), [3, 0, 0]); near(read('velocity', { local: true, range: 10 }), [0.3, 0, 0], 2); near(read('velocity', { range: 10 }), [0, 0, -0.6], 2);
    near(read('relativePosition', { targetId: block.id, normalize: false }), [3.95, 0, 0]); near(read('relativePosition', { targetId: block.id, range: 10 }), [0.395, 0, 0], 2); near(read('relativePosition', { targetId: block.id, range: 3 }), [1, 0, 0], 2); near(read('relativePosition'), [0, 0, 0], 9);
    near(read('airflow', { normalize: false }), [-3, 0, 0]); near(read('airflow', { range: 6 }), [-0.5, 0, 0], 2);
    a.spawn.r = [0, 45, 0]; near(read('relativePosition', { targetId: block.id, range: 1 }), [Math.SQRT1_2, 0, -Math.SQRT1_2]); // shortened, not cut: it still points at the block
  });

  it('touch tells what is touched', () => {
    const { p, a } = looseBody([0, 0.1, 0], 9.81), wall = cube(p, [2, 0.5, 0]), far = cube(p, [0, 0.5, 5]);
    a.sensors = [null, wall.id, far.id].map(targetId => Object.assign(newSensor('touch'), { targetId }));
    play(p, 0.3, s => { expect(s.sensorValues).toEqual([1, 0, 0]); moveTo(s, [1.4, 0.1, 0]); s.step(); s.step(); expect(s.sensorValues).toEqual([1, 1, 0]); moveTo(s, [0, 2, 0]); s.step(); s.step(); expect(s.sensorValues).toEqual([0, 0, 0]); });
  });
});
