// Brain input/output layout derived from an agent's sensors and actions (no physics imports).
import type { AgentDef, JointDef, Project, SensorDef } from '../model/types';
import { trackValue } from '../animation/Timeline';
import { compileExpr } from '../rewards/Expr';
import { misfit } from '../training/NeuralNetwork';
import { clamp } from '../util/math';

export const controllable = (a: AgentDef) => a.joints.filter(j => j.parentId && j.controlMode !== 'stiff');
export const dofCount = (j: JointDef) => (j.kind === 'ball' ? 3 : 1);
/** Every independently drivable axis: one per hinge or slider, three per ball joint. */
export const jointDofs = (js: JointDef[]) => js.flatMap(j => Array.from({ length: dofCount(j) }, (_, dof) => ({ j, dof })));
export const dofLabel = (j: JointDef, dof: number) => (j.kind === 'ball' ? `${j.name}.${'xyz'[dof]}` : j.name);
export const dofUnit = (j: JointDef) => (j.kind === 'slider' ? 'm' : '°');
/** Axes of AI/hybrid joints that no action drives. */
export const undrivenDofs = (a: AgentDef) => jointDofs(a.joints.filter(j => j.parentId && (j.controlMode === 'ai' || j.controlMode === 'hybrid')))
  .filter(({ j, dof }) => !a.actions.some(x => x.jointIds.includes(j.id) && (j.kind !== 'ball' || x.dof === dof)));
/** A joint's keyed pose at a frame (one value per axis), falling back to its rest pose. */
export function jointPose(p: Project, a: AgentDef, j: JointDef, frame: number): number[] {
  const v = trackValue(p.animation, `joint:${a.id}:${j.id}:angle`, frame), rest = j.kind === 'ball' ? 0 : j.restAngle;
  return Array.from({ length: dofCount(j) }, (_, d) => v?.[d] ?? rest);
}
export const leafJoints = (a: AgentDef) => a.joints.filter(j => j.parentId && !a.joints.some(c => c.parentId === j.id));

export function sensorChannels(a: AgentDef, s: SensorDef): string[] {
  const n = s.name;
  switch (s.type) {
    case 'position': return [`${n}.x`, `${n}.y`, `${n}.z`];
    case 'angularVelocity': case 'relativePosition': case 'airflow': return [`${n}.x`, `${n}.y`, `${n}.z`];
    case 'velocity': return [`${n}.vx`, `${n}.vy`, `${n}.vz`];
    case 'rotation': case 'relativeRotation': return [`${n}.up.x`, `${n}.up.y`, `${n}.up.z`, `${n}.fwd.x`, `${n}.fwd.y`, `${n}.fwd.z`];
    case 'jointAngle': case 'jointVelocity': {
      const js = s.jointId ? a.joints.filter(j => j.id === s.jointId) : controllable(a);
      return jointDofs(js).map(({ j, dof }) => `${n}.${dofLabel(j, dof)}`);
    }
    case 'raycast': return Array.from({ length: Math.max(1, s.resolution) }, (_, i) => `${n}[${i}]`);
    case 'targetDistance': case 'objectProximity': return [`${n}.dist`, `${n}.dirX`, `${n}.dirZ`];
    case 'groundContact': {
      const js = s.jointId ? a.joints.filter(j => j.id === s.jointId) : leafJoints(a);
      return js.length ? js.map(j => `${n}.${j.name}`) : [n];
    }
    case 'clock': return [`${n}.sin`, `${n}.cos`];
    default: return [n];
  }
}

/** What the formulas of actions call the sensor values: the labels, with _ for whatever a name in a formula cannot hold. */
export function sensorVars(a: AgentDef): string[] {
  const used = new Set<string>(['t']);
  return sensorLabels(a).map(l => { const n = l.replace(/\W+/g, '_').replace(/_$/, '').replace(/^(?=\d|$)/, '_'); let v = n; for (let k = 2; used.has(v); k++) v = `${n}_${k}`; used.add(v); return v; });
}
/** The formulas of the actions as one controller: what each enabled action puts out, undefined for one without a formula. null: none has one. */
export function scriptOf(a: AgentDef): ((sensors: number[], t: number) => (number | undefined)[]) | null {
  const names = sensorVars(a), known = new Set([...names, 't']);
  const fns = a.actions.filter(x => x.enabled).map(x => {
    if (!x.formula?.trim()) return null;
    try { return compileExpr(x.formula, known); } catch (e) { throw new Error(`The formula of the action “${x.name}” of ${a.name} cannot be used. ${(e as Error).message}`); }
  });
  if (!fns.some(Boolean)) return null;
  return (sensors, t) => { const v: Record<string, number> = { t }; names.forEach((n, i) => (v[n] = sensors[i])); return fns.map(f => (f ? clamp(f(v), -1, 1) : undefined)); };
}

export function sensorLabels(a: AgentDef): string[] {
  return a.sensors.filter(s => s.enabled).flatMap(s => sensorChannels(a, s));
}

/** The collision layer of the scored agent. */
export const AGENT_LAYER = 15;
/** The other agents that take part in a run of `a`; hidden ones stay out, as hidden objects do. */
export const takingPart = (p: Project, a: AgentDef) => p.agents.filter(x => x !== a && x.joins && x.visible && x.joints.length);
/** The collision layers left for them: those that no object is on. Agents of one body share the first; each one with several bodies needs one of the rest, or else it passes through others of its kind. */
export const spareLayers = (p: Project) => Array.from({ length: AGENT_LAYER - 1 }, (_, i) => AGENT_LAYER - 1 - i).filter(l => !p.objects.some(o => o.mesh && o.physics.layer === l));

export const actionLabels = (a: AgentDef): string[] => a.actions.filter(x => x.enabled).map(x => x.name);

export function brainShape(a: AgentDef) {
  return { inputs: sensorLabels(a), outputs: actionLabels(a), hidden: a.brain.hidden, activation: a.brain.activation };
}

/** Rename a joint, sensor or action. A saved brain that suited the agent still does: its inputs and outputs take the new names. So do the formulas of the actions. */
export function renameIn(a: AgentDef, rename: () => void) {
  const b = a.savedBrain, was = brainShape(a), suited = !!b && !misfit(b, was.inputs, was.outputs), vars = sensorVars(a);
  rename();
  const to = new Map(sensorVars(a).map((v, i) => [vars[i], v]));
  for (const x of a.actions) if (x.formula) x.formula = x.formula.replace(/(?<!\w)[A-Za-z_]\w*\b(?!\s*\()/g, w => to.get(w) ?? w);
  if (!suited) return;
  const now = brainShape(a), names = { in: [...now.inputs], out: [...now.outputs] };
  for (const n of b.nodes) if (n.kind === 'in' || n.kind === 'out') n.label = names[n.kind].shift()!;
}
