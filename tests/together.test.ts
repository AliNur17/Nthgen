// Several agents in one run: who meets whom, what drives the others, what they can point at, and taking things out of the scene.
import { beforeAll, describe, expect, it } from 'vitest';
import { newAction, newAgent, newJoint, newPart, newReward, newSensor, newZone } from '../src/model/defaults';
import type { AgentDef, Project, Vec3 } from '../src/model/types';
import { initPhysics, Sim } from '../src/physics/Sim';
import { brainShape, renameIn, sensorVars } from '../src/agents/AgentIO';
import { createMLP } from '../src/training/NeuralNetwork';
import { rng } from '../src/util/math';
import { arm, cube, looseBody, play } from './scenes';

beforeAll(async () => { await initPhysics(); });

/** A box of 0.4 m that slides on the floor with a forward push and a turn. */
function puck(p: Project, at: Vec3, more: Partial<AgentDef> = {}): AgentDef {
  const a = Object.assign(newAgent('Puck', at), more), root = newJoint('Root', null, [0, 0, 0]);
  a.joints.push(root); a.parts.push(Object.assign(newPart(root.id, 'box', [0.4, 0.4, 0.4]), { friction: 0.2 }));
  a.actions.push(newAction('moveForward', [], 'Go'), newAction('turn', [], 'Turn'));
  p.agents.push(a); return a;
}
/** A floor with one puck, which is the scored agent. */
function floor(gravity = 9.81) {
  const p = looseBody([0, 0.2, 0], gravity).p; p.agents = []; p.settings.groundFriction = 0.2;
  const a = puck(p, [0, 0.2, 0]); p.training.agentId = a.id; return { p, a };
}
/** A body with two arms that lie in each other. */
function crossed(p: Project, at: Vec3, more: Partial<AgentDef> = {}): AgentDef {
  const a = puck(p, at, more);
  for (const n of ['Left', 'Right']) { const j = newJoint(n, a.joints[0].id, [0.3, 0, 0]); a.joints.push(j); a.parts.push(newPart(j.id, 'box', [0.4, 0.1, 0.1], [0.2, 0, 0])); }
  return a;
}
const rule = (p: Project, type: Parameters<typeof newReward>[0], value: number, more = {}) => { const r = Object.assign(newReward(type, value), more); p.rewards.push(r); return r; };

describe('several agents in one run', () => {
  it('an agent that does not join changes nothing, and one that joins is pushed', () => {
    const { p } = floor(), other = puck(p, [1, 0.2, 0]);
    const go = () => play(p, 1.5, s => ({ x: s.rootPos()[0], hits: s.collisions, other: s.others[0]?.rootPos()[0] }), { actions: [1, 0] });
    const alone = go(); expect(alone).toMatchObject({ hits: 0, other: undefined });
    other.joins = 'still'; const both = go();
    expect(both.hits).toBeGreaterThan(0); expect(both.other).toBeGreaterThan(1.3); expect(both.x).toBeLessThan(alone.x); expect(both.other! - both.x).toBeGreaterThan(0.38);
  });

  it('they count for rays, touch and collisions like objects', () => {
    const { p, a } = floor(), other = puck(p, [0.5, 0.2, 0], { joins: 'still' });
    a.sensors.push(Object.assign(newSensor('raycast'), { resolution: 1, angle: 0, range: 4, normalize: false }), newSensor('collision'), newSensor('groundContact')); other.sensors.push(newSensor('collision'));
    play(p, 0.5, s => { expect(s.sensorValues[0]).toBeCloseTo(0.2, 1); expect(s.sensorValues.slice(1)).toEqual([1, 1]); expect(s.others[0].sensorValues).toEqual([1]); expect(new Set(s.contacts(s.rootId()).map(c => c.on))).toEqual(new Set(['ground', other.id])); }, { actions: [1, 0] });
  });

  it('bodies of one agent pass through each other, those of different agents do not', () => {
    const { p } = floor(0), a = crossed(p, [0, 1, 0]); p.agents.splice(0, 1); p.training.agentId = a.id;
    const b = crossed(p, [0.1, 1, 0.42], { joins: 'still' }), c = crossed(p, [0.1, 1, 0.84], { joins: 'still' }), one = puck(p, [0, 1.42, 0.42], { joins: 'still' });
    for (const x of [a, b, c, one]) x.parts.forEach(q => (q.size = q.size.map(v => v * 1.1) as Vec3)); // a little into each other
    play(p, 0.05, s => {
      const [B, C, One] = s.others;
      for (const g of [s, B, C]) expect(g.touching(null, g.agent.id)).toEqual([]);
      expect(s.touches(null, b.id)).toBe(true); expect(B.touches(null, a.id)).toBe(true); expect(B.touches(null, c.id)).toBe(true); expect(C.touches(null, b.id)).toBe(true); expect(One.touches(null, b.id)).toBe(true);
    });
  });

  it('twelve simple agents all meet each other, and the objects on any layer', () => {
    const { p } = floor(0); // a row, pushed from one end against a wall
    const row = Array.from({ length: 12 }, (_, i) => puck(p, [0.45 + i * 0.41, 0.2, 0], { joins: 'still' })), wall = cube(p, [5.7, 0.5, 0]);
    wall.physics.layer = 14; wall.physics.mask = 1 << 15; // meets agents only
    play(p, 3, s => {
      s.others.forEach((g, i) => { expect(g.touches(null, i ? row[i - 1].id : p.agents[0].id)).toBe(true); });
      expect(s.others[11].touches(null, wall.id)).toBe(true); expect(s.others[11].rootPos()[0]).toBeLessThan(5.05);
    }, { actions: [1, 0] });
  });

  it('what does not meet agents lets the others through too', () => {
    const { p } = floor(), other = puck(p, [0, 0.2, 2], { joins: 'formulas' }), wall = cube(p, [1, 0.5, 1], [0.2, 1, 6]);
    wall.physics.mask = 0xffff & ~(1 << 15); other.actions[0].formula = '1';
    play(p, 1.5, s => { expect(s.rootPos()[0]).toBeGreaterThan(1.5); expect(s.others[0].rootPos()[0]).toBeGreaterThan(1.5); }, { actions: [1, 0] });
  });

  it('a formula makes an agent follow a target, and drives the scored agent when it has no brain', () => {
    const { p, a } = floor(), chase = (x: AgentDef, targetId: string) => {
      x.sensors.push(Object.assign(newSensor('relativePosition', 'To it'), { targetId, range: 1 }), newSensor('angularVelocity', 'Turning'), Object.assign(newSensor('velocity', 'Speed'), { local: true }));
      x.actions[0].formula = 'clamp(To_it_x, 0, 1) - 4 * Speed_vx'; x.actions[1].formula = '-2 * To_it_z - 3 * Turning_y';
    };
    const hunter = puck(p, [-3, 0.2, 2], { joins: 'formulas' }), flag = cube(p, [3, 0.5, -3]); flag.physics.collider = 'none';
    chase(hunter, a.id); chase(a, flag.id);
    play(p, 6, s => { expect(s.target(flag.id)!.p).toEqual([3, 0.5, -3]); expect(Math.hypot(s.rootPos()[0] - 3, s.rootPos()[2] + 3)).toBeLessThan(1); const h = s.others[0].rootPos(), me = s.rootPos(); expect(Math.hypot(h[0] - me[0], h[2] - me[2])).toBeLessThan(1.2); });
    hunter.actions[0].formula = 'To_him_x'; expect(() => new Sim(p, null, null)).toThrow(/formula of the action “Go” of Puck cannot be used.*To_him_x/);
    hunter.joins = 'still'; play(p, 1, s => expect(s.others[0].rootPos()[0]).toBeCloseTo(-3, 3));
  });

  it('formulas keep their sensors when these are renamed', () => {
    const { p } = floor(), a = p.agents[0]; a.sensors.push(newSensor('timeRemaining', 'A'), newSensor('timeRemaining', 'B'), newSensor('timeRemaining', 'B'));
    expect(sensorVars(a)).toEqual(['A', 'B', 'B_2']);
    a.actions[0].formula = 'A + max(B, 1) - B_2'; renameIn(a, () => { a.sensors[0].name = 'B'; a.sensors[1].name = 'max'; });
    expect(sensorVars(a)).toEqual(['B', 'max', 'B_2']); expect(a.actions[0].formula).toBe('B + max(max, 1) - B_2');
  });

  it('a saved brain does in company what it does alone', () => {
    const { p, a, j } = arm({ controlMode: 'ai' }, 'jointTarget', 9.81); a.sensors.push(newSensor('jointAngle'), newSensor('jointVelocity'), newSensor('timeRemaining'), Object.assign(newSensor('targetDistance'), { jointId: j.id }));
    a.actions[0].smoothing = 0.3; cube(p, [1, 2, 0]); p.objects[0].physics.collider = 'none'; p.objects.push(newZone('goal', [2, 3, 0]));
    const s = brainShape(a); a.savedBrain = createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(3));
    const trace = (sim: Sim, who: () => Sim) => { const out: number[] = []; for (let i = 0; i < 120; i++) { sim.step(); out.push(who().jointAngle(j.id), ...who().actionValues); } sim.dispose(); return out; };
    const alone = new Sim(p, a.id, a.savedBrain, { episodeSeconds: 5 }), first = trace(alone, () => alone);
    const boss = puck(p, [6, 0.2, 0]); a.joins = 'brain'; p.training.agentId = boss.id;
    const company = new Sim(p, boss.id, null, { episodeSeconds: 5 }); expect(company.others[0].idle).toBeNull();
    const second = trace(company, () => company.others[0]);
    expect(Math.max(...first) - Math.min(...first)).toBeGreaterThan(5); expect(second).toEqual(first);
  });

  it('says why one with a brain stands still', () => {
    const { p } = floor(), other = puck(p, [2, 0.2, 0], { joins: 'brain' });
    play(p, 0.1, s => expect(s.others[0].idle).toMatch(/no saved brain/));
    other.savedBrain = createMLP(['a'], ['b'], [2], 'tanh', rng(1));
    play(p, 1, s => { expect(s.others[0].idle).toMatch(/1 input and 1 output/); expect(s.others[0].rootPos()[0]).toBeCloseTo(2, 3); });
  });

  it('only the scored agent can fail or end the attempt', () => {
    const { p } = floor(); p.settings.ground = false; cube(p, [0, -0.5, 0]);
    const other = puck(p, [3, 0.2, 0], { joins: 'still' }); other.failure.fallHeight = 0.1; p.settings.gravity = 60; // falls beside the block until it is faster than the engine allows
    p.objects.push(Object.assign(newZone('hazard', [3, -2, 0])));
    play(p, 4, s => { expect(s.done).toBe(false); expect(s.reward).toBe(0); expect(s.gone.has(other.id)).toBe(true); });
  });

  it('starts vary with the seed, each agent by its own setting', () => {
    const { p, a } = floor(); puck(p, [2, 0.2, 0], { joins: 'still' }).spawn.jitter = 0.5;
    const at = (seed: number) => { const s = new Sim(p, a.id, null, { seed, jitter: 0 }); const r = [s.rootPos(), s.others[0].rootPos()]; s.dispose(); return r; };
    expect(at(1)).toEqual(at(1)); expect(at(1)[0]).toEqual(at(2)[0]); expect(at(1)[1]).not.toEqual(at(2)[1]); expect(Math.abs(at(2)[1][0] - 2)).toBeLessThanOrEqual(0.5);
  });
});

describe('references', () => {
  it('name objects, zones, agents and the nearest of a team', () => {
    const { p, a } = floor(0), b = puck(p, [3, 0.2, 0], { joins: 'still', team: 'red' }), away = puck(p, [1, 0.2, 0], { team: 'red' });
    const block = cube(p, [0, 1, 6]); block.team = 'red'; const goal = newZone('goal', [0, 0, 9]); p.objects.push(goal); a.team = 'red';
    play(p, 0.1, s => {
      const names = (x: Sim, ref: string | null, from?: Vec3) => x.target(ref, from)?.id ?? null, g = s.others[0];
      expect(names(s, b.id)).toBe(b.id); expect(names(s, block.id)).toBe(block.id); expect(names(s, goal.id)).toBe(goal.id); expect(names(s, null)).toBe(goal.id);
      expect(names(s, 'an id that nothing has')).toBe(goal.id); // as in older versions
      expect(names(s, away.id)).toBeNull(); expect(names(s, 'team:blue')).toBeNull(); // they are not there
      expect(names(s, 'team:red')).toBe(b.id); expect(names(s, 'team:red', [0, 1, 5])).toBe(block.id);
      expect(names(g, a.id)).toBe(a.id); expect(names(g, 'team:red')).toBe(a.id); // never itself
      expect(s.nearestPoint(b.id, s.rootPos())![0]).toBeCloseTo(2.8, 5); expect(s.nearestPoint('team:red', [0, 1, 4])![2]).toBeCloseTo(5.5, 5);
    });
  });
});

describe('taking things out of the scene', () => {
  it('a captured piece is gone: it pays its worth, nothing touches it, and it is no target any more', () => {
    const { p, a } = floor(), first = puck(p, [1, 0.2, 0], { joins: 'formulas', team: 'red', worth: 3 }), last = crossed(p, [3, 0.2, 0], { joins: 'still', team: 'red', worth: 9 });
    const loose = cube(p, [2, 0.2, 0], [0.4, 0.4, 0.4]); loose.physics.body = 'dynamic'; loose.team = 'red'; const crown = cube(p, [0, 1, 0], [0.1, 0.1, 0.1]); crown.parentId = loose.id; crown.physics.body = 'none';
    first.actions[1].formula = '1'; a.sensors.push(newSensor('collision'), Object.assign(newSensor('touch'), { targetId: 'team:red' }));
    rule(p, 'contact', 2, { name: 'Capture', targetId: 'team:red', take: true }); rule(p, 'targetDistance', 1, { name: 'Nearer', targetId: 'team:red' });
    const caught: string[] = [], way: number[] = [];
    play(p, 4, s => {
      expect(caught).toEqual([first.id, loose.id, crown.id, last.id]);
      expect(s.breakdown.Capture).toBeCloseTo(2 * (3 + 1 + 9), 9); // the block has no worth of its own: 1
      expect(s.target('team:red')).toBeNull(); expect(s.target(first.id)).toBeNull(); expect(s.nearestPoint(loose.id, [0, 0, 0])).toBeNull();
      expect(s.rootPos()[0]).toBeGreaterThan(3.5); expect(s.sensorValues).toEqual([0, 0]); expect([...s.objectPairs.values()].every(n => n === 0)).toBe(true);
      expect(Math.min(...way)).toBeGreaterThan(-0.02); // that the next one is further away costs nothing
      expect(s.others[0].actionValues).toEqual([0, 1]); expect(s.others.length).toBe(2);
    }, { actions: [1, 0], each: s => { for (const id of s.gone) if (!caught.includes(id)) caught.push(id); way.push((s.breakdown.Nearer ?? 0) - (way.length ? way.reduce((x, y) => x + y) : 0)); } });
  });

  it('the scored agent is never taken, and others can be the ones that touch', () => {
    const { p, a } = floor(0), other = puck(p, [1, 0.2, 0], { joins: 'formulas' }); other.spawn.r = [0, 180, 0]; other.actions[0].formula = '1';
    rule(p, 'contact', -5, { name: 'Caught', jointId: other.id, targetId: a.id, take: true });
    play(p, 2, s => { expect(s.reward).toBeLessThanOrEqual(-5); expect(s.gone.size).toBe(0); });
  });

  it('touching pays again only after a moment without touch', () => {
    const { p } = floor(), wall = cube(p, [1, 0.5, 0]); rule(p, 'contact', 1, { targetId: wall.id });
    const run = (back: number) => play(p, 4, s => s.reward, { actions: [1, 0], each: s => { const t = s.t % 2; s.manualActions = [t < 1 ? 1 : t < 1 + back ? -1 : 0, 0]; } });
    expect(run(0)).toBe(1); expect(run(0.2)).toBe(2);
  });
});
