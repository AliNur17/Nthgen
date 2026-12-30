import type { AgentDef, JointDef, Vec3 } from '../model/types';
import { newAction, newAgent, newPart, newPrimitive, newReward, newSensor, newZone } from '../model/defaults';
import { scatterOf } from '../scene/Arrange';
import { base, J, type TemplateInfo } from './helpers';

const SLOPE = 18, RISE = Math.tan(SLOPE * Math.PI / 180), FOOT = 0.7; // degrees; meters gained per meter; where the slope begins

/** Four legs with a hip and a knee each, a light body and big feet that grip. It is built standing with bent knees. */
function climber(): AgentDef {
  const a = newAgent('Climber', [0, 0.56, 0]), leg = 0.32, bend = 40 * Math.PI / 180, down = Math.cos(bend) * leg, back = Math.sin(bend) * leg;
  const part = (j: JointDef, shape: 'box' | 'capsule' | 'sphere', size: Vec3, at: Vec3, color: string, name: string, o = {}) => a.parts.push(Object.assign(newPart(j.id, shape, size, at, color), { name }, o));
  const root = J(a, 'Body', null, [0, 0, 0]);
  part(root, 'box', [0.76, 0.12, 0.5], [0, 0, 0], '#ff9f43', 'Body', { density: 0.2 });
  part(root, 'box', [0.14, 0.1, 0.18], [0.43, 0.03, 0], '#39424e', 'Head', { density: 0.2 });
  for (const [x, end] of [[0.34, 'Front'], [-0.34, 'Back']] as const) for (const [z, side] of [[-0.35, 'left'], [0.35, 'right']] as const) {
    const hip = J(a, `${end} ${side} hip`, root, [x, 0, z], { ...(x > 0 ? { minAngle: -10, maxAngle: 40 } : { minAngle: -40, maxAngle: 10 }), motorStrength: 4000, damping: 130 });
    part(hip, 'capsule', [0.07, leg + 0.07, 0.07], [-back / 2, -down / 2, 0], '#39424e', hip.name + ' thigh', { density: 0.6, rotation: [0, 0, -40] });
    const knee = J(a, `${end} ${side} knee`, hip, [x - back, -down, z], { minAngle: -5, maxAngle: 75, motorStrength: 4000, damping: 130 });
    part(knee, 'capsule', [0.055, leg + 0.055, 0.055], [back / 2, -down / 2, 0], '#ff9f43', knee.name + ' shin', { density: 0.6, rotation: [0, 0, 40] });
    part(knee, 'sphere', [0.12, 0.12, 0.12], [back, -down, 0], '#22272e', `${end} ${side} foot`, { density: 0.4, friction: 2 });
  }
  return a;
}

export const roughClimb: TemplateInfo = {
  id: 'rough-climb', name: 'Rough terrain climb', difficulty: 'Advanced', learns: 'To climb a slope of loose rock and steep ledges to the goal at the top.',
  controls: '6 actions: the hips, two that stand across from each other at a time, and four knees.', firstChanges: ['Scatter more or bigger stones', 'Make the ledges higher', 'Make the slope steeper'],
  build: n => {
    const p = base(n, 'rough-climb'); p.settings.solverIterations = 2;
    const solid = (name: string, at: Vec3, size: Vec3, color: string, kind: 'cube' | 'terrain' | 'rock' = 'cube') => { const o = newPrimitive(kind, at, size.map((v, i) => v / newPrimitive(kind).primitive!.size[i]) as Vec3); o.name = name; o.material.color = color; o.physics.friction = 1; p.objects.push(o); return o; };
    const up = (x: number) => (x - FOOT) * RISE;
    const slope = solid('Slope', [3.2, up(3.2) - 0.1, 0], [6, 0.2, 5.4], '#8b7a66', 'terrain'); slope.transform.r = [0, 0, SLOPE];
    for (const [i, x] of [2.2, 3.9].entries()) solid(`Ledge ${i + 1}`, [x + 0.45, up(x) - 0.03, 0], [0.9, 0.2, 5.4], '#6f6254').vary = { move: [0.05, 0, 0] };
    solid('Plateau', [6.55, 0.78, 0], [2.1, 1.56, 5.4], '#8b7a66');
    const stone = solid('Stone', [3, up(3) + 0.3, 0], [0.14, 0.1, 0.14], '#a89985', 'rock'); Object.assign(stone.physics, { body: 'dynamic', mass: 1.2, damping: 0.5 }); stone.vary = { move: [0.05, 0, 0.15], turn: 90 };
    p.objects.push(...scatterOf(p, [stone.id], { n: 19, width: 4, depth: 2.4, turn: 180, size: 0.45, seed: 3 }));
    const goal = newZone('goal', [6.3, 2.1, 0]); goal.transform.s = [1, 1.1, 5]; p.objects.push(goal);
    const edge = newZone('boundary', [3, 2, 0]); edge.name = 'Edge of the slope'; edge.transform.s = [9, 4.4, 5.2]; edge.material.opacity = 0.04; p.objects.push(edge);

    const a = climber(); a.spawn.jitter = 0.15;
    // legs across from each other swing together, as in a trot; each knee is on its own, which is also how it steers
    const [frontLeft, , frontRight, , backLeft, , backRight] = a.joints.slice(1).map(j => j.id), move = (ids: string[], name: string) => Object.assign(newAction('jointTarget', ids, name), { smoothing: 0.7 });
    a.actions = [move([frontLeft, backRight], 'Hips front left and back right'), move([frontRight, backLeft], 'Hips front right and back left'), ...a.joints.filter(j => j.name.endsWith('knee')).map(j => move([j.id], j.name))];
    a.sensors = [newSensor('rotation', 'Body tilt'), Object.assign(newSensor('angularVelocity', 'Body turning'), { range: 5 }), newSensor('groundContact', 'Feet'),
      Object.assign(newSensor('relativePosition', 'Goal'), { targetId: goal.id, range: 1 }), Object.assign(newSensor('clock', 'Rhythm'), { range: 0.36 })];
    a.failure = { ...a.failure, maxTilt: 75 };
    a.brain.hidden = [];
    p.agents.push(a);
    p.rewards = [Object.assign(newReward('targetDistance', 5, 'Nearer to the goal'), { targetId: goal.id }), newReward('completionTime', 10, 'Reach it soon'), newReward('energy', -0.01, 'Energy use'),
      // standing still teaches nothing: who is slower than a walk gives its time to the next one. The goal is 5.8 m away, so no one who could still arrive is stopped
      Object.assign(newReward('condition', -1, 'Falls behind'), { formula: 'x < 0.3 * (t - 2)', hold: 0.5, ends: 'failure' as const })];
    Object.assign(p.training, { agentId: a.id, episodeSeconds: 16, populationSize: 48, generations: 60, mutationAmount: 1, randomizeSpawn: true, attempts: 4 }); // several attempts each: the stones make a single one a matter of luck
    p.editor.camera = { p: [-1.6, 2.1, 3.4], target: [0.9, 0.7, 0] };
    return p;
  },
};
