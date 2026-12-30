// Scenes with several agents, teams, stages and pieces: the ready-made rules, what the check says, the marks, and what comes through a file.
import { beforeAll, describe, expect, it } from 'vitest';
import { differences } from '../src/app/runDiff';
import { placesOf, refName, setupIssues, stageOptions, teamsOf } from '../src/agents/Setup';
import { newAction, newAgent, newJoint, newPart, newReward, newSensor, newZone } from '../src/model/defaults';
import type { AgentDef, GenerationStats, Project, RewardRule, Vec3 } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { momentOf, physicsView, ruleMarks, sensorMarks } from '../src/physics/Moment';
import { initPhysics, Sim } from '../src/physics/Sim';
import { FORMULA_VARS, RULE_VARS } from '../src/rewards/Expr';
import { READY } from '../src/rewards/Ready';
import { diagnose, ending } from '../src/training/diagnosis';
import { FORMULA_HELP } from '../src/ui/Cards';
import { cube, looseBody, moveTo, play } from './scenes';

beforeAll(async () => { await initPhysics(); });
const ready = (name: string, p: Project, a: AgentDef) => { const rules = READY.find(r => r.name === name)!.make(p, a); p.rewards.push(...rules); return rules; };
const rule = (p: Project, type: RewardRule['type'], more: Partial<RewardRule> = {}, value = 1) => { const r = Object.assign(newReward(type, value, more.name ?? type), more); p.rewards.push(r); return r; };
/** Another agent of one box. */
const guest = (p: Project, name: string, at: Vec3, joins: AgentDef['joins'] = 'still') => { const a = newAgent(name, at), root = newJoint('Core', null, [0, 0, 0]); a.joints.push(root); a.parts.push(newPart(root.id, 'box', [0.2, 0.2, 0.2])); if (joins) a.joins = joins; p.agents.push(a); return a; };
const piece = (p: Project, at: Vec3, team?: string) => { const o = cube(p, at, [0.2, 0.2, 0.2]); o.physics.body = 'dynamic'; if (team) o.team = team; return o; };
const paid = (s: Sim, r: RewardRule) => s.breakdown[s.names.get(r.id)!] ?? 0;
const says = (p: Project, a: AgentDef, use: 'preview' | 'train' = 'preview') => setupIssues(p, a, use).map(i => i.text).join('\n');

describe('ready-made rules', () => {
  it('Object lifted pays once for the first loose object, 10 cm up', () => {
    const { p, a } = looseBody(); cube(p, [5, 0.5, 5]); const box = piece(p, [2, 1, 0]), [r] = ready('Object lifted', p, a); expect(r.targetId).toBe(box.id);
    play(p, 1, s => expect(paid(s, r)).toBe(0));
    play(p, 1, s => expect(paid(s, r)).toBe(2), { each: s => s.envBodies.get(box.id)!.setLinvel({ x: 0, y: 0.5, z: 0 }, true) });
  });
  it('Object held needs two bodies on it, for half a second', () => {
    const scene = (second: boolean) => {
      const { p, a } = looseBody(), box = cube(p, [0.25, 1, 0], [0.302, 0.1, 0.1]); box.physics.body = 'dynamic';
      if (second) { const j = newJoint('Finger', a.joints[0].id, [0.5, 0, 0], 'stiff'); a.joints.push(j); a.parts.push(newPart(j.id, 'box', [0.2, 0.2, 0.2])); }
      const [r] = ready('Object held', p, a); return { p, r };
    };
    const two = scene(true); play(two.p, 0.3, s => expect(paid(s, two.r)).toBe(0)); play(two.p, 1.2, s => expect(paid(s, two.r)).toBe(5));
    const one = scene(false); play(one.p, 1.2, s => expect(paid(s, one.r)).toBe(0));
  });
  const flip = (turns: number) => (s: Sim, i: number) => { if (i === 30) { s.rootBody().setLinvel({ x: 0, y: 6, z: 0 }, true); s.rootBody().setAngvel({ x: 0, y: 0, z: 6 * turns }, true); } }; // it turns ever slower
  it('Full turn in the air and Landed upright pay for a flip that lands, one after the other', () => {
    const { p, a } = looseBody([0, 0.1, 0], 9.81), [turn] = ready('Full turn in the air', p, a), [land] = ready('Landed upright', p, a); expect(land.after).toBe(turn.id);
    play(p, 3, s => expect([paid(s, turn), paid(s, land)]).toEqual([0, 0]));                             // standing there is no landing
    play(p, 3, s => expect([paid(s, turn), paid(s, land)]).toEqual([5, 5]), { each: flip(1) });
    play(p, 3, s => expect([paid(s, turn), paid(s, land)]).toEqual([0, 0]), { each: flip(0.5) });
  });
  it('Landed upright alone brings a stage for the time in the air', () => {
    const { p, a } = looseBody([0, 0.1, 0], 9.81), [air, land] = ready('Landed upright', p, a); expect(land.after).toBe(air.id);
    play(p, 3, s => expect([paid(s, air), paid(s, land)]).toEqual([0, 0])); play(p, 3, s => expect([paid(s, air), paid(s, land)]).toEqual([1, 5]), { each: flip(0) });
  });
  it('Take a piece by touch takes the members of another team, worth and all', () => {
    const { p, a } = looseBody(); a.team = 'White'; const near = piece(p, [0.15, 1, 0], 'Black'), far = piece(p, [3, 1, 0], 'Black'); near.worth = 3; const [r] = ready('Take a piece by touch', p, a); expect(r.targetId).toBe('team:Black');
    play(p, 0.5, s => { expect(paid(s, r)).toBe(3); expect([...s.gone]).toEqual([near.id]); expect(momentOf(s).gone).toEqual([near.id]); expect(s.gone.has(far.id)).toBe(false); });
  });
  it('they are valid, and the check has nothing against them where there is something to act on', () => {
    const { p, a } = looseBody(); piece(p, [2, 1, 0]); a.actions.push(newAction('custom')); a.sensors.push(newSensor('velocity'));
    for (const r of READY) ready(r.name, p, a); expect(says(p, a, 'train')).toBe('');
  });
});

it('every name of a formula has an explanation', () => { expect(Object.keys(FORMULA_HELP)).toEqual(FORMULA_VARS); for (const v of Object.values({ ...FORMULA_HELP, ...RULE_VARS })) expect(v.length).toBeGreaterThan(5); });

it('a stage can wait for any other that does not wait for it', () => {
  const { p } = looseBody(), a = rule(p, 'condition', { name: 'A' }), b = rule(p, 'contact', { name: 'B', after: a.id }), c = rule(p, 'survival', { name: 'C', after: b.id }), d = rule(p, 'condition', { name: 'D' }), of = (r: RewardRule) => stageOptions(p, r).map(o => o[1]);
  expect(of(a)).toEqual(['D']); expect(of(b)).toEqual(['A', 'D']); expect(of(c)).toEqual(['A', 'B', 'D']); a.after = d.id; expect(of(d)).toEqual([]);
  a.after = b.id; expect(of(c)).toEqual(['A', 'B', 'D']); // a file can hold a circle: this must end
});

it('names teams and what a reference is about', () => {
  const { p, a } = looseBody(), o = piece(p, [1, 0, 0], 'Red'), g = guest(p, 'Guard', [4, 1, 0]); g.team = 'Blue';
  expect(teamsOf(p)).toEqual(['Blue', 'Red']); expect([o.id, g.id, 'team:Red', 'team:Green', a.joints[0].id, 'gone', null].map(r => refName(p, r))).toEqual([o.name, 'Guard', 'Team Red', null, 'Root', null, null]);
  expect(placesOf(p, 'team:Blue')).toEqual([[4, 1, 0]]); expect(placesOf(p, null)).toEqual([]);
});

describe('the setup check', () => {
  const scene = () => { const s = looseBody(); s.a.actions.push(newAction('custom')); s.a.sensors.push(newSensor('velocity')); rule(s.p, 'velocity'); return s; };
  /** The one thing it says; its repair, when there is one, leaves nothing to say. */
  const one = (p: Project, a: AgentDef, use: 'preview' | 'train' = 'train') => { const l = setupIssues(p, a, use); expect(l.map(i => i.text)).toHaveLength(1); if (l[0].fix) { l[0].fix.run(); expect(says(p, a, use)).toBe(''); } return l[0]; };

  it('an agent that joins with a brain needs one that fits', () => {
    const { p, a } = scene(), g = guest(p, 'Guard', [4, 1, 0], 'brain'); g.actions.push(newAction('custom', [], 'Push')); expect(one(p, a).text).toMatch(/^“Guard” joins with its saved brain, but it has none/);
    g.actions[0].formula = 'sin(t)'; expect(one(p, a).fix!.label).toBe('Use its script'); expect(g.joins).toBe('formulas');
    g.actions[0].formula = 'sin(q)'; expect(one(p, a)).toMatchObject({ level: 'error', text: expect.stringMatching(/The script of the action “Push” of “Guard” cannot be used\. Unknown variable "q"/) });
    delete g.actions[0].formula; expect(one(p, a).text).toMatch(/joins with its script, but none of its actions has one/);
  });
  it('who is aimed at has to take part', () => {
    const { p, a } = scene(), g = guest(p, 'Guard', [4, 1, 0]); delete g.joins; a.sensors.push(Object.assign(newSensor('relativePosition'), { targetId: g.id }));
    expect(one(p, a).text).toBe('“relativePosition” is about “Guard”, which does not take part in the runs of “Body”.'); expect(g.joins).toBe('still');
    g.visible = false; expect(placesOf(p, g.id)).toEqual([]);
    expect(one(p, a).text).toBe('“relativePosition” is about “Guard”, which is hidden and so left out of the runs of “Body”.'); expect([g.visible, g.joins]).toEqual([true, 'still']);
    a.sensors.pop(); g.actions.push(Object.assign(newAction('thrust', [g.joints[0].id], 'Push'), { formula: 'nonsense(' })); expect(says(p, a)).toMatch(/^The script of the action “Push” of “Guard”/); g.visible = false; expect(says(p, a)).toBe(''); // a broken script stops nothing where it is not used
  });
  it('an agent without joints can be deleted, and nothing points at it any more', () => {
    const { p, a } = scene(), g = guest(p, 'Guard', [4, 1, 0]); a.sensors.push(Object.assign(newSensor('relativePosition'), { targetId: g.id })); const r = rule(p, 'contact', { targetId: g.id }); g.joints = []; g.parts = [];
    setupIssues(p, g).find(i => i.fix?.label === 'Delete “Guard”')!.fix!.run(); expect([p.agents.length, a.sensors[0].targetId, r.targetId]).toEqual([1, null, null]);
  });
  it('stages that are gone, turned off or in a circle', () => {
    const { p, a } = scene(), r = rule(p, 'condition', { name: 'Second', after: 'gone' }); expect(one(p, a).text).toMatch(/waits for a stage that is gone/); expect(r.after).toBeUndefined();
    const first = rule(p, 'condition', { name: 'First', enabled: false }); r.after = first.id; expect(one(p, a).fix!.label).toBe('Turn on “First”');
    first.after = r.id; expect(says(p, a)).toMatch(/waits for itself/); setupIssues(p, a).find(i => /itself/.test(i.text))!.fix!.run(); expect(says(p, a)).toBe('');
  });
  it('things that can never touch, and targets that are missing', () => {
    const { p, a } = scene(), wall = cube(p, [3, 0.5, 0]), post = cube(p, [5, 0.5, 0]); wall.name = 'Wall'; post.name = 'Post'; const r = rule(p, 'contact', { name: 'Goal', jointId: wall.id, targetId: post.id });
    expect(one(p, a).text).toBe('The rule “Goal” can never pay: neither “Wall” nor “Post” moves freely, so they never touch.'); expect(post.physics.body).toBe('dynamic');
    r.jointId = null; post.physics.body = 'static'; expect(says(p, a)).toBe(''); a.rootFixed = true; expect(says(p, a)).toMatch(/can never pay/); a.rootFixed = false;
    r.targetId = 'team:None'; expect(one(p, a).text).toMatch(/something that is gone/);
    const lift = rule(p, 'condition', { name: 'Lift', formula: 'lift > 0.1' }); expect(one(p, a).text).toMatch(/asks for “lift”, but no target is chosen/); lift.targetId = post.id; expect(says(p, a)).toBe('');
  });
  it('success by a rule counts, and what a later stage pays is not paid for waiting', () => {
    const { p, a } = scene(), win = rule(p, 'condition', { name: 'Won', ends: 'success' }, 1); rule(p, 'completionTime'); expect(says(p, a, 'train')).toBe(''); win.ends = null; expect(says(p, a, 'train')).toMatch(/“completionTime” can never pay/); win.ends = 'success';
    const z = newZone('goal', [4, 1, 0]); z.zone!.value = 1; p.objects.push(z); rule(p, 'survival', { name: 'Keep it' }, 50); expect(says(p, a, 'train')).toMatch(/Waiting outside pays more/); p.rewards.at(-1)!.after = win.id; expect(says(p, a, 'train')).toBe('');
  });
  it('a car may be fast', () => { const { p, a } = scene(); p.objects.push(newZone('goal', [200, 1, 0])); p.training.episodeSeconds = 10; expect(says(p, a, 'train')).toBe(''); p.objects[0].transform.p[0] = 400; expect(says(p, a, 'train')).toMatch(/cannot be reached in time/); });
  it('an agent with a script needs no sensors in a preview', () => { const { p, a } = scene(); a.sensors = []; expect(says(p, a)).toMatch(/no sensors/); a.actions[0].formula = 'sin(t)'; expect(says(p, a)).toBe(''); expect(says(p, a, 'train')).toMatch(/no sensors/); });
  it('more agents with joints than there are layers', () => {
    const { p, a } = scene(); for (let i = 0; i < 14; i++) { const g = guest(p, `G${i}`, [i, 1, 5]), j = newJoint('Arm', g.joints[0].id, [0.3, 0, 0], 'stiff'); g.joints.push(j); }
    expect(one(p, a).text).toMatch(/^14 agents with joints join/); p.agents.pop(); expect(says(p, a)).toBe('');
  });
});

describe('marks and the moment', () => {
  const scene = () => {
    const { p, a } = looseBody(), g = guest(p, 'Guard', [2, 1, 0]), box = piece(p, [0.19, 1, 0]); box.name = 'Box';
    a.sensors = [newSensor('angularVelocity'), Object.assign(newSensor('relativePosition'), { targetId: g.id }), newSensor('touch'), newSensor('airflow')]; return { p, a, g, box };
  };
  it('the new sensors draw what they measure', () => {
    const { p, a, g } = scene(); play(p, 0.1, s => {
      s.rootBody().setAngvel({ x: 0, y: 2, z: 0 }, true); s.rootBody().setLinvel({ x: 3, y: 0, z: 0 }, true); const [spin, to, touch, air] = a.sensors.map(x => sensorMarks(s, x)[0]);
      expect(spin.text).toBe('2.00 rad/s'); expect(spin.to![1]).toBeGreaterThan(spin.from[1]); expect(to.to![0]).toBeCloseTo(s.others[0].rootPos()[0]); expect(touch).toMatchObject({ on: true, text: 'touches “Box”' });
      expect(air.text).toBe('3.00 m/s of air'); expect(air.from[0]).toBeGreaterThan(air.to![0]); // it comes from the front
    }); expect(g.name).toBe('Guard');
  });
  it('a rule says whether it was met, how long it holds, and what it waits for', () => {
    const { p, box } = scene(), hold = rule(p, 'condition', { name: 'Wait', formula: 't > 0.2', hold: 1 }), later = rule(p, 'contact', { name: 'Hit', targetId: box.id, after: hold.id }), text = (s: Sim, r: RewardRule) => ruleMarks(s, r)[0].text;
    play(p, 0.1, s => { expect(text(s, hold)).toBe('Wait: +0.00, not met yet'); expect(text(s, later)).toBe('Hit: +0.00, waits for “Wait”'); expect(ruleMarks(s, later).some(m => m.on)).toBe(false); });
    play(p, 0.7, s => expect(text(s, hold)).toMatch(/^Wait: \+0\.00, held 0\.[45] of 1\.0 s$/)); play(p, 1.5, s => { expect(text(s, hold)).toBe('Wait: +1.00, met'); expect(text(s, later)).toBe('Hit: +1.00, touched'); });
  });
  it('a moment holds the bodies of all agents, and the physics view their shapes', () => {
    const { p, a, g } = scene(); play(p, 0.2, s => {
      const m = momentOf(s); expect([...m.bodies.keys()].sort()).toEqual([a.joints[0].id, g.joints[0].id].sort()); const v = physicsView(s);
      expect(v.masses.map(x => x.agent).sort()).toEqual([a.id, g.id].sort()); expect(v.shapes.filter(x => x.kind === 'agent').map(x => x.of).sort()).toEqual([a.id, g.id].sort());
    });
  });
  it('what a contact took is still there in the moments before', () => {
    const { p, box } = scene(); rule(p, 'contact', { take: true, targetId: box.id }); box.transform.p = [1, 1, 0]; const before: string[][] = [];
    play(p, 1, s => { expect(before[0]).toEqual([]); expect(before.at(-1)).toEqual([box.id]); expect(s.gone.has(box.id)).toBe(true); }, { each: (s, i) => { if (i === 5) moveTo(s, [0.85, 1, 0]); before.push(momentOf(s).gone); } });
  });
});

it('all of it comes through a file', () => {
  const { p, a } = looseBody(), g = guest(p, 'Guard', [2, 1, 0], 'formulas'), o = piece(p, [1, 1, 0], 'Red'); g.team = 'Blue'; g.worth = 5; o.worth = 0.5; o.vary = { move: [1, 0, 2], turn: 30, mass: 0.2, friction: 0.1 };
  a.actions.push(Object.assign(newAction('jointSpeed', [a.joints[0].id]), { track: true, formula: 'sin(3 * t)' }), Object.assign(newAction('thrust', [a.joints[0].id]), { maxForce: 12, reaction: -0.02 })); a.sensors.push(Object.assign(newSensor('velocity'), { local: true }), Object.assign(newSensor('touch'), { targetId: 'team:Red' }));
  const c = rule(p, 'condition', { hold: 0.5, ends: 'success' }); rule(p, 'contact', { take: true, targetId: 'team:Red', jointId: g.id, after: c.id, ends: 'failure' }); rule(p, 'formula', { change: true, formula: 'gap' });
  const repairs: string[] = [], q = deserialize(serialize(p), repairs); expect(repairs).toEqual([]); expect(q.objects[0]).toMatchObject({ team: 'Red', worth: 0.5, vary: o.vary }); expect(q.agents).toEqual(p.agents); expect(q.rewards).toMatchObject(p.rewards.map(r => ({ ...r })));
});

it('two runs differ when the agents that join do', () => {
  const { p } = looseBody(), g = guest(p, 'Guard', [2, 1, 0]), run = (edit: (g: AgentDef, p: Project) => void = () => {}) => { const q = structuredClone(p); edit(q.agents[1], q); return { config: { ...q.training, agentId: q.agents[0].id }, project: q }; };
  const rows = (...r: ReturnType<typeof run>[]) => Object.fromEntries(differences(r).map(d => [d.what, d.values]));
  expect(rows(run(), run())).toEqual({}); expect(rows(run(), run(x => { delete x.joins; }))).toEqual({ 'Agent “Guard”': ['there', 'not there'] });
  expect(rows(run(), run((x, q) => { x.team = 'Red'; x.parts[0].size = [1, 1, 1]; q.rewards.push(Object.assign(newReward('contact', 1, 'Hit'), { targetId: 'team:Red' })); }))).toEqual({ 'Agent “Guard”: team': ['none', 'Red'], 'Body “box” of “Guard”: size': ['0.2, 0.2, 0.2', '1, 1, 1'], 'Rule “Hit”': ['not there', 'there'] });
  g.joins = undefined; expect(rows(run(), run(x => { x.worth = 3; }))).toEqual({}); // who stays out makes no difference
});

it('the diagnosis takes a rule that ends an attempt for what it is', () => {
  const { p } = looseBody(), first = rule(p, 'condition', { name: 'Grab' }), win = rule(p, 'contact', { name: 'Delivered', ends: 'success', after: first.id }), crash = rule(p, 'condition', { name: 'Crash', ends: 'failure' }, -1);
  const ended = { Delivered: 9, Crash: 3, 'Timed out': 2, 'Reached goal': 4, 'Fell over': 1 }, how = (won?: Record<string, number>) => Object.keys(ended).map(x => ending({ failures: ended, won }, x)); expect(crash.ends).toBe('failure');
  expect(how({ Delivered: 9, 'Fell over': 1 })).toEqual(['success', 'failure', 'time', 'failure', 'success']); // what counts is how it went, not what the rule is called
  expect(how()).toEqual(['failure', 'failure', 'time', 'success', 'failure']); // a run from before
  const gen = (o: Partial<GenerationStats>): GenerationStats => ({ gen: 0, best: 1, avg: 0, worst: 0, median: 0, survival: 1, completion: 0, avgDuration: 2, diversity: 1, species: 1, mutationRate: 0.1, breakdown: {}, bestBreakdown: {}, failures: { 'Timed out': 10 }, histogram: [], actionActivity: [], sensorActivity: [], ms: 1, ...o });
  expect(diagnose([gen({ failures: { Delivered: 9, 'Timed out': 1 }, won: { Delivered: 9 }, completion: 0.9 })], p)[0]).toMatchObject({ level: 'good', text: expect.stringMatching(/^9 of 10 met “Delivered”, which ends an attempt\./) });
  expect(diagnose([gen({ failures: { Crash: 9, 'Timed out': 1 } })], p)[0].level).toBe('warn');
  const never = diagnose(Array(6).fill(gen({})), p).map(f => f.text).join('\n'); expect(never).toContain('No agent has succeeded in 6 generations, so “Delivered” has not paid yet.'); expect(never).toContain('“Grab” has not paid once');
  rule(p, 'condition', { name: 'Third', after: win.id }); expect(diagnose(Array(6).fill(gen({})), p).map(f => f.text).join('\n')).not.toContain('Third'); // a later stage cannot have paid yet
});
