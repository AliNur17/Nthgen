import { beforeAll, describe, expect, it } from 'vitest';
import type { Algorithm, TrainingConfig } from '../src/model/types';
import { defaultTraining } from '../src/model/defaults';
import { rng } from '../src/util/math';
import { initPhysics } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';
import { checkRun } from '../src/persistence/check';
import { differences } from '../src/app/runDiff';
import { createEvolver, LEARNER, type Evolver } from '../src/training/Evolution';
import { cloneGenome, createMLP, Network, type Genome } from '../src/training/NeuralNetwork';
import { TrainingSession } from '../src/training/TrainingSession';

const ALGORITHMS = ['ga', 'es', 'neat'] as const;
const shape = { inputs: ['a', 'b', 'c'], outputs: ['x', 'y'], hidden: [4], activation: 'tanh' as const };
const POINTS = Array.from({ length: 12 }, (_, i) => [Math.sin(i), Math.cos(i * 2), Math.sin(i * 3 + 1)]);
/** How well a brain draws two curves: 0 is perfect. */
const score = (g: Genome) => { const n = new Network(g); let s = 0; for (const p of POINTS) { const [x, y] = n.forward(p); s -= (x - Math.sin(p[0] * 2) * p[1]) ** 2 + (y - p[2] * 0.7) ** 2; } return s; };
const config = (algorithm: Algorithm, more: Partial<TrainingConfig> = {}): TrainingConfig => ({ ...defaultTraining(), algorithm, populationSize: 24, seed: 3, learner: LEARNER, ...more });
const brain = () => createMLP(shape.inputs, shape.outputs, shape.hidden, 'tanh', rng(9));
const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const middle = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
/** Best and average score of every generation. */
function train(e: Evolver, generations: number, of = score) {
  const best: number[] = [], avg: number[] = [], strength: number[] = [];
  for (let i = 0; i < generations; i++) { const f = e.population.map(of); best.push(Math.max(...f)); avg.push(average(f)); strength.push(e.strength); e.tell(f); }
  return { best, avg, strength };
}
const weights = (gs: Genome[]) => JSON.stringify(gs.map(g => g.conns.map(c => [c.from, c.to, c.w, c.on])));

describe('the next generation follows the best', () => {
  it.each(ALGORITHMS)('%s: the best brain is never lost, also with elitism 0', algorithm => {
    for (const seed of [1, 2, 3]) for (const populationSize of [4, 9, 24]) {
      const { best } = train(createEvolver(config(algorithm, { seed, elitism: 0, populationSize }), shape), 25);
      for (let i = 1; i < best.length; i++) expect(best[i], `generation ${i}, seed ${seed}, ${populationSize} brains`).toBeGreaterThanOrEqual(best[i - 1]);
    }
  });

  it.each(ALGORITHMS)('%s: the best brain stays when a generation is skipped before it ran', algorithm => {
    const e = createEvolver(config(algorithm), shape), top = train(e, 5).best.at(-1)!;
    e.tell(e.population.map((g, i) => { const f = score(g); return f === top || i % 3 === 0 ? -Infinity : f; }));
    expect(Math.max(...e.population.map(score))).toBeGreaterThanOrEqual(top);
  });

  it.each(ALGORITHMS)('%s: the whole generation learns, more than by the first rules and more than by trying at random', algorithm => {
    const seeds = [1, 2, 3, 4, 5], run = (learner: number) => seeds.map(seed => train(createEvolver(config(algorithm, { seed, learner }), shape), 25)), now = run(LEARNER), before = run(1);
    const chance = seeds.map(seed => { const r = rng(seed); return Math.max(...Array.from({ length: 24 * 25 }, () => score(createMLP(shape.inputs, shape.outputs, shape.hidden, 'tanh', r)))); });
    for (const r of now) expect(average(r.avg.slice(-3))).toBeGreaterThan(average(r.avg.slice(0, 3)));
    const last = (rs: typeof now) => middle(rs.map(r => r.best.at(-1)!)), typical = (rs: typeof now) => middle(rs.map(r => average(r.avg.slice(-3))));
    expect(last(now)).toBeGreaterThan(middle(chance)); expect(last(now)).toBeGreaterThan(last(before)); expect(typical(now)).toBeGreaterThan(typical(before));
  });

  it.each(ALGORITHMS)('%s: while nothing tells the brains apart, it tries new ones instead of making them alike', algorithm => {
    const e = createEvolver(config(algorithm), shape), first = weights([e.population[1]]); for (let i = 0; i < 6; i++) e.tell(e.population.map(() => 5));
    expect(e.strength).toBe(defaultTraining().mutationAmount); expect(weights([e.population[1]])).not.toBe(first);
    expect(new Set(e.population.map(g => weights([g]))).size).toBe(24);
    expect(createEvolver(config(algorithm), shape).diversity).toBeLessThan(e.diversity * 2); // as different from each other as at the start
  });

  it.each(ALGORITHMS)('%s: a trained brain that training begins with is not lost', algorithm => {
    const start = createEvolver(config('ga'), shape); train(start, 10); const known = start.population[0], e = createEvolver(config(algorithm), shape, cloneGenome(known)), { best } = train(e, 25);
    expect(best[0]).toBeGreaterThanOrEqual(score(known)); expect(best.at(-1)!).toBeGreaterThan(score(known));
  });
});

describe('the strength of the changes follows the results', () => {
  it.each(ALGORITHMS)('%s: larger when most changes help, smaller when none does, and never past its limits', algorithm => {
    const start = defaultTraining().mutationAmount, up = createEvolver(config(algorithm), shape), down = createEvolver(config(algorithm), shape); let n = 0; const seen: number[] = [];
    for (let i = 0; i < 60; i++) { up.tell(up.population.map((_, k) => n + k)); n += 100; seen.push(up.strength); down.tell(down.population.map((_, k) => -k - i * 1e-3 * (k ? 1 : 0))); seen.push(down.strength); }
    expect(up.strength).toBeCloseTo(start * 3); expect(down.strength).toBeCloseTo(start * 0.05);
    for (const s of seen) { expect(s).toBeGreaterThanOrEqual(start * 0.05 - 1e-12); expect(s).toBeLessThanOrEqual(start * 3 + 1e-12); }
    const small = down.strength; for (let i = 0; i < 10; i++) down.tell(down.population.map((_, k) => 1e4 * (i + 1) + k)); expect(down.strength).toBeGreaterThan(small); // it grows again
  });

  it('is what the statistics of a generation say', async () => {
    const s = new TrainingSession(); await finished(s, () => s.start(reacher('ga'), null, 5));
    expect(s.stats[0].mutationAmount).toBe(defaultTraining().mutationAmount); expect(new Set(s.stats.map(x => x.mutationAmount)).size).toBeGreaterThan(1);
  });
});

// ---------- runs of before ----------

const mark = (gs: Genome[]) => { let h = 2166136261; for (const c of JSON.stringify(gs.map(g => [g.nodes.map(n => [n.id, n.layer]), g.conns.map(c => [c.from, c.to, +c.w.toFixed(6), c.on, c.innov])]))) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h.toString(16); };
/** Recorded with the code as it was before learner 2: all brains after 8 generations as a checksum, and the best score among them. */
const BEFORE: [Algorithm, TrainingConfig['selection'], boolean, string, number][] = [
  ['ga', 'tournament', false, 'a57f039c', -3.001218409], ['ga', 'tournament', true, '22279076', -3.729439993], ['ga', 'roulette', false, '81b96671', -3.226964986], ['ga', 'roulette', true, 'cd973073', -4.070061808],
  ['ga', 'rank', false, '9048f53', -3.106654684], ['ga', 'rank', true, '15bb012', -3.326564745], ['es', 'tournament', false, '64c2a22f', -3.703186013], ['es', 'tournament', true, 'd1d96d16', -2.782052286],
  ['neat', 'tournament', false, '968a7e6f', -3.612835105], ['neat', 'tournament', true, '371c192f', -3.263718895],
];
/** The same for trainings of the reaching arm: best and average score of 6 generations. */
const TRAINED: Record<string, number[][]> = {
  ga: [[16.680429984, 2.492390467], [17.813390771, 6.088848163], [18.36636707, 6.169220101], [17.3436181, 10.315898574], [18.022321953, 14.608787332], [18.75373861, 5.452559979]],
  es: [[17.468756487, 4.504959521], [17.596890147, 8.735006006], [18.369493188, 6.150964894], [17.228666264, 9.001321285], [17.948223216, 4.839645903], [18.126458361, 7.590319217]],
  neat: [[3.586786709, -0.278873562], [3.73221206, 2.065702942], [18.167998182, 4.660977286], [16.938636614, 4.032343037], [16.833841678, 6.249081024], [18.654686855, 13.890664234]],
};
const reacher = (algorithm: Algorithm) => { const p = TEMPLATES.find(t => t.id === 'reacher')!.build('P'); p.agents[0].savedBrain = null; Object.assign(p.training, { algorithm, populationSize: 10, generations: 6, episodeSeconds: 0.5, seed: 11, randomizeSpawn: true, mutationRate: 0.3 }); return p; };
const finished = (s: TrainingSession, start: () => void) => new Promise<void>((done, fail) => { s.onUpdate = () => { if (s.state === 'error') fail(new Error(s.error)); if (s.state === 'finished') done(); }; start(); });
const rounded = (s: TrainingSession) => s.stats.map(x => [+x.best.toFixed(9), +x.avg.toFixed(9)]);

describe('runs of before are bred as they were', () => {
  beforeAll(async () => { await initPhysics(); });
  it('settings without a version give the old generations, also after a checkpoint', () => {
    for (const [algorithm, selection, seeded, sum, top] of BEFORE) for (const stop of [0, 4]) {
      const cfg = { ...config(algorithm, { selection, populationSize: 14, seed: 5, ...(algorithm === 'es' ? { mutationRate: 0.2, mutationAmount: 0.15 } : {}) }) }; delete cfg.learner;
      let e = createEvolver(cfg, shape, seeded ? brain() : undefined);
      for (let i = 0; i < 8; i++) { if (stop && i === stop) e = createEvolver(cfg, shape, undefined, structuredClone(e.save())); e.tell(e.population.map(score)); }
      expect(mark(e.population), `${algorithm} ${selection} ${seeded}`).toBe(sum); expect(Math.max(...e.population.map(score))).toBeCloseTo(top, 8);
    }
  });

  it.each(ALGORITHMS)('%s: a training that is repeated by the first rules, or goes on by them, gives the old scores', async algorithm => {
    const again = new TrainingSession(); await finished(again, () => again.start(reacher(algorithm), null, 6, undefined, 1)); expect(rounded(again)).toEqual(TRAINED[algorithm]);
    const part = new TrainingSession(); await finished(part, () => part.start(reacher(algorithm), null, 3, undefined, 1)); const old = structuredClone(part.snapshot()); delete old.cfg.learner; // as it was written before
    const on = new TrainingSession(); await finished(on, () => on.start(reacher(algorithm), null, 6, old)); expect(rounded(on)).toEqual(TRAINED[algorithm]); expect(on.cfg.learner).toBe(1);
  });

  it('a new training says by which rules it was bred, whatever the project says; the version survives the check and is named in a comparison', async () => {
    const p = reacher('ga'); p.training.learner = 1; const s = new TrainingSession(); await finished(s, () => s.start(p, null, 1)); expect(s.snapshot().cfg.learner).toBe(LEARNER);
    const run = (config: unknown) => ({ id: 'r', name: 'R', created: 1, algorithm: 'ga', config, stats: s.stats, champion: null, championFitness: 0 }), repairs: string[] = [];
    const { learner: _, ...older } = s.cfg, now = checkRun(run(s.cfg), repairs)!, then = checkRun(run(older), repairs)!;
    expect(repairs).toEqual([]); expect(now.config.learner).toBe(LEARNER); expect(then.config.learner).toBeUndefined(); expect(now.stats[0].mutationAmount).toBe(0.4);
    expect(checkRun(run({ ...s.cfg, learner: 'x' }), repairs)!.config.learner).toBe(1); expect(repairs).toEqual(['Saved run “R”: way of breeding']);
    const rows = differences([now, then].map(r => ({ config: r.config, simulation: 2, project: null }))); expect(rows).toHaveLength(1); expect(rows[0].what).toBe('Way of breeding'); expect(rows[0].values[1]).toMatch(/^version 1/);
  });
});
