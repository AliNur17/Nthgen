// Several attempts per brain, and generations that meet different conditions.
import { beforeAll, expect, it } from 'vitest';
import { differences } from '../src/app/runDiff';
import { setupIssues } from '../src/agents/Setup';
import { defaultAir, newReward } from '../src/model/defaults';
import type { Project } from '../src/model/types';
import { exportProject, importProject } from '../src/persistence/Serializer';
import { initPhysics, Sim } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';
import { evaluate } from '../src/training/Episode';
import { createMLP } from '../src/training/NeuralNetwork';
import { TrainingSession } from '../src/training/TrainingSession';
import { brainShape } from '../src/agents/AgentIO';
import { rng } from '../src/util/math';
import { cube } from './scenes';

beforeAll(async () => { await initPhysics(); });
const walker = () => { const p = TEMPLATES.find(t => t.id === 'quadruped')!.build('P'); p.agents[0].savedBrain = null; Object.assign(p.training, { agentId: p.agents[0].id, populationSize: 8, generations: 4, episodeSeconds: 0.5, seed: 11, workers: 0 }); return p; };
const brain = (p: Project, seed = 3) => { const s = brainShape(p.agents[0]); return createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(seed)); };
const finished = (s: TrainingSession, p: Project) => new Promise<TrainingSession>((done, fail) => { s.onUpdate = () => { if (s.state === 'error') fail(new Error(s.error)); if (s.state === 'finished') done(s); }; s.start(p, null); });

it('the score of several attempts is the mean of them, each with its own seed', () => {
  const p = walker(), g = brain(p), one = (k: number) => evaluate(p, null, g, 500 + k * 104729, 0.3), all = evaluate(p, null, g, 500, 0.3, 3), each = [0, 1, 2].map(one), mean = (f: (r: (typeof each)[0]) => number) => each.reduce((s, r) => s + f(r), 0) / 3;
  expect(new Set(each.map(r => r.fitness)).size).toBe(3);
  expect(all.fitness).toBeCloseTo(mean(r => r.fitness), 10); expect(all.duration).toBeCloseTo(mean(r => r.duration), 10);
  for (const k of Object.keys(all.breakdown)) expect(all.breakdown[k]).toBeCloseTo(mean(r => r.breakdown[k] ?? 0), 10);
  expect(evaluate(p, null, g, 500, 0.3, 1)).toEqual(each[0]); expect(evaluate(p, null, g, 500, 0.3)).toEqual(each[0]);
});

it('a brain succeeds when more than half of its attempts do, and ends as most of these did', () => {
  const p = walker(), g = brain(p), ends = Array.from({ length: 8 }, (_, k) => evaluate(p, null, g, 500 + k * 104729, 0)); expect(ends.every(r => r.outcome === ends[0].outcome)).toBe(true);
  // the finish is put where the agent starts in some of the attempts
  const real = Sim.prototype.run; let n = 0;
  const wins = (list: boolean[]) => { n = 0; Sim.prototype.run = function (this: Sim, ...a) { const s = real.apply(this, a); const win = list[n++]; Object.assign(s, { success: win, outcome: win ? 'Reached goal' : 'Timed out' }); return s; }; try { return evaluate(p, null, g, 1, 0, list.length); } finally { Sim.prototype.run = real; } };
  expect(wins([true, false, true])).toMatchObject({ success: true, survived: true, outcome: 'Reached goal' });
  expect(wins([true, false, true, false])).toMatchObject({ success: false, outcome: 'Timed out' });
});

it('all brains of a generation meet the same conditions, and a run says how often it tried', async () => {
  const p = walker(); p.training.attempts = 3; const s = await finished(new TrainingSession(), p);
  expect(new Set(s.lastGeneration.map(x => x.seed)).size).toBe(1); expect(s.snapshot().cfg.attempts).toBe(3);
  const x = s.lastGeneration[2]; expect(evaluate(s.project, null, x.genome, x.seed, 0, 3).fitness).toBeCloseTo(x.result.fitness, 10);
  const c = s.champion!; expect(evaluate(s.project, null, c.genome, c.seed, 0, 3).fitness).toBeCloseTo(c.result.fitness, 10);
  expect(c.result.fitness).toBe(Math.max(...s.stats.map(g => g.best))); // the conditions never changed, so the scores compare
  expect(differences([{ config: s.cfg, project: null }, { config: { ...s.cfg, attempts: undefined }, project: null }])).toEqual([{ what: 'Attempts per brain', values: ['3', '1'] }]);
});

it('where the generations meet different conditions, the champion is the best of the newest one', async () => {
  const p = walker(); p.training.randomizeSpawn = true; p.training.attempts = 2;
  const s = new TrainingSession(), seen: [number, number][] = []; const done = finished(s, p), on = s.onUpdate; s.onUpdate = () => { if (s.stats.length > seen.length) seen.push([s.champion!.result.fitness, s.stats.at(-1)!.best]); on(); }; await done;
  expect(seen.length).toBe(4); for (const [champion, best] of seen) expect(champion).toBe(best);
  // with one attempt and nothing else that differs, the rule is the one of before
  const q = walker(); q.training.randomizeSpawn = true; const old = await finished(new TrainingSession(), q); expect(old.unlike).toBe(false); expect(old.champion!.result.fitness).toBe(Math.max(...old.stats.map(g => g.best)));
});

it('the settings come through a file', () => {
  const p = walker(); p.training.attempts = 4; p.training.randomizeSpawn = true; const { training } = importProject(exportProject(p)); expect(training).toMatchObject({ attempts: 4, randomizeSpawn: true });
  expect('attempts' in importProject(exportProject(walker())).training && importProject(exportProject(walker())).training.attempts !== undefined).toBe(false);
});

it('says when what can differ never does, and when several attempts are all the same', () => {
  const p = walker(), say = () => setupIssues(p, p.agents[0], 'train').filter(i => /every generation meets|all the same/.test(i.text)), box = cube(p, [4, 0.5, 3]); expect(say()).toEqual([]);
  box.vary = { move: [1, 0, 0] }; p.settings.air = { ...defaultAir(), gust: 3 };
  expect(say()[0].text).toBe(`“${box.name}” and the wind can differ from attempt to attempt, but every generation meets the same conditions. A brain then learns only that one case.`);
  say()[0].fix!.run(); expect(p.training.randomizeSpawn).toBe(true); expect(say()).toEqual([]);
  const q = walker(); q.training.attempts = 3; const i = setupIssues(q, q.agents[0], 'train').find(x => /all the same/.test(x.text))!; i.fix!.run(); expect(q.training.attempts).toBeUndefined();
  q.training.attempts = 3; q.rewards.push(newReward('survival', 1)); q.agents[0].spawn.jitter = 0.2; expect(setupIssues(q, q.agents[0], 'train').some(x => /all the same/.test(x.text))).toBe(false);
});
