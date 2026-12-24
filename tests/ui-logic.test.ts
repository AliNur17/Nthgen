import { describe, it, expect } from 'vitest';
import { statsCSV } from '../src/persistence/csv';
import type { GenerationStats } from '../src/model/types';

const gen = (g: number, breakdown: Record<string, number>): GenerationStats => ({ gen: g, best: 2, avg: 1, worst: 0, median: 1, survival: 0.5, completion: 0.25, avgDuration: 3, diversity: 0.1, species: 1, mutationRate: 0.1, breakdown, bestBreakdown: {}, failures: {}, histogram: [], actionActivity: [], sensorActivity: [], ms: 100 });

describe('statsCSV', () => {
  it('writes one row per generation and a column per reward rule, quoting awkward names', () => {
    const csv = statsCSV([gen(0, { 'Speed, forward': 1.5 }), gen(1, { 'Say "hi"': -2 })]).split('\n');
    expect(csv).toHaveLength(3);
    expect(csv[0]).toContain('"reward:Speed, forward"');
    expect(csv[0]).toContain('"reward:Say ""hi"""');
    expect(csv[1].split(',').slice(-2)).toEqual(['1.5', '0']);
    expect(csv[2].split(',').slice(-2)).toEqual(['0', '-2']);
  });
});
