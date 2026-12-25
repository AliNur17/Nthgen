// Starter experiments. Each returns a complete, trainable project. Agents face +X.
import type { AgentDef, JointDef, Project, Vec3 } from '../model/types';
import { newAction, newAgent, newJoint, newObject, newPart, newPrimitive, newProject, newReward, newSensor, newZone, newRange, newEmitter } from '../model/defaults';
import { mirrorName } from '../skeleton/Skeleton';
import { wallFromPolyline } from '../geometry/MeshData';

export interface TemplateInfo {
  id: string; name: string; difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  learns: string; controls: string; firstChanges: string[];
  build: (name: string) => Project;
}

function base(name: string, template: string): Project {
  const p = newProject(name);
  p.meta.template = template;
  const sun = newObject('light', 'Sun', [5, 10, 5]); sun.light = { kind: 'directional', intensity: 2.2, color: '#ffffff' }; sun.collection = 'Lighting';
  const sky = newObject('light', 'Ambient', [0, 5, 0]); sky.light = { kind: 'ambient', intensity: 0.6, color: '#b8c4ff' }; sky.collection = 'Lighting';
  p.objects.push(sun, sky);
  return p;
}

const J = (a: AgentDef, name: string, parent: JointDef | null, pos: Vec3, o: Partial<JointDef> = {}) => { const j = Object.assign(newJoint(name, parent?.id ?? null, pos), o); a.joints.push(j); return j; };
const cap = (a: AgentDef, j: JointDef, len: number, d: number, dir: Vec3 = [0, -1, 0], color = '#c9d1dc') => {
  const p = newPart(j.id, 'capsule', [d, len, d], [dir[0] * len / 2, dir[1] * len / 2, dir[2] * len / 2], color);
  if (dir[0]) p.rotation = [0, 0, 90]; if (dir[2]) p.rotation = [90, 0, 0];
  p.name = j.name + ' limb'; a.parts.push(p); return p;
};

function legPair(a: AgentDef, root: JointDef, x: number, z: number, y: number, thigh: number, shin: number, label: string) {
  for (const side of [1, -1]) {
    const nm = side > 0 ? 'Left' : 'Right';
    const hip = J(a, `${label} hip ${nm}`, root, [x, y, z * side], { minAngle: -45, maxAngle: 45, motorStrength: 300, damping: 20 });
    cap(a, hip, thigh, 0.08, [0, -1, 0], '#9fb3c8');
    const knee = J(a, `${label} knee ${nm}`, hip, [x, y - thigh, z * side], { minAngle: -75, maxAngle: 15, motorStrength: 300, damping: 20 });
    cap(a, knee, shin, 0.07, [0, -1, 0], '#d9e2ec');
  }
}

function quadruped(): AgentDef {
  const a = newAgent('Quadruped', [0, 0.66, 0]);
  const root = J(a, 'Torso', null, [0, 0, 0]);
  a.parts.push(Object.assign(newPart(root.id, 'box', [1.0, 0.18, 0.5], [0, 0, 0], '#7d8ea3'), { name: 'Torso', density: 0.1 }));
  legPair(a, root, 0.4, 0.25, 0, 0.3, 0.36, 'Front');
  legPair(a, root, -0.4, 0.25, 0, 0.3, 0.36, 'Back');
  const ai = a.joints.filter(j => j.parentId);
  a.actions = ai.map(j => newAction('jointTarget', [j.id], j.name));
  a.sensors = [newSensor('rotation', 'Body tilt'), newSensor('velocity', 'Body velocity'), newSensor('jointAngle', 'Joint angles'), newSensor('groundContact', 'Feet'), Object.assign(newSensor('clock', 'Rhythm'), { range: 0.8 })];
  a.failure = { ...a.failure, fallHeight: 0.22, maxTilt: 75 };
  a.brain.hidden = [16];
  return a;
}

function biped(): AgentDef {
  const a = newAgent('Biped', [0, 1.02, 0]);
  const root = J(a, 'Pelvis', null, [0, 0, 0]);
  a.parts.push(Object.assign(newPart(root.id, 'box', [0.28, 0.5, 0.36], [0, 0.22, 0], '#46a7f5'), { name: 'Torso', density: 0.2 }));
  for (const side of [1, -1]) {
    const nm = side > 0 ? 'Left' : 'Right', z = 0.12 * side;
    const hip = J(a, `Hip ${nm}`, root, [0, -0.04, z], { minAngle: -50, maxAngle: 60, motorStrength: 300, damping: 20 });
    cap(a, hip, 0.42, 0.09, [0, -1, 0], '#9fb3c8');
    const knee = J(a, `Knee ${nm}`, hip, [0, -0.46, z], { minAngle: -100, maxAngle: 0, motorStrength: 300, damping: 20 });
    cap(a, knee, 0.42, 0.08, [0, -1, 0], '#d9e2ec');
    const ankle = J(a, `Ankle ${nm}`, knee, [0, -0.9, z], { minAngle: -35, maxAngle: 35, motorStrength: 200, damping: 15 });
    a.parts.push(Object.assign(newPart(ankle.id, 'box', [0.24, 0.05, 0.1], [0.05, -0.08, 0], '#617d98'), { name: `Foot ${nm}`, friction: 1.2 }));
  }
  a.actions = a.joints.filter(j => j.parentId).map(j => newAction('jointTarget', [j.id], j.name));
  a.sensors = [newSensor('rotation', 'Body tilt'), newSensor('velocity', 'Body velocity'), newSensor('jointAngle', 'Joint angles'), newSensor('groundContact', 'Feet'), Object.assign(newSensor('clock', 'Rhythm'), { range: 1 })];
  a.failure = { ...a.failure, fallHeight: 0.55, maxTilt: 60 };
  a.brain.hidden = [16];
  return a;
}

function car(name = 'Car'): AgentDef {
  const a = newAgent(name, [0, 0.32, 0]);
  const root = J(a, 'Chassis', null, [0, 0, 0]);
  a.parts.push(Object.assign(newPart(root.id, 'box', [0.9, 0.16, 0.5], [0, 0.05, 0], '#3ecf6e'), { name: 'Chassis', density: 0.2, friction: 0.3 }));
  const wheels: JointDef[] = [];
  for (const [x, z, nm] of [[0.32, 0.32, 'Front Left'], [0.32, -0.32, 'Front Right'], [-0.32, 0.32, 'Rear Left'], [-0.32, -0.32, 'Rear Right']] as [number, number, string][]) {
    const w = J(a, `Wheel ${nm}`, root, [x, -0.14, z], { minAngle: -180, maxAngle: 180, motorStrength: 30, damping: 1, axis: [0, 0, -1] }); // -Z so positive speed rolls forward (+X)
    a.parts.push(Object.assign(newPart(w.id, 'cylinder', [0.3, 0.08, 0.3], [0, 0, 0], '#2b2f36'), { name: `Tire ${nm}`, rotation: [90, 0, 0] as Vec3, friction: 1.5 }));
    wheels.push(w);
  }
  a.actions = [
    Object.assign(newAction('jointSpeed', [wheels[0].id, wheels[2].id], 'Left wheels'), { scale: 3 }),
    Object.assign(newAction('jointSpeed', [wheels[1].id, wheels[3].id], 'Right wheels'), { scale: 3 }),
  ];
  a.sensors = [Object.assign(newSensor('raycast', 'Eyes'), { range: 5, angle: 120, resolution: 5 }), newSensor('targetDistance', 'Goal'), newSensor('velocity', 'Speed'), newSensor('rotation', 'Heading')];
  a.failure = { ...a.failure, maxTilt: 70 };
  a.brain.hidden = [10];
  return a;
}

const wall = (name: string, pts: Vec3[], closed = false, h = 0.6) => {
  const o = newObject('mesh', name, [0, 0, 0]);
  o.mesh = wallFromPolyline(pts, h, 0.15, closed); o.material.color = '#5b6678'; o.meta.kind = 'wall';
  return o;
};

const forwardRewards = () => [Object.assign(newReward('velocity', 2, 'Forward speed'), { axis: 'x' as const }), newReward('upright', 0.5, 'Stay upright'), newReward('energy', -0.02, 'Energy use')];

export const TEMPLATES: TemplateInfo[] = [
  {
    id: 'blank', name: 'Blank project', difficulty: 'Beginner', learns: 'Nothing yet: an empty scene with a ground plane and lights.',
    controls: 'Everything is up to you.', firstChanges: ['Add a skeleton in Rig mode', 'Add a goal with the objective tool', 'Add sensors and actions in Experiment mode'],
    build: n => base(n, 'blank'),
  },
  {
    id: 'quadruped', name: 'Quadruped walker', difficulty: 'Beginner', learns: 'To walk forward on four legs without falling over.',
    controls: '8 AI-controlled hip and knee joints.', firstChanges: ['Add a wall in front of it', 'Make the legs longer', 'Raise the forward-speed reward'],
    build: n => { const p = base(n, 'quadruped'); const a = quadruped(); p.agents.push(a); p.rewards = forwardRewards(); p.training.agentId = a.id; const f = newZone('finish', [8, 0.5, 0]); f.transform.s = [0.5, 1, 6]; p.objects.push(f); return p; },
  },
  {
    id: 'biped', name: 'Biped walker', difficulty: 'Advanced', learns: 'To balance and move forward on two legs.',
    controls: '6 AI-controlled hip, knee and ankle joints.', firstChanges: ['Increase the survival reward to learn standing first', 'Lower the fall height', 'Try the NEAT algorithm'],
    build: n => { const p = base(n, 'biped'); const a = biped(); p.agents.push(a); p.rewards = [...forwardRewards(), newReward('survival', 1, 'Alive bonus')]; p.training.agentId = a.id; p.training.populationSize = 64; return p; },
  },
  {
    id: 'flapper', name: 'Flapping agent', difficulty: 'Intermediate', learns: 'To flap two wings to climb into the air.',
    controls: '1 flap action driving both wing joints symmetrically; wings use flat-plate aerodynamics.',
    firstChanges: ['Make the wings bigger', 'Move the goal higher', 'Add a second action per wing'],
    build: n => {
      const p = base(n, 'flapper');
      const a = newAgent('Flapper', [0, 0.4, 0]);
      const root = J(a, 'Body', null, [0, 0, 0]);
      a.parts.push(Object.assign(newPart(root.id, 'box', [0.36, 0.16, 0.16], [0, 0, 0], '#b18cff'), { name: 'Body', density: 0.06 }));
      const wl = J(a, 'Wing Left', root, [0, 0.05, 0.1], { axis: [1, 0, 0], minAngle: -50, maxAngle: 50, motorStrength: 400, damping: 30 });
      a.parts.push(Object.assign(newPart(wl.id, 'box', [0.45, 0.02, 1.0], [0, 0, 0.5], '#e0d4ff'), { name: 'Wing Left', density: 0.04, aero: 5 }));
      const wr = J(a, mirrorName(wl.name), root, [0, 0.05, -0.1], { axis: [-1, 0, 0], minAngle: -50, maxAngle: 50, motorStrength: 400, damping: 30 });
      a.parts.push(Object.assign(newPart(wr.id, 'box', [0.45, 0.02, 1.0], [0, 0, -0.5], '#e0d4ff'), { name: 'Wing Right', density: 0.04, aero: 5 }));
      a.actions = [Object.assign(newAction('flap', [wl.id, wr.id], 'Flap'), {})];
      a.sensors = [newSensor('velocity', 'Velocity'), newSensor('rotation', 'Tilt'), newSensor('jointAngle', 'Wing angles'), Object.assign(newSensor('clock', 'Rhythm'), { range: 0.3 }), Object.assign(newSensor('position', 'Altitude'), { range: 5 })];
      a.brain.hidden = [8];
      p.agents.push(a);
      const g = newZone('goal', [0, 4, 0], 'sphere'); g.transform.s = [2, 2, 2]; p.objects.push(g);
      p.rewards = [newReward('targetDistance', 3, 'Climb toward goal'), Object.assign(newReward('formula', 0.5, 'Height'), { formula: 'max(0, y - 0.4)' })];
      p.training.agentId = a.id; p.training.episodeSeconds = 6;
      return p;
    },
  },
  {
    id: 'car', name: 'Car navigation', difficulty: 'Beginner', learns: 'To steer a four-wheeled car to the goal using distance sensors.',
    controls: '2 actions: left and right wheel speed (tank steering).', firstChanges: ['Move the goal behind a wall', 'Add more rays', 'Add a hazard on the direct route'],
    build: n => {
      const p = base(n, 'car'); const a = car(); p.agents.push(a);
      p.objects.push(wall('Arena wall', [[-3, 0, -4], [10, 0, -4], [10, 0, 4], [-3, 0, 4]], true));
      const g = newZone('goal', [8, 0.5, 2]); p.objects.push(g);
      const em = newEmitter([8, 0.2, 2]); em.name = 'Goal confetti'; em.emitter!.preset = 'confetti'; em.emitter!.trigger = 'goal'; em.emitter!.attach = { kind: 'zone', id: g.id }; p.objects.push(em);
      p.rewards = [newReward('targetDistance', 2, 'Approach goal'), newReward('collisionCount', -1, 'Bumping walls')];
      p.training.agentId = a.id; p.training.episodeSeconds = 10;
      return p;
    },
  },
  {
    id: 'reacher', name: 'Reaching task', difficulty: 'Beginner', learns: 'To move a two-link arm so its hand touches the target.',
    controls: '2 AI-controlled arm joints; the base is anchored.', firstChanges: ['Move the target', 'Add a third arm segment', 'Add a time range where the target is inactive'],
    build: n => {
      const p = base(n, 'reacher');
      const a = newAgent('Arm', [0, 0.6, 0]); a.rootFixed = true;
      const root = J(a, 'Base', null, [0, 0, 0]);
      a.parts.push(Object.assign(newPart(root.id, 'cylinder', [0.3, 0.1, 0.3], [0, -0.05, 0], '#617d98'), { name: 'Base' }));
      const s = J(a, 'Shoulder', root, [0, 0, 0], { axis: [0, 1, 0], minAngle: -150, maxAngle: 150, motorStrength: 40, damping: 4 });
      cap(a, s, 0.6, 0.08, [1, 0, 0], '#46a7f5');
      const e = J(a, 'Elbow', s, [0.6, 0, 0], { axis: [0, 1, 0], minAngle: -150, maxAngle: 150, motorStrength: 30, damping: 3 });
      cap(a, e, 0.5, 0.07, [1, 0, 0], '#9fd0ff');
      const h = J(a, 'Hand', e, [1.1, 0, 0], { controlMode: 'stiff' });
      a.parts.push(Object.assign(newPart(h.id, 'sphere', [0.1, 0.1, 0.1], [0, 0, 0], '#ffcc55'), { name: 'Hand' }));
      a.actions = [newAction('jointTarget', [s.id], 'Shoulder'), newAction('jointTarget', [e.id], 'Elbow')];
      const tgt = newZone('goal', [0.3, 0.6, 0.75], 'sphere'); tgt.name = 'Target'; tgt.transform.s = [0.25, 0.25, 0.25];
      a.sensors = [newSensor('jointAngle', 'Arm angles'), newSensor('jointVelocity', 'Arm speed'), Object.assign(newSensor('targetDistance', 'To target'), { jointId: h.id, targetId: tgt.id, range: 2 })];
      a.brain.hidden = [8];
      p.agents.push(a); p.objects.push(tgt);
      p.rewards = [Object.assign(newReward('targetDistance', 5, 'Hand approaches target'), { jointId: h.id, targetId: tgt.id }), newReward('completionTime', 5, 'Reach quickly')];
      p.training.agentId = a.id; p.training.episodeSeconds = 4; p.training.populationSize = 32;
      return p;
    },
  },
  {
    id: 'balancer', name: 'Balancing task', difficulty: 'Beginner', learns: 'To push a cart left and right to keep a free-swinging pole upright.',
    controls: '1 action: push the cart. The pole joint is passive.', firstChanges: ['Make the pole shorter (harder)', 'Start the pole more tilted', 'Add a boundary the cart must stay inside'],
    build: n => {
      const p = base(n, 'balancer');
      const a = newAgent('Cart-pole', [0, 0.12, 0]); a.spawn.jitter = 0.02;
      const root = J(a, 'Cart', null, [0, 0, 0]);
      a.parts.push(Object.assign(newPart(root.id, 'box', [0.6, 0.2, 0.5], [0, 0, 0], '#617d98'), { name: 'Cart', friction: 0.02, density: 0.2 }));
      const pole = J(a, 'Pole', root, [0, 0.12, 0], { controlMode: 'free', axis: [0, 0, 1], minAngle: -90, maxAngle: 90, restAngle: 4, damping: 0.5 });
      a.parts.push(Object.assign(newPart(pole.id, 'capsule', [0.06, 1.0, 0.06], [0, 0.5, 0], '#d9e2ec'), { name: 'Pole', density: 0.4 }));
      a.actions = [Object.assign(newAction('moveForward', [], 'Push cart'), { scale: 1.5 })];
      a.sensors = [newSensor('jointAngle', 'Pole angle'), newSensor('jointVelocity', 'Pole speed'), Object.assign(newSensor('position', 'Cart position'), { range: 3 }), newSensor('velocity', 'Cart velocity')];
      a.failure = { ...a.failure, maxTilt: 50, tiltJointId: pole.id };
      a.brain.hidden = [6];
      p.agents.push(a);
      p.rewards = [newReward('survival', 1, 'Keep balancing'), Object.assign(newReward('upright', 1, 'Pole upright'), { jointId: pole.id })];
      p.training.agentId = a.id; p.training.episodeSeconds = 10; p.training.populationSize = 32;
      return p;
    },
  },
  {
    id: 'obstacles', name: 'Obstacle avoidance', difficulty: 'Intermediate', learns: 'To drive through a field of obstacles and hazards to a goal.',
    controls: '2 wheel-speed actions, 7 distance rays.', firstChanges: ['Add more obstacles', 'Animate an obstacle (kinematic + keyframes)', 'Increase the collision penalty'],
    build: n => {
      const p = base(n, 'obstacles'); const a = car('Rover'); a.sensors[0].resolution = 7; p.agents.push(a);
      p.objects.push(wall('Arena wall', [[-2, 0, -4], [16, 0, -4], [16, 0, 4], [-2, 0, 4]], true));
      const spots: Vec3[] = [[3, 0.4, 1], [4.5, 0.4, -1.5], [6.5, 0.4, 0.5], [8, 0.4, -2.2], [9.5, 0.4, 2], [11, 0.4, -0.5]];
      spots.forEach((s, i) => { const b = newPrimitive(i % 2 ? 'cylinder' : 'cube', s, [0.8, 0.8, 0.8]); b.name = `Obstacle ${i + 1}`; b.material.color = '#8a94a6'; p.objects.push(b); });
      const hz = newZone('hazard', [7.5, 0.05, 2.6]); hz.transform.s = [1.5, 0.3, 1.5]; p.objects.push(hz);
      const g = newZone('goal', [14, 0.5, 0]); g.transform.s = [1.5, 1, 6]; p.objects.push(g);
      const sp = newEmitter([0, 0, 0]); sp.name = 'Crash sparks'; sp.emitter!.preset = 'sparks'; sp.emitter!.trigger = 'collision'; p.objects.push(sp);
      p.rewards = [newReward('targetDistance', 2, 'Approach goal'), newReward('collisionCount', -2, 'Collisions'), newReward('survival', 0.1, 'Survive')];
      p.training.agentId = a.id; p.training.episodeSeconds = 14;
      return p;
    },
  },
  {
    id: 'custom', name: 'Custom goal task', difficulty: 'Intermediate', learns: 'To follow a drawn path to a finish zone, with a timed bonus window.',
    controls: '8 AI-controlled joints; one time range activates a bonus reward zone.', firstChanges: ['Redraw the path with the freehand tool', 'Change the bonus time range', 'Edit the reward formula'],
    build: n => {
      const p = base(n, 'custom'); const a = quadruped(); a.name = 'Crawler'; p.agents.push(a);
      const path = newZone('path', [0, 0.02, 0], 'polyline', [[0, 0, 0], [3, 0, 0], [5, 0, 1.5], [8, 0, 1.5]]); path.name = 'Route'; path.zone!.pathWidth = 1.5; path.zone!.endEpisode = true;
      const bonus = newZone('reward', [3, 0.5, 0]); bonus.name = 'Early bonus'; bonus.zone!.value = 2;
      const r = newRange('Bonus window', 0, 90, '#46a7f5'); p.animation.ranges.push(r); bonus.rangeId = r.id;
      const tgt = newSensor('targetDistance', 'Finish'); tgt.targetId = null;
      a.sensors.push(tgt);
      const fin = newZone('finish', [8, 0.5, 1.5]); fin.transform.s = [0.6, 1, 2];
      p.objects.push(path, bonus, fin);
      p.rewards = [Object.assign(newReward('pathProgress', 3, 'Path progress'), { targetId: path.id }), newReward('upright', 0.3, 'Stay upright'), Object.assign(newReward('formula', -0.2, 'Wobble'), { formula: 'abs(vy)' })];
      p.training.agentId = a.id; p.training.episodeSeconds = 12;
      return p;
    },
  },
];

export const templateById = (id: string) => TEMPLATES.find(t => t.id === id) ?? TEMPLATES[0];
