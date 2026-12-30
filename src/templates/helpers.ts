// What several templates are made of. Agents face +X.
import type { AgentDef, JointDef, Project, Vec3 } from '../model/types';
import { newAction, newAgent, newJoint, newObject, newPart, newProject, newReward, newSensor } from '../model/defaults';
import { wallFromPolyline } from '../geometry/MeshData';

export interface TemplateInfo {
  id: string; name: string; difficulty: 'Beginner' | 'Intermediate' | 'Advanced';
  learns: string; controls: string; firstChanges: string[];
  build: (name: string) => Project;
}

export function base(name: string, template: string): Project {
  const p = newProject(name);
  p.meta.template = template;
  return p;
}

/** Add a joint. */
export const J = (a: AgentDef, name: string, parent: JointDef | null, pos: Vec3, o: Partial<JointDef> = {}) => { const j = Object.assign(newJoint(name, parent?.id ?? null, pos), o); a.joints.push(j); return j; };
/** Add a capsule that runs from a joint. */
export const cap = (a: AgentDef, j: JointDef, len: number, d: number, dir: Vec3 = [0, -1, 0], color = '#c9d1dc') => {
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

export function quadruped(): AgentDef {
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

export function car(name = 'Car'): AgentDef {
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

export const wall = (name: string, pts: Vec3[], closed = false, h = 0.6) => {
  const o = newObject('mesh', name, [0, 0, 0]);
  o.mesh = wallFromPolyline(pts, h, 0.15, closed); o.material.color = '#5b6678'; o.meta.kind = 'wall';
  return o;
};

export const forwardRewards = () => [Object.assign(newReward('velocity', 2, 'Forward speed'), { axis: 'x' as const }), newReward('upright', 0.5, 'Stay upright'), newReward('energy', -0.02, 'Energy use')];
