import type { AgentDef, JointDef, RewardRule, Vec3 } from '../model/types';
import { newAction, newAgent, newObject, newPart, newPrimitive, newReward, newSensor, startSize } from '../model/defaults';
import { base, J, type TemplateInfo } from './helpers';

const TOP = 0.05; // the track lies this high over the floor

/** Two seats, no roof, four driven wheels on springs, and a thruster at each end that pushes up or down. */
function roadster(): AgentDef {
  const a = newAgent('Roadster', [0, TOP + 0.26, 0]), body = J(a, 'Body', null, [0, 0, 0]);
  const part = (name: string, size: Vec3, at: Vec3, color: string, density = 0.02, tilt = 0) => a.parts.push(Object.assign(newPart(body.id, 'box', size, at, color), { name, density, friction: 0.4, rotation: [0, 0, tilt] as Vec3 }));
  part('Floor', [1.7, 0.14, 0.62], [0, 0.01, 0], '#c62f2b', 0.1);
  part('Battery', [0.6, 0.1, 0.5], [0, 0, 0], '#2b2f36', 0.8); // the heavy part sits in the middle, so that the car turns easily
  part('Bonnet', [0.6, 0.1, 0.58], [0.53, 0.12, 0], '#e23b36', 0.05, -6);
  part('Boot', [0.42, 0.12, 0.58], [-0.62, 0.13, 0], '#e23b36', 0.05, 4);
  part('Windscreen', [0.02, 0.2, 0.54], [0.22, 0.25, 0], '#a9d8f2', 0.02, 28);
  for (const [side, s] of [['left', 1], ['right', -1]] as const) {
    part(`Door ${side}`, [0.78, 0.14, 0.05], [-0.1, 0.14, 0.28 * s], '#c62f2b');
    part(`Seat ${side}`, [0.24, 0.06, 0.2], [-0.16, 0.11, 0.13 * s], '#2b2f36');
    part(`Seat back ${side}`, [0.06, 0.26, 0.2], [-0.33, 0.2, 0.13 * s], '#2b2f36', 0.02, 12);
    part(`Lamp ${side}`, [0.04, 0.05, 0.1], [0.84, 0.09, 0.2 * s], '#fff3c4');
  }
  const wheels: JointDef[] = [];
  for (const [name, x, z] of [['front left', 0.57, 0.4], ['front right', 0.57, -0.4], ['rear left', -0.57, 0.4], ['rear right', -0.57, -0.4]] as const) {
    // a slider without keyframes is held at rest by its motor alone: a spring. Without springs the car bounces off the ground and rolls over.
    const spring = J(a, `Spring ${name}`, body, [x, -0.06, z], { kind: 'slider', axis: [0, 1, 0], minAngle: -0.1, maxAngle: 0.1, restAngle: -0.04, motorStrength: 400, damping: 18, controlMode: 'timeline' });
    a.parts.push(Object.assign(newPart(spring.id, 'box', [0.08, 0.08, 0.08], [0, 0, -0.3 * z], '#7b8494'), { name: `Hub ${name}`, density: 2 }));
    const w = J(a, `Wheel ${name}`, spring, [x, -0.06, z], { minAngle: -180, maxAngle: 180, motorStrength: 40, damping: 1, axis: [0, 0, -1] }); // -Z: a positive speed rolls forward
    a.parts.push(Object.assign(newPart(w.id, 'cylinder', [0.4, 0.14, 0.4], [0, 0, 0], '#23262c'), { name: `Tire ${name}`, rotation: [90, 0, 0] as Vec3, friction: 0.9, density: 0.5 }));
    a.parts.push(Object.assign(newPart(w.id, 'box', [0.26, 0.05, 0.15], [0, 0, 0], '#d5dbe3'), { name: `Spoke ${name}`, density: 0.02 }));
    wheels.push(w);
  }
  // both together push with less than the weight of the car (800 N): they turn it, but cannot make it fly
  const thruster = (name: string, x: number) => Object.assign(newAction('thrust', [body.id], name), { dof: 1, maxForce: 300, mount: [x, 0, 0] as Vec3 });
  a.actions = [Object.assign(newAction('jointSpeed', wheels.map(w => w.id), 'Drive'), { scale: 10 }), thruster('Nose thruster', 0.8), thruster('Tail thruster', -0.8)];
  a.sensors = [newSensor('rotation', 'Body tilt'), Object.assign(newSensor('angularVelocity', 'Turning'), { range: 10 }), newSensor('velocity', 'Speed'), newSensor('touch', 'On the ground')];
  a.brain.hidden = [10]; a.spawn.jitter = 0.15;
  return a;
}

// What is hard: the turn must be started at the edge, braked in time and end level, all within one second. A car that goes head
// over heels also turns about its middle axis, where a small roll at take-off grows into a tumble. The spin of the wheels
// steadies a forward flip and upsets a backward one; heavy wheels help.
export const rampFlip: TemplateInfo = {
  id: 'ramp-flip', name: 'Roadster ramp flip', difficulty: 'Advanced', learns: 'To drive off a ramp, turn a full flip in the air with two thrusters, and land on its wheels.',
  controls: '3 actions: wheel speed, nose thruster, tail thruster.', firstChanges: ['Make the ramp steeper or lower', 'Weaken the thrusters', 'Ask for two turns'],
  build: n => {
    const p = base(n, 'ramp-flip'), a = roadster(); p.agents.push(a);
    const solid = (kind: 'cube' | 'ramp', name: string, at: Vec3, size: Vec3, color: string) => {
      const o = newPrimitive(kind, at, size.map((v, i) => v / startSize(kind)[i]) as Vec3); o.name = name; o.material.color = color; o.physics.restitution = 0; p.objects.push(o); return o;
    };
    solid('cube', 'Track', [24, 0, 0], [66, 2 * TOP, 14], '#4a515d');
    // three wedges, each steeper than the last, all ending at the same place: a ramp whose slope rises in small steps. One color, because their sides lie in the same plane
    const ramp = newObject('group', 'Ramp', [21, TOP, 0]); ramp.vary = { move: [0.75, 0, 0], turn: 2 }; p.objects.push(ramp);
    const [, , edge] = ([['Ramp foot', 9, 1.9], ['Ramp slope', 6, 2.7], ['Ramp edge', 5.5, 2.75]] as const).map(([name, w, h]) => {
      const o = solid('ramp', name, [-w / 2, h / 2, 0], [w, h, 6], '#d99a45'); o.parentId = ramp.id; o.physics.collider = 'convex'; o.physics.friction = 1; o.vary = { friction: 0.2 }; return o;
    });

    const stage = (name: string, value: number, formula: string, more: Partial<RewardRule> = {}) => { const r = { ...newReward('condition', value, name), formula, ...more }; p.rewards.push(r); return r; };
    const pay = (name: string, value: number, formula: string, more: Partial<RewardRule> = {}) => p.rewards.push({ ...newReward('formula', value, name), formula, change: true, ...more });
    pay('Way to the ramp edge', 0.15, 'min(x, 20)');
    const top = stage('At the ramp edge', 1, 'touch', { targetId: edge.id });
    pay('Turning in the air', 6, 'min(abs(turnZ), 1)', { after: top.id });
    const flip = stage('Full turn in the air', 4, 'abs(airTurnZ) >= 0.9', { after: top.id });
    p.rewards.push({ ...newReward('formula', 20, 'Level and calm before landing'), formula: '(air > 0.5) * max(0, upright) * max(0, 1 - spin / 8)', after: flip.id });
    stage('Landed on its wheels', 10, '(upright > 0.906) * (contacts >= 3) * (spin < 0.5)', { hold: 0.5, after: flip.id, ends: 'success' });
    p.rewards.push({ ...newReward('contact', -1, 'Crashed'), jointId: a.joints[0].id, ends: 'failure' });

    p.training.agentId = a.id; p.training.episodeSeconds = 6; p.training.generations = 43; p.training.randomizeSpawn = true; p.training.attempts = 3; // one lucky landing is not enough
    p.settings.seed = 2; // the preview's first conditions: under 1 the trained car swerves after landing
    return p;
  },
};
