// A direction before the finish: the setup check names a goal that pays only on arrival, its repair makes the scores differ
// from the first generation on, and it says nothing where the way there is paid already.
import { beforeAll, describe, expect, it } from 'vitest';
import { brainShape } from '../src/agents/AgentIO';
import { goalsOf, setupIssues, unguided, type Issue } from '../src/agents/Setup';
import { store } from '../src/app/Store';
import { newPrimitive, newProject, newRange, newReward, newZone } from '../src/model/defaults';
import type { AgentDef, Project, RewardRule, Vec3 } from '../src/model/types';
import { initPhysics } from '../src/physics/Sim';
import { templateById, TEMPLATES } from '../src/templates/templates';
import { evaluate } from '../src/training/Episode';
import { createMLP } from '../src/training/NeuralNetwork';
import { rng } from '../src/util/math';

beforeAll(async () => { await initPhysics(); });
const LOST = /pays only on arrival/, OUTSIDE = /Waiting outside pays more/, QUIT = /Giving up at once/;
const check = (p: Project) => setupIssues(p, p.agents[0], 'train');
const find = (p: Project, what: RegExp): Issue | undefined => check(p).find(i => what.test(i.text));
const rule = (type: RewardRule['type'], value: number, more: Partial<RewardRule> = {}) => Object.assign(newReward(type, value), more);

/** A course as a person builds it: an agent, things to get over, and a finish. No rule yet. */
const course = (rules: RewardRule[] = [], at: Vec3 = [14, 0.5, 0]) => {
  const p = newProject('Course'), a: AgentDef = templateById('quadruped').build('T').agents[0];
  p.agents.push(a); p.training.agentId = a.id; p.rewards = rules;
  p.objects.push(newPrimitive('ramp', [3, 0.25, 0]), newPrimitive('stairs', [6.5, 0.5, 0]), newPrimitive('gap', [10, 0.25, 0]), newZone('finish', at));
  return p;
};
const finish = (p: Project) => p.objects.find(o => o.zone?.role === 'finish')!;
/** The scores of random brains, none of which can arrive in so short a time. */
const spread = (p: Project, n = 10) => {
  p.training.episodeSeconds = 1.5; const s = brainShape(p.agents[0]);
  const runs = Array.from({ length: n }, (_, i) => evaluate(p, null, createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(i + 1)), 1, 0)), f = runs.map(r => r.fitness), mean = f.reduce((x, y) => x + y, 0) / n;
  expect(runs.some(r => r.success)).toBe(false);
  return { sd: Math.sqrt(f.reduce((x, y) => x + (y - mean) ** 2, 0) / n), kinds: new Set(f.map(x => x.toFixed(4))).size };
};

it('no template has the fault, and every template with a goal has a rule that leads to it', () => {
  for (const t of TEMPLATES) { const p = t.build('P'), a = p.agents[0]; if (!a) continue; expect([t.id, check(p).map(i => i.text)]).toEqual([t.id, []]); expect([t.id, unguided(p, a)]).toEqual([t.id, null]); }
  const having = TEMPLATES.filter(t => { const p = t.build('P'); return p.agents[0] && goalsOf(p, p.agents[0]).length; }).map(t => t.id);
  expect(having).toEqual(['rough-climb', 'city-wind', 'sandstorm', 'quadruped', 'flapper', 'car', 'reacher', 'obstacles', 'custom']);
  // without their rules, all of them have it
  for (const id of having) { const p = templateById(id).build('P'); p.rewards = []; expect([id, check(p).map(i => i.fix?.label)]).toEqual([id, [id === 'custom' ? 'Reward progress along “Route”' : 'Reward getting nearer']]); check(p)[0].fix!.run(); expect([id, check(p)]).toEqual([id, []]); }
});

it('a course with only a finish gives all random brains the same score, and the repair makes them differ before anyone arrives', () => {
  const p = course(), i = find(p, LOST)!;
  expect(i).toMatchObject({ level: 'warn', text: '“Finish” pays only on arrival, and no rule pays for getting nearer to it. Until an agent gets there by luck, the scores cannot show which brains are on the right way.', fix: { label: 'Reward getting nearer' } });
  expect(spread(structuredClone(p))).toEqual({ sd: 0, kinds: 1 });
  i.fix!.run(); expect(p.rewards).toHaveLength(1);
  // the whole way pays about as much as arriving
  expect(p.rewards[0]).toMatchObject({ type: 'targetDistance', targetId: finish(p).id, jointId: null, height: true, value: 0.8 }); expect(check(p)).toEqual([]); // 14 m × 0.8 against 10
  const now = spread(structuredClone(p)); expect(now.kinds).toBe(10); expect(now.sd).toBeGreaterThan(0.05);
});

it('the repair is one step in the undo list', () => {
  store.load(course()); const i = find(store.project, LOST)!, before = JSON.stringify(store.project.rewards);
  store.commit(i.fix!.label, i.fix!.run); expect(store.project.rewards).toHaveLength(1); expect(find(store.project, LOST)).toBeUndefined();
  expect(store.undo()).toBe('Reward getting nearer'); expect(JSON.stringify(store.project.rewards)).toBe(before); expect(find(store.project, LOST)).toBeDefined();
});

describe('what counts as a direction', () => {
  const lost = (...rules: RewardRule[]) => !!find(course(rules), LOST), formula = (f: string, value = 1) => rule('formula', value, { formula: f });
  it('getting nearer, by distance, speed or a formula, is one', () => {
    for (const r of [rule('targetDistance', 1), rule('velocity', 1), rule('velocity', 1, { axis: 'forward' }), formula('vx'), formula('max(0, x)'), formula('-dist'), formula('1 / (1 + dist)')]) expect([r.type, r.axis, r.formula, lost(r)]).toEqual([r.type, r.axis, r.formula, false]);
  });
  it('staying alive, moving anywhere, going elsewhere or back, and rules that are off are not', () => {
    for (const r of [rule('survival', 1), rule('upright', 1), rule('energy', -0.02), rule('completionTime', 5), rule('goalEnter', 5), rule('velocity', 1, { axis: 'z' }), rule('velocity', -1), rule('targetDistance', -2), rule('targetDistance', 1, { enabled: false }), formula('speed'), formula('abs(vx)'), formula('height')]) expect([r.type, r.axis, r.formula, lost(r)]).toEqual([r.type, r.axis, r.formula, true]);
  });
  it('speed along an axis counts up to 45° beside the finish', () => {
    const at = (deg: number) => !!find(course([rule('velocity', 1)], [10 * Math.cos((deg * Math.PI) / 180), 0.66, 10 * Math.sin((deg * Math.PI) / 180)]), LOST);
    expect([0, 20, 44, 50, 90, 180].map(at)).toEqual([false, false, false, true, true, true]);
    const turned = course([rule('velocity', 1, { axis: 'forward' })], [0, 0.5, -8]); expect(find(turned, LOST)).toBeDefined(); turned.agents[0].spawn.r = [0, 90, 0]; expect(find(turned, LOST)).toBeUndefined();
  });
  it('a drawn path is one when the agent starts on it, it ends near the finish, and it pays', () => {
    const with_ = (points: Vec3[], value: number, rules: RewardRule[] = []) => { const p = course(rules), z = newZone('path', [0, 0.02, 0], 'polyline', points); z.zone!.value = value; p.objects.push(z); return p; };
    const way: Vec3[] = [[0, 0, 0], [7, 0, 2], [14, 0, 0]];
    expect(find(with_(way, 1), LOST)).toBeUndefined(); expect(find(with_(way, 0, [rule('pathProgress', 2)]), LOST)).toBeUndefined();
    expect(find(with_([[0, 0, 4], [14, 0, 4]], 1), LOST)).toBeDefined(); expect(find(with_([[0, 0, 0], [0, 0, 9]], 1), LOST)).toBeDefined(); expect(find(with_([...way].reverse(), 1), LOST)).toBeDefined();
    const p = with_(way, 0), i = find(p, LOST)!; expect(i.fix!.label).toBe('Reward progress along “Path”'); i.fix!.run(); expect(p.rewards[0]).toMatchObject({ type: 'pathProgress', value: 0.7 }); expect(check(p)).toEqual([]);
  });
  it('a goal that cannot matter is no fault', () => {
    const set = (f: (p: Project) => void) => { const p = course([rule('survival', 1)]); f(p); return find(p, LOST); };
    expect(set(p => { finish(p).zone!.value = 0; })).toBeUndefined(); expect(set(p => { finish(p).transform.p = [0, 0.5, 0]; })).toBeUndefined();
    expect(set(p => { const r = newRange('Late', 9000, 9100); p.animation.loop = false; p.animation.end = 9999; p.animation.ranges.push(r); finish(p).rangeId = r.id; })).toBeUndefined();
    expect(set(p => { finish(p).zone!.value = 0; p.rewards.push(rule('goalEnter', 5)); })).toBeDefined();
    expect(set(p => { p.objects.push(newZone('goal', [0, 0.5, 5])); p.rewards.push(rule('targetDistance', 1)); })).toBeUndefined(); // one of two goals is enough
    expect(setupIssues(course(), course().agents[0], 'preview')).toEqual([]);
  });
});

it('the repair weighs the new rule against the others, and prefers a rule that is there', () => {
  const heavy = course([rule('survival', 5)]), side = course([rule('velocity', 3, { axis: 'z' })]); for (const p of [heavy, side]) find(p, LOST)!.fix!.run();
  expect(heavy.rewards[1].value * 14).toBeGreaterThanOrEqual(5 * 8); expect(side.rewards[1].value).toBeGreaterThanOrEqual(3);
  const off = course([rule('targetDistance', 2, { name: 'Go there', enabled: false })]), i = find(off, LOST)!; expect(i.fix!.label).toBe('Turn on “Go there”'); i.fix!.run(); expect(off.rewards).toHaveLength(1); expect(check(off)).toEqual([]);
  const back = course([rule('targetDistance', -2, { name: 'Go there' })]), j = find(back, LOST)!; expect(j.fix!.label).toBe('Make “Go there” +2'); j.fix!.run(); expect(check(back)).toEqual([]);
});

it('training on a path or goal that pays nothing is stopped, with a rule for the path', () => {
  const p = course(); p.objects = [newZone('path', [0, 0, 0], 'polyline', [[0, 0, 0], [5, 0, 0]])];
  const [i] = check(p); expect(i).toMatchObject({ level: 'error', fix: { label: 'Reward progress along “Path”' } }); i.fix!.run(); expect(check(p)).toEqual([]);
});

describe('setups in which not trying scores best', () => {
  it('a goal that costs something while a rule pays for arriving also gets a number', () => {
    for (const [zone, enter, alive, label] of [[-100, 101, 6, 'Make “Finish” −53'], [-5, 6, 1, 'Make “Finish” +2'], [-30, 48, 6, 'Make “Finish” +0']] as const) {
      const p = course([rule('velocity', 1), rule('goalEnter', enter), rule('survival', alive)]); finish(p).zone!.value = zone;
      const i = find(p, OUTSIDE)!; expect(i.fix!.label).toBe(label); i.fix!.run(); expect(find(p, OUTSIDE)).toBeUndefined();
    }
  });
  it('waiting outside a goal that ends the episode', () => {
    const p = course([rule('velocity', 1), rule('survival', 2, { name: 'Alive bonus' })]); p.training.episodeSeconds = 20;
    const i = find(p, OUTSIDE)!; expect(i).toMatchObject({ text: 'Arriving in “Finish” ends the episode, and with it “Alive bonus”, which pays 2.00 each second. Waiting outside pays more than arriving.', fix: { label: 'Make “Finish” +40' } });
    i.fix!.run(); expect(finish(p).zone!.value).toBe(40); expect(check(p)).toEqual([]);
    p.training.episodeSeconds = 8; finish(p).zone!.value = 10; expect(find(p, OUTSIDE)).toBeUndefined(); // half of 8 s pays 8, arriving 10
    p.training.episodeSeconds = 20; finish(p).zone!.endEpisode = false; expect(find(p, OUTSIDE)).toBeUndefined();
  });
  it('giving up at once when time costs and trying pays less', () => {
    const p = course([rule('velocity', 0.5), rule('survival', -2, { name: 'Time' })]);
    const i = find(p, QUIT)!; expect(i.text).toBe('“Time” takes 2.00 each second, and falling over ends that. Giving up at once scores better than trying without arriving.'); expect(i.fix!.label).toBe('Reward arriving early instead');
    i.fix!.run(); expect(p.rewards[1].enabled).toBe(false); expect(p.rewards[2]).toMatchObject({ type: 'completionTime', value: 16 }); expect(check(p)).toEqual([]);
    const fair = course([rule('velocity', 3), rule('survival', -1)]); expect(find(fair, QUIT)).toBeUndefined(); // half of the way pays 21, the time costs 8
    const stay = course([rule('velocity', 0.5), rule('survival', -2)]); Object.assign(stay.agents[0].failure, { fallHeight: 0, maxTilt: 0 }); expect(find(stay, QUIT)).toBeUndefined(); // no way out
    const lava = newZone('hazard', [2, 0, 2]); lava.zone!.value = -3; stay.objects.push(lava); expect(find(stay, QUIT)!.text).toContain('touching “Hazard” ends that');
  });
});
