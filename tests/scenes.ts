// Small scenes with one thing to measure each, for the simulation tests.
import { newAction, newAgent, newJoint, newPart, newPrimitive, newProject } from '../src/model/defaults';
import type { ActionDef, AgentDef, JointDef, Project, Vec3 } from '../src/model/types';
import { Sim, type SimOptions } from '../src/physics/Sim';

/** One loose box without joints. Without gravity it only moves when it is told to. */
export function looseBody(at: Vec3 = [0, 1, 0], gravity = 0): { p: Project; a: AgentDef } {
  const p = newProject('scene'), a = newAgent('Body', at), root = newJoint('Root', null, [0, 0, 0]);
  a.joints.push(root); a.parts.push(newPart(root.id, 'box', [0.2, 0.2, 0.2]));
  p.agents.push(a); p.settings.gravity = gravity; p.training.agentId = a.id; p.training.episodeSeconds = 20;
  return { p, a };
}

/** An arm on an anchored base: one joint, half a metre long, with one action when a type is given. */
export function arm(joint: Partial<JointDef>, action?: ActionDef['type'], gravity = 0) {
  const { p, a } = looseBody([0, 2, 0], gravity);
  a.rootFixed = true;
  const j = Object.assign(newJoint('Arm', a.joints[0].id, [0, 0, 0]), joint);
  a.joints.push(j); a.parts.push(newPart(j.id, 'capsule', [0.08, 0.5, 0.08], [0.25, 0, 0])); a.parts.at(-1)!.rotation = [0, 0, 90];
  if (action) a.actions.push(newAction(action, [j.id]));
  return { p, a, j };
}

export const cube = (p: Project, at: Vec3, size: Vec3 = [1, 1, 1]) => { const o = newPrimitive('cube', at, size); p.objects.push(o); return o; };

/** Runs a scene for some seconds; `each` is called after every step. Always frees the physics world. */
export function play<T>(p: Project, seconds: number, read: (s: Sim) => T, opts: { actions?: number[]; each?: (s: Sim, i: number) => void; sim?: SimOptions } = {}): T {
  const s = new Sim(p, null, null, { episodeSeconds: seconds + 1, ...opts.sim });
  try {
    if (opts.actions) s.manualActions = opts.actions;
    for (let i = 0; i < Math.round(seconds / s.dt) && !s.done; i++) { s.step(); opts.each?.(s, i); }
    return read(s);
  } finally { s.dispose(); }
}
/** Put the loose body somewhere, at rest. */
export const moveTo = (s: Sim, at: Vec3) => { const b = s.rootBody(); b.setTranslation({ x: at[0], y: at[1], z: at[2] }, true); b.setLinvel({ x: 0, y: 0, z: 0 }, true); };
