import { expect, it } from 'vitest';
import { differences, partAt, type Compared } from '../src/app/runDiff';
import { checkRun } from '../src/persistence/check';
import { TEMPLATES } from '../src/templates/templates';
import type { GenerationStats, Project } from '../src/model/types';

const p = TEMPLATES.find(t => t.build(t.name).agents.length && t.build(t.name).rewards.length > 1)!.build('A');
const run = (edit: (p: Project) => void = () => {}, more: Partial<Compared> = {}): Compared => { const q = structuredClone(p); edit(q); return { config: { ...q.training, agentId: q.agents[0].id }, simulation: 2, project: q, ...more }; };
const rows = (...r: Compared[]) => Object.fromEntries(differences(r).map(d => [d.what, d.values]));

it('two runs with the same settings and project have no differences, whatever they are called', () => {
  expect(differences([run(), run(q => { q.meta.name = 'B'; q.agents[0].joints[0].name = 'Other name'; q.training.workers = 3; })])).toEqual([]);
});

it('names changed training settings the way the panel does', () => {
  expect(rows(run(), run(q => { q.training.populationSize = 12; q.training.generations = 7; q.training.episodeSeconds = 3; }))).toEqual({
    Population: [String(p.training.populationSize), '12'], Generations: [String(p.training.generations || 'until stopped'), '7'], 'Episode length': [`${p.training.episodeSeconds} s`, '3 s'],
  });
  const es = rows(run(q => { q.training.algorithm = 'ga'; }), run(q => { q.training.algorithm = 'es'; q.training.mutationRate = 0.7; }));
  expect(es.Algorithm).toEqual(['Genetic algorithm', 'Evolution strategy']);
  expect(es['Mutation rate / Learning rate'][1]).toBe('0.7');
});

it('names the rule, joint or object that was changed, added or removed, once', () => {
  const rule = p.rewards[0], joint = p.agents[0].joints[1];
  const d = rows(run(), run(q => { q.rewards[0].value = 99; q.rewards[0].enabled = !rule.enabled; q.agents[0].joints[1].maxAngle = 12; q.rewards.pop(); }), run(q => { q.settings.gravity = 1.62; }));
  expect(d[`Rule “${rule.name}”: weight`]).toEqual([String(rule.value), '99', String(rule.value)]);
  expect(d[`Rule “${rule.name}”: enabled`][1]).toBe(rule.enabled ? 'off' : 'on');
  expect(d[`Joint “${joint.name}”: max angle`][1]).toBe('12');
  const last = p.rewards[p.rewards.length - 1];
  expect(d[`Rule “${last.name}”`]).toEqual(['there', 'not there', 'there']);
  expect(Object.keys(d).filter(k => k.startsWith(`Rule “${last.name}”:`))).toEqual([]);
  expect(d.Gravity).toEqual([String(p.settings.gravity), String(p.settings.gravity), '1.62']);
});

it('says that a shape or a starting brain differs without printing it, and what it cannot know', () => {
  const brain = (w: number) => ({ nodes: [], conns: [{ from: 0, to: 1, w, on: true, innov: 0 }], activation: 'tanh' as const });
  expect(rows(run(), run(q => { q.agents[0].savedBrain = brain(1); }), run(q => { q.agents[0].savedBrain = brain(2); }))).toEqual({ 'Starts from': ['random brains', 'saved brain A', 'saved brain B'] });
  expect(rows(run(q => { q.settings.gravity = 5; }), run(), run(undefined, { project: null }))).toEqual({ Gravity: ['5', String(p.settings.gravity), 'not known'] });
  expect(rows(run(), run(undefined, { project: null, simulation: undefined }))).toEqual({ Simulation: ['version 2', 'version 1'] });
});

it('finds the generation from which two runs went apart', () => {
  const s = (...best: number[]) => best.map(b => ({ best: b, avg: 0, worst: 0 }) as GenerationStats);
  expect(partAt(s(1, 2, 3), s(1, 2, 3))).toBe(0); expect(partAt(s(1, 2, 3), s(1, 2))).toBe(0); expect(partAt(s(1, 2, 3), s(1, 5, 3))).toBe(2);
});

it('a stored run keeps that it has no name, what it repeats and that a generation was skipped', () => {
  const repairs: string[] = [], x = { id: 'a', name: 'Run 1', created: 1, algorithm: 'ga', config: p.training, stats: [], champion: null, championFitness: 0, auto: true, of: 'b', skipped: true };
  expect(checkRun(x, repairs)).toMatchObject({ auto: true, of: 'b', skipped: true }); expect(repairs).toEqual([]);
});
