// The setup check names each fault, says nothing about what is right, and its repairs work.
import { describe, expect, it } from 'vitest';
import { setupIssues, type Use } from '../src/agents/Setup';
import { newAction, newAgent, newJoint, newProject, newReward, newSensor, newZone, setRole, zoneColors } from '../src/model/defaults';
import type { AgentDef, Project } from '../src/model/types';
import { templateById, TEMPLATES } from '../src/templates/templates';

const ready = (id = 'reacher') => { const p = templateById(id).build('T'); return { p, a: p.agents[0] }; };
/** The one fault that `spoil` causes; its repair must leave none. */
const fault = (spoil: (p: Project, a: AgentDef) => void, use: Use = 'preview', id = 'reacher') => {
  const { p, a } = ready(id); spoil(p, a);
  const found = setupIssues(p, a, use);
  expect(found.map(i => i.text)).toHaveLength(1);
  if (found[0].fix) { found[0].fix.run(); expect(setupIssues(p, a, use)).toEqual([]); }
  return found[0];
};

describe('the setup check', () => {
  it('has nothing to say about the templates', () => {
    for (const t of TEMPLATES) { const p = t.build(t.name); if (p.agents[0]) for (const use of ['preview', 'train'] as const) expect(setupIssues(p, p.agents[0], use), t.id).toEqual([]); }
  });
  it('names the menu entry that starts an agent', () => { expect(setupIssues(newProject('x'), null)[0]).toMatchObject({ level: 'error', text: expect.stringContaining('New agent') }); });
  it('an empty agent needs joints first', () => { const p = newProject('x'), a = newAgent('Empty'); expect(setupIssues(p, a).map(i => i.level)).toEqual(['error']); });

  it('a joint whose limits are swapped stops the preview and is named', () => {
    const i = fault((_, a) => { const j = a.joints.find(x => x.name === 'Shoulder')!; j.minAngle = 80; j.maxAngle = -80; });
    expect(i).toMatchObject({ level: 'error', text: expect.stringContaining('Shoulder') });
  });
  it('loose joints are connected again', () => { expect(fault((_, a) => { a.joints.at(-1)!.parentId = 'gone'; }).level).toBe('warn'); });
  it('no actions stops both, unless the timeline moves the agent in a preview', () => {
    expect(fault((_, a) => { a.actions = []; }).level).toBe('error');
    const timed = (_: Project, a: AgentDef) => { a.actions = []; for (const j of a.joints) if (j.parentId) j.controlMode = 'timeline'; };
    expect(fault(timed).level).toBe('warn');
    expect(fault(timed, 'train').level).toBe('error');
  });
  it('actions and rays that cannot work', () => {
    expect(fault((_, a) => { a.actions[0].min = 5; a.actions[0].max = 0.5; }).text).toContain('backwards');
    expect(fault((_, a) => { a.actions.push(newAction('jointTarget', [], 'Nothing')); }).text).toContain('no joint');
    expect(fault((_, a) => { a.sensors.push(Object.assign(newSensor('raycast', 'Eyes'), { direction: [0, 0, 0] })); }).text).toContain('Eyes');
    expect(fault((_, a) => { a.sensors = []; }).fix).toBeDefined();
  });
  it('a hazard that pays gets its sign turned', () => {
    let z = newZone('hazard'); const i = fault(p => { z = newZone('hazard', [5, 0, 5]); z.zone!.value = 10; p.objects.push(z); });
    expect(i.text).toContain('+10'); expect(z.zone!.value).toBe(-10);
  });
  it('a formula that cannot be used stops, with its name', () => { expect(fault(p => { p.rewards.push(Object.assign(newReward('formula', 1, 'Mine'), { formula: 'clamp(vx)' })); })).toMatchObject({ level: 'error', text: expect.stringContaining('Mine') }); });
  it('training needs something that pays', () => {
    const none = (p: Project) => { p.rewards = []; p.objects = []; };
    expect(fault(none, 'train', 'balancer').level).toBe('error');
    const { p, a } = ready('balancer'); none(p); expect(setupIssues(p, a)).toEqual([]);
  });

  it('offers older projects what simulation 2 measures', () => {
    const { p, a } = ready(), target = p.objects.find(o => o.zone)!; delete target.zone!.body;
    const reach = setupIssues(p, a); expect(reach).toHaveLength(1); reach[0].fix!.run(); expect(a.joints.find(j => j.id === target.zone!.body)!.name).toBe('Hand');
    expect(fault((q, b) => { for (const x of [...q.rewards, ...b.sensors]) delete x.height; }, 'preview', 'flapper').fix!.label).toBe('Count height');
    // on level ground nothing changes, and a box that was unticked stays unticked
    const car = ready('car'); for (const x of [...car.p.rewards, ...car.a.sensors]) delete x.height; expect(setupIssues(car.p, car.a)).toEqual([]);
    const fly = ready('flapper'); for (const x of [...fly.p.rewards, ...fly.a.sensors]) x.height = false; expect(setupIssues(fly.p, fly.a)).toEqual([]);
  });
  it('leaves a new agent with one joint to its action', () => {
    const p = newProject('x'), a = newAgent('New'), r = newJoint('Root', null, [0, 0, 0]); a.joints.push(r, newJoint('Leg', r.id, [0, 1, 0]));
    for (let n = 0; n < 5; n++) { const i = setupIssues(p, a).find(x => x.fix); if (!i) break; i.fix!.run(); }
    expect(setupIssues(p, a)).toEqual([]); expect(a.actions).toHaveLength(1);
  });
});

it('a zone that changes its role costs or pays as that role does, and keeps what was set by hand', () => {
  const z = newZone('goal'); z.zone!.value = 5; setRole(z, 'hazard');
  expect([z.zone!.role, z.zone!.value, z.material.color]).toEqual(['hazard', -5, zoneColors.hazard]);
  setRole(z, 'finish'); expect(z.zone!.value).toBe(5);
  z.material.color = '#123456'; setRole(z, 'penalty'); expect([z.zone!.value, z.material.color]).toEqual([-5, '#123456']);
  setRole(z, 'path'); expect(z.zone!.value).toBe(-5);
});
