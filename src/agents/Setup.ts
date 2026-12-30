// One check of whether an agent is ready: what stops a preview or a training, and what will probably not do what was meant.
// The panels, the status bar, previews and training all ask here, so they always say the same. A fault that can be repaired
// in one step brings the repair along; it changes the project and is meant to run inside a commit.
import type { AgentDef, JointDef, Project, RewardRule, RewardType, SceneObject, SensorType, Vec3, ZoneRole } from '../model/types';
import { dofLabel, leafJoints, undrivenDofs } from './AgentIO';
import { LIMITS, layPath, newAction, newReward, newSensor } from '../model/defaults';
import { compileExpr, FORMULA_VARS } from '../rewards/Expr';
import { rangeActive, trackValue } from '../animation/Timeline';
import { findObject, polylineInfo, toLocal, toWorld, worldTransform, zoneCenter, zoneContains, zoneGap } from '../scene/SceneUtil';
import { quat, v3 } from '../util/math';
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
/** Paid for being there, whatever the agent does. */
export const IDLE: RewardType[] = ['survival', 'upright', 'stability', 'groundContact'];

/** The farthest a body can get from the root it hangs on: the length of the chain between them. */
export function reachOf(a: AgentDef, j: JointDef): number {
  let sum = 0;
  for (let c = j, up; c.parentId && (up = a.joints.find(x => x.id === c.parentId)); c = up) { const at = c.pivot ?? c.position; sum += v3.dist(at, up.position) + v3.dist(c.position, at) + (c.kind === 'slider' ? Math.max(Math.abs(c.minAngle), Math.abs(c.maxAngle)) : 0); }
  return sum;
}

// A direction before the finish. A goal zone pays only on arrival, so until the first agent arrives the scores must come from
// rules that pay on the way. Whether they do is worked out, not guessed from their types: what does a rule pay an agent that goes
// straight to the goal, one that stands still, and one that goes another way?
const STEPS = 24, HERE: Vec3 = [0, 0, 0], AXES: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** A zone that pays for arriving: the body it counts, the way that body has to go, and what arriving after half of the episode pays. */
export interface Goal { zone: SceneObject; body: string; from: Vec3; way: Vec3; pays: number }

/** Where a body is when an episode begins. */
const startOf = (a: AgentDef, id: string): Vec3 => { const j = a.joints.find(x => x.id === id), root = rootOf(a)!; return j ? v3.add(a.spawn.p, quat.rotate(quat.fromEulerDeg(a.spawn.r), v3.sub(j.position, root.position))) : a.spawn.p; };
/** Whether a rule or zone is on at a time of the episode, by its time range and its keyframes. */
const on = (p: Project, key: string, rangeId: string | null, t: number) => {
  const an = p.animation, f = t * an.fps, frame = an.loop ? an.start + (f % (an.end - an.start + 1)) : Math.min(an.end, an.start + f), v = trackValue(an, `${key}:active`, frame);
  return rangeActive(p, rangeId, frame) && (!v || v[0] > 0.5);
};
const isGoal = (o: SceneObject) => o.zone?.role === 'goal' || o.zone?.role === 'finish';
const linesOf = (p: Project) => p.objects.filter(o => o.zone?.role === 'path' && o.zone.points.length > 1);

/** What a rule pays an upright agent that goes straight from `off` to `off + by`, counted from its start, in T seconds and without effort. */
function paid(p: Project, a: AgentDef, r: RewardRule, off: Vec3, by: Vec3, T: number): number {
  const root = rootOf(a)!.id, own = r.type !== 'formula' && a.joints.some(j => j.id === r.jointId) ? r.jointId! : root, start = startOf(a, own), fixed = a.rootFixed && own === root;
  const at = (k: number): Vec3 => (fixed ? start : v3.add(start, v3.add(off, v3.mul(by, k / STEPS)))), v = fixed ? HERE : v3.mul(by, 1 / T), turn = quat.fromEulerDeg(a.spawn.r), up = Math.max(0, quat.rotate(turn, [0, 1, 0])[1]);
  const o = findObject(p, r.targetId), middle = (x: SceneObject) => (x.zone ? zoneCenter(x.zone, worldTransform(p, x)) : worldTransform(p, x).p);
  const aim = o ? middle(o) : p.objects.filter(isGoal).map(middle).sort((x, y) => v3.dist(x, a.spawn.p) - v3.dist(y, a.spawn.p))[0];
  const far = (x: Vec3) => (!aim ? 0 : r.height || r.type === 'formula' ? v3.dist(aim, x) : Math.hypot(aim[0] - x[0], aim[2] - x[2]));
  let fn: ReturnType<typeof compileExpr> | null = null; if (r.type === 'formula') try { fn = compileExpr(r.formula); } catch { return 0; } // has its own message
  const line = fn && linesOf(p)[0], dt = T / STEPS; let sum = 0;
  for (let k = 0; k < STEPS; k++) {
    const t = (k + 0.5) * dt, x = at(k + 0.5); if (!on(p, `reward:${r.id}`, r.rangeId, t)) continue;
    if (r.type === 'targetDistance') sum += far(at(k)) - far(at(k + 1));
    else if (r.type === 'velocity') sum += dt * (r.axis === 'forward' ? v3.dot(v, quat.rotate(turn, [1, 0, 0])) : v['xyz'.indexOf(r.axis)]);
    else if (r.type === 'survival' || r.type === 'stability') sum += dt;
    else if (r.type === 'upright') sum += dt * up;
    else if (fn) sum += dt * fn({ x: x[0] - start[0], y: x[1], z: x[2] - start[2], vx: v[0], vy: v[1], vz: v[2], speed: v3.len(v), height: x[1], upright: up, energy: 0, t, dt: 1 / p.settings.physicsHz, dist: far(x), progress: line ? alongLine(p, line, x).arc : 0, contacts: 1, collisions: 0 });
  }
  return Number.isFinite(sum) ? sum * r.value : 0;
}

/** A rule leads to a goal when going there pays clearly more than standing still or going back, and at least 70 % of what the
 *  rule pays for the way it likes best: speed along X counts for a finish within 45° of X, and speed in any direction does not. */
function leads(p: Project, a: AgentDef, r: RewardRule, way: Vec3, T: number): boolean {
  if (r.type !== 'targetDistance' && r.type !== 'velocity' && r.type !== 'formula') return false;
  const still = paid(p, a, r, HERE, HERE, T), gain = (d: Vec3) => paid(p, a, r, HERE, d, T) - still, there = gain(way);
  return there > 1e-6 && gain(v3.mul(way, -1)) < there / 2 && there >= 0.7 * bestGain(p, a, r, v3.len(way), T);
}
const bestGain = (p: Project, a: AgentDef, r: RewardRule, far: number, T: number) => Math.max(...[...AXES, quat.rotate(quat.fromEulerDeg(a.spawn.r), [1, 0, 0])].map(d => paid(p, a, r, HERE, v3.mul(d, far), T))) - paid(p, a, r, HERE, HERE, T);

const alongLine = (p: Project, o: SceneObject, x: Vec3) => { const l = toLocal(worldTransform(p, o), x); return polylineInfo(o.zone!.points, l[0], l[2]); };
/** How long the part of a drawn path is that takes an agent to a goal; 0 when it starts elsewhere or leads elsewhere. */
function lineTo(p: Project, o: SceneObject, g: Goal): number {
  const a = alongLine(p, o, g.from), b = alongLine(p, o, v3.add(g.from, g.way));
  return a.dist <= o.zone!.pathWidth / 2 + 0.5 && b.dist <= 0.3 * v3.len(g.way) ? Math.max(0, b.arc - a.arc) : 0;
}
/** What a path pays for each metre along it. */
const linePays = (p: Project, o: SceneObject) => o.zone!.value + p.rewards.reduce((s, r) => s + (r.enabled && r.type === 'pathProgress' && (!r.targetId || r.targetId === o.id) ? r.value : 0), 0);

/** The zones an agent has to go to and that pay for arriving, the nearest first. What it cannot matter to is left out: a zone it
 *  starts in, one that is never active or pays nothing, and one that counts a base fixed in place, which has its own message. */
export function goalsOf(p: Project, a: AgentDef): Goal[] {
  const root = rootOf(a), T = p.training.episodeSeconds, out: Goal[] = []; if (!root) return out;
  const rules = (type: RewardType) => p.rewards.reduce((s, r) => s + (r.enabled && r.type === type ? r.value : 0), 0), zones = p.objects.filter(isGoal);
  const add = (zone: SceneObject, body: string, to: Vec3, pays: number) => { const from = startOf(a, body); if (pays > 0) out.push({ zone, body, from, way: v3.sub(to, from), pays }); };
  for (const o of zones) {
    const z = o.zone!, tf = worldTransform(p, o), body = a.joints.some(j => j.id === z.body) ? z.body! : z.body === 'any' && a.rootFixed ? leafJoints(a).at(-1)?.id ?? root.id : root.id;
    if ((a.rootFixed && body === root.id) || zoneContains(z, tf, startOf(a, body)) || !Array.from({ length: STEPS }, (_, k) => (k * T) / STEPS).some(t => on(p, `obj:${o.id}`, o.rangeId, t))) continue;
    add(o, body, zoneCenter(z, tf), z.value + rules('goalEnter') + (z.endEpisode && a.failure.goalEnds ? rules('completionTime') / 2 : 0));
  }
  // a drawn path is a goal of its own when only its end pays
  if (!zones.length && !a.rootFixed) for (const o of linesOf(p)) add(o, root.id, toWorld(worldTransform(p, o), o.zone!.points.at(-1)!), rules('completionTime') / 2);
  return out.sort((x, y) => v3.len(x.way) - v3.len(y.way));
}

/** The nearest goal, when nothing pays for getting nearer to any of them: then no score says which brain was on the right way. */
export function unguided(p: Project, a: AgentDef): Goal | null {
  const goals = goalsOf(p, a), T = p.training.episodeSeconds, lines = linesOf(p).filter(o => linePays(p, o) > 0);
  return goals.some(g => p.rewards.some(r => r.enabled && leads(p, a, r, g.way, T)) || lines.some(o => lineTo(p, o, g))) ? null : goals.find(g => isGoal(g.zone) || lineTo(p, g.zone, g)) ?? null;
}

/** A weight that is easy to read, not below what is needed. */
const tidy = (w: number) => { const k = 10 ** Math.floor(Math.log10(w)); return w >= 1 ? Math.ceil(w * 2) / 2 : +(Math.ceil(w / k - 1e-9) * k).toPrecision(1); };
/** What makes the way to a goal pay: a rule that is there but turned off or turned round, else a new one. */
function guideTo(p: Project, a: AgentDef, g: Goal): NonNullable<Issue['fix']> {
  const T = p.training.episodeSeconds, line = linesOf(p).find(o => lineTo(p, o, g));
  for (const r of p.rewards) {
    const turned = r.value < 0 && (r.type === 'targetDistance' || r.type === 'pathProgress'), x = { ...r, enabled: true, value: turned ? -r.value : r.value };
    if (x.type === 'pathProgress' ? !line || !(x.value > 0) || (x.targetId && x.targetId !== line.id) || line.zone!.value + x.value <= 0 : !leads(p, a, x, g.way, T)) continue;
    return { label: turned ? `Make “${r.name}” +${x.value}` : `Turn on “${r.name}”`, run: () => { r.enabled = true; r.value = x.value; } };
  }
  // the whole way pays at least as much as arriving, as doing nothing for a whole episode, and as going as far in another direction
  const active = p.rewards.filter(r => r.enabled), idle = active.reduce((s, r) => s + Math.max(0, paid(p, a, r, HERE, HERE, T)), 0), far = v3.len(g.way);
  const value = tidy(Math.max(g.pays, idle, ...active.map(r => bestGain(p, a, r, far, T))) / (line ? lineTo(p, line, g) : far));
  return line ? { label: `Reward progress along “${line.name}”`, run: () => { p.rewards.push(Object.assign(newReward('pathProgress', value, 'Path progress'), { targetId: line.id })); } }
    : { label: 'Reward getting nearer', run: () => { p.rewards.push(Object.assign(newReward('targetDistance', value, `Approach ${g.zone.name}`), { targetId: g.zone.id, jointId: g.body === rootOf(a)!.id ? null : g.body })); } };
}

/** Setups in which a brain scores best by not trying: by waiting outside the goal, or by giving up at once. */
function betterNotToTry(p: Project, a: AgentDef): Issue[] {
  const T = p.training.episodeSeconds, F = a.failure, goals = goalsOf(p, a), rules = p.rewards.filter(r => r.enabled), out: Issue[] = [];
  const total = (off: Vec3, by: Vec3) => rules.reduce((s, r) => s + paid(p, a, r, off, by, T), 0), names = (xs: RewardRule[]) => xs.map(r => `“${r.name}”`).join(' and '), rate = (v: number) => (Math.abs(v) / T).toFixed(2);
  const ends = goals.filter(g => g.zone.zone!.endEpisode && F.goalEnds);
  for (const g of ends) {
    // an agent that arrives after half of the time loses the other half of what waiting pays
    const wait = total(g.way, HERE); if (wait / 2 <= g.pays) continue;
    const z = g.zone.zone!, need = z.value + wait - g.pays, k = 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(need))) - 1), value = Math.ceil(need / k) * k, by = rules.filter(r => paid(p, a, r, g.way, HERE, T) > 0);
    out.push({ level: 'warn', text: `Arriving in “${g.zone.name}” ends the episode, and with it ${names(by)}, which ${by.length > 1 ? 'pay' : 'pays'} ${rate(wait)} each second. Waiting outside pays more than arriving.`, fix: { label: `Make “${g.zone.name}” ${value < 0 ? '−' : '+'}${Math.abs(value)}`, run: () => { z.value = value; } } });
    break;
  }
  // what costs something each second is saved by ending the episode, unless trying earns more than that
  const exits: [how: string, costs: number][] = F.fallHeight > 0 || F.maxTilt > 0 ? [['falling over', 0]] : [], cost = (o: SceneObject, type: RewardType) => -(o.zone!.value + rules.reduce((s, r) => s + (r.type === type ? r.value : 0), 0));
  for (const o of p.objects) if (o.zone?.role === 'hazard' && o.zone.endEpisode && F.hazardEnds) exits.push([`touching “${o.name}”`, cost(o, 'hazardTouch')]); else if (o.zone?.role === 'boundary' && F.boundaryEnds) exits.push([`leaving “${o.name}”`, cost(o, 'boundaryLeave')]);
  const [how, price] = exits.sort((x, y) => x[1] - y[1])[0] ?? ['', Infinity], stay = -total(HERE, HERE);
  if (stay > price + 0.05) {
    const half = goals.length ? [v3.mul(goals[0].way, 0.5)] : AXES.map(d => v3.mul(d, T / 2)), line = linesOf(p).reduce((s, o) => s + Math.max(0, linePays(p, o)) * alongLine(p, o, HERE).total / 2, 0); // a beginner's try: half of the way
    const by = rules.filter(r => paid(p, a, r, HERE, HERE, T) < 0), r = by.length === 1 && IDLE.includes(by[0].type) ? by[0] : null;
    if (Math.max(...half.map(d => total(HERE, d))) + line < -price) out.push({ level: 'warn', text: `${names(by)} ${by.length > 1 ? 'take' : 'takes'} ${rate(stay)} each second, and ${how} ends that. Giving up at once scores better than trying without arriving.`,
      fix: !r ? undefined : r.type === 'survival' && ends.length ? { label: 'Reward arriving early instead', run: () => { const v = tidy(-r.value * T), c = p.rewards.find(x => x.enabled && x.type === 'completionTime'); r.enabled = false; if (c) c.value += v; else p.rewards.push(newReward('completionTime', v, 'Arrive early')); } } : { label: 'Turn the rule off', run: () => { r.enabled = false; } } });
  }
  return out;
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
  if (use === 'train' && !p.rewards.some(r => r.enabled) && !zones.some(o => PAYS.includes(o.zone!.role) && o.zone!.value)) {
    const line = linesOf(p)[0]; // a new path pays nothing by itself
    add(true, `Nothing gives a reward yet, so training cannot tell a good brain from a bad one. ${line ? `Add a rule that pays for progress along “${line.name}”.` : 'Add a reward rule in Experiment mode, or a goal zone.'}`,
      line ? { label: `Reward progress along “${line.name}”`, run: () => { p.rewards.push(Object.assign(newReward('pathProgress', 3, 'Path progress'), { targetId: line.id })); } } : { label: 'Reward moving forward', run: () => { p.rewards.push(newReward('velocity', 1, 'Move forward')); } });
  }
  if (use === 'train' && root) {
    const g = unguided(p, a);
    if (g) add(false, `“${g.zone.name}” pays only on arrival, and no rule pays for getting nearer to it. Until an agent gets there by luck, the scores cannot show which brains are on the right way.`, guideTo(p, a, g));
    out.push(...betterNotToTry(p, a));
  }
  return out.sort((x, y) => +(y.level === 'error') - +(x.level === 'error'));
}
