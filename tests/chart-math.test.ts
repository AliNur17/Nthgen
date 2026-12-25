import { describe, it, expect } from 'vitest';
import { niceTicks, barScale, barSpan, binRanges, spread, channelName } from '../src/ui/chartMath';
import { templateById } from '../src/templates/templates';
import { sensorLabels } from '../src/agents/AgentIO';

describe('niceTicks', () => {
  it('ends above the highest value', () => {
    expect(niceTicks(-0.11, 6.77)).toEqual([-2, 0, 2, 4, 6, 8]);
  });
  it('encloses any range with a handful of evenly spaced values', () => {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5000; i++) {
      const a = (rnd() - 0.5) * 10 ** (rnd() * 8 - 3), b = a + rnd() * 10 ** (rnd() * 8 - 3) + 1e-6, t = niceTicks(a, b), slack = (t[1] - t[0]) * 1e-6;
      expect(t[0]).toBeLessThanOrEqual(a + slack); expect(t[t.length - 1]).toBeGreaterThanOrEqual(b - slack);
      expect(t.length).toBeGreaterThanOrEqual(2); expect(t.length).toBeLessThanOrEqual(8);
    }
  });
  it('adds no empty step when the range already ends on a round value', () => {
    expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(0, 0.8)).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    expect(niceTicks(3, 3)).toEqual([2, 2.5, 3, 3.5, 4]);
  });
});

describe('bar scale', () => {
  it('gives two charts the same length and zero for the same value', () => {
    const sc = barScale([1, 2], [4, -1]);
    expect(sc).toEqual({ max: 4, signed: true });
    expect(barSpan(2, sc)).toEqual({ left: 50, width: 25 });
    expect(barSpan(-4, sc)).toEqual({ left: 0, width: 50 });
  });
  it('uses the whole track when nothing is negative', () => {
    expect(barSpan(3, barScale([3, 1]))).toEqual({ left: 0, width: 100 });
    expect(barSpan(0, barScale([]))).toEqual({ left: 0, width: 0 });
  });
});

describe('chart labels', () => {
  it('names bins by their score range', () => {
    const b = binRanges(-1, 1, 10);
    expect(b).toHaveLength(10); expect(b[0]).toBe('-1.00 to -0.80'); expect(b[9]).toBe('0.80 to 1.00');
  });
  it('moves crowded labels apart, in order and inside the chart', () => {
    const out = spread([98, 97, 99, 10], 12, 8, 100);
    expect(out[3]).toBe(10); expect(out[1]).toBeLessThan(out[0]); expect(out[0]).toBeLessThan(out[2]);
    expect(out[0] - out[1]).toBeGreaterThanOrEqual(12); expect(Math.max(...out)).toBeLessThanOrEqual(100);
  });
  it('words sensor channels for people', () => {
    expect(channelName('Body tilt.up.x')).toBe('Body tilt, up X');
    expect(channelName('Body velocity.vz')).toBe('Body velocity, Z');
    expect(channelName('Joint angles.Front knee Left')).toBe('Joint angles: Front knee Left');
    expect(channelName('Joint angles.Hip.y')).toBe('Joint angles: Hip Y');
    expect(channelName('Eyes[0]')).toBe('Eyes, ray 1');
    expect(channelName('Goal.dirX')).toBe('Goal, direction X');
    expect(channelName('Energy')).toBe('Energy');
    expect(channelName('Position.y')).toBe('Position, Y');
    expect(channelName('Hip.x', 'out')).toBe('Hip X');
    expect(channelName('Cube.001', 'out')).toBe('Cube.001');
  });
  it('keeps every channel of a real agent distinct', () => {
    const raw = sensorLabels(templateById('quadruped').build('q').agents[0]);
    expect(new Set(raw.map(r => channelName(r))).size).toBe(raw.length);
  });
});
