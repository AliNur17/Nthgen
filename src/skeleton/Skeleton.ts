// Skeleton utilities: forward kinematics, validation, editing. Pure over AgentDef.
import { forget, releaseChildren } from '../scene/Tree';
import type { AgentDef, BodyPart, JointDef, MeshData, Project, SceneObject, Vec3 } from '../model/types';
import { newAgent, newJoint, newPart, uid } from '../model/defaults';
import { DEG, clamp, quat, v3, type Quat } from '../util/math';
import { bounds, centerOfMass, edges, isConnected } from '../geometry/MeshData';
import { toWorld, worldTransform } from '../scene/SceneUtil';

export class SkeletonError extends Error {}

export const rootOf = (a: AgentDef) => a.joints.find(j => !j.parentId) ?? null;
export const childrenOf = (a: AgentDef, id: string) => a.joints.filter(j => j.parentId === id);
/** What is wrong with a joint, in one sentence; empty when it is sound. */
export const jointFault = (a: AgentDef, j: JointDef) => (j.parentId && !jointById(a, j.parentId) ? 'Its parent joint is missing.' : j.minAngle > j.maxAngle ? 'Its lower limit is above its upper limit.' : '');
export const jointById = (a: AgentDef, id: string | null) => a.joints.find(j => j.id === id) ?? null;

export function descendants(a: AgentDef, id: string): string[] {
  const out: string[] = [], q = [id];
  while (q.length) { const c = q.pop()!; for (const ch of childrenOf(a, c)) { out.push(ch.id); q.push(ch.id); } }
  return out;
}

/** Joints in parent-before-child order. */
export function ordered(a: AgentDef): JointDef[] {
  const r = rootOf(a); if (!r) return [];
  const out = [r];
  for (let i = 0; i < out.length; i++) out.push(...childrenOf(a, out[i].id));
  return out;
}

/** Re-parent with cycle check. */
export function reparent(a: AgentDef, id: string, parentId: string | null) {
  const j = jointById(a, id); if (!j) throw new SkeletonError('Joint not found.');
  if (parentId === id || (parentId && descendants(a, id).includes(parentId))) throw new SkeletonError('This operation would create an invalid skeleton (a joint cannot be its own ancestor).');
  if (!parentId && rootOf(a) && rootOf(a)!.id !== id) throw new SkeletonError('This operation would create an invalid skeleton (only one root joint is allowed).');
  j.parentId = parentId;
  if (!parentId) j.controlMode = 'free';
}

export function deleteJoint(a: AgentDef, id: string) {
  const j = jointById(a, id); if (!j) return;
  if (!j.parentId && a.joints.length > 1) throw new SkeletonError('Delete the child joints first, or re-parent them: the root joint holds the skeleton together.');
  for (const c of childrenOf(a, id)) c.parentId = j.parentId; // children move up instead of being orphaned
  a.joints = a.joints.filter(x => x.id !== id);
  a.parts = a.parts.filter(p => p.jointId !== id);
  for (const s of a.sensors) if (s.jointId === id) s.jointId = null;
  a.actions = a.actions.filter(x => { const had = x.jointIds.includes(id); if (had) x.jointIds = x.jointIds.filter(k => k !== id); return !had || x.jointIds.length > 0; }); // one that moved only this joint goes with it
  if (a.failure.tiltJointId === id) a.failure.tiltJointId = null;
}

/** Give a joint another type. Its keys on the timeline turn along between hinge and ball. A slider counts in meters, so keys in
 *  degrees mean nothing to it, nor the other way round: they are removed. Returns how many were. */
export function setJointKind(p: Project, a: AgentDef, j: JointDef, kind: JointDef['kind']): number {
  const was = j.kind, t = p.animation.tracks.find(x => x.target === `joint:${a.id}:${j.id}:angle`); if (kind === was) return 0;
  j.kind = kind;
  if ((kind === 'slider') !== (was === 'slider')) {
    [j.minAngle, j.maxAngle, j.restAngle] = kind === 'slider' ? [-0.1, 0.1, 0] : [-60, 60, 0];
    p.animation.tracks = p.animation.tracks.filter(x => x !== t); return t?.keys.length ?? 0;
  }
  const turn = (v: number[]) => (kind === 'ball' ? ballAngles(quat.axisAngle(j.axis, (v[0] ?? 0) * DEG)) : [quat.twist(ballQuat(v), v3.norm(j.axis)) / DEG]);
  for (const k of t?.keys ?? []) k.value = turn(k.value).map(x => Math.round(x * 1000) / 1000 + 0);
  return 0;
}

/** Duplicate a branch (joint + descendants + parts), optionally mirrored across agent Z (left/right). */
export function duplicateBranch(a: AgentDef, id: string, mirrorZ: boolean): string {
  if (!jointById(a, id)?.parentId) throw new SkeletonError(`The root joint holds “${a.name}” together, so it cannot be copied on its own. Select the agent to copy all of it.`);
  const ids = [id, ...descendants(a, id)], map = new Map<string, string>();
  for (const k of ids) map.set(k, uid());
  const mz = (p: Vec3): Vec3 => (mirrorZ ? [p[0], p[1], -p[2]] : [p[0] + 0.2, p[1], p[2]]);
  for (const k of ids) {
    const j = jointById(a, k)!;
    const c: JointDef = structuredClone(j);
    c.id = map.get(k)!; c.parentId = k === id ? j.parentId : map.get(j.parentId!)!;
    c.position = mz(j.position);
    c.pivot = j.pivot && mz(j.pivot);
    c.name = mirrorZ ? mirrorName(j.name) : j.name + ' copy';
    // a slider moves along its axis, the others turn around it: a mirror flips the opposite parts of the two
    if (mirrorZ) c.axis = j.kind === 'slider' ? [j.axis[0], j.axis[1], -j.axis[2]] : [-j.axis[0], -j.axis[1], j.axis[2]];
    a.joints.push(c);
  }
  for (const p of a.parts.filter(p => ids.includes(p.jointId))) {
    const c = structuredClone(p); c.id = uid(); c.jointId = map.get(p.jointId)!;
    if (mirrorZ) { c.offset = [p.offset[0], p.offset[1], -p.offset[2]]; c.rotation = [-p.rotation[0], -p.rotation[1], p.rotation[2]]; c.name = mirrorName(p.name); if (c.mesh) c.mesh.V = c.mesh.V.map(v => [v[0], v[1], -v[2]]); if (c.mesh) c.mesh.F = c.mesh.F.map(f => [...f].reverse()); }
    else c.offset = [p.offset[0], p.offset[1], p.offset[2]];
    a.parts.push(c);
  }
  return map.get(id)!;
}

export function mirrorName(n: string) {
  const sw: [RegExp, string][] = [[/\bLeft\b/, 'Right'], [/\bRight\b/, 'Left'], [/\bleft\b/, 'right'], [/\bright\b/, 'left'], [/\.L$/, '.R'], [/\.R$/, '.L'], [/_L$/, '_R'], [/_R$/, '_L']];
  for (const [r, s] of sw) if (r.test(n)) return n.replace(r, s);
  return n + ' mirror';
}

/** World transforms of each joint body for a pose (joint id → coordinate per axis: degrees, metres for sliders).
 *  The root body sits at the spawn point, as in the simulator. */
export function forwardKinematics(a: AgentDef, pose: Record<string, number[]> = {}, rootP?: Vec3, rootQ?: Quat): Map<string, { p: Vec3; q: Quat }> {
  const out = new Map<string, { p: Vec3; q: Quat }>();
  const baseQ = rootQ ?? quat.fromEulerDeg(a.spawn.r), baseP = rootP ?? a.spawn.p;
  for (const j of ordered(a)) {
    if (!j.parentId) { out.set(j.id, { p: [...baseP], q: baseQ }); continue; }
    out.set(j.id, childTransform(j, jointById(a, j.parentId)!, out.get(j.parentId)!, pose[j.id]));
  }
  return out;
}

/** A child body's transform from its parent's at joint coordinates v (default: rest). Agent-space offsets are
 *  the zero pose, carried by the parent's rotation. Shared by the editor and the simulator so they agree. */
export function childTransform(j: JointDef, pj: JointDef, par: { p: Vec3; q: Quat }, v?: number[]): { p: Vec3; q: Quat } {
  if (j.kind === 'slider') {
    const off = v3.add(v3.sub(j.position, pj.position), v3.mul(v3.norm(j.axis), v?.[0] ?? j.restAngle));
    return { p: v3.add(par.p, quat.rotate(par.q, off)), q: par.q };
  }
  const c = j.pivot ?? j.position;
  const q = quat.mul(par.q, j.kind === 'ball' ? ballQuat(v ?? [0, 0, 0]) : quat.axisAngle(j.axis, (v?.[0] ?? j.restAngle) * DEG));
  const pivotW = v3.add(par.p, quat.rotate(par.q, v3.sub(c, pj.position)));
  return { p: v3.add(pivotW, quat.rotate(q, v3.sub(j.position, c))), q };
}

/** Ball-joint rotation from per-axis angles (degrees) in Rapier's convention: axis i's angle θ sets the
 *  quaternion's imaginary part i to sin(θ/2), which is what its per-axis motors and limits measure. */
export function ballQuat(v: number[]): Quat {
  const s = [0, 1, 2].map(i => Math.sin(((v[i] ?? 0) * DEG) / 2)), n2 = s[0] ** 2 + s[1] ** 2 + s[2] ** 2;
  if (n2 >= 1) { const k = 1 / Math.sqrt(n2); return [s[0] * k, s[1] * k, s[2] * k, 0]; }
  return [s[0], s[1], s[2], Math.sqrt(1 - n2)];
}
export const ballAngles = (q: Quat): number[] => { const sg = q[3] < 0 ? -1 : 1; return [0, 1, 2].map(i => (2 * Math.asin(clamp(q[i] * sg, -1, 1))) / DEG); };

// ---------------- building bodies from scene objects ----------------


/** World centre of mass of a scene mesh (uniform density). */
export function objectCenter(p: Project, o: SceneObject): Vec3 {
  if (!o.mesh?.V.length) throw new SkeletonError(`“${o.name}” has no geometry, so it has no center of mass.`);
  return toWorld(worldTransform(p, o), centerOfMass(o.mesh));
}

function bodyMesh(o: SceneObject) {
  if (o.type !== 'mesh' || !o.mesh?.V.length) throw new SkeletonError(`“${o.name}” is not a mesh, so it cannot become a body.`);
  if (!o.mesh.F.length) throw new SkeletonError(`“${o.name}” has no faces. For a line structure use “Convert to skeleton”; otherwise fill its faces first (F in edit mode).`);
  return o.mesh;
}

/** Move a scene mesh into the agent as a rigid part of joint jointId, keeping its world placement. */
export function objectToPart(p: Project, a: AgentDef, o: SceneObject, jointId: string): BodyPart {
  const m = bodyMesh(o), f = forwardKinematics(a).get(jointId)!, inv = quat.inv(f.q), tf = worldTransform(p, o);
  const part: BodyPart = { ...newPart(jointId, 'mesh', [1, 1, 1], [0, 0, 0], o.material.color), name: o.name, friction: o.physics.friction, mesh: { V: m.V.map(v => quat.rotate(inv, v3.sub(toWorld(tf, v), f.p))), E: [], F: m.F.map(x => [...x]) } };
  a.parts.push(part);
  releaseChildren(p, o);
  p.objects = p.objects.filter(x => x.id !== o.id);
  p.animation.tracks = p.animation.tracks.filter(t => !t.target.includes(o.id)); forget(p, new Set([o.id]));
  return part;
}

/** New agent whose root body is the object, with its node at the object's centre of mass. */
export function agentFromObject(p: Project, o: SceneObject): AgentDef {
  bodyMesh(o);
  const a = newAgent(o.name, objectCenter(p, o));
  a.joints.push(newJoint(o.name, null, [0, 0, 0]));
  objectToPart(p, a, o, a.joints[0].id);
  p.agents.push(a);
  if (!p.training.agentId) p.training.agentId = a.id;
  return a;
}

/** World bounds of a body: its parts' geometry, or just its node when it has none. */
function bodyBounds(a: AgentDef, jointId: string, f: { p: Vec3; q: Quat }) {
  const pts: Vec3[] = [];
  for (const pt of a.parts.filter(x => x.jointId === jointId)) {
    const pr = quat.fromEulerDeg(pt.rotation), at = (v: Vec3) => v3.add(f.p, quat.rotate(f.q, v3.add(pt.offset, quat.rotate(pr, v))));
    if (pt.mesh?.V.length) for (const v of pt.mesh.V) pts.push(at(v));
    else { // the same extents as the part's collider, all eight corners so rotated parts are covered
      const [x, y, z] = pt.size, e: Vec3 = pt.shape === 'box' ? [x / 2, y / 2, z / 2] : pt.shape === 'sphere' ? [x / 2, x / 2, x / 2] : pt.shape === 'mesh' ? [0.05, 0.05, 0.05] : [x / 2, y / 2, x / 2];
      for (let k = 0; k < 8; k++) pts.push(at([k & 1 ? e[0] : -e[0], k & 2 ? e[1] : -e[1], k & 4 ? e[2] : -e[2]]));
    }
  }
  return bounds(pts.length ? pts : [f.p]);
}

/** Where a body's push axis, through the middle of its geometry, leaves it on the exhaust side (against a push of sign dir),
 *  in the body's own coordinates. shortcut: the box around its parts, not the exact surface; upgrade if odd meshes show the flame off the skin. */
export function thrustSurface(a: AgentDef, jointId: string, axis: number, dir = 1): Vec3 {
  const b = bodyBounds(a, jointId, { p: [0, 0, 0], q: [0, 0, 0, 1] }), m = v3.mul(v3.add(b.min, b.max), 0.5);
  m[axis] = dir < 0 ? b.max[axis] : b.min[axis];
  return m;
}

/** A world point as agent-space coordinates fixed to body pj, whose world frame is par (any pose). */
export function toBodySpace(pj: JointDef, par: { p: Vec3; q: Quat }, w: Vec3): Vec3 {
  return v3.add(pj.position, quat.rotate(quat.inv(par.q), v3.sub(w, par.p)));
}

/** Connect a scene object to a body of the agent, centre to centre: the object becomes a new body whose node is
 *  its centre of mass. The pivot starts in the middle of where the two bodies' bounds meet (or of the gap between
 *  them): the contact face for touching parts, and on the axle line for a wheel beside a chassis. */
export function linkObject(p: Project, a: AgentDef, parentId: string, o: SceneObject): JointDef {
  const m = bodyMesh(o), pj = jointById(a, parentId);
  if (!pj) throw new SkeletonError('The body to connect from no longer exists.');
  const par = forwardKinematics(a).get(parentId)!, tf = worldTransform(p, o);
  const toAgent = (w: Vec3) => toBodySpace(pj, par, w);
  const c = objectCenter(p, o), A = bodyBounds(a, parentId, par), B = bounds(m.V.map(v => toWorld(tf, v)));
  const pivot = [0, 1, 2].map(i => (Math.max(A.min[i], B.min[i]) + Math.min(A.max[i], B.max[i])) / 2) as Vec3;
  const j = newJoint(o.name, parentId, toAgent(c));
  // stiffer than a template joint: strong enough to hold a sideways object roughly level against gravity, near critically damped
  j.motorStrength = 300; j.damping = 30;
  j.pivot = v3.dist(pivot, c) > 1e-6 ? toAgent(pivot) : null;
  a.joints.push(j);
  objectToPart(p, a, o, j.id);
  a.savedBrain = null; // brain inputs/outputs change with the skeleton
  return j;
}

/** Convert a connected line/edge structure into a skeleton (BFS spanning tree from point `root`). */
export function meshToSkeleton(a: AgentDef, m: MeshData, root = 0, offset: Vec3 = [0, 0, 0]) {
  if (!m.V.length) throw new SkeletonError('This object has no points to convert.');
  if (!isConnected(m)) throw new SkeletonError('This object cannot be converted into a skeleton because it contains disconnected geometry.');
  const adj = new Map<number, number[]>();
  for (const [x, y] of edges(m)) { (adj.get(x) ?? adj.set(x, []).get(x)!).push(y); (adj.get(y) ?? adj.set(y, []).get(y)!).push(x); }
  const ids = new Map<number, string>(), q = [root];
  a.joints = []; a.parts = [];
  const rj = newJoint('Root', null, v3.add(m.V[root], offset)); a.joints.push(rj); ids.set(root, rj.id);
  while (q.length) {
    const c = q.shift()!;
    for (const n of adj.get(c) ?? []) if (!ids.has(n)) {
      const j = newJoint('Joint ' + (a.joints.length), ids.get(c)!, v3.add(m.V[n], offset));
      a.joints.push(j); ids.set(n, j.id); q.push(n);
    }
  }
}

/** Approximate total height of the rest pose, used for templates and spawn placement. */
export function lowestPoint(a: AgentDef): number {
  let min = Infinity;
  for (const j of a.joints) min = Math.min(min, j.position[1]);
  for (const p of a.parts) { const j = jointById(a, p.jointId); if (j) min = Math.min(min, j.position[1] + p.offset[1] - Math.max(...p.size) / 2); }
  return Number.isFinite(min) ? min : 0;
}

/** A copy with ids of its own; what pointed into the original points into the copy. `map` tells which copy belongs to what. */
export function cloneAgent(a: AgentDef, map = new Map<string, string>()): AgentDef {
  const c = structuredClone(a);
  c.id = uid(); c.name = a.name + ' copy'; map.set(a.id, c.id);
  for (const j of c.joints) { const n = uid(); map.set(j.id, n); j.id = n; }
  for (const j of c.joints) j.parentId = j.parentId ? map.get(j.parentId)! : null;
  for (const pt of c.parts) { pt.id = uid(); pt.jointId = map.get(pt.jointId)!; }
  for (const s of c.sensors) { s.id = uid(); s.jointId = s.jointId ? map.get(s.jointId) ?? null : null; s.targetId = map.get(s.targetId ?? '') ?? s.targetId; }
  for (const x of c.actions) { x.id = uid(); x.jointIds = x.jointIds.map(k => map.get(k) ?? k); }
  c.failure.tiltJointId = map.get(c.failure.tiltJointId ?? '') ?? null;
  return c;
}
