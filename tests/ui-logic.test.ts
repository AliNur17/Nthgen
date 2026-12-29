import { describe, it, expect } from 'vitest';
import { statsCSV } from '../src/persistence/csv';
import type { GenerationStats } from '../src/model/types';
import { createMLP } from '../src/training/NeuralNetwork';
import { nodeName } from '../src/ui/chartMath';
import { rng } from '../src/util/math';

const gen = (g: number, breakdown: Record<string, number>): GenerationStats => ({ gen: g, best: 2, avg: 1, worst: 0, median: 1, survival: 0.5, completion: 0.25, avgDuration: 3, diversity: 0.1, species: 1, mutationRate: 0.1, breakdown, bestBreakdown: {}, failures: {}, histogram: [], actionActivity: [], sensorActivity: [], ms: 100 });

describe('statsCSV', () => {
  it('writes one row per generation and a column per reward rule, quoting awkward names', () => {
    const csv = statsCSV([gen(0, { 'Speed, forward': 1.5 }), gen(1, { 'Say "hi"': -2 })]).split('\n');
    expect(csv).toHaveLength(3);
    expect(csv[0]).toContain('"reward:Speed, forward"');
    expect(csv[0]).toContain('"reward:Say ""hi"""');
    expect(csv.slice(1).map(l => l.split(',')[0])).toEqual(['1', '2']); // counted from 1, as on the page
    expect(csv[1].split(',').slice(-2)).toEqual(['1.5', '0']);
    expect(csv[2].split(',').slice(-2)).toEqual(['0', '-2']);
  });
});

it('neurons are named by what they carry or where they are, not by their identifiers', () => {
  const g = createMLP(['Body tilt.up.z'], ['Knee.x'], [2], 'tanh', rng(1)), name = (label: string) => nodeName(g, g.nodes.find(n => n.label === label)!.id);
  expect([name('Body tilt.up.z'), name('h1.2'), name('Knee.x'), name('bias')]).toEqual(['Body tilt, up Z', 'Hidden layer 1, neuron 2', 'Knee X', 'Bias']);
});
