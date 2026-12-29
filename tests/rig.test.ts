// Editing a rig never leaves a broken agent behind, and what is copied or mirrored moves like the original.
import { beforeEach, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { store } from '../src/app/Store';
import * as Ops from '../src/app/Ops';
import { newAction, newAgent, newJoint, newProject, newReward } from '../src/model/defaults';
import type { AgentDef, Project, Vec3 } from '../src/model/types';
import { duplicateBranch, forwardKinematics, setJointKind } from '../src/skeleton/Skeleton';
import { setKey, trackValue } from '../src/animation/Timeline';
import { setupIssues } from '../src/agents/Setup';
import { templateById } from '../src/templates/templates';
import { Sim } from '../src/physics/Sim';
import { quat } from '../src/util/math';

const rig = () => { const p = newProject('x'), a = newAgent('Arm', [1, 1, 2]); a.joints.push(newJoint('Base', null, [0, 0, 0])); a.joints.push(newJoint('Upper', a.joints[0].id, [0, 1, 0])); a.joints.push(newJoint('Lower', a.joints[1].id, [0, 2, 0])); p.agents.push(a); p.training.agentId = a.id; store.load(p); return store.project.agents[0]; };
const select = (a: AgentDef, ...names: string[]) => store.select(...names.map(n => ({ kind: 'joint' as const, id: a.joints.find(j => j.name === n)!.id, agentId: a.id })) as [never]);
const near = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 5));
let a: AgentDef; beforeEach(() => { a = rig(); });

it('the root joint is not copied on its own', () => { select(a, 'Base'); expect(() => Ops.duplicateSelection()).toThrow(/Select the agent to copy all of it/); expect(store.project.agents[0].joints).toHaveLength(3); });
it('a new joint appears where it was put, however the agent and its parent are turned', () => {
  a.spawn.r = [30, 40, 25]; a.joints[1].restAngle = 35;
  for (const at of ['Base', 'Upper', 'Lower']) { a = store.project.agents[0]; select(a, at); const j = Ops.addJointAt([2, 3, 1]); near(forwardKinematics(store.project.agents[0]).get(j.id)!.p, [2, 3, 1]); }
});
it('the first joint starts an agent, also in one that has none', () => {
  store.load(newProject('y')); Ops.addJointAt([1, 0.5, 2]); let p = store.project; expect([p.agents.length, p.agents[0].joints.length, p.training.agentId === p.agents[0].id]).toEqual([1, 1, true]); near(p.agents[0].spawn.p, [1, 0.5, 2]);
  const e = newProject('z'); e.agents.push(newAgent('Empty')); store.load(e); Ops.addJointAt([3, 1, 0]); p = store.project; expect([p.agents.length, p.agents[0].joints[0].parentId]).toEqual([1, null]); near(p.agents[0].spawn.p, [3, 1, 0]);
});
it('an agent goes with its last joint, and the next one can be trained', () => {
  const b = newAgent('Second'); b.joints.push(newJoint('Root', null, [0, 0, 0])); store.project.agents.push(b);
  select(a, 'Base'); expect(() => Ops.deleteSelection()).toThrow(/Delete the child joints first/);
  a = store.project.agents[0]; select(a, 'Base', 'Upper', 'Lower'); if (store.selection.length < 3) store.selection = a.joints.map(j => ({ kind: 'joint' as const, id: j.id, agentId: a.id }));
  Ops.deleteSelection(); expect(store.project.agents.map(x => x.name)).toEqual(['Second']); expect(store.project.training.agentId).toBe(b.id);
  const p = newProject('old'), empty = newAgent('First'); p.agents.push(empty, b); p.training.agentId = empty.id; setupIssues(p, empty)[0].fix!.run(); expect([p.agents.length, p.training.agentId]).toEqual([1, b.id]);
});
it('an action goes with the only joint it moved', () => { const [, u, l] = a.joints; a.actions = [newAction('jointTarget', [l.id], 'One'), newAction('jointTarget', [u.id, l.id], 'Both'), newAction('moveForward', [], 'None')]; select(a, 'Lower'); Ops.deleteSelection(); expect(store.project.agents[0].actions.map(x => [x.name, x.jointIds.length])).toEqual([['Both', 1], ['None', 0]]); });
it('what measured a deleted body measures the root again', () => { const id = a.joints[2].id; a.failure.tiltJointId = id; store.project.rewards = [{ ...newReward('stability', 1, 'Steady'), jointId: id }]; select(a, 'Lower'); Ops.deleteSelection(); expect([store.project.agents[0].failure.tiltJointId, store.project.rewards[0].jointId]).toEqual([null, null]); });

describe('another joint type', () => {
  const key = (p: Project, v: number[]) => setKey(p.animation, `joint:${a.id}:${a.joints[1].id}:angle`, 5, v), read = (p: Project) => trackValue(p.animation, `joint:${a.id}:${a.joints[1].id}:angle`, 5);
  it('removes keys in degrees from a slider', () => { const p = store.project; key(p, [45]); expect(setJointKind(p, a, a.joints[1], 'slider')).toBe(1); expect(read(p)).toBeFalsy(); expect(a.joints[1].maxAngle).toBe(0.1); });
  it('turns them along from a hinge to a ball joint and back', () => {
    const p = store.project, j = a.joints[1]; j.axis = [0, 0, 1]; key(p, [45]); const was = forwardKinematics(a, { [j.id]: [45] }).get(j.id)!;
    setJointKind(p, a, j, 'ball'); const now = forwardKinematics(a, { [j.id]: read(p) as number[] }).get(j.id)!; near(now.p, was.p); expect(Math.abs(now.q.reduce((s, x, i) => s + x * was.q[i], 0))).toBeCloseTo(1, 6);
    setJointKind(p, a, j, 'hinge'); expect((read(p) as number[])[0]).toBeCloseTo(45, 1);
  });
});
it('a mirrored limb moves as in a mirror', () => {
  for (const kind of ['slider', 'hinge'] as const) for (const axis of [[0, 1, 0], [0, 0, 1], [1, 2, 3]] as Vec3[]) {
    a = rig(); const j = a.joints[1]; j.kind = kind; j.axis = axis; j.position = [0.2, 0.5, 0.4]; j.pivot = [0, 0.3, 0.3]; a.spawn = { ...a.spawn, p: [0, 0, 0] };
    const id = duplicateBranch(a, j.id, true), v = kind === 'slider' ? [0.3] : [40], f = forwardKinematics(a, { [j.id]: v, [id]: v }), l = f.get(j.id)!.p, r = f.get(id)!.p; near(r, [l[0], l[1], -l[2]]);
  }
});

describe('a copied agent', () => {
  it('fails like the original when its pole falls', async () => {
    await RAPIER.init(); store.load(templateById('balancer').build('x')); store.select({ kind: 'agent', id: store.project.agents[0].id }); Ops.duplicateSelection();
    const [one, two] = store.project.agents; expect(two.joints.some(j => j.id === two.failure.tiltJointId)).toBe(true);
    const end = (x: AgentDef) => { const sim = new Sim(store.project, x.id, null, { seed: 1 }); const pole = (sim as unknown as { bodies: Map<string, { applyImpulse(v: object, w: boolean): void }> }).bodies.get(x.failure.tiltJointId!)!; pole.applyImpulse({ x: 3, y: 0, z: 0 }, true); let n = 0; while (!sim.done && n++ < 1200) sim.step(); return [sim.outcome, n]; };
    const x = end(one); expect(x[0]).toMatch(/fell/i); expect(end(two)).toEqual(x);
    const notes = setupIssues(store.project, two).filter(i => /of another agent/.test(i.text)); for (const i of notes) i.fix!.run(); expect(setupIssues(store.project, two).some(i => /of another agent/.test(i.text))).toBe(false); expect(notes.length).toBeGreaterThan(0);
  });
});
void quat;
