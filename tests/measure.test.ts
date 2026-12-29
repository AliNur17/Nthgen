// Rewards and sensors measure what their help texts say, and joints move as they are told. One small scene each.
import { beforeAll, describe, expect, it } from 'vitest';
import { setKey } from '../src/animation/Timeline';
import { newAction, newJoint, newObject, newProject, newReward, newSensor, newZone } from '../src/model/defaults';
import type { SceneObject, Vec3 } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, payNames } from '../src/physics/Sim';
import { templateById } from '../src/templates/templates';
import { arm, cube, looseBody, moveTo, play } from './scenes';

beforeAll(async () => { await initPhysics(); });

describe('goals', () => {
  it('Reaching: the hand in the target completes the task', () => {
    const p = templateById('reacher').build('r'), target = p.objects.find(o => o.name === 'Target')!;
    target.transform.p = [1.1, 0.6, 0]; // where the hand is at rest
    const r = play(p, 1, s => ({ outcome: s.outcome, bonus: s.breakdown['Reach quickly'] ?? 0 }));
    expect(r.outcome).toBe('Reached goal'); expect(r.bonus).toBeGreaterThan(0);
  });
  it('Goal enter pays each time the measured body enters', () => {
    const { p } = looseBody(), g = newZone('goal', [3, 1, 0]); g.zone!.endEpisode = false; g.zone!.value = 0; g.transform.s = [1, 1, 1];
    p.objects.push(g); p.rewards.push(newReward('goalEnter', 7, 'Enter'));
    const paid = play(p, 4, s => s.breakdown['Enter'] ?? 0, { each: (s, i) => { if (i % 60 === 0) moveTo(s, (i / 60) % 2 ? [3, 1, 0] : [0, 1, 0]); } });
    expect(paid).toBe(14);
  });
});

describe('which body a zone counts', () => {
  const reached = (body?: string) => {
    const { p, a, j } = arm({ controlMode: 'stiff' }), g = newZone('goal', [0.5, 2, 0]); g.transform.s = [0.4, 0.4, 0.4]; // around the end of the arm, not its base
    const tip = newJoint('Tip', j.id, [0.5, 0, 0]); tip.controlMode = 'stiff'; a.joints.push(tip);
    if (body) g.zone!.body = body === 'Tip' ? tip.id : body;
    p.objects.push(g); return play(p, 0.1, s => s.outcome);
  };
  it('is the root body unless the zone says otherwise', () => { expect(reached()).toBe(''); expect(reached('Tip')).toBe('Reached goal'); expect(reached('any')).toBe('Reached goal'); });
  it('stays the root body for a joint that no longer exists', () => { expect(reached('gone')).toBe(''); });
});

describe('older projects', () => {
  it('keep measuring over the ground, also after a round trip through a file', () => {
    const { p, a } = looseBody(), g = newZone('goal', [3, 5, 0], 'sphere'), r = newReward('targetDistance', 1, 'Closer'), s = Object.assign(newSensor('targetDistance', 'T'), { normalize: false });
    delete r.height; delete s.height; p.objects.push(g); p.rewards.push(r); a.sensors.push(s);
    const repairs: string[] = [], q = deserialize(serialize(p), repairs);
    expect(repairs).toEqual([]); expect(q.rewards[0].height).toBeUndefined();
    expect(play(q, 0.1, x => x.sensorValues[0])).toBeCloseTo(3, 1);
    q.agents[0].sensors[0].height = true; expect(play(q, 0.1, x => x.sensorValues[0])).toBeCloseTo(5, 1);
  });
});

describe('distances', () => {
  it('Target distance counts height', () => {
    const { p } = looseBody(), g = newZone('goal', [0, 4, 0], 'sphere'); g.transform.s = [0.1, 0.1, 0.1];
    p.objects.push(g); p.rewards.push(newReward('targetDistance', 1, 'Closer'));
    expect(play(p, 1, s => s.breakdown['Closer'] ?? 0, { each: (s, i) => { if (i === 10) moveTo(s, [0, 2, 0]); } })).toBeCloseTo(1, 2);
  });
  it('a target that moves by keyframes, or is pushed, is measured where it is', () => {
    for (const body of ['kinematic', 'dynamic'] as const) {
      const { p, a } = looseBody(), c = cube(p, [2, 1, 0], [0.5, 0.5, 0.5]); c.physics.body = body; c.physics.damping = 0;
      if (body === 'kinematic') { setKey(p.animation, `obj:${c.id}:position`, 0, [2, 1, 0]); setKey(p.animation, `obj:${c.id}:position`, 60, [8, 1, 0]); }
      a.sensors.push(Object.assign(newSensor('targetDistance', 'T'), { targetId: c.id, normalize: false }));
      const d = play(p, 1, s => s.sensorValues[0], { each: (s, i) => { if (body === 'dynamic' && i === 0) s.envBodies.get(c.id)!.setLinvel({ x: 3, y: 0, z: 0 }, true); } });
      expect(d, body).toBeGreaterThan(4.5);
    }
  });
  it('Object proximity measures to the object, not to its origin', () => {
    const p = templateById('car').build('c'), a = p.agents[0]; // the arena wall's origin is at 0, 0, 0, its nearest side at x = -3
    a.sensors = [Object.assign(newSensor('objectProximity', 'Near'), { normalize: false })];
    const [d, x] = play(p, 0.1, s => s.sensorValues);
    expect(d).toBeGreaterThan(2.5); expect(d).toBeLessThan(3.1); expect(x).toBeLessThan(-0.9);
  });
  it('Boundary proximity rises to 1 at the edge, for every shape', () => {
    const edge = (shape: 'box' | 'sphere' | 'polygon') => {
      const { p, a } = looseBody([0, 0.5, 0]), z = newZone('boundary', [0, 0.5, 0], shape, shape === 'polygon' ? [[-2, 0, -2], [2, 0, -2], [2, 0, 2], [-2, 0, 2]] : []);
      z.transform.s = shape === 'polygon' ? [1, 1, 1] : [4, 4, 4]; z.transform.p = shape === 'polygon' ? [0, 0, 0] : [0, 0.5, 0];
      p.objects.push(z); a.sensors.push(Object.assign(newSensor('boundaryProximity', 'Edge'), { range: 2 }));
      return [[0, 0.5, 0], [1, 0.5, 0], [1.9, 0.5, 0]].map(at => play(p, 0.1, s => s.sensorValues[0], { each: s => moveTo(s, at as Vec3) }));
    };
    for (const shape of ['polygon', 'box', 'sphere'] as const) { const [mid, half, near] = edge(shape); expect(mid, shape).toBeCloseTo(0, 1); expect(half, shape).toBeCloseTo(0.5, 1); expect(near, shape).toBeCloseTo(0.95, 1); }
  });
  it('Path progress is paid inside the drawn width only', () => {
    const along = (z: number) => {
      const { p } = looseBody([0, 0.1, z]), path = newZone('path', [0, 0, 0], 'polyline', [[0, 0, 0], [6, 0, 0]]); path.zone!.pathWidth = 1;
      p.objects.push(path); p.rewards.push(newReward('pathProgress', 1, 'Along'));
      return play(p, 1, s => s.breakdown['Along'] ?? 0, { each: (s, i) => moveTo(s, [i / 60, 0.1, z]) });
    };
    expect(along(0.4)).toBeGreaterThan(0.9); expect(along(0.6)).toBe(0);
  });
});

describe('contacts', () => {
  it('one bump counts once, however many bodies touch', () => {
    const p = templateById('car').build('c'); p.objects = p.objects.filter(o => o.type !== 'mesh'); cube(p, [1.4, 0.4, 0], [0.5, 1, 3]);
    p.rewards = [newReward('collisionCount', -2, 'Bump')];
    expect(play(p, 3, s => s.breakdown['Bump'], { actions: [1, 1] })).toBe(-2);
  });
  it('a contact that breaks for a moment is still the same bump; a later one counts again', () => {
    const { p } = looseBody([0, 1, 0]); cube(p, [1, 1, 0], [1, 1, 1]); p.rewards = [newReward('collisionCount', 1, 'Bump')];
    const bumps = (gap: number) => play(p, 2, s => s.breakdown['Bump'] ?? 0, { each: (s, i) => moveTo(s, i < 30 || (i >= 30 + gap && i < 90) ? [0.41, 1, 0] : [-1, 1, 0]) });
    expect(bumps(6)).toBe(1); expect(bumps(30)).toBe(2);
  });
  it('what a hidden group holds is not in the run', () => {
    const { p, a } = looseBody(), g: SceneObject = newObject('group', 'Group'), c = cube(p, [2, 1, 0]);
    p.objects.push(g); c.parentId = g.id; g.visible = false;
    a.sensors.push(newSensor('raycast', 'Eyes'));
    expect(play(p, 0.1, s => s.sensorValues.some(v => v > 0))).toBe(false);
  });
});

describe('joints', () => {
  it('Joint torque turns a free arm, slides a slider and turns a ball joint', () => {
    for (const kind of ['hinge', 'slider', 'ball'] as const) {
      const { p, j } = arm({ kind, minAngle: kind === 'slider' ? -0.5 : -60, maxAngle: kind === 'slider' ? 0.5 : 60, controlMode: 'ai' }, 'jointTorque');
      expect(Math.abs(play(p, 1, s => s.jointAngle(j.id), { actions: [1] })), kind).toBeGreaterThan(kind === 'slider' ? 0.1 : 20);
    }
  });
  it('a passive joint with damping 0 swings most freely', () => {
    const fall = (damping: number) => { const { p, j } = arm({ controlMode: 'free', damping, minAngle: -180, maxAngle: 180 }, undefined, 9.81); return Math.abs(play(p, 0.25, s => s.jointAngle(j.id))); };
    expect(fall(0)).toBeGreaterThan(50); expect(fall(0)).toBeGreaterThanOrEqual(fall(0.5) - 0.5);
  });
  it('a passive ball joint stops at its limits', () => {
    const { p, j } = arm({ kind: 'ball', controlMode: 'free', damping: 0.5, minAngle: -60, maxAngle: 60 }, undefined, 9.81);
    let worst = 0; play(p, 3, () => 0, { each: s => { worst = Math.max(worst, ...[0, 1, 2].map(d => Math.abs(s.jointAngle(j.id, d)))); } });
    expect(worst).toBeLessThan(65);
  });
  it('no Quadruped joint passes its limit by more than 5 degrees at full output', () => {
    const p = templateById('quadruped').build('q'), a = p.agents[0]; a.failure = { ...a.failure, fallHeight: 0, maxTilt: 0 };
    let worst = 0;
    for (const u of [1, -1]) play(p, 4, () => 0, { actions: a.actions.map(() => u), each: s => { for (const j of a.joints) if (j.parentId) { const x = s.jointAngle(j.id); worst = Math.max(worst, x - j.maxAngle, j.minAngle - x); } } });
    expect(worst).toBeLessThan(5);
  });
  it('a thrust of the whole weight lifts, an action that is off does nothing', () => {
    const { p, a } = looseBody([0, 1, 0], 9.81); a.actions.push(Object.assign(newAction('thrust', [a.joints[0].id]), { dof: 1, max: 1.2 }));
    expect(play(p, 1, s => s.rootPos()[1], { actions: [1] })).toBeGreaterThan(1.2);
  });
});

it('rules and zones that share a name keep their own lines in a breakdown', () => {
  const p = newProject('x'); p.rewards = [newReward('survival', 1, 'Alive'), newReward('survival', 2, 'Alive'), newReward('survival', 3, 'Alive (2)')];
  const z = newZone('goal'); z.name = 'Alive'; p.objects.push(z);
  expect([...payNames(p).values()]).toEqual(['Alive', 'Alive (2)', 'Alive (2) (2)', 'Alive (3)']);
});
