import type { RewardRule, Vec3 } from '../model/types';
import { newAction, newAgent, newPart, newPrimitive, newReward, newSensor } from '../model/defaults';
import { primitiveMesh } from '../geometry/MeshData';
import { base, J, type TemplateInfo } from './helpers';

// What is hard: the arm has no wrist. The gripper always points along the forearm, in the upright plane through the base, so a letter
// that lies flat is stood up by gripping it from above and bringing the forearm level before letting go. One whose top points another
// way has to be pushed or put down differently first.
export const letterArm: TemplateInfo = {
  id: 'letter-arm', name: 'Robotic arm: stand the letters up', difficulty: 'Advanced', learns: 'To pick up letters that lie any way up and stand every one on its two feet.',
  controls: '4 actions: base, shoulder, elbow and gripper.', firstChanges: ['Leave only one letter', 'Switch off “Any way up” on the letters', 'Allow a letter to lean more'],
  build: n => {
    const p = base(n, 'letter-arm'), S: Vec3 = [0, 0.24, 0], E: Vec3 = [0.42, 0.24, 0];
    p.meta.description = 'Three hinges move the arm: the base turns, shoulder and elbow bend. Two fingers at the end of the forearm open and close. A letter counts when it leans less than 5° and nothing has touched it for two seconds; the attempt succeeds when all letters do at the same time.';
    const a = newAgent('Robot arm', [0, 0, 0]); a.rootFixed = true; a.spawn.jitter = 0;
    const ORANGE = '#e8792b', DARK = '#2b3038', GREY = '#8a94a6', motor = { motorStrength: 60000, damping: 500 };
    const part = (j: { id: string }, shape: 'box' | 'cylinder', size: Vec3, at: Vec3, color: string, name: string, o = {}) => a.parts.push(Object.assign(newPart(j.id, shape, size, at, color), { name, density: 0.5, friction: 0.6 }, o));
    const lying = { rotation: [90, 0, 0] as Vec3 }; // a drum whose axis is the hinge's
    const root = J(a, 'Foot', null, [0, 0, 0]); part(root, 'cylinder', [0.3, 0.05, 0.3], [0, 0.025, 0], DARK, 'Foot'); part(root, 'cylinder', [0.2, 0.05, 0.2], [0, 0.075, 0], GREY, 'Bearing');
    const yaw = J(a, 'Base', root, [0, 0.1, 0], { ...motor, axis: [0, 1, 0], minAngle: -180, maxAngle: 180 });
    part(yaw, 'cylinder', [0.19, 0.06, 0.19], [0, 0.035, 0], ORANGE, 'Turntable'); for (const s of [1, -1]) part(yaw, 'box', [0.11, 0.15, 0.025], [0, 0.115, 0.068 * s], ORANGE, s > 0 ? 'Left cheek' : 'Right cheek');
    const shoulder = J(a, 'Shoulder', yaw, S, { ...motor, minAngle: -45, maxAngle: 135, restAngle: 80 });
    part(shoulder, 'cylinder', [0.12, 0.17, 0.12], [0, 0, 0], DARK, 'Shoulder hinge', lying); part(shoulder, 'box', [0.36, 0.075, 0.07], [0.21, 0, 0], ORANGE, 'Upper arm');
    const elbow = J(a, 'Elbow', shoulder, E, { ...motor, minAngle: -150, maxAngle: 0, restAngle: -110 });
    part(elbow, 'cylinder', [0.09, 0.12, 0.09], [0, 0, 0], DARK, 'Elbow hinge', lying); part(elbow, 'box', [0.26, 0.055, 0.055], [0.16, 0, 0], ORANGE, 'Forearm');
    // bolted to the end of the forearm; its node lies between the finger tips, so that what is measured from it is measured from there
    const grip = J(a, 'Gripper', elbow, [0.83, S[1], 0], { controlMode: 'stiff' }); part(grip, 'box', [0.03, 0.05, 0.13], [-0.11, 0, 0], DARK, 'Palm');
    const fingers = [1, -1].map(s => {
      const j = J(a, s > 0 ? 'Left finger' : 'Right finger', grip, [0.74, S[1], 0.055 * s], { axis: [0, -s, 0], minAngle: -25, maxAngle: 30, restAngle: 20, motorStrength: 3000, damping: 110 });
      part(j, 'box', [0.11, 0.035, 0.014], [0.055, 0, 0], GREY, `${j.name} pad`, { friction: 1.4 }); return j;
    });
    const speed = (j: { id: string }, name: string, scale: number) => Object.assign(newAction('jointSpeed', [j.id], name), { scale, smoothing: 0.6 });
    a.actions = [speed(yaw, 'Turn the base', 0.3), speed(shoulder, 'Shoulder', 0.25), speed(elbow, 'Elbow', 0.35), Object.assign(newAction('jointTarget', fingers.map(f => f.id), 'Open the gripper'), { smoothing: 0.6 })];

    const SIZE: Vec3 = [0.1, 0.12, 0.05], team = 'Letters', all = `team:${team}`;
    const letters = ([[0.52, 0, '#3e7bfa', [-90, 0, -60]], [0.3, 0.46, '#2fb36d', [35, 50, 160]], [0.3, -0.46, '#e5484d', [0, 40, 90]]] as [number, number, string, Vec3][]).map(([x, z, color, r], i) => {
      const o = newPrimitive('letterN', [x, 0.09, z]); o.name = `Letter ${i + 1}`; o.primitive!.size = SIZE; o.mesh = primitiveMesh(o.primitive!); o.material.color = color; o.team = team; o.transform.r = r;
      Object.assign(o.physics, { body: 'dynamic', mass: 0.15, friction: 0.8, restitution: 0 }); o.vary = { move: [0.06, 0, 0.06], tumble: true }; p.objects.push(o); return o;
    });

    // what the gripper has nearest: where it is, and which way its top and front point
    const near = (type: 'relativePosition' | 'relativeRotation', name: string) => Object.assign(newSensor(type, name), { jointId: grip.id, targetId: all, range: 0.4 });
    a.sensors = [near('relativePosition', 'Nearest letter'), near('relativeRotation', 'How it is turned'), ...[yaw, shoulder, elbow].map(j => Object.assign(newSensor('jointAngle', `${j.name} angle`), { jointId: j.id })),
      ...fingers.map(f => Object.assign(newSensor('touch', `${f.name} touches`), { jointId: f.id, targetId: all }))];
    a.brain.hidden = []; p.agents.push(a);

    const rule = (type: RewardRule['type'], value: number, name: string, more: Partial<RewardRule>) => { const r = Object.assign(newReward(type, value, name), more); p.rewards.push(r); return r; };
    const UP = 0.99619; // the cosine of 5°
    rule('formula', -15, 'Gripper nears a letter', { targetId: all, jointId: grip.id, formula: 'min(gap, 0.6)', change: true });
    const between = rule('condition', 3, 'A letter between the open fingers', { targetId: all, jointId: grip.id, formula: 'gap < 0.015' });
    for (const f of fingers) rule('formula', 3, `${f.name} touches a letter`, { targetId: all, jointId: f.id, formula: 'touch', change: true, after: between.id });
    for (const o of letters) {
      const on = { targetId: o.id }, met = rule('condition', 1, `Reaches ${o.name}`, { ...on, formula: 'touch' }); // how it falls at the start earns nothing
      rule('condition', 5, `Grips ${o.name}`, { ...on, formula: 'held * (lift > 0.01)', hold: 0.2, after: met.id });
      rule('formula', 10, `${o.name} turns upright`, { ...on, formula: 'targetUpright', change: true, after: met.id });
      const up = rule('condition', 15, `${o.name} stands`, { ...on, formula: `(targetUpright > ${UP}) * (touch == 0)`, hold: 2, after: met.id });
      rule('formula', 20, `${o.name} is knocked over again`, { ...on, formula: 'min(targetUpright, 0.99)', change: true, after: up.id });
      rule('formula', -2, `${o.name} is dropped`, { ...on, formula: '(held == 0) * max(0, targetSpeed - 0.5)', after: met.id });
    }
    for (const j of [shoulder, elbow]) rule('contact', -1, `${j.name} bumps into something`, { jointId: j.id });
    rule('energy', -0.01, 'Moves no more than needed', {});
    rule('condition', 60, 'Every letter stands', { targetId: all, formula: `(targetUpright > ${UP}) * (touch == 0)`, hold: 2, ends: 'success' });
    Object.assign(p.training, { agentId: a.id, episodeSeconds: 20, populationSize: 96, generations: 60, mutationAmount: 1, randomizeSpawn: true });
    p.editor.camera = { p: [1.25, 0.85, 1.05], target: [0.22, 0.18, 0] };
    return p;
  },
};
