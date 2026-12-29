// A saved run keeps what it was trained with, and a brain says when an agent no longer suits it.
import { describe, expect, it } from 'vitest';
import { templateById } from '../src/templates/templates';
import { brainShape, renameIn } from '../src/agents/AgentIO';
import { createMLP, misfit } from '../src/training/NeuralNetwork';
import { TrainingSession } from '../src/training/TrainingSession';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { rng } from '../src/util/math';
import type { SavedRun } from '../src/model/types';

const setup = () => { const p = templateById('balancer')!.build('Pole'), a = p.agents[0], s = brainShape(a); return { p, a, brain: createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(1)) }; };

describe('a training session', () => {
  it('holds the project and settings it started with, without the saved runs', () => {
    const { p } = setup(), s = new TrainingSession();
    p.runs = [{ id: 'r' } as SavedRun]; p.training.algorithm = 'ga';
    s.start(p); s.stop();
    p.training.algorithm = 'es'; p.agents.length = 0;
    expect([s.cfg.algorithm, s.project.agents.length > 0, s.project.runs]).toEqual(['ga', true, []]);
  });
});

describe('a brain and an agent', () => {
  it('that suit each other raise nothing', () => { const { a, brain } = setup(), s = brainShape(a); expect(misfit(brain, s.inputs, s.outputs)).toBeNull(); });
  it('with another number of sensors do not work together', () => {
    const { a, brain } = setup(); a.sensors.pop();
    const s = brainShape(a); expect(misfit(brain, s.inputs, s.outputs)?.fatal).toBe(true);
  });
  it('with sensors in another order are reported by name', () => {
    const { a, brain } = setup(), first = brainShape(a).inputs[0]; a.sensors.reverse();
    const s = brainShape(a), bad = misfit(brain, s.inputs, s.outputs);
    expect(bad?.fatal).toBe(false); expect(bad?.text).toContain(first);
  });
  it('stay together when a sensor is renamed', () => {
    const { a, brain } = setup(); a.savedBrain = brain;
    renameIn(a, () => { a.sensors[0].name = 'Nose'; a.actions[0].name = 'Push'; });
    const s = brainShape(a); expect(s.inputs[0]).toContain('Nose'); expect(misfit(brain, s.inputs, s.outputs)).toBeNull();
  });
});

describe('a run in a project file', () => {
  it('comes back with its project copy, seed, simulation and later scores', () => {
    const { p, brain } = setup(), inner = { ...structuredClone(p), runs: [] };
    p.runs = [{ id: 'r', name: 'R', created: 5, algorithm: 'ga', config: p.training, stats: [], champion: brain, championFitness: 2, championSeed: 7, simulation: 1, project: inner, again: [{ simulation: 2, fitness: 3, at: 9 }] }];
    const repairs: string[] = [], [r] = deserialize(serialize(p), repairs).runs;
    expect(repairs).toEqual([]);
    expect([r.championSeed, r.simulation, r.again?.[0].fitness, r.project?.agents[0].name]).toEqual([7, 1, 3, p.agents[0].name]);
  });
});
