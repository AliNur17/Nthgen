import { beforeAll, expect, it } from 'vitest';
import { reachOf, setupIssues } from '../src/agents/Setup';
import { newZone } from '../src/model/defaults';
import type { GenerationStats, Project } from '../src/model/types';
import { initPhysics, payNames, Sim } from '../src/physics/Sim';
import { worldTransform, zoneContains, zoneGap } from '../src/scene/SceneUtil';
import { TEMPLATES } from '../src/templates/templates';
import { diagnose } from '../src/training/diagnosis';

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
  expect(say(6)).toMatch(/No agent has reached the goal in 6 generations/); expect(say(6)).toContain('“Reach quickly” and “Target” have not paid once in 6 generations, so they teach nothing yet.'); expect(say(6)).not.toContain(`“${near}” ha`);
});

it('names the rule that outweighs the rest, and rewards for standing still', () => {
  const p = make('quadruped'), move = p.rewards.find(r => r.type === 'velocity' || r.type === 'targetDistance')!; p.rewards.push({ ...move, id: 'e', name: 'Save energy', type: 'energy', value: -9 }, { ...move, id: 's', name: 'Stay alive', type: 'survival', value: 5 });
  const t = diagnose([gen({ breakdown: { 'Save energy': -12, [move.name]: 1 }, bestBreakdown: { 'Stay alive': 9, [move.name]: 1 } })], p).map(f => f.text);
  expect(t[1]).toBe('“Save energy” takes away more than everything else gives: −12.00 against +1.00 per episode. The best way to score may be to do as little as possible.');
  expect(diagnose([gen({ breakdown: { [move.name]: -2 } })], p)[1].text).toBe(`“${move.name}” is below zero, at −2.00 per episode on average: most agents move the wrong way.`);
  expect(t[2]).toMatch(/^90 % of what the best agent earned came from “Stay alive”/);
});
