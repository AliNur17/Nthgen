// One check of whether an agent is ready: what stops a preview or a training, and what will probably not do what was meant.
// The panels, the status bar, previews and training all ask here, so they always say the same. A fault that can be repaired
// in one step brings the repair along; it changes the project and is meant to run inside a commit.
import type { AgentDef, JointDef, Project, RewardType, SensorType, ZoneRole } from '../model/types';
import { dofLabel, leafJoints, undrivenDofs } from './AgentIO';
import { LIMITS, layPath, newAction, newReward, newSensor } from '../model/defaults';
import { compileExpr, FORMULA_VARS } from '../rewards/Expr';
import { findObject, worldTransform, zoneCenter, zoneGap } from '../scene/SceneUtil';
import { v3 } from '../util/math';
import { ordered, rootOf } from '../skeleton/Skeleton';

export type Use = 'preview' | 'train';
export interface Issue { level: 'error' | 'warn'; text: string; fix?: { label: string; run: () => void } }

const NEEDS_JOINT = ['jointTarget', 'jointTorque', 'jointSpeed', 'flap', 'extend', 'retract'];
/** What a rule or sensor measures; without any such zone it stays at nothing. */
const NEEDS_ZONE: Partial<Record<RewardType | SensorType, { roles: ZoneRole[]; none: string }>> = {
  goalEnter: { roles: ['goal', 'finish'], none: 'goal zone' }, targetDistance: { roles: ['goal', 'finish'], none: 'target chosen and no goal zone' }, completionTime: { roles: ['goal', 'finish', 'path'], none: 'goal zone or path' },
  hazardTouch: { roles: ['hazard'], none: 'hazard zone' }, boundaryLeave: { roles: ['boundary'], none: 'boundary zone' }, boundaryProximity: { roles: ['boundary'], none: 'boundary zone' }, pathProgress: { roles: ['path'], none: 'path' },
};
const FAST = 6; // m/s; nothing here runs or flies that fast on average
const PAYS = ['goal', 'finish', 'reward', 'path', 'hazard', 'penalty', 'boundary'];

/** The farthest a body can get from the root it hangs on: the length of the chain between them. */
export function reachOf(a: AgentDef, j: JointDef): number {
  let sum = 0;
  for (let c = j, up; c.parentId && (up = a.joints.find(x => x.id === c.parentId)); c = up) { const at = c.pivot ?? c.position; sum += v3.dist(at, up.position) + v3.dist(c.position, at) + (c.kind === 'slider' ? Math.max(Math.abs(c.minAngle), Math.abs(c.maxAngle)) : 0); }
  return sum;
}

/** Faults of an agent and of the objectives it is measured by. `error` means that the preview or training does not start. */
export function setupIssues(p: Project, a: AgentDef | null, use: Use = 'preview'): Issue[] {
  if (!a) return [{ level: 'error', text: 'No agent exists yet. In Rig mode, open Add and choose New agent, or start from a template.' }];
  const out: Issue[] = [], root = rootOf(a);
  const add = (stops: boolean, text: string, fix?: Issue['fix']) => { out.push({ level: stops ? 'error' : 'warn', text, fix }); };

  // the skeleton
  if (!root) add(true, a.joints.length ? `“${a.name}” has no root joint.` : `“${a.name}” has no joints. Add one with the Joint tool in Rig mode.`,
    a.joints.length ? { label: `Make “${a.joints[0].name}” the root`, run: () => { a.joints[0].parentId = null; a.joints[0].controlMode = 'free'; } }
      : { label: `Delete “${a.name}”`, run: () => { p.agents = p.agents.filter(x => x.id !== a.id); if (p.training.agentId === a.id) p.training.agentId = p.agents[0]?.id ?? null; } });
  else {
    const joined = new Set(ordered(a).map(j => j.id)), loose = a.joints.filter(j => !joined.has(j.id));
    if (loose.length) add(false, `Not connected to the root, so left out of the simulation: ${loose.map(j => `“${j.name}”`).join(', ')}.`,
      { label: `Connect to “${root.name}”`, run: () => { for (const j of loose) if (!j.parentId || !loose.some(k => k.id === j.parentId)) { j.parentId = root.id; if (j.controlMode === 'free') j.controlMode = 'ai'; } } });
  }
  for (const j of a.joints) if (j.parentId && j.minAngle > j.maxAngle) add(true, `The minimum of the joint “${j.name}” is above its maximum, so it cannot move.`,
    { label: 'Swap them', run: () => { [j.minAngle, j.maxAngle] = [j.maxAngle, j.minAngle]; } });

  // what the brain can do and see
  if (a.joints.length && !a.actions.some(x => x.enabled)) {
    const idle = undrivenDofs(a), timed = a.joints.some(j => j.parentId && (j.controlMode === 'timeline' || j.controlMode === 'hybrid'));
    add(use === 'train' || !timed, `“${a.name}” has no actions, so a brain cannot move it.${idle.length ? '' : ' Set a joint to AI control in Rig mode, or add an action in Experiment mode.'}`,
      idle.length ? { label: 'Create actions', run: () => { for (const { j, dof } of idle) a.actions.push({ ...newAction('jointTarget', [j.id], dofLabel(j, dof)), dof }); a.savedBrain = null; } } : undefined);
  }
  for (const x of a.actions) if (x.enabled) {
    if (NEEDS_JOINT.includes(x.type) && !x.jointIds.some(id => a.joints.some(j => j.id === id))) add(false, `The action “${x.name}” has no joint to move.`);
    if (x.min > x.max) add(false, `The minimum of the action “${x.name}” is above its maximum, so it works backwards.`, { label: 'Swap them', run: () => { [x.min, x.max] = [x.max, x.min]; } });
  }
  if (a.joints.length && !a.sensors.some(s => s.enabled)) add(false, `“${a.name}” has no sensors, so its brain cannot notice anything.`,
    { label: 'Add body sensors', run: () => { a.sensors.push(newSensor('rotation', 'Body tilt'), newSensor('velocity', 'Body velocity')); a.savedBrain = null; } });
  for (const s of a.sensors) if (s.enabled && s.type === 'raycast' && !s.direction.some(Boolean)) add(false, `The rays of “${s.name}” have no direction, so they always read 0.`,
    { label: 'Point them forward', run: () => { s.direction = [1, 0, 0]; } });

  // what is measured
  const zones = p.objects.filter(o => o.zone), goals = zones.filter(o => o.zone!.role === 'goal' || o.zone!.role === 'finish');
  for (const o of zones) {
    const z = o.zone!;
    if (z.role === 'path' && z.points.length < 2) add(false, `“${o.name}” is a path without a line to follow, so it never pays.`, { label: 'Lay a line through it', run: () => layPath(o) });
    if ((z.role === 'hazard' || z.role === 'penalty') && z.value > 0) add(false, `“${o.name}” is a ${z.role}, but pays +${z.value}.`, { label: `Make it −${z.value}`, run: () => { z.value = -z.value; } });
    if (root && a.rootFixed && !z.body && ['goal', 'finish', 'reward'].includes(z.role)) {
      const near = [...p.rewards, ...a.sensors].find(x => x.enabled && (x.type === 'targetDistance' || x.type === 'goalEnter') && x.jointId && x.jointId !== root.id && (!x.targetId || x.targetId === o.id))?.jointId;
      const j = a.joints.find(k => k.id === near) ?? leafJoints(a).at(-1);
      if (j) add(false, `“${o.name}” counts the root of “${a.name}”, which is fixed in place and never gets there.`, { label: `Count “${j.name}”`, run: () => { z.body = j.id; } });
    }
    // on a base that is fixed in place, a body gets no further than its chain is long
    const counted = a.rootFixed && ['goal', 'finish', 'reward'].includes(z.role) && ordered(a).find(j => j.id === z.body); // a loose one has its own message
    if (root && counted && counted !== root) {
      const tf = worldTransform(p, o), reach = reachOf(a, counted), gap = zoneGap(z, tf, a.spawn.p);
      if (gap > reach + 0.01) add(false, `“${o.name}” cannot be reached: “${counted.name}” gets at most ${reach.toFixed(2)} m from the base of “${a.name}”, and the zone begins ${gap.toFixed(2)} m from it.`,
        o.parentId ? undefined : { label: 'Move it within reach', run: () => { const c = zoneCenter(z, tf), d = v3.sub(c, a.spawn.p); o.transform.p = v3.add(o.transform.p, v3.mul(d, (reach * 0.85) / v3.len(d) - 1)); } });
    }
  }
  if (use === 'train' && root && !a.rootFixed && goals.length) {
    const near = goals.map(o => ({ o, gap: zoneGap(o.zone!, worldTransform(p, o), a.spawn.p) })).sort((x, y) => x.gap - y.gap)[0], T = p.training.episodeSeconds, longer = Math.min(LIMITS.episode[1], Math.ceil(near.gap / 2));
    if (Number.isFinite(near.gap) && near.gap > T * FAST) add(false, `“${near.o.name}” cannot be reached in time: it is ${near.gap.toFixed(1)} m away, so within the ${T} s of an episode “${a.name}” would have to move at ${(near.gap / T).toFixed(0)} m/s.`, { label: `Make episodes ${longer} s long`, run: () => { p.training.episodeSeconds = longer; } });
  }
  for (const [what, x] of [...p.rewards.map(r => ['rule', r] as const), ...a.sensors.map(s => ['sensor', s] as const)]) {
    const need = x.enabled && NEEDS_ZONE[x.type]; if (!need) continue;
    const target = x.type === 'targetDistance' || x.type === 'pathProgress' ? findObject(p, x.targetId) : null;
    if (x.type === 'targetDistance' && target) continue;
    if (!zones.some(o => need.roles.includes(o.zone!.role) && (!target || o === target))) add(false, `The ${what} “${x.name}” ${what === 'rule' ? 'can never pay' : 'has nothing to measure'}, because there is no ${need.none}.`, what === 'rule' ? { label: 'Turn the rule off', run: () => { x.enabled = false; } } : undefined);
  }
  // rules belong to the project, so a copied agent is measured by rules that name a body of the original
  for (const r of p.rewards) if (root && r.enabled && r.jointId && !a.joints.some(j => j.id === r.jointId)) {
    const other = p.agents.flatMap(x => x.joints).find(j => j.id === r.jointId), twin = other && a.joints.find(j => j.name === other.name);
    add(false, `The rule “${r.name}” measures ${other ? `“${other.name}” of another agent` : 'a body that is gone'}, so for “${a.name}” it uses the root.`, twin && { label: `Measure “${twin.name}” of “${a.name}”`, run: () => { r.jointId = twin.id; } });
  }
  // projects from before simulation 2 leave height out without having chosen to; `false` is a choice
  if (root) {
    const flat = [...p.rewards, ...a.sensors].filter(x => {
      if (!x.enabled || x.type !== 'targetDistance' || x.height !== undefined) return false;
      const from = a.spawn.p[1] + (a.joints.find(j => j.id === x.jointId) ?? root).position[1] - root.position[1];
      const to = (x.targetId ? p.objects.filter(o => o.id === x.targetId) : goals).map(o => (o.zone ? zoneCenter(o.zone, worldTransform(p, o)) : worldTransform(p, o).p)[1]);
      return to.length > 0 && Math.min(...to.map(y => Math.abs(y - from))) > 0.25;
    });
    if (flat.length) add(false, `${flat.map(x => `“${x.name}”`).join(' and ')} ${flat.length > 1 ? 'measure' : 'measures'} over the ground only, although the target is higher or lower.`, { label: 'Count height', run: () => { for (const x of flat) x.height = true; } });
  }
  for (const r of p.rewards) if (r.enabled && r.type === 'formula') {
    try { compileExpr(r.formula, new Set(FORMULA_VARS)); } catch (e) { add(true, `The formula of the reward rule “${r.name}” cannot be used. ${(e as Error).message}`); }
  }
  if (use === 'train' && !p.rewards.some(r => r.enabled) && !zones.some(o => PAYS.includes(o.zone!.role))) add(true, 'Nothing gives a reward yet, so training cannot tell a good brain from a bad one. Add a reward rule in Experiment mode, or a goal zone.',
    { label: 'Reward moving forward', run: () => { p.rewards.push(newReward('velocity', 1, 'Move forward')); } });
  return out.sort((x, y) => +(y.level === 'error') - +(x.level === 'error'));
}
