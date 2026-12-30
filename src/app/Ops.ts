// Document operations: every user edit goes through here (one undo step each, errors surface as toasts).
import { store, type Sel } from './Store';
import type { AgentDef, LightKind, PrimitiveKind, Project, SceneObject, Vec3, ZoneRole, SensorDef, ActionDef, RewardRule, MeshData } from '../model/types';
import { aimRotation, layPath, LIGHT_KINDS, newAction, newAgent, newEmitter, newJoint, newObject, newPrimitive, newReward, newSensor, newZone, roleName, zoneColors, startSize } from '../model/defaults';
import { agentFromObject, cloneAgent, deleteJoint, descendants, duplicateBranch, forwardKinematics, jointById, linkObject, reparent, rootOf } from '../skeleton/Skeleton';
import { dofLabel, undrivenDofs } from '../agents/AgentIO';
import { toast } from '../ui/dom';
import { bounds, prismFromPolygon, wallFromPolyline } from '../geometry/MeshData';
import { setPlace } from '../animation/Timeline';
import { hazardBox } from '../scene/SceneUtil';
import { quat, v3 } from '../util/math';
import { copyBranch, forget, freePlace, moveUnder, releaseChildren, tops } from '../scene/Tree';
import { aligned, boxOf, fall, posed, rowOf, scatterOf, shifted, spaced, type Axis, type Moves, type Scatter } from '../scene/Arrange';
import type { ImportedPart } from '../persistence/ModelImport';
import { unpack } from '../persistence/Library';
import { emitterDefaults } from '../model/defaults';
import { PARTICLE_PRESETS, presetValues } from '../particles/ParticleSystem';

const p = () => store.project;
export const agentOf = (id?: string | null) => (id ? p().agents.find(a => a.id === id) ?? null : null);
export const objectOf = (id?: string | null) => (id ? p().objects.find(o => o.id === id) ?? null : null);
/** The agent the user is working on: from the selection, else the training agent, else the first. */
export function currentAgent(): AgentDef | null {
  const s = store.active;
  if (s?.kind === 'agent') return agentOf(s.id);
  if (s?.agentId) return agentOf(s.agentId);
  return agentOf(p().training.agentId) ?? p().agents[0] ?? null;
}

function addObj(o: SceneObject, label: string) {
  store.commit(label, pr => { pr.objects.push(o); });
  store.select({ kind: 'object', id: o.id });
  return o;
}

/** Hazard zone covering a mesh object. shortcut: fixed 0.2 m margin (about half a typical body part), edit the zone's scale for very small or large agents. */
export function hazardFromObject(objId: string, margin = 0.2) {
  const o = objectOf(objId);
  if (!o || o.type !== 'mesh' || !o.mesh?.V.length) throw new Error('Only objects with geometry can become a hazard.');
  const { center, size } = hazardBox(store.project, o, margin), z = newZone('hazard', center);
  z.name = `${o.name} hazard`; z.transform.s = size;
  return addObj(z, `Make ${o.name} a hazard`);
}

/** Add a shape on the ground at `at`, or beside it when something is there already. */
export const addPrimitive = (k: PrimitiveKind, at: Vec3 = [0, 0, 0]) => { const size = startSize(k), [x, y, z] = k === 'plane' ? at : freePlace(p(), at, size), o = newPrimitive(k, [x, y + size[1] / 2, z]); return addObj(o, `Add ${o.name}`); };
export const addEmitter = (at: Vec3 = [0, 0.5, 0]) => addObj(newEmitter(at), 'Add particle emitter');
/** Particles that a zone sets off: sparks for a hazard, confetti for anything else. */
export function addParticleResponse(zone: SceneObject) {
  const o = newEmitter(zone.transform.p), hazard = zone.zone?.role === 'hazard', preset = hazard ? 'sparks' : 'confetti';
  o.name = `${zone.name} particles`;
  Object.assign(o.emitter!, { attach: { kind: 'zone', id: zone.id }, trigger: hazard ? 'failure' : 'goal', preset }, PARTICLE_PRESETS[preset]);
  return addObj(o, 'Add particle response');
}
const LIGHT_START: Record<LightKind, { at: Vec3; intensity: number; color: string }> = {
  ground: { at: [0, 0, 0], intensity: 1, color: '#8fd0ff' }, spot: { at: [3, 6, 3], intensity: 2, color: '#fff4e0' }, point: { at: [3, 6, 3], intensity: 1.5, color: '#fff4e0' },
  directional: { at: [5, 10, 5], intensity: 2.2, color: '#ffffff' }, ambient: { at: [0, 5, 0], intensity: 0.6, color: '#b8c4ff' },
};
export const addLight = (kind: LightKind) => {
  const { at, intensity, color } = LIGHT_START[kind], name = LIGHT_KINDS.find(k => k[0] === kind)![1], o = newObject('light', name, at);
  o.light = { kind, intensity, color }; o.collection = 'Lighting';
  if (kind === 'spot') o.transform.r = aimRotation(at, [0, 0, 0]);
  return addObj(o, `Add ${name.toLowerCase()}`);
};
export const addCamera = (at: Vec3 = [6, 3, 6]) => { const o = newObject('camera', 'Camera', at); o.transform.r = [-15, 45, 0]; return addObj(o, 'Add camera'); };
export const addZone = (role: ZoneRole, at: Vec3, size: Vec3 = [2, 1, 2]) => { const z = newZone(role, [at[0], size[1] / 2, at[2]]); z.transform.s = size; if (role === 'path') layPath(z); return addObj(z, `Add ${roleName(role)} zone`); };
/** Add imported parts as separate objects in one collection, keeping their relative placement; the model lands on the ground at `at`. */
export function importParts(name: string, parts: ImportedPart[], at: Vec3) {
  const all = bounds(parts.flatMap(pt => pt.mesh.V)); at = freePlace(p(), at, [0, 1, 2].map(i => all.max[i] - all.min[i]) as Vec3);
  const off: Vec3 = [at[0] - (all.min[0] + all.max[0]) / 2, at[1] - all.min[1], at[2] - (all.min[2] + all.max[2]) / 2];
  const objs = parts.map(pt => {
    const b = bounds(pt.mesh.V), c: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const o = newObject('mesh', pt.name, [c[0] + off[0], c[1] + off[1], c[2] + off[2]]);
    o.mesh = { V: pt.mesh.V.map(v => [v[0] - c[0], v[1] - c[1], v[2] - c[2]] as Vec3), E: [], F: pt.mesh.F }; o.collection = name;
    return o;
  });
  store.commit(`Import ${name}`, pr => { pr.objects.push(...objs); });
  store.select({ kind: 'object', id: objs[0].id });
  return { objs, size: Math.max(all.max[0] - all.min[0], all.max[1] - all.min[1], all.max[2] - all.min[2]) };
}

export const addMesh = (name: string, mesh: MeshData, at: Vec3 = [0, 0, 0]) => { const o = newObject('mesh', name, at); o.mesh = mesh; return addObj(o, `Add ${name}`); };

/** Freehand/polygon stroke results. Points are world XZ. */
export function addStrokeResult(kind: 'zone' | 'wall' | 'block' | 'trigger' | 'path' | 'hazard' | 'reward' | 'boundary', pts: Vec3[], closed: boolean) {
  const c = pts.reduce((s, q) => [s[0] + q[0] / pts.length, 0, s[2] + q[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
  const local = pts.map(q => [q[0] - c[0], 0, q[2] - c[2]] as Vec3);
  if (kind === 'wall') { const o = newObject('mesh', closed ? 'Wall loop' : 'Wall', c); o.mesh = wallFromPolyline(local, 0.6, 0.15, closed); if (!o.mesh.F.length) throw new Error('This stroke is too short for a wall. Drag further.'); o.material.color = '#5b6678'; o.meta.kind = 'wall'; return addObj(o, 'Draw wall'); }
  if (kind === 'block') { const o = newObject('mesh', 'Block', c); o.mesh = prismFromPolygon(local, 0.5); o.material.color = '#5b6678'; return addObj(o, 'Draw block'); }
  if (kind === 'path') { const z = newZone('path', [c[0], 0.02, c[2]], 'polyline', closed ? [...local, local[0]] : local); return addObj(z, 'Draw path'); }
  const role: ZoneRole = kind === 'hazard' ? 'hazard' : kind === 'reward' ? 'reward' : kind === 'boundary' ? 'boundary' : 'goal';
  if (!closed) throw new Error('The selected points do not form a closed boundary. Close the stroke near its start, or choose Wall or Path.');
  if (kind === 'trigger') { const z = newZone(role, c, 'polygon', local); z.name = 'Trigger volume'; z.zone!.height = 1.5; z.zone!.endEpisode = false; z.zone!.value = 0; return addObj(z, 'Draw trigger volume'); }
  const z = newZone(role, c, 'polygon', local); z.zone!.height = role === 'boundary' ? 3 : 0.6;
  z.material.color = zoneColors[role];
  return addObj(z, `Draw ${role} region`);
}

export function addAgent(at: Vec3 = [0, 1, 0]) {
  const [x, , z] = freePlace(p(), [at[0], 0, at[2]], [1, 3, 1]), a = newAgent('Agent ' + (p().agents.length + 1), [x, Math.max(0.5, at[1] + 1), z]);
  a.joints.push(newJoint('Root', null, [0, 0, 0]));
  store.commit('Add agent', pr => { pr.agents.push(a); if (!pr.training.agentId) pr.training.agentId = a.id; });
  store.select({ kind: 'joint', id: a.joints[0].id, agentId: a.id });
  return a;
}

/** Make a scene mesh the root body of a new agent; its node sits at the object's centre of mass. */
export function bodyFromObject(objId: string) {
  const o = objectOf(objId); if (!o) throw new Error('That object no longer exists.');
  if (o.locked) throw new Error(`“${o.name}” is locked. Unlock it in the Scene panel first.`);
  let a: AgentDef | null = null;
  store.commit('Make body from object', pr => { a = agentFromObject(pr, pr.objects.find(x => x.id === objId)!); });
  const made = a as AgentDef | null; if (!made) return null;
  store.select({ kind: 'joint', id: made.joints[0].id, agentId: made.id });
  return made;
}

/** Connect a scene mesh to an agent body, centre to centre: it becomes a new body jointed to that body. */
export function connectObject(objId: string, agentId: string, parentJointId: string) {
  const o = objectOf(objId); if (!o) throw new Error('That object no longer exists.');
  if (o.locked) throw new Error(`“${o.name}” is locked. Unlock it in the Scene panel first.`);
  let jid = '';
  store.commit('Connect object', pr => { const a = pr.agents.find(x => x.id === agentId); if (!a) throw new Error('That agent no longer exists.'); jid = linkObject(pr, a, parentJointId, pr.objects.find(x => x.id === objId)!).id; });
  store.select({ kind: 'joint', id: jid, agentId });
  return jid;
}

/** Add a joint at a world position: under the selected joint, else under the agent's root. An agent without joints gets its root there, and without an agent a new one begins. */
export function addJointAt(world: Vec3) {
  const s = store.active, a = currentAgent() ?? newAgent('Agent ' + (p().agents.length + 1)), parent = (s?.kind === 'joint' && jointById(a, s.id)) || rootOf(a);
  const j = newJoint(parent ? 'Joint ' + a.joints.length : 'Root', parent?.id ?? null, [0, 0, 0]);
  if (parent) { const f = forwardKinematics(a).get(parent.id); if (!f) throw new Error(`“${parent.name}” is not connected to the root joint.`); j.position = v3.add(parent.position, quat.rotate(quat.inv(f.q), v3.sub(world, f.p))); }
  store.commit(parent ? 'Add joint' : 'Add agent', pr => {
    if (!parent) a.spawn.p = [...world];
    a.joints.push(j); if (!pr.agents.includes(a)) pr.agents.push(a);
    pr.training.agentId ??= a.id;
  });
  store.select({ kind: 'joint', id: j.id, agentId: a.id });
  return j;
}

/** Give an object a new place, inside a commit. An animated one gets a key at the current frame, which would go unnoticed where the timeline is not in sight. */
export function placeObject(o: SceneObject, to: Partial<SceneObject['transform']>) {
  const keyed = setPlace(p().animation, o, to, store.frame);
  if (keyed.length && store.mode !== 'animate') toast(`“${o.name}” is animated, so this set a key at frame ${store.frame}. Animate shows all its keys.`, 'info');
}

/** Whether what is selected may not be changed: a locked object, or a locked agent and anything of it. */
const isLocked = (s: Sel) => !!(s.kind === 'object' ? objectOf(s.id) : agentOf(s.kind === 'agent' ? s.id : s.agentId))?.locked;

/** Take an agent out of the project, with its keys. The training goes to the next one. */
export function removeAgent(pr: Project, id: string) {
  pr.agents = pr.agents.filter(a => a.id !== id); pr.animation.tracks = pr.animation.tracks.filter(t => !t.target.includes(id));
  if (pr.training.agentId === id) pr.training.agentId = pr.agents[0]?.id ?? null;
}

export function deleteSelection() {
  // joints from the tips inwards: a root can go only after everything it holds
  const size = (s: Sel) => { const a = s.kind === 'joint' ? agentOf(s.agentId) : null; return a ? descendants(a, s.id).length : 0; }, sel = [...store.selection].sort((a, b) => size(a) - size(b));
  if (!sel.length) { toast('Nothing is selected.', 'info'); return; }
  const locked = sel.filter(isLocked);
  if (locked.length === sel.length) { toast('The selection is locked. Unlock it in the Scene panel to delete.', 'warn'); return; }
  store.commit(`Delete ${sel.length - locked.length} item(s)`, pr => {
    const all = () => new Set([...pr.objects, ...pr.agents, ...pr.agents.flatMap(a => a.joints), ...pr.rewards].map(x => x.id)), before = all();
    for (const s of sel) {
      if (isLocked(s)) continue;
      if (s.kind === 'object') {
        const o = objectOf(s.id); if (!o) continue;
        releaseChildren(pr, o);
        pr.objects = pr.objects.filter(x => x.id !== s.id);
        pr.animation.tracks = pr.animation.tracks.filter(t => !t.target.includes(s.id));
      } else if (s.kind === 'agent') removeAgent(pr, s.id);
      else if (s.kind === 'joint') { const a = agentOf(s.agentId); if (a) { deleteJoint(a, s.id); a.savedBrain = null; if (!a.joints.length) removeAgent(pr, a.id); } pr.animation.tracks = pr.animation.tracks.filter(t => !t.target.includes(s.id)); }
      else if (s.kind === 'part') { const a = agentOf(s.agentId); if (a) a.parts = a.parts.filter(x => x.id !== s.id); }
      else if (s.kind === 'sensor') { const a = agentOf(s.agentId); if (a) { a.sensors = a.sensors.filter(x => x.id !== s.id); a.savedBrain = null; } }
      else if (s.kind === 'action') { const a = agentOf(s.agentId); if (a) { a.actions = a.actions.filter(x => x.id !== s.id); a.savedBrain = null; } }
      else if (s.kind === 'reward') pr.rewards = pr.rewards.filter(r => r.id !== s.id);
      else if (s.kind === 'range') { pr.animation.ranges = pr.animation.ranges.filter(r => r.id !== s.id); for (const o of pr.objects) if (o.rangeId === s.id) o.rangeId = null; for (const r of pr.rewards) if (r.rangeId === s.id) r.rangeId = null; for (const a of pr.agents) for (const j of a.joints) if (j.rangeId === s.id) j.rangeId = null; }
      else if (s.kind === 'marker') pr.animation.markers = pr.animation.markers.filter(m => m.id !== s.id);
    }
    const left = all(); forget(pr, new Set([...before].filter(id => !left.has(id))));
  });
  store.select(null);
}

// ---------------- arranging ----------------

/** What an arranging step moves: selected objects that no other selected one carries, without the locked ones. */
const loose = () => tops(p(), store.selection.flatMap(s => (s.kind === 'object' ? objectOf(s.id) ?? [] : []))).filter(o => !o.locked).map(o => o.id);
/** How many objects of the selection can be arranged. */
export const arrangeable = () => loose().length;
/** One undo step for whole objects going some way in the world. Says so when nothing had to move. */
function arrange(label: string, plan: (now: Project) => Moves) {
  const now = posed(p(), store.frame), moves = plan(now).filter(m => m.d.some(v => Math.abs(v) > 1e-6));
  if (!moves.length) { toast('Everything already stands like that.', 'info'); return; }
  store.commit(label, () => { for (const m of moves) placeObject(objectOf(m.id)!, { p: shifted(now, m.id, m.d) }); });
}
/** Each object goes down until it rests on what is below it, or on the ground; the lowest first, so that a stack stays one. */
export const dropSelection = () => arrange('Drop to ground', () => {
  const out: Moves = [], now = posed(p(), store.frame); // its own copy, in which each one lands before the next falls
  for (const id of loose().sort((a, b) => boxOf(now, [a]).min[1] - boxOf(now, [b]).min[1])) {
    const d: Vec3 = [0, -fall(now, id), 0]; out.push({ id, d });
    now.objects.find(o => o.id === id)!.transform.p = shifted(now, id, d);
  }
  return out;
});
export const alignSelection = (k: Axis, at: -1 | 0 | 1) => { const to = store.active; if (to?.kind === 'object') arrange('Align', now => aligned(now, loose(), to.id, k, at)); };
export const spaceSelection = (k: Axis, gap: number | null) => arrange('Space evenly', now => spaced(now, loose(), k, gap));
/** Copies of the selected objects in a row; `n` counts the original. Everything in the row is selected afterwards. */
export function copyRow(n: number, k: Axis, dir: 1 | -1, gap: number) {
  const ids = loose(); if (!ids.length) return;
  const made = rowOf(posed(p(), store.frame), ids, n, k, dir, gap), inside = new Set(made.map(o => o.id));
  store.commit(`Row of ${n}`, pr => { pr.objects.push(...made); });
  store.selection = [...ids, ...made.filter(o => !o.parentId || !inside.has(o.parentId)).map(o => o.id)].map(id => ({ kind: 'object', id })); store.emit('selection');
}

/** Copies of the selected objects all over an area around them, in a group of their own. The copies are selected afterwards, so that what they have in common can be set at once. */
export function scatterSelection(how: Scatter) {
  const ids = loose(); if (!ids.length) return;
  const made = scatterOf(posed(p(), store.frame), ids, how);
  store.commit(`Scatter ${how.n} copies`, pr => { pr.objects.push(...made); });
  store.selection = made.filter(o => o.parentId === made[0].id).map(o => ({ kind: 'object', id: o.id })); store.emit('selection');
}

/** Put copies from the library into the scene, where there is room for them, and select them. */
export function insertFrom(item: { name: string; project: string }, at: Vec3) {
  const all = unpack(item.project, [0, 0, 0]), small = { ...p(), objects: all.objects, agents: [] }, ids = all.objects.filter(o => !o.parentId).map(o => o.id), b = ids.length ? boxOf(small, ids) : null;
  const to = freePlace(p(), at, b ? v3.sub(b.max, b.min) : [1.5, 2, 1.5]);
  for (const o of all.objects) if (!o.parentId) o.transform.p = v3.add(o.transform.p, to);
  for (const a of all.agents) a.spawn.p = v3.add(a.spawn.p, to);
  store.commit(`Add “${item.name}”`, pr => { pr.objects.push(...all.objects); pr.agents.push(...all.agents); pr.training.agentId ??= pr.agents[0]?.id ?? null; });
  store.selection = [...ids.map(id => ({ kind: 'object' as const, id })), ...all.agents.map(a => ({ kind: 'agent' as const, id: a.id }))]; store.emit('selection');
}

export function duplicateSelection() {
  const sel = store.selection; if (!sel.length) return;
  const out: Sel[] = [];
  store.commit('Duplicate', pr => {
    for (const o of tops(pr, sel.flatMap(s => (s.kind === 'object' ? objectOf(s.id) ?? [] : [])))) {
      const all = copyBranch(pr, o), c = all[0], [x, y, z] = o.transform.p; c.name = o.name + ' copy'; c.transform.p = [x + 0.5, y, z + 0.5];
      for (const k of all) k.locked = false; // a copy is made to be changed
      pr.objects.push(...all); out.push({ kind: 'object', id: c.id });
    }
    for (const s of sel) {
      if (s.kind === 'agent') { const a = agentOf(s.id); if (!a) continue; const c = cloneAgent(a); c.locked = false; c.spawn.p = [a.spawn.p[0], a.spawn.p[1], a.spawn.p[2] + 1.5]; pr.agents.push(c); out.push({ kind: 'agent', id: c.id }); }
      else if (s.kind === 'joint') { const a = agentOf(s.agentId)!; if (sel.some(x => x.id === a.id || (x.kind === 'joint' && descendants(a, x.id).includes(s.id)))) continue; const id = duplicateBranch(a, s.id, false); a.savedBrain = null; out.push({ kind: 'joint', id, agentId: a.id }); }
    }
  });
  if (out.length) { store.selection = out; store.emit('selection'); }
}

export function mirrorJointBranch() {
  const s = store.active;
  if (s?.kind !== 'joint') throw new Error('Select the first joint of a limb to mirror it.');
  const a = agentOf(s.agentId)!;
  const j = jointById(a, s.id)!;
  if (!j.parentId) throw new Error('The root joint cannot be mirrored; select a limb joint.');
  if (Math.abs(j.position[2]) < 1e-4) toast('This joint lies on the mirror plane (Z = 0); the copy will overlap it.', 'warn');
  let id = '';
  store.commit('Mirror limb', () => { id = duplicateBranch(a, s.id, true); a.savedBrain = null; });
  store.select({ kind: 'joint', id, agentId: a.id });
}

export function setParent(childSel: Sel, parentSel: Sel | null) {
  if (childSel.kind === 'object') {
    const o = objectOf(childSel.id); if (!o) return;
    if (parentSel && parentSel.kind !== 'object') throw new Error(`“${o.name}” stays in the scene: an object cannot be put inside an agent. To make it a part of one, select it and choose “Body joined to another…”.`);
    store.commit('Set parent', pr => moveUnder(pr, o, parentSel?.id ?? null));
  } else if (childSel.kind === 'joint') {
    if (parentSel && (parentSel.kind !== 'joint' || parentSel.agentId !== childSel.agentId)) throw new Error('A joint can only be re-parented to another joint of the same skeleton.');
    store.commit('Re-parent joint', () => { const a = agentOf(childSel.agentId)!; reparent(a, childSel.id, parentSel?.id ?? null); a.savedBrain = null; });
  }
}

export function addSensor(type: SensorDef['type'] = 'raycast') {
  const a = currentAgent(); if (!a) throw new Error('Create an agent before adding sensors.');
  const s = newSensor(type, prettyType(type));
  const sj = store.active?.kind === 'joint' && store.active.agentId === a.id ? store.active.id : null;
  s.jointId = sj;
  store.commit('Add sensor', () => { a.sensors.push(s); a.savedBrain = null; });
  store.select({ kind: 'sensor', id: s.id, agentId: a.id });
  return s;
}
export function addAction(type: ActionDef['type'] = 'jointTarget', jointIds?: string[]) {
  const a = currentAgent(); if (!a) throw new Error('Create an agent before adding actions.');
  const js = jointIds ?? (store.active?.kind === 'joint' ? [store.active.id] : []);
  const x = newAction(type, js, js.length ? `${prettyType(type)} ${a.joints.find(j => j.id === js[0])?.name ?? ''}`.trim() : prettyType(type));
  store.commit('Add action', () => { a.actions.push(x); a.savedBrain = null; });
  store.select({ kind: 'action', id: x.id, agentId: a.id });
  return x;
}
/** One jointTarget action per AI/hybrid joint that has none yet. */
export function autoActions(jointId?: string) {
  const a = currentAgent(); if (!a) throw new Error('Create an agent first.');
  const missing = undrivenDofs(a).filter(d => !jointId || d.j.id === jointId);
  if (!missing.length) { toast('Every AI-controlled joint already has an action.', 'info'); return; }
  store.commit('Create joint actions', () => { for (const { j, dof } of missing) a.actions.push({ ...newAction('jointTarget', [j.id], dofLabel(j, dof)), dof }); a.savedBrain = null; });
  toast(`Added ${missing.length} joint action(s).`, 'success');
}
export function addReward(type: RewardRule['type'] = 'velocity', value = 1) {
  const r = newReward(type, value, prettyType(type));
  store.commit('Add reward rule', pr => { pr.rewards.push(r); });
  store.select({ kind: 'reward', id: r.id });
  store.check('reward');
  return r;
}

export function applyPreset(o: SceneObject, preset: keyof typeof PARTICLE_PRESETS) {
  store.commit('Apply particle preset', () => { o.emitter = { ...emitterDefaults(), ...o.emitter!, ...presetValues(preset) }; });
}

export const prettyType = (t: string) => (t === 'thrust' ? 'Thruster' : t).replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());

