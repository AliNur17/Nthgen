import type { AgentDef, JointDef, RewardRule, Vec3 } from '../model/types';
import { newAction, newAgent, newPart, newPrimitive, newReward, newSensor, newZone } from '../model/defaults';
import { primitiveMesh } from '../geometry/MeshData';
import { base, J, type TemplateInfo } from './helpers';

const R = 10; // the ramp's radius: upside down, the car is 20 m up

/** A white two-seater of real size, about 1.8 t: four driven wheels on springs, a fan under the floor and cold-gas thrusters at six places, each with a nozzle to either side. */
function roadster(): AgentDef {
  const a = newAgent('Roadster', [-25, 0.5, 0]), body = J(a, 'Body', null, [0, 0, 0]);
  const part = (name: string, size: Vec3, at: Vec3, color: string, density = 0.05, tilt = 0, aero = 0) => a.parts.push(Object.assign(newPart(body.id, 'box', size, at, color), { name, density, friction: 0.4, aero, rotation: [0, 0, tilt] as Vec3 }));
  const WHITE = '#f4f6f8', DARK = '#1d2126';
  part('Battery', [2.3, 0.14, 1.3], [0, -0.13, 0], '#2b2f36', 3.4); // the heavy part lies low
  part('Floor', [4.1, 0.08, 1.7], [0, -0.03, 0], WHITE, 0.2, 0, 1);
  part('Nose', [0.9, 0.2, 1.62], [1.72, 0.12, 0], WHITE, 0.05, -9);
  part('Bonnet', [0.9, 0.16, 1.5], [1, 0.26, 0], WHITE, 0.05, -8);
  part('Tail', [1.3, 0.26, 1.62], [-1.38, 0.24, 0], WHITE, 0.05, 5);
  part('Windscreen', [0.05, 0.62, 1.3], [0.42, 0.52, 0], '#9cc3dd', 0.03, 58);
  part('Roof', [0.85, 0.05, 1.2], [-0.28, 0.68, 0], DARK, 0.05);
  part('Rear window', [0.05, 0.75, 1.25], [-0.98, 0.52, 0], DARK, 0.03, -66);
  part('Front', [0.3, 0.02, 1.7], [2.06, 0.1, 0], WHITE, 0.05, 90, 0.35); // stands across the way: the air resistance of the whole car
  for (const [side, s] of [['left', 1], ['right', -1]] as const) {
    part(`Door ${side}`, [1.5, 0.42, 0.08], [-0.2, 0.2, 0.82 * s], WHITE);
    part(`Lamp ${side}`, [0.06, 0.05, 0.42], [2.13, 0.16, 0.55 * s], '#e8f6ff');
    part(`Tail light ${side}`, [0.05, 0.05, 0.6], [-2.05, 0.3, 0.45 * s], '#e5484d');
  }
  const wheels: JointDef[] = [], steered: JointDef[] = [];
  for (const [name, x, z] of [['front left', 1.3, 0.82], ['front right', 1.3, -0.82], ['rear left', -1.3, 0.82], ['rear right', -1.3, -0.82]] as const) {
    // a slider without keyframes is held at rest by its motor alone: a spring with its damper
    const spring = J(a, `Spring ${name}`, body, [x, -0.15, z], { kind: 'slider', axis: [0, 1, 0], minAngle: -0.16, maxAngle: 0.16, restAngle: -0.03, motorStrength: 2400, damping: 150, controlMode: 'timeline' });
    a.parts.push(Object.assign(newPart(spring.id, 'box', [0.16, 0.16, 0.16], [0, 0, -0.25 * Math.sign(z)], '#7b8494'), { name: `Hub ${name}`, density: 5 }));
    const hub = x > 0 ? J(a, `Steering ${name}`, spring, [x, -0.15, z], { axis: [0, 1, 0], minAngle: -20, maxAngle: 20, motorStrength: 20000, damping: 300 }) : spring;
    if (hub !== spring) { steered.push(hub); a.parts.push(Object.assign(newPart(hub.id, 'box', [0.12, 0.12, 0.12], [0, 0, -0.18 * Math.sign(z)], '#7b8494'), { name: `Steering arm ${name}`, density: 5 })); }
    const w = J(a, `Wheel ${name}`, hub, [x, -0.15, z], { minAngle: -180, maxAngle: 180, motorStrength: 2500, damping: 1, axis: [0, 0, -1] }); // -Z: a positive speed rolls forward
    a.parts.push(Object.assign(newPart(w.id, 'cylinder', [0.7, 0.26, 0.7], [0, 0, 0], DARK), { name: `Tire ${name}`, rotation: [90, 0, 0] as Vec3, friction: 1.1, density: 0.28 }));
    a.parts.push(Object.assign(newPart(w.id, 'box', [0.46, 0.09, 0.28], [0, 0, 0], '#aeb7c2'), { name: `Spoke ${name}`, density: 0.05 }));
    wheels.push(w);
  }
  // each corner has a nozzle up and one down along the car's own axis, and a tank for little more than one second; nose and tail also push sideways
  const DEAD = 0.4; // the valves stay shut until the command is clear, so that no gas leaks away on the ramp
  const corner = (name: string, x: number, z: number) => Object.assign(newAction('thrust', [body.id], name), { dof: 1, maxForce: 11000, propellant: 14000, deadZone: DEAD, mount: [x, 0, z] as Vec3 });
  const side = (name: string, x: number) => Object.assign(newAction('thrust', [body.id], name), { dof: 2, maxForce: 2500, propellant: 3000, deadZone: DEAD, mount: [x, 0, 0] as Vec3 });
  a.actions = [Object.assign(newAction('jointSpeed', wheels.map(w => w.id), 'Drive'), { scale: 5, smoothing: 0.8 }), Object.assign(newAction('jointTarget', steered.map(j => j.id), 'Steering'), { smoothing: 0.5 }), Object.assign(newAction('suction', [body.id], 'Suction fans'), { maxForce: 36000, reach: 0.8, mount: [0, -0.2, 0] as Vec3, smoothing: 0.5 }),
    corner('Front left thruster', 1.8, 0.75), corner('Front right thruster', 1.8, -0.75), corner('Rear left thruster', -1.8, 0.75), corner('Rear right thruster', -1.8, -0.75), side('Nose thruster', 1.9), side('Tail thruster', -1.9)];
  a.sensors = [newSensor('rotation', 'Body tilt'), Object.assign(newSensor('angularVelocity', 'Turning'), { range: 6, local: true }), Object.assign(newSensor('velocity', 'Speed'), { range: 15, local: true }),
    Object.assign(newSensor('position', 'Place'), { range: 20 }), newSensor('touch', 'On a surface'), newSensor('propellant', 'Gas left')];
  a.brain.hidden = []; // steering, rolling upright and braking are all plain reactions to what is sensed
  a.spawn.jitter = 0.15; a.failure.toughness = 8;
  return a;
}

// What is hard: the fans must hold the car while it drives up the wall and hangs from the top; then it has two seconds, and gas for
// one, to roll upright without starting to tumble and to brake a fall of 20 m.
export const roadsterLoop: TemplateInfo = {
  id: 'roadster-loop', name: 'Roadster ramp roll', difficulty: 'Advanced', learns: 'To drive up a 20 m curved ramp until it hangs upside down, let go, roll over in the air and land on its wheels.',
  controls: '9 actions: wheel speed, steering, suction fans, four corner thrusters, nose and tail thruster.', firstChanges: ['Weaken the suction fans', 'Give the thrusters less propellant', 'Move the landing zone'],
  build: n => {
    const p = base(n, 'roadster-loop'), a = roadster(); p.agents.push(a);
    const ramp = newPrimitive('curve', [0, 0, 0]), size: Vec3 = [R * 1.04, R * 2.08, 7]; ramp.name = 'Ramp';
    ramp.primitive!.size = size; ramp.primitive!.segments = 32; ramp.mesh = primitiveMesh(ramp.primitive!); ramp.transform.p = [size[0] / 2, R, 0]; ramp.material.color = '#8d97a3'; Object.assign(ramp.physics, { friction: 0.9, restitution: 0 }); ramp.vary = { friction: 0.1 }; p.objects.push(ramp);
    const zone = newZone('reward', [-15, 1, 0]); zone.name = 'Landing zone'; zone.transform.s = [14, 2, 9]; Object.assign(zone.zone!, { value: 0, endEpisode: false }); p.objects.push(zone);

    const stage = (name: string, value: number, formula: string, more: Partial<RewardRule> = {}) => { const r = { ...newReward('condition', value, name), formula, ...more }; p.rewards.push(r); return r; };
    const pay = (name: string, value: number, formula: string, more: Partial<RewardRule> = {}) => p.rewards.push({ ...newReward('formula', value, name), formula, ...more });
    pay('Way to the ramp', 0.2, 'min(x, 25)', { change: true });
    pay('Way up the ramp', 1, 'touch * max(0, vy)', { targetId: ramp.id }); // only on the ramp: flying up or turning over elsewhere earns nothing
    pay('Gas used', 15, 'propellant', { change: true }); // less than a braked landing earns, so that it is kept for that
    const top = stage('Hangs upside down at the top', 5, 'touch * (upright < -0.95) * (height > 17)', { targetId: ramp.id, hold: 0.1 });
    const off = stage('Lets go of the ramp', 3, 'air > 0.3', { after: top.id });
    pay('Rolls about its long axis', 20, 'min(abs(turnX), 0.5)', { after: off.id, change: true });
    pay('Tumbles nose over tail', -20, 'abs(turnZ - 0.5)', { after: off.id, change: true });
    pay('Turns upright', 3, 'upright', { after: off.id, change: true });
    const roll = stage('Half roll in the air', 5, '(abs(airTurnX) > 0.35) * (upright > 0.906)', { after: off.id });
    pay('Spins faster than it needs to', -2, 'max(0, spin - 3.5)', { after: off.id });
    pay('Level and calm', 8, '(air > 0.3) * max(0, upright) * max(0, 1 - spin / 4)', { after: off.id });
    pay('Brakes its fall', 12, '(air > 0.3) * max(0, upright) * clamp(1.25 + (vy + height) / 8, 0, 1)', { after: roll.id }); // full pay up to (2 + height) m/s
    stage('Touches down whole', 8, '(contacts >= 3) * (upright > 0.906) * (gap == 0)', { targetId: zone.id, hold: 0.15, after: roll.id });
    pay('Damage', -4, 'damage', { change: true });
    stage('Landed on its wheels in the landing zone', 20, '(gap == 0) * (upright > 0.906) * (contacts >= 4) * (spin < 0.5)', { targetId: zone.id, hold: 0.5, after: roll.id, ends: 'success' });

    p.training.agentId = a.id; p.training.episodeSeconds = 14; p.training.populationSize = 96; p.training.mutationAmount = 1; p.training.generations = 80; p.training.randomizeSpawn = true;
    p.editor.camera = { p: [-24, 12, 36], target: [-11, 6, 0] };
    return p;
  },
};
