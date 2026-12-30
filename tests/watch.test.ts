import { describe, it, expect } from 'vitest';
import { AT_ONCE, CLEAR_GAIN, MIN_SHOWN, middle, places, ranked, whatNext, type OnShow } from '../src/app/watch';

const generation = (...scores: number[]) => scores.map((fitness, id) => ({ id, result: { fitness } }));
const ids = (g: { id: number }[]) => g.map(x => x.id);

describe('ranking a generation', () => {
  it('puts the best first, wherever it was in the list', () => { expect(ids(ranked(generation(1, 5, -3, 9, 2)))).toEqual([3, 1, 4, 0, 2]); });
  it('keeps the order of the list among equal scores, so the best is the one that training calls the best', () => {
    const g = generation(2, 7, 7, 2, 7), first = g.reduce((b, x, i) => (x.result.fitness > g[b].result.fitness ? i : b), 0);
    expect(ids(ranked(g))).toEqual([1, 2, 4, 0, 3]); expect(ranked(g)[0].id).toBe(first);
  });
  it('leaves the generation itself as it is', () => { const g = generation(1, 3, 2); ranked(g); expect(ids(g)).toEqual([0, 1, 2]); });
  it('works with what is left of a generation that was cut short, and with none', () => { expect(ids(ranked(generation(4)))).toEqual([0]); expect(ranked([])).toEqual([]); });
});

describe('the agents that are shown at once', () => {
  it('are all of a small generation, in the order of the ranking', () => { for (const n of [0, 1, 2, 23, AT_ONCE]) expect(places(n)).toEqual(Array.from({ length: n }, (_, i) => i)); });
  it('are spread evenly over a large one, from the best to the worst, each only once', () => {
    for (const n of [25, 26, 40, 47, 100, 1000]) {
      const p = places(n), gaps = p.slice(1).map((x, i) => x - p[i]);
      expect(p).toHaveLength(AT_ONCE); expect(p[0]).toBe(0); expect(p[p.length - 1]).toBe(n - 1);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1); expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
    }
  });
});

describe('the typical agent', () => {
  it('has the middle score, and is not the best of two', () => {
    const typical = (...s: number[]) => { const r = ranked(generation(...s)); return r[middle(r.length)].result.fitness; };
    expect(typical(9, 1, 5)).toBe(5); expect(typical(4, 3, 2, 1)).toBe(2); expect(typical(8, 3)).toBe(3); expect(typical(6)).toBe(6);
  });
  it('is the same one every time', () => { const g = generation(3, 1, 3, 3, 0, 8); expect(new Set(Array.from({ length: 20 }, () => ranked(g)[middle(g.length)].id)).size).toBe(1); });
});

describe('what happens with the replay on show', () => {
  const now = (o: Partial<OnShow> = {}): OnShow => ({ held: false, ended: false, seconds: MIN_SHOWN, score: 10, low: o.score ?? 10, high: o.score ?? 10, ...o });
  it('gives way to a better one before its end, but not in its first seconds', () => {
    expect(whatNext(now(), 11, true)).toBe('change');
    expect(whatNext(now({ seconds: MIN_SHOWN - 0.1 }), 11, true)).toBe('stay');
  });
  it('runs to its end when the newer one is not better', () => { for (const s of [10, 9, -50]) expect(whatNext(now({ seconds: 60 }), s, true)).toBe('stay'); });
  it('is followed by the newest at its end, however short it was', () => { for (const s of [11, 10, 9]) expect(whatNext(now({ ended: true, seconds: 0.5 }), s, true)).toBe('change'); });
  it('plays again while the next generation is still training', () => { expect(whatNext(now({ ended: true }), null, true)).toBe('again'); expect(whatNext(now(), null, true)).toBe('stay'); });
  it('shows the last generation once when training has ended, and then rests', () => {
    expect(whatNext(now({ ended: true }), 9, false)).toBe('change');
    expect(whatNext(now({ ended: true }), null, false)).toBe('stay');
  });
  it('is never taken from a person who paused it or looks back in it', () => {
    for (const ended of [false, true]) for (const newer of [null, 9, 99]) for (const training of [true, false]) expect(whatNext(now({ held: true, ended, seconds: 999 }), newer, training)).toBe('stay');
  });
  it('is cut short by the first gain, however small', () => { expect(whatNext(now(), 10.001, true)).toBe('change'); expect(whatNext(now({ score: -500 }), -499.99, true)).toBe('change'); });
  it('is not cut short by a gain that is small beside the progress so far', () => {
    // from 0 to 10 so far: a clear gain is CLEAR_GAIN of the way from 0 to the newer score
    const least = 10 / (1 - CLEAR_GAIN), at = now({ low: 0 });
    expect(whatNext(at, 10.1, true)).toBe('stay'); expect(whatNext(at, least - 0.01, true)).toBe('stay'); expect(whatNext(at, least + 0.01, true)).toBe('change');
    expect(whatNext({ ...at, ended: true }, 10.1, true)).toBe('change'); // it only waits for the end
  });
  it('is cut short when small gains since it began add up to a clear one', () => { expect([10.2, 10.4, 10.6].map(s => whatNext(now({ low: 0 }), s, true))).toEqual(['stay', 'stay', 'change']); });
  it('measures a gain in the same way below zero', () => { const at = now({ score: -10, low: -110, high: -10 }); expect(whatNext(at, -9, true)).toBe('stay'); expect(whatNext(at, -4, true)).toBe('change'); });
  it('measures a gain after a fall by how far the scores have moved, as the typical one can get worse', () => {
    const at = now({ score: 5, low: 5, high: 10 }); expect(whatNext(at, 5.01, true)).toBe('stay'); expect(whatNext(at, 6, true)).toBe('change'); expect(whatNext(at, 4, true)).toBe('stay');
  });
  it('compares scores below zero the right way round', () => { expect(whatNext(now({ score: -10 }), -4, true)).toBe('change'); expect(whatNext(now({ score: -4 }), -10, true)).toBe('stay'); });
});
