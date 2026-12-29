// Brain input/output layout derived from an agent's sensors and actions (no physics imports).
import type { AgentDef, JointDef, Project, SensorDef } from '../model/types';
import { trackValue } from '../animation/Timeline';
import { misfit } from '../training/NeuralNetwork';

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
    case 'velocity': return [`${n}.vx`, `${n}.vy`, `${n}.vz`];
    case 'rotation': return [`${n}.up.x`, `${n}.up.y`, `${n}.up.z`, `${n}.fwd.x`, `${n}.fwd.y`, `${n}.fwd.z`];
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

export function sensorLabels(a: AgentDef): string[] {
  return a.sensors.filter(s => s.enabled).flatMap(s => sensorChannels(a, s));
}

export const actionLabels = (a: AgentDef): string[] => a.actions.filter(x => x.enabled).map(x => x.name);

export function brainShape(a: AgentDef) {
  return { inputs: sensorLabels(a), outputs: actionLabels(a), hidden: a.brain.hidden, activation: a.brain.activation };
}

/** Rename a joint, sensor or action. A saved brain that suited the agent still does: its inputs and outputs take the new names. */
export function renameIn(a: AgentDef, rename: () => void) {
  const b = a.savedBrain, was = brainShape(a), suited = !!b && !misfit(b, was.inputs, was.outputs);
  rename();
  if (!suited) return;
  const now = brainShape(a), names = { in: [...now.inputs], out: [...now.outputs] };
  for (const n of b.nodes) if (n.kind === 'in' || n.kind === 'out') n.label = names[n.kind].shift()!;
}

/** Readiness checks for the guidance banner and before preview/training. */
export function agentIssues(a: AgentDef | null): { level: 'error' | 'warn'; text: string }[] {
  if (!a) return [{ level: 'error', text: 'No agent exists yet. Use “Add skeleton” in Rig mode or start from a template.' }];
  const out: { level: 'error' | 'warn'; text: string }[] = [];
  if (!a.joints.length) out.push({ level: 'error', text: `“${a.name}” has no skeleton. Add a root joint in Rig mode.` });
  if (!a.sensors.some(s => s.enabled)) out.push({ level: 'warn', text: 'Your agent has no sensors, so it cannot observe the environment.' });
  if (!a.actions.some(x => x.enabled)) out.push({ level: 'error', text: 'Your agent has no actions, so the brain cannot move anything. Add actions in Experiment mode.' });
  return out;
}
