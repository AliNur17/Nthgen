import { beforeAll, expect, it } from 'vitest';
import type { Algorithm } from '../src/model/types';
import { initPhysics } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';
import { pack, unpack, type Snapshot } from '../src/training/Checkpoint';
import { TrainingSession } from '../src/training/TrainingSession';

beforeAll(async () => { await initPhysics(); });
const project = (algorithm: Algorithm) => { const p = TEMPLATES.find(t => t.id === 'reacher')!.build('P'); p.agents[0].savedBrain = null; Object.assign(p.training, { algorithm, populationSize: 10, generations: 7, episodeSeconds: 0.5, seed: 11, randomizeSpawn: true, mutationRate: 0.3 }); return p; };
const run = (s: TrainingSession, until: (s: TrainingSession) => boolean) => new Promise<void>((done, fail) => { const old = s.onUpdate; s.onUpdate = () => { old(); if (s.state === 'error') fail(new Error(s.error)); else if (until(s)) done(); }; });
const plain = (s: { stats: { ms: number }[]; champion: unknown }) => JSON.stringify([s.stats.map(x => ({ ...x, ms: 0 })), s.champion]);

for (const algorithm of ['ga', 'es', 'neat'] as const) it(`${algorithm}: a training that went on from a checkpoint equals one that never stopped`, async () => {
  const whole = new TrainingSession(), end = run(whole, s => s.state === 'finished'); whole.start(project(algorithm)); await end;
  // one taken right after the third generation, and one a moment later, while whichever generation is running
  const first = new TrainingSession(), kept: Snapshot[] = [], third = run(first, s => { if (s.gen === 3 && !kept.length) kept.push(structuredClone(s.snapshot())); return s.gen === 3; }); first.start(project(algorithm)); await third;
  await new Promise(r => setTimeout(r, 5)); kept.push(structuredClone(first.snapshot())); first.stop(); expect(kept[0].gen).toBe(3);
  for (const from of kept) {
    expect(from.gen).toBe(from.stats.length);
    const second = new TrainingSession(), rest = run(second, s => s.state === 'finished'); second.start(project(algorithm), null, from.limit, structuredClone(from)); expect(second.shownGen).toBe(from.gen + 1); await rest;
    expect(second.stats.length).toBe(7); expect(plain(second)).toBe(plain(whole));
  }
  const more = new TrainingSession(), nine = run(more, s => s.state === 'finished'); more.start(project(algorithm), null, 9, structuredClone(whole.snapshot())); await nine; expect(more.stats.length).toBe(9); expect(plain({ stats: more.stats.slice(0, 7), champion: 0 })).toBe(plain({ stats: whole.stats, champion: 0 })); // a finished one can go on too
}, 60000);

it('packed brains come out as they went in, and take little room', () => {
  const s = new TrainingSession(); s.start(project('ga')); const p = s.snapshot().evolver; s.stop(); if (p.kind !== 'ga') throw new Error();
  const all = unpack(p.population); all[2].conns[1].on = false; all[3].conns.pop(); const again = pack(all); expect(unpack(again)).toEqual(all); expect(p.population.shapes.length).toBe(1); expect(again.shapes.length).toBe(2);
});
