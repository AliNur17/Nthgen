import { beforeAll, expect, it } from 'vitest';
import { reachOf, setupIssues } from '../src/agents/Setup';
import { newZone } from '../src/model/defaults';
import type { GenerationStats, Project } from '../src/model/types';
import { initPhysics, payNames, Sim } from '../src/physics/Sim';
import { worldTransform, zoneContains, zoneGap } from '../src/scene/SceneUtil';
import { TEMPLATES } from '../src/templates/templates';
import { diagnose, trend } from '../src/training/diagnosis';
import { TrainingSession } from '../src/training/TrainingSession';
import { rng } from '../src/util/math';

beforeAll(async () => { await initPhysics(); });
const make = (id: string) => TEMPLATES.find(t => t.id === id)!.build('P');
const texts = (p: Project) => setupIssues(p, p.agents[0], 'train').map(i => i.text);
const gen = (o: Partial<GenerationStats>): GenerationStats => ({ gen: 0, best: 1, avg: 0, worst: 0, median: 0, survival: 1, completion: 0, avgDuration: 2, diversity: 1, species: 1, mutationRate: 0.1, breakdown: {}, bestBreakdown: {}, failures: { 'Timed out': 10 }, histogram: [], actionActivity: [], sensorActivity: [], ms: 1, ...o });

it('no template is warned about', () => { for (const t of TEMPLATES) { const p = t.build('P'); if (p.agents.length) expect([t.id, texts(p)]).toEqual([t.id, []]); } });

it('the Reaching task as older versions made it is warned about, and one press repairs it', () => {
  const p = make('reacher'), target = p.objects.find(o => o.zone)!; delete target.zone!.body;
  const found = setupIssues(p, p.agents[0], 'train');
  expect(found.map(i => i.text)).toEqual(['“Target” counts the root of “Arm”, which is fixed in place and never gets there.']);
  found[0].fix!.run(); expect(texts(p)).toEqual([]);
});

it('a target farther away than the arm is long is named, with a place it can reach', () => {
  const p = make('reacher'), a = p.agents[0], target = p.objects.find(o => o.zone)!, hand = a.joints.find(j => j.name === 'Hand')!;
  expect(reachOf(a, hand)).toBeCloseTo(1.1);
  target.transform.p = [1.2, 0.6, 0]; expect(texts(p)).toEqual([]); // its edge is at 1.075 m
  target.transform.p = [2, 0.6, 0];
  const [i] = setupIssues(p, a, 'train'); expect(i.text).toBe('“Target” cannot be reached: “Hand” gets at most 1.10 m from the base of “Arm”, and the zone begins 1.88 m from it.');
  i.fix!.run(); expect(texts(p)).toEqual([]); expect(target.transform.p[0]).toBeCloseTo(0.935); expect(target.transform.p[1]).toBeCloseTo(0.6);
});

it('the reach is an upper bound of what the simulation does', () => {
  const p = make('reacher'), a = p.agents[0], hand = a.joints.find(j => j.name === 'Hand')!, s = new Sim(p, a.id, null, { episodeSeconds: 2 }); let far = 0;
  s.manualJoints = Object.fromEntries(a.joints.map(j => [j.id, [0]]));
  while (!s.done) { s.step(); far = Math.max(far, Math.hypot(...s.bodyPos(hand.id).map((x, i) => x - a.spawn.p[i]))); }
  s.dispose(); expect(far).toBeGreaterThan(1); expect(far).toBeLessThan(reachOf(a, hand) + 0.01);
});

it('a goal that is too far for the length of an episode is named', () => {
  const p = make('quadruped'), goal = p.objects.find(o => o.zone && ['goal', 'finish'].includes(o.zone.role))!; p.training.episodeSeconds = 2; goal.transform.p = [60, 0, 0]; goal.parentId = null;
  const i = setupIssues(p, p.agents[0], 'train').find(x => /in time/.test(x.text))!; expect(i.text).toMatch(/cannot be reached in time: it is 5\d\.\d m away, so within the 2 s of an episode/);
  expect(setupIssues(p, p.agents[0]).some(x => /in time/.test(x.text))).toBe(false); // a preview says nothing about the length of an episode
  i.fix!.run(); expect(texts(p).some(t => /in time/.test(t))).toBe(false);
});

it('rules and sensors with nothing to measure are named', () => {
  const p = make('quadruped'); p.objects = p.objects.filter(o => !o.zone); p.rewards.push({ ...p.rewards[0], id: 'x', name: 'Stay in', type: 'boundaryLeave', enabled: true, targetId: null });
  const t = texts(p); expect(t).toContain('The rule “Stay in” can never pay, because there is no boundary zone.');
  const i = setupIssues(p, p.agents[0], 'train').find(x => x.text.includes('Stay in'))!; i.fix!.run(); expect(texts(p).join()).not.toContain('Stay in');
});

it('the distance to a zone is 0 exactly where the zone holds the point', () => {
  const p = make('quadruped'); let inside = 0;
  for (const shape of ['box', 'sphere', 'polygon'] as const) {
    const o = newZone('goal', [1, 0.5, -1], shape); o.transform.r = [0, 30, 0]; o.transform.s = [2, 1.5, 3]; o.zone!.height = 1; if (shape === 'polygon') { o.zone!.points = [[-1, 0, -1], [1, 0, -1], [0, 0, 1]]; }
    p.objects.push(o); const tf = worldTransform(p, o);
    for (let x = -4; x <= 6; x += 0.7) for (let y = -1.03; y <= 3; y += 0.5) for (let z = -5; z <= 4; z += 0.7) { const within = zoneContains(o.zone!, tf, [x, y, z]); inside += +within; if (within && y >= 0.5) expect(zoneGap(o.zone!, tf, [x, y, z])).toBeLessThan(1e-9); if (!within) expect(zoneGap(o.zone!, tf, [x, y, z])).toBeGreaterThan(0); }
  }
  expect(inside).toBeGreaterThan(30);
});

it('says how episodes ended, in how many cases, and what helps', () => {
  const p = make('quadruped');
  expect(diagnose([], p)).toEqual([]);
  expect(diagnose([gen({ failures: { 'Fell over': 9, 'Timed out': 3 }, avgDuration: 1.24 })], p, 8)[0]).toEqual({ level: 'warn', text: '9 of 12 fell over. An episode lasted 1.2 of 8 s on average. Pay for staying upright, or allow a larger tilt in the failure conditions.' });
  expect(diagnose([gen({ failures: { 'Reached goal': 4 }, completion: 1 })], p, 8)[0]).toMatchObject({ level: 'good', text: expect.stringMatching(/^All 4 reached the goal/) });
  expect(diagnose([gen({})], p, 8)[0].level).toBe('info');
});

it('names rules that never paid, once there were enough generations to say so', () => {
  const p = make('reacher'), [near] = p.rewards.map(r => payNames(p).get(r.id)!), g = gen({ breakdown: { [near]: 2 }, bestBreakdown: { [near]: 3 } });
  const say = (n: number) => diagnose(Array(n).fill(g), p).map(f => f.text).join('\n');
  expect(say(4)).not.toMatch(/not paid|No agent/);
  expect(say(6)).toMatch(/No agent has reached the goal in 6 generations/); expect(say(6)).toContain('so “Reach quickly” and “Target” have not paid yet.'); expect(say(6)).not.toMatch(/not paid once/); expect(say(6)).not.toContain(`“${near}” ha`);
});

it('names the rule that outweighs the rest, and rewards for standing still', () => {
  const p = make('quadruped'), move = p.rewards.find(r => r.type === 'velocity' || r.type === 'targetDistance')!; p.rewards.push({ ...move, id: 'e', name: 'Save energy', type: 'energy', value: -9 }, { ...move, id: 's', name: 'Stay alive', type: 'survival', value: 5 });
  const t = diagnose([gen({ breakdown: { 'Save energy': -12, [move.name]: 1 }, bestBreakdown: { 'Stay alive': 9, [move.name]: 1 } })], p).map(f => f.text);
  expect(t[1]).toBe('“Save energy” takes away more than everything else gives: −12.00 against +1.00 per episode. If an agent that does nothing avoids it, that may become the best way to score.');
  expect(diagnose([gen({ breakdown: { [move.name]: -2 } })], p)[1].text).toBe(`“${move.name}” is below zero, at −2.00 per episode on average: most agents move the wrong way.`);
  expect(t[2]).toMatch(/^90 % of what the best agent earned came from “Stay alive”/);
});

// ---- whether the population learns
const scores = (row: [best: number, avg: number, worst?: number][], more: Partial<GenerationStats> = {}) => row.map(([best, avg, worst = avg - 1], i) => gen({ gen: i, best, avg, worst, median: avg, failures: { 'Timed out': 48 }, ...more }));
const said = (stats: GenerationStats[], p = make('quadruped')) => diagnose(stats, p).map(f => f.text).join('\n');
const LEARNING = /The population is learning/, STILL = /No progress for \d+ generations/, EQUAL = /scored the same/;

it('names a generation without differences, with the reason and the repair, and only when all scored the same', () => {
  const p = make('quadruped'); p.rewards = [];
  const none = (n: number) => scores(Array(n).fill([0, 0, 0])), t = diagnose(none(1), p);
  expect(t[1]).toEqual({ level: 'warn', text: 'All 48 agents scored the same, so there is nothing to select by: which brains go on is a draw of lots. “Finish” pays only on arrival. Add a rule that pays for getting nearer to it, such as Target distance.' });
  expect(said(none(7), p)).toContain('in each of 7 generations'); expect(said(none(7), p)).not.toMatch(/No agent has|not paid/); // says it once
  const alive = make('balancer'); expect(said(scores([[5, 5, 5], [5, 5, 5]], { breakdown: { 'Keep balancing': 5 } }), alive)).toContain('“Keep balancing” pays every agent alike.');
  expect(said(scores([[5, 4.9, 4.8]]), p)).not.toMatch(EQUAL);                                              // small differences are enough to rank by
  expect(said(scores([[10, 10, 10], [10, 10, 10]], { completion: 1 }), p)).not.toMatch(EQUAL);              // all arrived: that is no lack of direction
  expect(said([gen({ best: 0, avg: 0, worst: 0, failures: { 'Timed out': 6 } })], p)).not.toMatch(EQUAL);   // six agents can be alike by chance
});

it('does not judge an evolution strategy by the average of the changes it tries', () => {
  const p = make('quadruped'), falling = Array.from({ length: 12 }, (_, i) => gen({ gen: i, best: 2 + i, avg: 2 - i * 0.2, worst: 0 }));
  p.training.algorithm = 'es'; expect(diagnose(falling, p).map(f => f.text).join(' ')).toMatch(/The best score rose from 4\.50 to 10\.50 over the last 12 generations\. The average says little here/);
  p.training.algorithm = 'ga'; expect(diagnose(falling, p).map(f => f.text).join(' ')).not.toMatch(/The average says little/);
});

it('says that the population learns when the average rises for a while, not after one jump', () => {
  expect(said(scores(Array.from({ length: 12 }, (_, i) => [2 + i, i])))).toMatch(/The population is learning: over the last 12 generations the average rose from 2\.50 to 8\.50, and the best from 4\.50 to 10\.50\./);
  expect(said(scores([...Array(8).fill([3, 1]), [30, 9], ...Array(3).fill([30, 1])] as [number, number][]))).not.toMatch(/learning|best score rose/);
  expect(said(scores(Array.from({ length: 12 }, (_, i) => [2 + i, i % 2])))).toMatch(/The best score rose from .* but the average has not followed yet/);
  expect(trend([1, 2], 1).way).toBe(0); expect(trend([5, 4, 3, 2, 1, 0], 5).way).toBe(-1);
});

it('chance alone almost never counts as learning, and a slow real rise does', () => {
  const learns = (slope: number) => Array.from({ length: 300 }, (_, k) => { const r = rng(k + 1); return +LEARNING.test(said(scores(Array.from({ length: 20 }, (_, i) => { const a = r.gauss() + slope * i; return [a + 4 + r.gauss(), a]; })))); }).reduce((s, x) => s + x, 0) / 300;
  expect(learns(0)).toBeLessThan(0.03); expect(learns(0.4)).toBeGreaterThan(0.95);
});

it('names a standstill after a long wait only, with one thing to change', () => {
  const flat = (n: number, more = {}) => scores([[1, 0], [2, 1], [3, 1.5], [4, 2], [5, 2.2], ...Array.from({ length: n }, (_, i) => [5, 2 + (i % 3) / 10] as [number, number])], more), p = make('quadruped');
  expect(said(flat(14), p)).not.toMatch(STILL); expect(said(flat(15), p)).toMatch(/No progress for 15 generations: the best stays at 5\.00 and the average near 2\.\d\d\./);
  expect(said([...flat(15), ...scores([[6, 2.5]])], p)).not.toMatch(STILL); // a new best ends it
  const q = make('quadruped'); q.rewards = q.rewards.filter(r => r.type !== 'velocity'); expect(said(flat(15), q)).toContain('No rule pays for getting nearer to “Finish”. Add one, such as Target distance.');
  expect(said(flat(15), p)).toContain('has no sensor that tells it where “Finish” is'); p.agents[0].sensors[0].type = 'raycast'; expect(said(flat(15), p)).toContain('another random seed');
  expect(said(flat(15, { completion: 0.8 }), p)).toMatch(/Most agents reach the goal, and nothing has improved for 15 generations/); expect(said(flat(15, { completion: 0.8 }), p)).not.toMatch(STILL);
  expect(diagnose(flat(30, { breakdown: { 'Energy use': -9 }, bestBreakdown: { 'Stay upright': 3 } }), p).length).toBeLessThanOrEqual(4);
});

it('reads real trainings: one that learns, and one with nothing to learn from', async () => {
  const train = async (p: Project, o: Partial<Project['training']>) => { Object.assign(p.training, { seed: 1, populationSize: 24, ...o }); const s = new TrainingSession(); await new Promise<void>(done => { s.onUpdate = () => { if (s.state === 'finished' || s.state === 'error') done(); }; s.start(p); }); return s.stats; };
  const arm = make('reacher'), good = await train(arm, { generations: 12, episodeSeconds: 2 });
  expect(good.some((_, i) => LEARNING.test(said(good.slice(0, i + 1), arm)))).toBe(true); expect(good.some((_, i) => EQUAL.test(said(good.slice(0, i + 1), arm)) || STILL.test(said(good.slice(0, i + 1), arm)))).toBe(false);
  const lost = make('flapper'); lost.rewards = []; const none = await train(lost, { generations: 3, episodeSeconds: 1 });
  for (let i = 1; i <= 3; i++) expect(said(none.slice(0, i), lost)).toMatch(EQUAL);
});
