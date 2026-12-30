// The best brain wins by what it did, under the same conditions as the others, and settings that cannot work are refused.
import { beforeAll, describe, expect, it } from 'vitest';
import { brainShape } from '../src/agents/AgentIO';
import { newReward, newSensor } from '../src/model/defaults';
import { initPhysics } from '../src/physics/Sim';
import { compileExpr } from '../src/rewards/Expr';
import { templateById } from '../src/templates/templates';
import { createEvolver } from '../src/training/Evolution';
import { TrainingSession } from '../src/training/TrainingSession';
import { rng } from '../src/util/math';
import type { TrainingConfig } from '../src/model/types';

beforeAll(async () => { await initPhysics(); });

const project = (cfg: Partial<TrainingConfig> = {}) => { const p = templateById('balancer').build('Pole'); Object.assign(p.training, { populationSize: 6, episodeSeconds: 0.5, generations: 1 }, cfg); return p; };
/** Train on the main thread (there are no workers here) until it stops by itself. */
const trained = (p: ReturnType<typeof project>, onStart?: (s: TrainingSession) => void) => new Promise<TrainingSession>(res => {
  const s = new TrainingSession();
  s.onUpdate = () => { if (s.state === 'finished' || s.state === 'error') res(s); };
  s.start(p); onStart?.(s);
});

describe('a generation', () => {
  it('gives every brain the same start and the same sensor noise', async () => {
    const p = project(); p.agents[0].spawn.jitter = 0.3; p.agents[0].sensors.push(Object.assign(newSensor('velocity', 'Noisy'), { noise: 0.5 }));
    const s = await trained(p);
    expect(new Set(s.lastGeneration.map(x => x.seed)).size).toBe(1);
    expect([s.state, s.shownGen]).toEqual(['finished', 1]);
  });
  it('that is skipped at once has a tested champion, also when all scores are negative', async () => {
    const p = project({ populationSize: 200, episodeSeconds: 4 }); p.rewards = [newReward('survival', -20, 'Hurry')];
    const s = await trained(p, x => x.skip());
    expect(s.champion?.result.fitness).toBeLessThan(0);
    expect(s.lastGeneration.length).toBeLessThan(200);
    expect(Object.keys(s.stats[0].failures)).not.toContain('Skipped');
    expect(s.stats[0].best).toBe(Math.max(...s.lastGeneration.map(x => x.result.fitness)));
  });
});

describe('a generation that is skipped', () => {
  it('keeps the champion where conditions differ, for it may not have run again yet', async () => {
    const p = project({ randomizeSpawn: true, attempts: 2, generations: 2, populationSize: 60 }), s = new TrainingSession(); let first: unknown;
    await new Promise<void>(done => { s.onUpdate = () => { if (s.gen === 1 && !first) { first = s.champion; const t = setInterval(() => (s.gen > 1 ? clearInterval(t) : s.skip()), 1); } if (s.state === 'finished') done(); }; s.start(p); });
    expect(s.unlike).toBe(true); expect(s.skipped).toBe(true); expect(first).toBeTruthy(); expect(s.champion).toBe(first);
  });
});

describe('settings that cannot work', () => {
  it('are refused with the reason', () => {
    expect(() => new TrainingSession().start(project({ algorithm: 'es', mutationAmount: 0 }))).toThrow(/noise/i);
    expect(() => new TrainingSession().start(project({ algorithm: 'es', populationSize: 2 }))).toThrow(/at least 3/);
  });
  it('the evolution strategy runs as many brains as the population says', () => {
    for (const n of [3, 4, 9]) { const p = project({ algorithm: 'es', populationSize: n }), e = createEvolver(p.training, brainShape(p.agents[0])); expect(e.population).toHaveLength(n); e.tell(e.population.map((_, i) => i)); expect(e.population).toHaveLength(n); expect(e.population.every(g => g.conns.every(c => Number.isFinite(c.w)))).toBe(true); }
  });
  it('seed 0 is a seed of its own', () => { expect(rng(0).next()).not.toBe(rng(1).next()); });
  it('formulas name the function and how many values it needs', () => {
    expect(() => compileExpr('valueOf()')).toThrow(/Unknown function/);
    expect(() => compileExpr('clamp(1)')).toThrow(/needs 3 values, but has 1/);
    expect(() => compileExpr('min()')).toThrow(/at least one value/);
    expect(compileExpr('max(x) + min(1, 2, 3)')({ x: 4 })).toBe(5);
  });
});
