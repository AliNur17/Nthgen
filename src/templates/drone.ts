// A quadcopter that has to fly a straight course through moving air. Where that is, and what the air is like, comes from the caller.
// What is hard: nothing keeps it upright but its four rotors, and a random brain tips over within half a second; each gust must be met by leaning
// into it, and leaning costs lift. A brain without hidden neurons can do it. The sensor ranges fit the course, so that no weight has to be large.
import type { AgentDef, AirProps, PrimitiveKind, Project, SceneObject, Vec3 } from '../model/types';
import { newAction, newAgent, newPart, newPrimitive, newReward, newSensor, newZone } from '../model/defaults';
import { primitiveMesh } from '../geometry/MeshData';
import { base, J } from './helpers';

/** Height of the middle of the corridor, and how far the finish is from the start. */
export const FLIGHT = 3, COURSE = 22;

/** A solid thing beside the course; `decor` is only to be looked at. */
export function block(name: string, kind: PrimitiveKind, p: Vec3, size: Vec3, color: string, o: { seed?: number; decor?: boolean } = {}): SceneObject {
  const b = newPrimitive(kind, p); b.name = name; b.collection = 'Surroundings'; b.material.color = color;
  b.primitive = { ...b.primitive!, size, ...(o.seed ? { seed: o.seed } : {}) }; b.mesh = primitiveMesh(b.primitive);
  if (o.decor) b.physics.body = 'none';
  return b;
}
/** Air of its own at one part of the course. Walls do not stop the wind, so shelter and draughts are such zones; in every attempt they begin somewhat earlier or later. */
export function windZone(name: string, x: number, width: number, air: AirProps): SceneObject {
  const z = newZone('air', [x, FLIGHT, 0]); z.name = name; z.collection = 'Wind'; z.transform.s = [width, 6, 5.2]; z.zone!.air = air; z.material.opacity = 0.15; z.vary = { move: [0.8, 0, 0] };
  return z;
}

function quadcopter(): AgentDef {
  const a = newAgent('Drone', [0, FLIGHT, 0]), f = J(a, 'Frame', null, [0, 0, 0]);
  const part = (name: string, shape: 'box' | 'cylinder', size: Vec3, at: Vec3, color: string, density: number, turn: Vec3 = [0, 0, 0]) => a.parts.push(Object.assign(newPart(f.id, shape, size, at, color), { name, density, rotation: turn }));
  part('Body', 'box', [0.2, 0.07, 0.13], [0, 0, 0], '#ff7a2f', 0.35);
  part('Camera', 'box', [0.04, 0.05, 0.06], [0.11, -0.01, 0], '#1d2127', 0.2);
  part('Arm 1', 'box', [0.38, 0.02, 0.025], [0, 0.015, 0], '#3a4250', 0.3, [0, 45, 0]);
  part('Arm 2', 'box', [0.38, 0.02, 0.025], [0, 0.015, 0], '#3a4250', 0.3, [0, -45, 0]);
  // neighbours turn in opposite directions, so that their twists cancel out
  for (const [name, x, z, spin] of [['Front left', 1, -1, 1], ['Front right', 1, 1, -1], ['Back right', -1, 1, 1], ['Back left', -1, -1, -1]] as const) {
    const at: Vec3 = [x * 0.13, 0.04, z * 0.13];
    part(name + ' rotor', 'cylinder', [0.17, 0.015, 0.17], at, x > 0 ? '#ffd23f' : '#e8edf4', 0.16);
    // the middle of the range, an output of 0, just carries the drone
    a.actions.push(Object.assign(newAction('thrust', [f.id], name), { dof: 1, min: 0.05, max: 0.75, maxForce: 6, reaction: 0.02 * spin, mount: at }));
  }
  a.sensors = [
    newSensor('rotation', 'Tilt and heading'), Object.assign(newSensor('angularVelocity', 'Turning'), { range: 5 }),
    Object.assign(newSensor('velocity', 'Speed'), { local: true, range: 3 }), Object.assign(newSensor('position', 'Place'), { range: 1.5 }),
    Object.assign(newSensor('airflow', 'Wind felt'), { range: 10 }), Object.assign(newSensor('raycast', 'Eyes'), { range: 4, angle: 180, resolution: 3 }),
    Object.assign(newSensor('raycast', 'Height over ground'), { range: 4, angle: 0, resolution: 1, direction: [0, -1, 0] }),
  ];
  a.brain.hidden = [];
  a.failure = { ...a.failure, maxTilt: 75 };
  return a;
}

export function droneCourse(name: string, template: string, air: AirProps, scenery: SceneObject[]): Project {
  const p = base(name, template), a = quadcopter(); p.agents.push(a);
  p.settings.air = air;
  p.objects.push(...scenery);
  const lane = newZone('boundary', [COURSE / 2, FLIGHT, 0]); lane.name = 'Corridor'; lane.transform.s = [COURSE + 4, 3, 3]; lane.material.opacity = 0.08;
  const end = newZone('finish', [COURSE, FLIGHT, 0]); end.name = 'Finish'; end.transform.s = [1, 3, 3];
  p.objects.push(lane, end);
  p.rewards = [
    Object.assign(newReward('formula', 1, 'Steady pace'), { formula: '2.5 - abs(vx - 2.5)' }), // the way made, but less and less above 2.5 m/s, or it dashes through before the wind matters
    Object.assign(newReward('formula', -0.5, 'Off the middle'), { formula: `z*z + (y - ${FLIGHT})*(y - ${FLIGHT})` }),
    newReward('stability', 0.2, 'Calm flight'),
  ];
  p.training = { ...p.training, agentId: a.id, episodeSeconds: 15, algorithm: 'es', populationSize: 64, attempts: 3, randomizeSpawn: true, generations: 172 };
  p.editor.camera = { p: [-1.5, 3.9, 0.9], target: [0.15, 2.85, 0] }; // in the street, behind the start
  return p;
}
