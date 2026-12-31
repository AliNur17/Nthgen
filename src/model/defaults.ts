import { v3 } from '../util/math';
import type { AirProps, ActionDef, AgentDef, BodyPart, EmitterProps, JointDef, PhysicsProps, Project, RewardRule, SceneObject, SensorDef, TrainingConfig, Vec3, ZoneProps, ZoneRole, PrimitiveKind, TimeRange, LightKind, LightProps } from './types';
import { SCHEMA_VERSION } from './types';
import { primitiveMesh } from '../geometry/MeshData';

export const uid = (): string => Math.random().toString(36).slice(2, 10);

/** The smallest and largest usable values, for the fields and for the check of stored projects. */
export const LIMITS = { fps: [1, 240], frame: [0, 100000], population: [2, 1000], episode: [0.5, 3600], physicsHz: [20, 240], solver: [1, 20], workers: [0, 16], attempts: [1, 10], rays: [1, 32], arc: [10, 330], segments: [3, 64], particles: [1, 20000] } as const;

export const defaultPhysics = (body: PhysicsProps['body'] = 'static'): PhysicsProps => ({
  body, collider: 'auto', mass: 1, friction: 0.8, restitution: 0.1, damping: 0.05, layer: 0, mask: 0xffff,
});

export const LIGHT_KINDS: [LightKind, string][] = [['ground', 'Ground light'], ['spot', 'Spotlight'], ['point', 'Bulb'], ['directional', 'Sun'], ['ambient', 'Ambient']];
export const MAX_SPOT_SHADOWS = 4; // each takes one of the 16 textures a material may use
const LIGHT_DEFAULTS = { angle: 40, softness: 0.4, range: 30, radius: 1, shadows: true };
export const lightProps = (l: LightProps): Required<LightProps> => ({ ...LIGHT_DEFAULTS, ...l });
/** The scene is always lit by a built-in sun and sky. Lights of the same kind in the project replace that much of them, so they never add up to an overexposed scene. */
export function builtInLight(objects: SceneObject[]) {
  const sum = (k: LightKind) => objects.reduce((n, o) => n + (o.visible && o.light?.kind === k ? o.light.intensity : 0), 0);
  return { sun: Math.max(0, 2.2 - sum('directional')), sky: Math.max(0, 0.6 - sum('ambient')) };
}
/** Rotation (degrees) that turns a spotlight's beam, which leaves along its own -Y, from `at` towards `target`. */
export function aimRotation(at: Vec3, target: Vec3): Vec3 {
  const d = v3.norm(v3.sub(target, at)), deg = 180 / Math.PI;
  return [Math.atan2(-d[2], -d[1]) * deg, 0, Math.asin(Math.max(-1, Math.min(1, d[0]))) * deg];
}

export function newObject(type: SceneObject['type'], name: string, p: Vec3 = [0, 0, 0]): SceneObject {
  return {
    id: uid(), name, type, parentId: null, collection: 'Scene', visible: true, locked: false,
    transform: { p: [...p], r: [0, 0, 0], s: [1, 1, 1] },
    material: { color: '#8a94a6', opacity: 1, emissive: 0, wireframe: false },
    physics: defaultPhysics(type === 'mesh' ? 'static' : 'none'),
    rangeId: null, meta: {},
  };
}

/** How finely a shape is made unless something else is chosen. */
export const segmentsOf = (kind: PrimitiveKind) => (kind === 'roundedBox' ? 3 : kind === 'stairs' ? 5 : kind === 'terrain' ? 24 : kind === 'rock' ? 1 : kind === 'curve' ? 48 : kind === 'letterN' ? 10 : ['cube', 'plane', 'ramp', 'gap'].includes(kind) ? 1 : 16);
/** Shapes of which there are many: `seed` says which one. */
export const MAX_SEED = 9999;
export const hasSeed = (kind: PrimitiveKind) => kind === 'terrain' || kind === 'rock';
export const SHAPE_NAMES: Record<PrimitiveKind, string> = { cube: 'Cube', sphere: 'Sphere', cylinder: 'Cylinder', cone: 'Cone', capsule: 'Capsule', plane: 'Plane', roundedBox: 'Rounded box', ramp: 'Ramp', stairs: 'Stairs', gap: 'Gap', terrain: 'Rough ground', rock: 'Rock', curve: 'Curved ramp', letterN: 'Letter n' };
/** Size of a new shape. Ramps and stairs go up, and a gap is crossed, along +X: the way the agents of the templates walk. */
const START: Partial<Record<PrimitiveKind, Vec3>> = { plane: [4, 0, 4], ramp: [2, 0.5, 2], stairs: [2, 1, 2], gap: [4.5, 0.5, 2], terrain: [6, 0.4, 6], rock: [0.5, 0.35, 0.5], curve: [2.08, 4.16, 2], letterN: [0.8, 1, 0.4] };
export const startSize = (kind: PrimitiveKind): Vec3 => START[kind] ?? [1, 1, 1];

export function newPrimitive(kind: PrimitiveKind, p: Vec3 = [0, 0.5, 0], size: Vec3 = [1, 1, 1]): SceneObject {
  const o = newObject('mesh', SHAPE_NAMES[kind], p);
  o.primitive = { kind, size: startSize(kind).map((v, i) => v * size[i]) as Vec3, segments: segmentsOf(kind), ...(kind === 'gap' ? { gap: 0.5 } : kind === 'curve' ? { arc: 180 } : {}) };
  o.mesh = primitiveMesh(o.primitive);
  return o;
}

export const zoneColors: Record<ZoneRole, string> = {
  goal: '#3ecf6e', hazard: '#e5484d', reward: '#46a7f5', penalty: '#d86aa4', spawn: '#b18cff', boundary: '#e8d44d', path: '#38d1c4', finish: '#ffffff', air: '#9fc3d9',
};

/** A steady breeze along +X, for new wind zones. */
export const defaultAir = (): AirProps => ({ wind: [4, 0, 0], gust: 0, period: 4, turbulence: 0, scale: 4, dust: 0, color: '#c9a777' });

/** What the role of a zone is called. */
export const roleName = (role: ZoneRole) => (role === 'air' ? 'wind' : role);
export function newZone(role: ZoneRole, p: Vec3 = [0, 0, 0], shape: ZoneProps['shape'] = 'box', points: Vec3[] = []): SceneObject {
  const o = newObject('zone', roleName(role)[0].toUpperCase() + roleName(role).slice(1), p);
  o.collection = 'Objectives';
  o.material.color = zoneColors[role];
  o.material.opacity = 0.35;
  o.transform.s = shape === 'box' ? [2, 1, 2] : shape === 'sphere' ? [1, 1, 1] : [1, 1, 1];
  o.zone = {
    role, shape, points, height: 1,
    value: role === 'goal' ? 10 : role === 'hazard' ? -10 : role === 'reward' ? 1 : role === 'penalty' ? -1 : role === 'finish' ? 10 : 0,
    endEpisode: role === 'goal' || role === 'hazard' || role === 'finish',
    pathWidth: 1, checkpoints: 8, timeLimit: 0, ...(role === 'air' ? { air: defaultAir() } : {}),
  };
  return o;
}

/** Give a zone another role. What still has its role's usual sign and color follows; what was set by hand stays. */
export function setRole(o: SceneObject, role: ZoneRole) {
  const z = o.zone!, costs = (r: ZoneRole) => r === 'hazard' || r === 'penalty', pays = (r: ZoneRole) => r === 'goal' || r === 'finish' || r === 'reward';
  if (o.material.color === zoneColors[z.role]) o.material.color = zoneColors[role];
  if ((costs(role) && z.value > 0) || (pays(role) && z.value < 0)) z.value = -z.value;
  z.role = role;
  if (role === 'air') z.air ??= defaultAir();
  if (role === 'path' && z.points.length < 2) layPath(o);
}

/** A path is followed along a line: turn a box or ball zone into one along its longer side. */
export function layPath(o: SceneObject) {
  const z = o.zone!, t = o.transform, [x, y, w] = z.shape === 'sphere' ? t.s.map(v => v * 2) : t.s, long = x >= w, half = Math.max(x, w) / 2;
  z.shape = 'polyline'; z.points = long ? [[-half, 0, 0], [half, 0, 0]] : [[0, 0, -half], [0, 0, half]]; z.pathWidth = Math.min(x, w);
  t.p = [t.p[0], t.p[1] - y / 2 + 0.02, t.p[2]]; t.s = [1, 1, 1];
}

export const emitterDefaults = (): EmitterProps => ({
  preset: 'sparks', trigger: 'always', threshold: 5, attach: { kind: 'none', id: '' },
  rate: 40, burst: 30, maxParticles: 400, speed: 2, spread: 30, direction: [0, 1, 0],
  gravity: -2, drag: 0.5, lifespan: 1.2, size: 0.08, sizeVar: 0.3, sizeEnd: 0.2,
  color: '#ffcc55', colorEnd: '#ff5522', colorVar: 0.1, opacity: 1, blend: 'additive', collide: false,
});

export function newEmitter(p: Vec3 = [0, 0.5, 0]): SceneObject {
  const o = newObject('emitter', 'Emitter', p);
  o.collection = 'Effects';
  o.emitter = emitterDefaults();
  return o;
}

export function newJoint(name: string, parentId: string | null, position: Vec3, mode: JointDef['controlMode'] = 'ai'): JointDef {
  return {
    id: uid(), name, parentId, kind: 'hinge', position: [...position], pivot: null, rotation: [0, 0, 0], axis: [0, 0, 1],
    minAngle: -60, maxAngle: 60, motorStrength: 40, damping: 4, mass: 1, friction: 0.9,
    controlMode: parentId ? mode : 'free', rangeId: null, restAngle: 0, meta: {},
  };
}

export function newPart(jointId: string, shape: BodyPart['shape'], size: Vec3, offset: Vec3 = [0, 0, 0], color = '#c9d1dc'): BodyPart {
  return { id: uid(), name: shape, jointId, shape, size: [...size], offset: [...offset], rotation: [0, 0, 0], color, density: 1, friction: 0.9, aero: 0 };
}

export function newSensor(type: SensorDef['type'], name: string = type): SensorDef {
  return {
    id: uid(), name, type, jointId: null, targetId: null, direction: [1, 0, 0],
    range: type === 'raycast' ? 6 : type === 'airflow' ? 15 : type === 'relativePosition' ? 3 : 10, angle: type === 'raycast' ? 90 : 0, resolution: type === 'raycast' ? 5 : 1,
    frequency: 0, noise: 0, normalize: true, enabled: true, debug: true, ...(type === 'targetDistance' || type === 'objectProximity' ? { height: true } : {}),
  };
}

export function newAction(type: ActionDef['type'], jointIds: string[] = [], name: string = type): ActionDef {
  return { id: uid(), name, type, jointIds, dof: 0, targetId: null, min: type === 'suction' ? 0 : -1, max: 1, defaultValue: 0, scale: 1, smoothing: 0, invert: false, enabled: true };
}

export function newReward(type: RewardRule['type'], value: number, name: string = type): RewardRule {
  return { id: uid(), name, type, value, axis: 'x', targetId: null, jointId: null, formula: type === 'condition' ? 'height > 1' : 'vx', rangeId: null, enabled: true, ...(type === 'targetDistance' ? { height: true } : {}) };
}

export function newAgent(name = 'Agent', p: Vec3 = [0, 1, 0]): AgentDef {
  return {
    id: uid(), name, visible: true, locked: false,
    spawn: { p: [...p], r: [0, 0, 0], jitter: 0 }, rootFixed: false,
    joints: [], parts: [], sensors: [], actions: [],
    brain: { hidden: [12], activation: 'tanh' }, savedBrain: null,
    failure: { fallHeight: 0, maxTilt: 0, tiltJointId: null, hazardEnds: true, boundaryEnds: true, goalEnds: true },
    meta: {},
  };
}

export const defaultTraining = (): TrainingConfig => ({
  agentId: null, algorithm: 'ga', populationSize: 48, generations: 0, episodeSeconds: 8,
  mutationRate: 0.1, mutationAmount: 0.4, crossover: 0.5, elitism: 2, selection: 'tournament',
  seed: 1, workers: 0, preserveChampion: true, randomizeSpawn: false,
});

export function newRange(name: string, start: number, end: number, color = '#4c9aff'): TimeRange {
  return { id: uid(), name, start, end, color, active: true };
}

export function newProject(name = 'Untitled experiment'): Project {
  const now = Date.now();
  return {
    schemaVersion: SCHEMA_VERSION, id: uid(),
    meta: { name, description: '', created: now, modified: now, template: '' },
    settings: { seed: 1, gravity: 9.81, physicsHz: 60, solverIterations: 4, groundFriction: 0.9, ground: true },
    objects: [], agents: [], rewards: [],
    animation: { fps: 30, start: 0, end: 120, loop: true, tracks: [], ranges: [], markers: [] },
    training: defaultTraining(), runs: [],
    editor: { camera: { p: [6, 5, 8], target: [0, 0.5, 0] }, mode: 'build', checklist: {} },
  };
}
