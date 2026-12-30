import type { Vec3 } from '../model/types';
import { newAction, newAgent, newPart, newPrimitive, newReward, newSensor } from '../model/defaults';
import { base, J, type TemplateInfo } from './helpers';

export const pickAndLift: TemplateInfo = {
  id: 'pick-and-lift', name: 'Pick and lift', difficulty: 'Intermediate', learns: 'To pick the orange block off the floor with a gripper and hold it up.',
  controls: '4 actions: shoulder, elbow, up and down, and a pair of jaws.', firstChanges: ['Move the orange block farther away', 'Make it heavier or more slippery', 'Let the blocks vary more from attempt to attempt'],
  build: n => {
    const p = base(n, 'pick-and-lift');
    p.meta.description = 'The orange block lies somewhere else in every attempt, among others. Held means: touched by two bodies of the arm and by nothing else. The hard part is the order: the jaws must stay open on the way down, close only around the block, and hold while the arm rises.';
    // the kind of arm that packs boxes: two links that turn level, and a gripper that slides up and down at the end
    const S: Vec3 = [0, 0, 0], E: Vec3 = [0.28, 0.06, -0.2], G: Vec3 = [0.52, -0.24, 0];
    const a = newAgent('Robot arm', [0, 0.54, 0]); a.rootFixed = true; a.spawn.jitter = 0.02;
    const motor = { motorStrength: 1000, damping: 63 }, limb = '#e8edf3', dark = '#39424e', part = (j: { id: string }, shape: 'box' | 'cylinder', size: Vec3, at: Vec3, color: string, name: string, o = {}) => a.parts.push(Object.assign(newPart(j.id, shape, size, at, color), { name }, o));
    const link = (j: { id: string }, from: Vec3, to: Vec3, name: string) => part(j, 'box', [Math.hypot(to[0] - from[0], to[2] - from[2]) + 0.09, 0.06, 0.09], [(to[0] - from[0]) / 2, 0, (to[2] - from[2]) / 2], limb, name, { density: 0.4, rotation: [0, Math.atan2(from[2] - to[2], to[0] - from[0]) * 180 / Math.PI, 0] });
    const root = J(a, 'Base', null, S);
    part(root, 'cylinder', [0.34, 0.06, 0.34], [0, -0.51, 0], dark, 'Foot'); part(root, 'cylinder', [0.16, 0.45, 0.16], [0, -0.255, 0], '#5b6678', 'Column');
    const shoulder = J(a, 'Shoulder', root, S, { ...motor, axis: [0, 1, 0], minAngle: -45, maxAngle: 45 }); link(shoulder, S, E, 'Upper arm');
    const elbow = J(a, 'Elbow', shoulder, E, { ...motor, axis: [0, 1, 0], minAngle: -60, maxAngle: 60 }); link(elbow, E, G, 'Forearm');
    // its node lies between the tips of the jaws, so that what is measured from the gripper is measured from there; the tips can go
    // a little below the middle of the block, so that going down too far shows as distance
    const lift = J(a, 'Gripper', elbow, G, { motorStrength: 5000, damping: 140, kind: 'slider', axis: [0, 1, 0], minAngle: -0.28, maxAngle: 0.14 });
    part(lift, 'cylinder', [0.045, 0.56, 0.045], [0, 0.41, 0], '#8a94a6', 'Rod'); part(lift, 'box', [0.05, 0.05, 0.22], [0, 0.11, 0], dark, 'Palm', { density: 0.4 });
    const jaws = [1, -1].map(s => {
      const j = J(a, s > 0 ? 'Left jaw' : 'Right jaw', lift, [G[0], G[1] + 0.05, s * 0.08], { kind: 'slider', axis: [0, 0, -s], minAngle: 0, maxAngle: 0.08, motorStrength: 3000, damping: 110 });
      part(j, 'box', [0.05, 0.12, 0.02], S, '#ffb84d', j.name, { friction: 1.2 }); return j;
    });
    // by speed: the arm stands still where the gripper is right, so the brain only has to turn what it sees into a direction
    const speed = (j: { id: string; name: string }, name: string, scale: number) => Object.assign(newAction('jointSpeed', [j.id], name), { scale, smoothing: 0.7 });
    a.actions = [speed(shoulder, 'Shoulder', 0.3), speed(elbow, 'Elbow', 0.5), speed(lift, 'Up and down', 0.5), Object.assign(newAction('jointTarget', jaws.map(j => j.id), 'Jaws'), { smoothing: 0.9 })];

    const block = (name: string, at: Vec3, size: Vec3, color: string, mass: number, vary: { move: Vec3; turn: number }) => {
      const o = newPrimitive('cube', [at[0], size[1] / 2, at[2]], size); o.name = name; o.material.color = color; o.vary = vary;
      Object.assign(o.physics, { body: 'dynamic', mass, friction: 1 }); p.objects.push(o); return o;
    };
    const target = block('Orange block', [0.52, 0, 0], [0.06, 0.08, 0.06], '#ff7a1a', 0.3, { move: [0.1, 0, 0.1], turn: 20 });
    ([[0.3, -0.2], [0.38, 0.26], [0.58, -0.26], [0.68, 0.25], [0.77, -0.1], [0.79, 0.09]] as const).forEach(([x, z], i) =>
      block(`Block ${i + 1}`, [x, 0, z], [0.06, [0.05, 0.08, 0.06][i % 3], [0.06, 0.05, 0.08][i % 3]], ['#7d8ea3', '#9fb3c8', '#617d98'][i % 3], 0.2, { move: [0.03, 0, 0.03], turn: 45 }));

    const to = (name: string, from: string, range: number) => Object.assign(newSensor('relativePosition', name), { jointId: from, targetId: target.id, range });
    a.sensors = [to('Block from gripper', lift.id, 0.25), ...jaws.map(j => Object.assign(newSensor('touch', `${j.name} touches`), { jointId: j.id, targetId: target.id }))];
    a.brain.hidden = [];
    p.agents.push(a);
    const about = { jointId: lift.id, targetId: target.id };
    const between = Object.assign(newReward('condition', 5, 'Block between the open jaws'), about, { formula: 'gap < 0.01' });
    p.rewards = [
      Object.assign(newReward('targetDistance', 20, 'Gripper nears the block'), about), between,
      ...jaws.map(j => Object.assign(newReward('formula', -40, `${j.name} closes on the block`), { jointId: j.id, targetId: target.id, formula: 'gap', change: true, after: between.id })),
      Object.assign(newReward('formula', 60, 'Block rises in the grip'), { targetId: target.id, formula: 'min(lift, 0.3) * held', change: true }),
      Object.assign(newReward('condition', 20, 'Held up'), { targetId: target.id, formula: '(lift > 0.25) * held', hold: 1, ends: 'success' as const }),
      newReward('completionTime', 5, 'Hold it up soon'),
    ];
    Object.assign(p.training, { agentId: a.id, episodeSeconds: 8, populationSize: 128, generations: 40, mutationAmount: 1, randomizeSpawn: true }); // many brains and large changes: rising in the grip is one jump away from pressing down
    p.editor.camera = { p: [1.7, 1.2, 1.6], target: [0.35, 0.3, 0] };
    return p;
  },
};
