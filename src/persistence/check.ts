// One check for all project data the app did not just make itself: files, stored projects and recovery copies.
// What is missing is filled in silently, because older versions lacked some fields. What is wrong is repaired and listed.
import type { AirProps, ActionDef, ActionType, AgentDef, AppMode, BodyPart, EmitterProps, JointDef, Keyframe, LightProps, MeshData, PhysicsProps, PrimitiveParams, Project, RewardRule, RewardType, SavedRun, SceneObject, SensorDef, SensorType, SerializedGenome, Track, TrainingConfig, Vec3, ZoneProps } from '../model/types';
import { defaultAir, defaultPhysics, defaultTraining, emitterDefaults, LIMITS, newAction, newAgent, newJoint, newObject, newPart, newProject, newReward, newSensor, newZone, uid } from '../model/defaults';
import { primitiveMesh } from '../geometry/MeshData';

type Raw = Record<string, unknown>;
type Rules<T> = { [K in keyof T]?: (x: unknown, what: string) => T[K] };
const isObj = (x: unknown): x is Raw => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isId = (x: unknown): x is string => typeof x === 'string' && x !== '';
const isVec = (x: unknown): x is Vec3 => Array.isArray(x) && x.length === 3 && x.every(isNum);

const WORDS: Record<string, string> = { p: 'position', r: 'rotation', s: 'scale', episodeSeconds: 'episode length', populationSize: 'population', physicsHz: 'physics rate', fps: 'frame rate', V: 'points', learner: 'way of breeding' };
export const words = (key: string) => WORDS[key] ?? key.replace(/[A-Z]/g, c => ' ' + c.toLowerCase());

class Checker {
  at = ''; // the thing being checked, in the user's words
  constructor(private repairs: string[]) {}
  bad<T>(what: string, use: T): T { const s = this.at ? `${this.at}: ${what}` : what; if (!this.repairs.includes(s)) this.repairs.push(s); return use; }
  num(x: unknown, d: number, what: string, min = -Infinity, max = Infinity): number {
    if (x === undefined) return d;
    if (!isNum(x)) return this.bad(what, d);
    return x < min ? this.bad(what, min) : x > max ? this.bad(what, max) : x;
  }
  one<T extends string>(x: unknown, options: readonly T[], d: T, what: string): T { return x === undefined ? d : options.includes(x as T) ? (x as T) : this.bad(what, d); }
  name(x: unknown, d: string): string { return x === undefined ? d : typeof x === 'string' && x.trim() ? x : this.bad('name', isNum(x) ? String(x) : d); }
  color(x: unknown, d: string, what: string): string { return x === undefined ? d : typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x) ? x : this.bad(what, d); }
  ref(x: unknown, what: string, known?: Set<string>): string | null { return x === undefined || x === null || x === '' ? null : isId(x) && (!known || known.has(x)) ? x : this.bad(what, null); }
  /** A value of the same kind as the sample. */
  like<T>(x: unknown, d: T, what: string): T {
    if (x === undefined) return d;
    if (typeof d === 'number') return this.num(x, d, what) as T;
    if (Array.isArray(d)) return Array.isArray(x) && x.length === d.length && x.every(isNum) ? (x as T) : this.bad(what, d);
    if (isObj(d)) return isObj(x) ? (x as T) : this.bad(what, d);
    return typeof x === typeof d ? (x as T) : this.bad(what, d);
  }
  /** An object with every field of the sample, each checked by its rule or against the sample. Fields unknown here are kept. */
  fill<T extends object>(x: unknown, d: T, what: string, rules: Rules<T> = {}): T {
    const src: Raw = isObj(x) ? x : x === undefined ? {} : this.bad(what, {}), out: Raw = { ...src };
    for (const k of Object.keys(d)) out[k] = rules[k as keyof T] ? rules[k as keyof T]!(src[k], words(k)) : this.like(src[k], d[k as keyof T], words(k));
    for (const k of Object.keys(rules)) if (!(k in d) && src[k] !== undefined) out[k] = rules[k as keyof T]!(src[k], words(k)); // optional fields
    return out as T;
  }
  list<T>(x: unknown, what: string, item: (x: unknown) => T | null): T[] {
    if (x === undefined) return [];
    if (!Array.isArray(x)) return this.bad(what, []);
    return x.map(item).filter((v): v is T & {} => v !== null);
  }
  /** A list of things with an id. Anything that is no such thing is left out; a missing or repeated id is replaced. */
  things<T extends { id: string }>(x: unknown, what: string, item: (x: Raw) => T | null): T[] {
    const seen = new Set<string>(), at = this.at;
    const out = this.list(x, what, v => {
      this.at = at;
      if (!isObj(v)) return this.bad(`an unreadable entry in ${what} was left out`, null);
      const own = isId(v.id) && !seen.has(v.id), id = own ? (v.id as string) : uid(), out = item({ ...v, id });
      seen.add(id); this.at = at;
      return out && !own ? this.bad(`an entry in ${what} had no id of its own`, out) : out;
    });
    this.at = at;
    return out;
  }
  numbers(x: unknown, what: string): number[] { return this.list(x, what, v => (isNum(v) ? v : this.bad(what, 0))); }
  record(x: unknown, what: string): Record<string, number> { if (x === undefined) return {}; if (!isObj(x)) return this.bad(what, {}); return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, isNum(v) ? v : this.bad(what, 0)])); }
}

/** Every parent must exist and nothing may be its own ancestor: such a thing cannot be drawn or simulated (older versions could save a loop when grouping). The first one in a loop moves up to `top`. */
function repairParents(items: { id: string; name: string; parentId: string | null }[], c: Checker, kind: string, top: () => string | null) {
  const byId = new Map(items.map(o => [o.id, o]));
  for (const o of items) {
    if (o.parentId && !byId.has(o.parentId)) { o.parentId = null; o.parentId = c.bad(`${kind} “${o.name}” had a parent that does not exist`, top()); if (o.parentId === o.id) o.parentId = null; }
    const seen = new Set<string>();
    for (let id = o.parentId; id && !seen.has(id); id = byId.get(id)?.parentId ?? null) {
      if (id === o.id) { o.parentId = c.bad(`${kind} “${o.name}” was its own ancestor`, top()); break; }
      seen.add(id);
    }
  }
}

const TYPES = ['mesh', 'zone', 'emitter', 'light', 'camera', 'group'] as const satisfies readonly SceneObject['type'][];
const SHAPES = ['cube', 'sphere', 'cylinder', 'cone', 'capsule', 'plane', 'roundedBox', 'ramp', 'stairs', 'gap', 'terrain', 'rock', 'curve', 'letterN'] as const satisfies readonly PrimitiveParams['kind'][];
const SENSORS = ['propellant', 'damage', 'relativeRotation', 'position', 'velocity', 'rotation', 'jointAngle', 'jointVelocity', 'raycast', 'targetDistance', 'groundContact', 'collision', 'boundaryProximity', 'timeRemaining', 'objectProximity', 'clock', 'angularVelocity', 'relativePosition', 'touch', 'airflow'] as const satisfies readonly SensorType[];
const ACTIONS = ['jointTarget', 'jointTorque', 'jointSpeed', 'moveForward', 'turn', 'jump', 'flap', 'extend', 'retract', 'particleEvent', 'thrust', 'suction', 'custom'] as const satisfies readonly ActionType[];
const REWARDS = ['goalEnter', 'boundaryLeave', 'hazardTouch', 'targetDistance', 'velocity', 'stability', 'upright', 'groundContact', 'energy', 'survival', 'pathProgress', 'collisionCount', 'completionTime', 'formula', 'condition', 'contact'] as const satisfies readonly RewardType[];
const MODES = ['project', 'build', 'rig', 'animate', 'experiment', 'train', 'analyze'] as const satisfies readonly AppMode[];
const ALGORITHMS = ['ga', 'es', 'neat', 'rl'] as const;
const ACTIVATIONS = ['tanh', 'relu', 'sigmoid'] as const;

function mesh(c: Checker, x: unknown): { mesh: MeshData; ok: boolean } {
  if (!isObj(x) || !Array.isArray(x.V)) return { mesh: { V: [], E: [], F: [] }, ok: false };
  const V = x.V.map(v => (isVec(v) ? v : null)), n = V.length, inside = (i: unknown) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < n;
  const F = (Array.isArray(x.F) ? x.F : []).filter(f => Array.isArray(f) && f.length >= 3 && f.every(inside)), E = (Array.isArray(x.E) ? x.E : []).filter(e => Array.isArray(e) && e.length === 2 && e.every(inside));
  const ok = !V.includes(null) && Array.isArray(x.F) && F.length === x.F.length && (x.E === undefined || (Array.isArray(x.E) && E.length === x.E.length));
  return { mesh: { V: V.map(v => v ?? [0, 0, 0]), E, F }, ok };
}

const air = (c: Checker, v: unknown) => c.fill<AirProps>(v, defaultAir(), 'air', {
  gust: (n, w) => c.num(n, 0, w, 0), period: (n, w) => c.num(n, 4, w, 0.1), turbulence: (n, w) => c.num(n, 0, w, 0), scale: (n, w) => c.num(n, 4, w, 0.1), dust: (n, w) => c.num(n, 0, w, 0, 1), color: (n, w) => c.color(n, '#c9a777', w),
});
// optional values: missing means what it always meant, so nothing is filled in
/** An optional number that has to be above 0. */
const above = (c: Checker) => (v: unknown, w: string) => (v === undefined || (isNum(v) && v > 0) ? v as number | undefined : c.bad(w, undefined));
const few = <T>(c: Checker, d: T) => (v: unknown, w: string) => (v === undefined ? undefined : c.like(v, d, w)) as T | undefined;
const team = (c: Checker) => (v: unknown) => (typeof v === 'string' && v.trim() ? v : v === undefined || v === '' ? undefined : c.bad('team', undefined));

function object(c: Checker, x: Raw): SceneObject {
  const share = (max: number) => (n: unknown, w: string) => (n === undefined ? undefined : c.num(n, 0, w, 0, max));
  c.at = `Object “${typeof x.name === 'string' ? x.name : '?'}”`;
  const type = c.one(x.type, TYPES, x.mesh || x.primitive ? 'mesh' : x.zone ? 'zone' : 'group', 'type'), hex = (v: unknown, what: string) => c.color(v, '#8a94a6', what);
  const o = c.fill<SceneObject>(x, newObject(type, 'Object'), 'object', {
    type: () => type, name: v => c.name(v, 'Object'), parentId: v => c.ref(v, 'parent'), rangeId: v => c.ref(v, 'time range'), team: team(c), worth: few(c, 1),
    vary: v => (isObj(v) ? c.fill<NonNullable<SceneObject['vary']>>(v, {}, 'variation', { move: few<Vec3>(c, [0, 0, 0]), turn: share(180), tumble: few(c, false), mass: share(0.95), friction: share(0.95) }) : v === undefined ? undefined : c.bad('variation', undefined)), collection: v => (typeof v === 'string' && v ? v : 'Scene'),
    transform: v => c.fill(v, { p: [0, 0, 0] as Vec3, r: [0, 0, 0] as Vec3, s: [1, 1, 1] as Vec3 }, 'transform'),
    material: v => c.fill(v, newObject(type, '').material, 'material', { color: hex }),
    physics: v => c.fill<PhysicsProps>(v, defaultPhysics(type === 'mesh' ? 'static' : 'none'), 'physics', {
      body: (b, w) => c.one(b, ['static', 'dynamic', 'kinematic', 'none'], 'static', w), collider: (b, w) => c.one(b, ['auto', 'box', 'sphere', 'convex', 'mesh', 'none'], 'auto', w), layer: (b, w) => c.num(b, 0, w, 0, 15),
    }),
  });
  delete o.primitive; delete o.mesh; delete o.zone; delete o.emitter; delete o.light;
  if (type === 'mesh') {
    const pr = x.primitive, whole = isObj(pr) && SHAPES.includes(pr.kind as 'cube') && isVec(pr.size) && isNum(pr.segments);
    if (whole) {
      o.primitive = { ...(pr as unknown as PrimitiveParams), segments: Math.max(1, Math.min(LIMITS.segments[1], Math.round(pr.segments as number))), ...(pr.arc === undefined ? {} : { arc: c.num(pr.arc, 180, 'bend', ...LIMITS.arc) }) };
      if (o.primitive.seed !== undefined && !isNum(o.primitive.seed)) o.primitive.seed = c.bad('shape number', 1);
      if (o.primitive.gap !== undefined && !(isNum(o.primitive.gap) && o.primitive.gap >= 0)) o.primitive.gap = c.bad('gap', 0.5);
    } else if (pr !== undefined) c.bad('shape settings', null);
    const m = mesh(c, x.mesh);
    o.mesh = m.ok ? m.mesh : c.bad('mesh', o.primitive ? primitiveMesh(o.primitive) : m.mesh);
  }
  if (type === 'zone') o.zone = c.fill<ZoneProps>(x.zone ?? c.bad('objective settings', {}), newZone('goal').zone!, 'objective settings', {
    role: (v, w) => c.one(v, ['goal', 'hazard', 'reward', 'penalty', 'spawn', 'boundary', 'path', 'finish', 'air'], 'goal', w), shape: (v, w) => c.one(v, ['box', 'sphere', 'polygon', 'polyline'], 'box', w),
    points: (v, w) => c.list(v, w, p => (isVec(p) ? p : c.bad(w, null))), checkpoints: (v, w) => c.num(v, 8, w, 1, 1000), body: (v, w) => (v === undefined ? undefined : c.ref(v, w)), air: v => (v === undefined ? undefined : air(c, v)),
  });
  if (o.zone?.role === 'air') o.zone.air ??= defaultAir();
  if (type === 'emitter') o.emitter = c.fill<EmitterProps>(x.emitter ?? c.bad('particle settings', {}), emitterDefaults(), 'particle settings', {
    preset: (v, w) => c.one(v, ['sparks', 'smoke', 'fire', 'dust', 'bubbles', 'confetti', 'energy', 'trail', 'debris'], 'sparks', w),
    trigger: (v, w) => c.one(v, ['always', 'timeline', 'spawn', 'collision', 'goal', 'failure', 'rewardThreshold', 'jointActive', 'generation'], 'always', w),
    attach: v => c.fill<EmitterProps['attach']>(v, { kind: 'none', id: '' }, 'attachment', { kind: (k, w) => c.one(k, ['none', 'object', 'joint', 'vertex', 'face', 'zone'], 'none', w), agentId: (k, w) => c.ref(k, w) ?? undefined, index: (k, w) => c.num(k, 0, w, 0) }),
    color: hex, colorEnd: hex, blend: (v, w) => c.one(v, ['normal', 'additive'], 'additive', w), maxParticles: (v, w) => c.num(v, 400, w, ...LIMITS.particles),
  });
  if (type === 'light') o.light = c.fill<LightProps>(x.light ?? c.bad('light settings', {}), { kind: 'point', intensity: 1, color: '#ffffff' }, 'light settings', {
    kind: (v, w) => c.one(v, ['ground', 'spot', 'point', 'directional', 'ambient'], 'point', w), color: hex, angle: (v, w) => c.num(v, 40, w), softness: (v, w) => c.num(v, 0.4, w), range: (v, w) => c.num(v, 30, w), radius: (v, w) => c.num(v, 1, w), shadows: (v, w) => c.like(v, true, w),
  });
  return o;
}

function genome(c: Checker, x: unknown, what: string): SerializedGenome | null {
  if (x === undefined || x === null) return null;
  const g = x as SerializedGenome, ids = new Set<unknown>(isObj(x) && Array.isArray(g.nodes) ? g.nodes.map(n => n?.id) : []);
  const ok = ids.size > 0 && ids.size === g.nodes.length && g.nodes.every(n => isObj(n) && isNum(n.id) && isNum(n.layer) && ['in', 'hidden', 'out', 'bias'].includes(n.kind))
    && Array.isArray(g.conns) && g.conns.every(k => isObj(k) && ids.has(k.from) && ids.has(k.to) && isNum(k.w)) && ACTIVATIONS.includes(g.activation);
  if (!ok) return c.bad(what, null);
  if (g.simulation !== undefined && !isNum(g.simulation)) delete g.simulation;
  if (g.name !== undefined && typeof g.name !== 'string') delete g.name;
  return g;
}
/** A brain from a file, or null when it cannot be used. Its nodes need names, because they say what it was made for. */
export function readGenome(x: unknown): SerializedGenome | null { const g = genome(new Checker([]), x, 'brain'); return g?.nodes.every(n => typeof n.label === 'string') ? g : null; }

function agent(c: Checker, x: Raw): AgentDef {
  const me = `Agent “${typeof x.name === 'string' ? x.name : '?'}”`, d = newAgent(), label = (v: Raw, kind: string) => { c.at = `${me}, ${kind} “${typeof v.name === 'string' ? v.name : '?'}”`; };
  c.at = me;
  const joints = c.things<JointDef>(x.joints, 'joints', j => {
    label(j, 'joint');
    const parentId = c.ref(j.parentId, 'parent');
    return c.fill(j, newJoint('Joint', parentId, [0, 0, 0]), 'joint', {
      parentId: () => parentId, name: v => c.name(v, 'Joint'), kind: (v, w) => c.one(v, ['hinge', 'ball', 'slider'], 'hinge', w), pivot: (v, w) => (v === undefined || v === null ? null : isVec(v) ? v : c.bad(w, null)),
      axis: (v, w) => { const a = c.like<Vec3>(v, [0, 0, 1], w); return a.some(n => n !== 0) ? a : c.bad(w, [0, 0, 1]); }, controlMode: (v, w) => c.one(v, ['stiff', 'free', 'ai', 'timeline', 'hybrid'], parentId ? 'ai' : 'free', w), rangeId: v => c.ref(v, 'time range'),
    });
  });
  const root = () => joints.find(j => !j.parentId)?.id ?? null;
  repairParents(joints, c, 'joint', root);
  const height = (v: unknown, w: string) => (v === undefined ? undefined : c.like(v, false, w)); // missing in older projects, and that means something
  const known = new Set(joints.map(j => j.id)), joint = (v: unknown, w: string) => c.ref(v, w, known);
  return c.fill<AgentDef>(x, d, 'agent', {
    name: v => c.name(v, 'Agent'), joints: () => joints,
    spawn: v => c.fill(v, d.spawn, 'spawn point'),
    parts: v => c.things<BodyPart>(v, 'body parts', pt => {
      label(pt, 'part');
      const on = joint(pt.jointId, 'joint') ?? root(); if (!on) return c.bad('left out, because the agent has no joints', null);
      const part = c.fill<BodyPart>(pt, newPart(on, 'box', [0.1, 0.1, 0.1]), 'part', { jointId: () => on, name: n => c.name(n, 'Part'), shape: (s, w) => c.one(s, ['box', 'sphere', 'capsule', 'cylinder', 'mesh'], 'box', w), color: (k, w) => c.color(k, '#c9d1dc', w) });
      if (pt.mesh !== undefined || part.shape === 'mesh') { const m = mesh(c, pt.mesh); part.mesh = m.ok ? m.mesh : c.bad('mesh', m.mesh); if (!part.mesh.V.length) { delete part.mesh; if (part.shape === 'mesh') part.shape = 'box'; } }
      return part;
    }),
    sensors: v => c.things<SensorDef>(v, 'sensors', s => { label(s, 'sensor'); const type = c.one(s.type, SENSORS, 'clock', 'type'); return c.fill(s, newSensor(type), 'sensor', { type: () => type, name: n => c.name(n, type), jointId: (j, w) => joint(j, w), targetId: (t, w) => c.ref(t, w), height, local: height, resolution: (r, w) => c.num(r, 1, w, ...LIMITS.rays) }); }),
    actions: v => c.things<ActionDef>(v, 'actions', a => { label(a, 'action'); const type = c.one(a.type, ACTIONS, 'custom', 'type'); return c.fill(a, newAction(type), 'action', { type: () => type, name: n => c.name(n, type), jointIds: (j, w) => c.list(j, w, i => joint(i, 'joint')), dof: (n, w) => c.num(n, 0, w, 0, 2), mount: (m, w) => (Array.isArray(m) && m.length === 3 ? (m.map(n => (isNum(n) ? n : c.bad(w, 0))) as Vec3) : c.bad(w, undefined)), maxForce: above(c), deadZone: (n, w) => (n === undefined ? undefined : c.num(n, 0, w, 0, 0.9)), propellant: above(c), reach: above(c), reaction: few(c, 0), track: height, formula: few(c, ''), targetId: (t, w) => c.ref(t, w) }); }),
    brain: v => { c.at = me; return c.fill<AgentDef['brain']>(v, d.brain, 'brain', { hidden: (n, w) => (n === undefined ? d.brain.hidden : Array.isArray(n) && n.every(k => Number.isInteger(k) && k >= 1 && k <= 256) ? n : c.bad(w, d.brain.hidden)), activation: (a, w) => c.one(a, ACTIVATIONS, 'tanh', w) }); },
    savedBrain: v => genome(c, v, 'saved brain'),
    failure: v => c.fill(v, d.failure, 'failure conditions', { tiltJointId: joint, toughness: above(c) }),
    joins: (v, w) => (v === undefined || v === null ? undefined : c.one<NonNullable<AgentDef['joins']>>(v, ['brain', 'formulas', 'still'], 'still', w)), team: team(c), worth: few(c, 1),
  });
}

function track(c: Checker, x: Raw): Track | null {
  if (!isId(x.target)) return c.bad('a track without a target was left out', null);
  const n = /^obj:.*:(position|rotation|scale)$/.test(x.target) ? 3 : 1;
  const keys = c.list<Keyframe>(x.keys, 'keyframes', k => (isObj(k) && isNum(k.frame) && Array.isArray(k.value) && k.value.length >= n && k.value.every(isNum) ? { ...k, frame: Math.round(k.frame), value: k.value, interp: c.one(k.interp, ['linear', 'step'], 'linear', 'keyframes') } : c.bad('an unreadable keyframe was left out', null)));
  return { ...x, id: x.id as string, target: x.target, locked: c.like(x.locked, false, 'track lock'), keys: keys.sort((a, b) => a.frame - b.frame) };
}

const training = (c: Checker, x: unknown) => c.fill<TrainingConfig>(x, defaultTraining(), 'training settings', {
  agentId: v => c.ref(v, 'agent'), algorithm: (v, w) => c.one(v, ALGORITHMS, 'ga', w), selection: (v, w) => c.one(v, ['tournament', 'roulette', 'rank'], 'tournament', w),
  populationSize: (v, w) => Math.round(c.num(v, 48, w, ...LIMITS.population)), episodeSeconds: (v, w) => c.num(v, 8, w, ...LIMITS.episode), workers: (v, w) => c.num(v, 0, w, ...LIMITS.workers), generations: (v, w) => c.num(v, 0, w, 0), elitism: (v, w) => c.num(v, 2, w, 0),
  attempts: (v, w) => (v === undefined ? undefined : Math.round(c.num(v, 1, w, ...LIMITS.attempts))),
  learner: (v, w) => Math.round(c.num(v, 1, w, 1)),
});

const NO_STATS = { gen: 0, best: 0, avg: 0, worst: 0, median: 0, survival: 0, completion: 0, avgDuration: 0, diversity: 0, species: 1, mutationRate: 0, ms: 0 };
function run(c: Checker, x: Raw): SavedRun | null {
  c.at = `Saved run “${typeof x.name === 'string' ? x.name : '?'}”`;
  if (!Array.isArray(x.stats)) return c.bad('left out, because it holds no results', null);
  const rec = (v: unknown, w: string) => c.record(v, w), nums = (v: unknown, w: string) => c.numbers(v, w);
  return c.fill<SavedRun>(x, { id: '', name: 'Run', created: 0, algorithm: 'ga', config: defaultTraining(), stats: [], champion: null, championFitness: 0 }, 'run', {
    // the project copy is checked when it is used (RunStorage.projectOf)
    project: v => (isObj(v) ? (v as unknown as Project) : c.bad('project copy', undefined)), simulation: (v, w) => c.num(v, 1, w, 1), championSeed: (v, w) => c.num(v, 0, w), changed: (v, w) => c.num(v, 0, w),
    auto: (v, w) => c.like(v, false, w), of: v => (isId(v) ? v : undefined), skipped: (v, w) => c.like(v, false, w),
    again: (v, w) => c.list(v, w, s => (isObj(s) && isNum(s.simulation) && isNum(s.fitness) && isNum(s.at) ? (s as unknown as NonNullable<SavedRun['again']>[number]) : c.bad(w, null))),
    name: v => c.name(v, 'Run'), algorithm: (v, w) => c.one(v, ALGORITHMS, 'ga', w), config: v => training(c, v), champion: v => genome(c, v, 'champion brain'),
    stats: v => c.list(v, 'results', s => (isObj(s) ? c.fill<SavedRun['stats'][number]>(s, { ...NO_STATS, breakdown: {}, bestBreakdown: {}, failures: {}, histogram: [], actionActivity: [], sensorActivity: [] }, 'results', { breakdown: rec, bestBreakdown: rec, failures: rec, won: rec, histogram: nums, actionActivity: nums, sensorActivity: nums, mutationAmount: (v, w) => c.num(v, 0, w, 0) }) : c.bad('results', null))),
  });
}

export function checkRun(x: unknown, repairs: string[]): SavedRun | null { return isObj(x) && isId(x.id) ? run(new Checker(repairs), x) : null; }

export function checkProject(p: Raw, repairs: string[]): Project {
  const c = new Checker(repairs), d = newProject();
  const objects = c.things(p.objects, 'objects', x => object(c, x));
  repairParents(objects, c, 'object', () => null);
  const agents = c.things(p.agents, 'agents', x => agent(c, x));
  const rewards = c.things<RewardRule>(p.rewards, 'reward rules', r => {
    c.at = `Rule “${typeof r.name === 'string' ? r.name : '?'}”`;
    const type = c.one(r.type, REWARDS, 'survival', 'type');
    return c.fill(r, newReward(type, 1), 'rule', { type: () => type, name: v => c.name(v, type), axis: (v, w) => c.one(v, ['x', 'y', 'z', 'forward'], 'x', w), targetId: (v, w) => c.ref(v, w), jointId: (v, w) => c.ref(v, w), rangeId: v => c.ref(v, 'time range'), height: v => (v === undefined ? undefined : c.like(v, false, 'height')),
      after: v => (v === undefined ? undefined : c.ref(v, 'earlier stage')), change: few(c, false), hold: (v, w) => (v === undefined ? undefined : c.num(v, 0, w, 0)), ends: (v, w) => (v === undefined || v === null ? null : c.one<NonNullable<NonNullable<RewardRule['ends']>>>(v, ['success', 'failure'], 'success', w)), take: few(c, false) });
  });
  const runs = c.things(p.runs, 'saved runs', x => run(c, x));
  c.at = 'Animation';
  const animation = c.fill(p.animation, d.animation, 'settings', {
    fps: (v, w) => c.num(v, 30, w, ...LIMITS.fps), tracks: v => c.things(v, 'tracks', x => track(c, x)),
    ranges: v => c.things(v, 'time ranges', r => c.fill(r, { id: '', name: 'Range', start: 0, end: 30, color: '#4c9aff', active: true }, 'time range', { name: n => c.name(n, 'Range'), color: (k, w) => c.color(k, '#4c9aff', w) })),
    markers: v => c.things(v, 'markers', m => c.fill(m, { id: '', name: 'Marker', frame: 0 }, 'marker', { name: n => c.name(n, 'Marker') })),
  });
  if (animation.end <= animation.start) animation.end = c.bad('end frame', animation.start + 1);
  c.at = 'Project';
  const settings = c.fill(p.settings, d.settings, 'settings', { physicsHz: (v, w) => c.num(v, 60, w, ...LIMITS.physicsHz), solverIterations: (v, w) => c.num(v, 4, w, ...LIMITS.solver), air: v => (v === undefined || v === null ? undefined : air(c, v)) });
  delete (settings as Raw).units; // older versions stored a unit that nothing used
  return {
    schemaVersion: d.schemaVersion, id: isId(p.id) ? p.id : d.id,
    meta: c.fill(p.meta, d.meta, 'details', { name: v => c.name(v, 'Imported project') }), settings, objects, agents, rewards, animation, training: training(c, p.training), runs,
    editor: c.fill(p.editor, d.editor, 'view', {
      camera: v => c.fill(v, d.editor.camera, 'camera'), mode: (v, w) => c.one(v, MODES, 'build', w),
      checklist: (v, w) => (v === undefined ? {} : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, on]) => [k, !!on])) : c.bad(w, {})),
    }),
  };
}
