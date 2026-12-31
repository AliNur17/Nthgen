// What a running simulation shows at one moment: the poses, the values, and marks that draw what each sensor and each rule
// measures. A moment holds only numbers and text, so that a run can be looked back at after the simulation has gone on.
import RAPIER from '@dimforge/rapier3d-compat';
import { childrenOf, jointById } from '../skeleton/Skeleton';
import { controllable, dofCount, jointDofs, leafJoints } from '../agents/AgentIO';
import { edgeDistance, isShown, worldTransform } from '../scene/SceneUtil';
import type { AgentDef, JointDef, Project, RewardRule, SensorDef, Vec3 } from '../model/types';
import { DEG, clamp, quat, v3, type Quat } from '../util/math';
import { airflow } from './Air';
import { Sim } from './Sim';

/** A line, an arrow or a point in the scene that belongs to a sensor or a rule. */
export interface Mark {
  of: string; from: Vec3; to?: Vec3; arrow?: boolean;
  /** It sees, touches or counts something right now. */
  on?: boolean;
  /** Of a rule: it takes reward away right now. */
  low?: boolean;
  text?: string;
  /** Lies on the agent itself, or says something only in words: drawn when its sensor or rule stands out, not with all the others. */
  quiet?: boolean;
}
export interface Pose { p: Vec3; q: Quat }
export interface Moment {
  t: number; reward: number; breakdown: Record<string, number>; outcome: string;
  sensors: number[]; actions: number[]; /** One value per axis of every joint, as jointDofs lists them. */ joints: number[];
  root: Vec3; /** Of every agent that takes part, by joint. */ bodies: Map<string, Pose>; env: Map<string, Pose>; /** Objects and agents that were taken out of the scene. */ gone: string[]; marks: Mark[];
}

const num = (v: number, digits = 2) => { const r = +v.toFixed(digits); return (r < 0 ? '−' : '') + Math.abs(r).toFixed(digits); };
const signed = (v: number) => (v < -0.005 ? '' : '+') + num(v);
const SIZE = 0.35; // metres; of rings and axes at a body
const at = (c: Vec3, axis: Vec3, start: Vec3, angle: number) => v3.add(c, quat.rotate(quat.axisAngle(axis, angle), start));
/** A piece of a circle, from one angle to another (radians). */
function arc(of: string, c: Vec3, axis: Vec3, start: Vec3, from: number, to: number, more: Partial<Mark> = {}): Mark[] {
  const n = Math.max(1, Math.ceil(Math.abs(to - from) / 0.35));
  return Array.from({ length: n }, (_, i) => ({ of, from: at(c, axis, start, from + ((to - from) * i) / n), to: at(c, axis, start, from + ((to - from) * (i + 1)) / n), ...more }));
}

type PoseOf = (id: string) => Pose;
const live = (sim: Sim): PoseOf => id => ({ p: sim.bodyPos(id), q: sim.bodyQuat(id) });
/** Where a joint turns, about what, and which way its body points from there. */
function hinge(a: AgentDef, pose: PoseOf, j: JointDef, dof: number) {
  const pj = jointById(a, j.parentId!)!, from = pose(pj.id), pivot = j.pivot ?? j.position;
  const c = v3.add(from.p, quat.rotate(from.q, v3.sub(pivot, pj.position))), axis = quat.rotate(from.q, j.kind === 'ball' ? ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[])[dof] : v3.norm(j.axis));
  const kid = childrenOf(a, j.id)[0], part = a.parts.find(x => x.jointId === j.id);
  const own = [v3.sub(j.position, pivot), kid ? v3.sub(kid.position, pivot) : null, part ? v3.add(v3.sub(j.position, pivot), part.offset) : null].find(v => v && v3.len(v) > 0.02) ?? [0, -1, 0];
  let dir = quat.rotate(pose(j.id).q, own); dir = v3.sub(dir, v3.mul(axis, v3.dot(dir, axis))); // across the axis
  if (v3.len(dir) < 1e-3) dir = v3.cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  return { c, axis, dir: v3.mul(v3.norm(dir), 0.2) };
}
/** How far every joint may still go: its range with a line for where it is now. `on`: it is at the end of it. */
export function limitMarks(a: AgentDef, m: Moment): Mark[] {
  const pose: PoseOf = id => m.bodies.get(id) ?? { p: m.root, q: quat.id() };
  return jointDofs(a.joints.filter(j => j.parentId)).flatMap(({ j, dof }, i): Mark[] => {
    if (j.controlMode === 'stiff') return [];
    const v = m.joints[i], near = Math.min(j.kind === 'slider' ? 0.02 : 4, (j.maxAngle - j.minAngle) * 0.04), on = v <= j.minAngle + near || v >= j.maxAngle - near, { c, axis, dir } = hinge(a, pose, j, dof), here = pose(j.id).p;
    if (j.kind === 'slider') return [{ of: j.id, from: v3.add(here, v3.mul(axis, j.minAngle - v)), to: v3.add(here, v3.mul(axis, j.maxAngle - v)), on }, { of: j.id, from: here, on }];
    if (j.maxAngle - j.minAngle >= 355) return []; // it spins freely
    const lo = (j.minAngle - v) * DEG, hi = (j.maxAngle - v) * DEG;
    return [...arc(j.id, c, axis, dir, lo, hi, { on }), { of: j.id, from: c, to: at(c, axis, dir, lo), on }, { of: j.id, from: c, to: at(c, axis, dir, hi), on }, { of: j.id, from: c, to: v3.add(c, v3.mul(dir, 1.25)), on }];
  });
}

const flat = (a: Vec3, b: Vec3): Vec3 => [b[0], a[1], b[2]];
/** A line to what is measured. Without height it runs level, and a second line goes from there to the thing itself. */
function lineTo(of: string, p: Vec3, to: Vec3 | null, height: boolean, text: (d: number) => string, none: string): Mark[] {
  if (!to) return [{ of, from: p, text: none, quiet: true }];
  const end = height ? to : flat(p, to), out: Mark[] = [{ of, from: p, to: end, on: true, text: text(v3.dist(p, end)) }, { of, from: end, on: true }];
  if (v3.dist(end, to) > 0.05) out.push({ of, from: end, to });
  return out;
}
/** The point of the nearest boundary that is closest to p. */
function boundary(sim: Sim, p: Vec3): Vec3 | null {
  let best: Vec3 | null = null, least = Infinity;
  for (const z of sim.zones) {
    if (z.o.zone!.role !== 'boundary') continue;
    const far = (x: number, y: number) => edgeDistance(z.o.zone!, z.tf, [p[0] + x, p[1], p[2] + y]), d = far(0, 0), e = 1e-3; if (!(d < least)) continue;
    const gx = far(-e, 0) - far(e, 0), gz = far(0, -e) - far(0, e); // towards the edge
    let way = Math.atan2(gz, gx);
    if (Math.hypot(gx, gz) < 1.9 * e) { // two edges are equally near: look around for one
      const left = (w: number) => far(Math.cos(w) * d, Math.sin(w) * d); let step = Math.PI / 18;
      for (let k = 0, low = Infinity; k < 36; k++) { const l = left(k * step); if (l < low - 1e-9) { low = l; way = k * step; } }
      for (; step > 1e-4; step /= 2) way = [way, way - step / 2, way + step / 2].reduce((m, w) => (left(w) < left(m) - 1e-12 ? w : m));
    }
    least = d; best = [p[0] + Math.cos(way) * d, p[1], p[2] + Math.sin(way) * d];
  }
  return best;
}
const nameOf = (sim: Sim, id: string) => (id === 'ground' ? 'the ground' : `“${[...sim.project.objects, ...sim.project.agents].find(x => x.id === id)?.name ?? ''}”`);
const touches = (sim: Sim, of: string, ids: string[]): Mark[] => ids.flatMap(id => { const c = sim.contacts(id); return c.length ? c.map(x => ({ of, from: x.p, on: true })) : [{ of, from: sim.bodyPos(id) }]; });
function bumps(sim: Sim, of: string): Mark[] {
  const hit = [...sim.bodies.keys()].flatMap(id => sim.contacts(id)).filter(c => c.on !== 'ground'), names = [...new Set(hit.map(c => nameOf(sim, c.on)))];
  return hit.length ? hit.map((c, i) => ({ of, from: c.p, on: true, text: i ? undefined : `touches ${names.join(', ')}` })) : [{ of, from: sim.rootPos(), text: 'touches no object', quiet: true }];
}
const speed = (of: string, p: Vec3, v: Vec3, text: string): Mark[] => [{ of, from: p, to: v3.add(p, v3.mul(v, Math.min(0.3, 1.5 / (v3.len(v) || 1)))), arrow: true, on: true, text }];

export function sensorMarks(sim: Sim, s: SensorDef): Mark[] {
  const of = s.id, a = sim.agent, p = sim.bodyPos(s.jointId), q = sim.bodyQuat(s.jointId), root = sim.rootPos(), up: Vec3 = [0, 1, 0];
  switch (s.type) {
    case 'position': { const d = v3.sub(p, sim.spawnP); return [{ of, from: sim.spawnP, to: p, on: true, quiet: true, text: `X ${num(d[0])}  Y ${num(d[1])}  Z ${num(d[2])} m` }]; }
    case 'velocity': { const v = sim.bodyVel(s.jointId); return speed(of, p, v, `${num(v3.len(v))} m/s`); }
    case 'rotation': {
      const y = quat.rotate(q, up), tilt = Math.acos(clamp(y[1], -1, 1)) / DEG;
      return [{ of, from: p, to: v3.add(p, v3.mul(y, SIZE)), arrow: true, on: true, quiet: true, text: `leans ${num(tilt, 0)}°` }, { of, from: p, to: v3.add(p, v3.mul(quat.rotate(q, [1, 0, 0]), SIZE)), arrow: true, quiet: true }];
    }
    case 'jointAngle': case 'jointVelocity': {
      const js = (s.jointId ? a.joints.filter(j => j.id === s.jointId) : controllable(a)).filter(j => j.parentId);
      return js.flatMap(j => Array.from({ length: dofCount(j) }, (_, dof) => {
        const turning = s.type === 'jointVelocity', v = turning ? sim.jointVelocity(j.id, dof) : sim.jointAngle(j.id, dof), { c, axis, dir } = hinge(a, live(sim), j, dof), here = sim.bodyPos(j.id);
        if (j.kind === 'slider') return [{ of, from: here, to: v3.sub(here, v3.mul(axis, turning ? -v * 0.3 : v)), arrow: turning, on: true, quiet: true, text: `${num(v)} ${turning ? 'm/s' : 'm'}` }];
        const name = j.kind === 'ball' ? `${'XYZ'[dof]} ` : '', sweep = turning ? clamp(v * 0.3, -3, 3) : v * DEG;
        const line = arc(of, c, axis, dir, turning ? 0 : -sweep, turning ? sweep : 0, { on: true, quiet: true }); // to where it is, or on to where it goes
        if (turning) line[line.length - 1].arrow = true;
        line[0].text = `${name}${num(turning ? v / DEG : v, 0)}${turning ? '°/s' : '°'}`;
        return [...line, { of, from: c, to: v3.add(c, dir), on: true, quiet: true }, ...(turning ? [] : [{ of, from: c, to: at(c, axis, dir, -sweep), quiet: true }])];
      }).flat());
    }
    case 'raycast': return sim.rays.filter(r => r.sensor === s.id).map(r => ({ of, from: r.from, to: r.to, on: r.hit }));
    case 'targetDistance': return lineTo(of, p, sim.targetPoint(s.targetId, p), !!s.height, d => `${num(d)} m`, 'no target');
    case 'objectProximity': return lineTo(of, p, sim.nearestPoint(s.targetId, p), !!s.height, d => `${num(d)} m`, 'no object');
    case 'groundContact': { const js = s.jointId ? [s.jointId] : leafJoints(a).map(j => j.id); return touches(sim, of, js.length ? js : [sim.rootId()]); }
    case 'collision': return bumps(sim, of);
    case 'boundaryProximity': return lineTo(of, p, boundary(sim, p), true, d => `${num(d)} m to the edge`, 'no boundary');
    case 'timeRemaining': case 'propellant': case 'damage': { const left = clamp(s.type === 'propellant' ? sim.propellantLeft() : s.type === 'damage' ? sim.damage : 1 - sim.t / sim.T, 0, 1); return left > 1e-6 ? arc(of, root, up, [SIZE, 0, 0], 0, left * 2 * Math.PI, { on: true, quiet: true }).map((m, i) => (i ? m : { ...m, text: `${num(sim.T - sim.t, 1)} s left` })) : [{ of, from: root, text: '0.0 s left', quiet: true }]; }
    case 'clock': { const ph = (2 * Math.PI * sim.t) / Math.max(0.05, s.range); return [...arc(of, root, up, [SIZE, 0, 0], 0, 2 * Math.PI, { quiet: true }), { of, from: root, to: at(root, up, [SIZE, 0, 0], ph), arrow: true, on: true, quiet: true, text: `wave ${num(Math.sin(ph))}` }]; }
    case 'angularVelocity': { const w = sim.bodySpin(s.jointId); return v3.len(w) < 0.01 ? [{ of, from: p, text: '0.00 rad/s', quiet: true }] : speed(of, p, w, `${num(v3.len(w))} rad/s`); } // the axis it turns about
    case 'relativePosition': case 'relativeRotation': return lineTo(of, p, sim.targetPoint(s.targetId, p), true, d => `${num(d)} m`, 'no target');
    case 'touch': {
      const hit = sim.touching(s.jointId, s.targetId), names = [...new Set(hit.map(c => nameOf(sim, c.on)))];
      return hit.length ? hit.map((c, i) => ({ of, from: c.p, on: true, text: i ? undefined : `touches ${names.join(', ')}` })) : [{ of, from: p, text: 'touches nothing it looks for', quiet: true }];
    }
    case 'airflow': { const v = airflow(sim, s.jointId), n = v3.len(v); return [{ of, from: v3.sub(p, v3.mul(v, Math.min(0.1, 1.5 / (n || 1)))), to: p, arrow: true, on: n > 0.01, quiet: n < 0.01, text: `${num(n)} m/s of air` }]; } // it blows against the body
  }
}

/** What a rule looks at, with what it has paid so far and what it pays per second. */
export function ruleMarks(sim: Sim, r: RewardRule, perSecond?: number): Mark[] {
  const of = r.id, p = sim.bodyPos(r.jointId), q = sim.bodyQuat(r.jointId), root = sim.rootPos(), name = sim.names.get(r.id) ?? r.name, total = sim.breakdown[name] ?? 0;
  const aimed = r.type === 'targetDistance' || (['pathProgress', 'formula', 'condition'].includes(r.type) && !!r.targetId), aim = aimed ? sim.target(r.targetId, p)?.name : undefined, way = aim ? `, to ${aim}` : r.type === 'velocity' && r.axis !== 'forward' ? `, along ${r.axis.toUpperCase()}` : '';
  const stage = r.after && !sim.met.has(r.after) ? sim.project.rewards.find(x => x.id === r.after) : null, held = r.type === 'condition' ? sim.lasting(r.id) : 0;
  const state = stage ? `, waits for “${stage.name}”` : r.type !== 'condition' && r.type !== 'contact' ? '' : sim.met.has(r.id) ? (r.type === 'contact' ? ', touched' : ', met') : held > 0 && r.hold ? `, held ${num(held, 1)} of ${num(r.hold, 1)} s` : r.type === 'condition' ? ', not met yet' : ', no touch yet';
  const says = `${name}: ${signed(total)}${perSecond === undefined ? '' : ` (${signed(perSecond)} per s)`}${way}${state}`;
  const zone = (role: string) => { const z = sim.zones.filter(x => x.o.zone!.role === role).map(x => x.tf.p).sort((a, b) => v3.dist(a, p) - v3.dist(b, p))[0]; return z ?? null; };
  const marks = ((): Mark[] => {
    switch (r.type) {
      case 'targetDistance': return lineTo(of, p, sim.targetPoint(r.targetId, p), !!r.height, () => '', '');
      case 'goalEnter': case 'completionTime': return lineTo(of, p, sim.targetPoint(null) ?? zone('path'), true, () => '', '');
      case 'pathProgress': return lineTo(of, p, sim.targetPoint(r.targetId), true, () => '', '');
      case 'hazardTouch': return lineTo(of, p, zone('hazard'), true, () => '', '').map(m => ({ ...m, quiet: true }));
      case 'boundaryLeave': return lineTo(of, p, boundary(sim, p), true, () => '', '').map(m => ({ ...m, quiet: true }));
      case 'velocity': { const v = sim.bodyVel(r.jointId), d: Vec3 = r.axis === 'forward' ? quat.rotate(sim.bodyQuat(null), [1, 0, 0]) : ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[])['xyz'.indexOf(r.axis)]; return speed(of, p, v3.mul(d, v3.dot(v, d)), ''); }
      case 'upright': return [{ of, from: p, to: v3.add(p, v3.mul(quat.rotate(q, [0, 1, 0]), SIZE)), arrow: true, on: true, quiet: true }];
      case 'groundContact': return touches(sim, of, r.jointId ? [r.jointId] : [...sim.bodies.keys()]).map(m => ({ ...m, quiet: true }));
      case 'collisionCount': return bumps(sim, of);
      case 'contact': {
        const hit = sim.touching(r.jointId, r.targetId).filter(c => c.on !== 'ground'); if (hit.length) return hit.map(c => ({ of, from: c.p, on: true }));
        return r.targetId ? lineTo(of, p, sim.nearestPoint(r.targetId, p), true, () => '', '').map(m => ({ ...m, on: false })) : [{ of, from: p, quiet: true }];
      }
      case 'formula': case 'condition': return r.targetId ? lineTo(of, r.jointId ? p : root, sim.targetPoint(r.targetId, p), true, () => '', '').map(m => ({ ...m, on: held > 0 })) : [{ of, from: p, quiet: true, on: held > 0 }];
      default: return [{ of, from: root, quiet: true }];
    }
  })();
  return marks.map((m, i) => ({ ...m, on: m.on && !stage, text: i ? undefined : says, low: (perSecond ?? 0) < -0.005 }));
}

/** Where every body of a run is, of all agents that take part. */
export const allBodies = (sim: Sim) => { const out = sim.transforms(); for (const o of sim.others) for (const [id, t] of o.transforms()) out.set(id, t); return out; };

/** The moment a simulation is at. `before`: an earlier one, to say what each rule pays per second. */
export function momentOf(sim: Sim, before?: Moment | null): Moment {
  const span = before ? sim.t - before.t : 0, rate = (id: string) => { const n = sim.names.get(id) ?? ''; return span > 1e-9 ? ((sim.breakdown[n] ?? 0) - (before!.breakdown[n] ?? 0)) / span : undefined; };
  return {
    t: sim.t, reward: sim.reward, breakdown: { ...sim.breakdown }, outcome: sim.outcome,
    sensors: [...sim.sensorValues], actions: [...sim.actionValues], joints: jointDofs(sim.agent.joints.filter(j => j.parentId)).map(({ j, dof }) => sim.jointAngle(j.id, dof)),
    root: sim.rootPos(), bodies: allBodies(sim), env: sim.envTransforms(), gone: [...sim.gone],
    marks: [...sim.agent.sensors.filter(s => s.enabled).flatMap(s => sensorMarks(sim, s)), ...sim.project.rewards.filter(r => r.enabled).flatMap(r => ruleMarks(sim, r, rate(r.id)))],
  };
}

/** A shape that physics uses, as it lies in its body; for things that never move, in the world. */
export interface Shape { /** The object or agent it belongs to. */ of: string; body: string | null; kind: 'agent' | 'static' | 'dynamic' | 'kinematic'; form: 'ball' | 'box' | 'capsule' | 'cylinder' | 'cone' | 'mesh'; size: Vec3; vertices?: Float32Array; indices?: Uint32Array; pose: Pose }
/** Mass of a body of an agent, and where its middle lies in the body. */
export interface Mass { agent: string; body: string; mass: number; com: Vec3 }
export interface PhysicsView { shapes: Shape[]; masses: Mass[] }

function shapeOf(c: RAPIER.Collider, kind: Shape['kind'], of: string, body: string | null): Shape | null {
  const t = body ? c.translationWrtParent()! : c.translation(), r = body ? c.rotationWrtParent()! : c.rotation(), type = c.shapeType(), T = RAPIER.ShapeType;
  const make = (form: Shape['form'], size: Vec3, more: Partial<Shape> = {}): Shape => ({ of, body, kind, form, size, pose: { p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w] }, ...more });
  if (type === T.Ball) return make('ball', [c.radius(), 0, 0]);
  if (type === T.Cuboid) { const e = c.halfExtents()!; return make('box', [e.x * 2, e.y * 2, e.z * 2]); }
  if (type === T.Capsule || type === T.Cylinder || type === T.Cone) return make(type === T.Capsule ? 'capsule' : type === T.Cylinder ? 'cylinder' : 'cone', [c.radius(), c.halfHeight() * 2, 0]);
  const vertices = c.vertices(), indices = c.indices();
  return vertices?.length ? make('mesh', [1, 1, 1], { vertices: new Float32Array(vertices), indices: indices && new Uint32Array(indices) }) : null;
}
const massOf = (agent: string, body: string, b: RAPIER.RigidBody): Mass => { const m = b.localCom(); return { agent, body, mass: b.mass(), com: [m.x, m.y, m.z] }; };

/** The collision shapes and masses of a running simulation as the physics engine has them, without the ground. */
export function physicsView(sim: Sim): PhysicsView {
  const shapes: Shape[] = [];
  sim.world.forEachCollider(c => {
    const who = sim.colliderOwner.get(c.handle); if (!who || who.kind === 'ground') return;
    const s = who.kind === 'agent' ? shapeOf(c, 'agent', who.agent!, who.id) : shapeOf(c, sim.project.objects.find(o => o.id === who.id)!.physics.body as Shape['kind'], who.id, sim.envBodies.has(who.id) ? who.id : null);
    if (s) shapes.push(s);
  });
  return { shapes, masses: [sim, ...sim.others].flatMap(s => [...s.bodies].map(([id, b]) => massOf(s.agent.id, id, b))) };
}
/** The same for a project at rest, with all its agents. What physics cannot use is left out; the warnings name it. */
export function plannedView(p: Project): PhysicsView {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 }), out: PhysicsView = { shapes: [], masses: [] }, bodies: [string, string, RAPIER.RigidBody][] = [];
  const add = (cd: RAPIER.ColliderDesc, b: RAPIER.RigidBody, kind: Shape['kind'], of: string, id = of) => { const s = shapeOf(world.createCollider(cd, b), kind, of, id); if (s) out.shapes.push(s); };
  for (const o of p.objects) {
    if (o.type !== 'mesh' || !o.mesh || o.physics.body === 'none' || o.physics.collider === 'none' || !isShown(p, o)) continue;
    const { s } = worldTransform(p, o); if (!s.every(k => k && Number.isFinite(k))) continue;
    try { for (const cd of Sim.envColliders(o, s)) add(cd, world.createRigidBody(RAPIER.RigidBodyDesc.fixed()), o.physics.body, o.id); } catch { /* no usable shape */ }
  }
  for (const a of p.agents) if (a.visible) for (const j of a.joints) {
    const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()), parts = a.parts.filter(x => x.jointId === j.id);
    try { for (const cd of parts.length ? parts.map(Sim.partCollider) : [Sim.defaultCollider(a, j)]) add(cd, b, 'agent', a.id, j.id); } catch { /* no usable shape */ }
    bodies.push([a.id, j.id, b]);
  }
  world.timestep = 0; world.step(); // works out the masses
  out.masses = bodies.map(([agent, id, b]) => massOf(agent, id, b));
  world.free(); return out;
}
/** The point that the whole agent balances on. */
export function middleOf(masses: Mass[], poseOf: (id: string) => Pose | undefined): Vec3 | null {
  let sum: Vec3 = [0, 0, 0], total = 0;
  for (const m of masses) { const b = poseOf(m.body); if (!b || !(m.mass > 0)) continue; sum = v3.add(sum, v3.mul(v3.add(b.p, quat.rotate(b.q, m.com)), m.mass)); total += m.mass; }
  return total ? v3.mul(sum, 1 / total) : null;
}
