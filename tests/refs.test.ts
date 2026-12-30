// What rules and sensors point at: an object, an agent, a joint, a team, an earlier rule. Copying carries it along, deleting clears it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newAgent, newJoint, newPrimitive, newProject, newReward, newSensor } from '../src/model/defaults';
import type { AgentDef } from '../src/model/types';
import { cloneAgent } from '../src/skeleton/Skeleton';
import { pack, unpack } from '../src/persistence/Library';
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('matchMedia', () => ({ matches: false }));
const { store } = await import('../src/app/Store');
const Ops = await import('../src/app/Ops');

const agent = (name: string) => { const a = newAgent(name), root = newJoint('Body', null, [0, 0, 0]); a.joints.push(root, newJoint('Arm', root.id, [1, 0, 0])); return a; };
const look = (a: AgentDef, ...at: (string | null)[]) => { a.sensors.push(...at.map(t => Object.assign(newSensor('relativePosition'), { targetId: t }))); };
const seen = (a: AgentDef) => a.sensors.map(s => s.targetId);
let one: AgentDef, two: AgentDef;
beforeEach(() => {
  const p = newProject(), box = newPrimitive('cube'), ball = newPrimitive('sphere'); box.id = 'box'; ball.id = 'ball'; ball.team = 'Reds';
  one = agent('One'); two = agent('Two'); one.team = 'Blues'; one.joins = 'formulas'; p.objects.push(box, ball); p.agents.push(one, two); store.load(p); [one, two] = store.project.agents;
  look(one, 'box', two.id, 'team:Reds', one.id, one.joints[1].id);
});

describe('copies', () => {
  it('of an agent look at the same things, and at themselves where the original did', () => {
    const c = cloneAgent(one); expect(seen(c)).toEqual(['box', two.id, 'team:Reds', c.id, c.joints[1].id]); expect([c.team, c.joins]).toEqual(['Blues', 'formulas']);
  });
  it('from the library look at each other, and still at a team', () => {
    const p = store.project, kept = pack(p, ['box'], [one.id, two.id], 'Set'), out = unpack(JSON.stringify(kept), [0, 0, 0]), [a, b] = out.agents;
    expect(seen(a)).toEqual([out.objects[0].id, b.id, 'team:Reds', a.id, a.joints[1].id]); expect(out.objects[0].id).not.toBe(kept.objects[0].id);
    expect(seen(pack(p, [], [one.id], 'Alone').agents[0]).slice(0, 3)).toEqual([null, null, 'team:Reds']); // what stays behind is forgotten
  });
});

describe('deleting', () => {
  const rule = (o: Parameters<typeof Object.assign>[1]) => { const r = Object.assign(newReward('contact', 1), o); store.project.rewards.push(r); return r.id; }, rules = () => store.project.rewards.map(r => [r.jointId, r.targetId, r.after]);
  it('clears what pointed there, and nothing else', () => {
    const first = rule({ jointId: 'ball', targetId: 'team:Reds' }); rule({ jointId: two.id, targetId: 'box', after: first }); rule({ jointId: one.joints[1].id, targetId: two.joints[1].id }); rule({ jointId: 'team:Blues', targetId: two.id });
    store.selection = [{ kind: 'object', id: 'box' }]; Ops.deleteSelection();
    expect(rules()).toEqual([['ball', 'team:Reds', undefined], [two.id, null, first], [one.joints[1].id, two.joints[1].id, undefined], ['team:Blues', two.id, undefined]]);
    expect(seen(store.project.agents[0])).toEqual([null, two.id, 'team:Reds', one.id, one.joints[1].id]);
    store.selection = [{ kind: 'agent', id: two.id }]; Ops.deleteSelection();
    expect(rules()).toEqual([['ball', 'team:Reds', undefined], [null, null, first], [one.joints[1].id, null, undefined], ['team:Blues', null, undefined]]);
    expect(seen(store.project.agents[0])).toEqual([null, null, 'team:Reds', one.id, one.joints[1].id]);
    store.selection = [{ kind: 'reward', id: first }, { kind: 'joint', id: one.joints[1].id, agentId: one.id }]; Ops.deleteSelection();
    expect(rules()).toEqual([[null, null, null], [null, null, undefined], ['team:Blues', null, undefined]]); expect(seen(store.project.agents[0])).toEqual([null, null, 'team:Reds', one.id, null]);
    store.undo(); store.undo(); store.undo(); expect(rules()[1]).toEqual([two.id, 'box', first]);
  });
  it('and what waited for a deleted rule waits for the one before it', () => {
    const one = rule({}), two = rule({ after: one }), three = rule({ after: two });
    store.selection = [{ kind: 'reward', id: two }]; Ops.deleteSelection();
    expect(store.project.rewards.find(r => r.id === three)!.after).toBe(one);
  });
  it('also when an object becomes a body', () => {
    rule({ targetId: 'box' }); Ops.connectObject('box', two.id, two.joints[0].id); expect(rules()[0][1]).toBeNull(); expect(seen(store.project.agents[0])[0]).toBeNull();
  });
});
