import { expect, it } from 'vitest';
import { KEEP, Tape, lines } from '../src/app/Tape';
import type { Moment } from '../src/physics/Moment';

const names = { sensors: ['A', 'B'], actions: [], joints: [] };
const moment = (i: number, breakdown: Record<string, number> = {}): Moment => ({ t: i / 60, reward: Object.values(breakdown).reduce((a, b) => a + b, 0), breakdown, outcome: '', sensors: [i, -i], actions: [], joints: [], gone: [], root: [i / 60, 1, 0], bodies: new Map(), env: new Map(), marks: [] });

it('looks back at a time and returns to the newest moment', () => {
  const t = new Tape(); for (let i = 0; i <= 120; i++) t.add(moment(i));
  expect(t.shown!.t).toBe(2); t.seek(1); expect(t.at).toBe(60); expect(t.shown!.sensors[0]).toBe(60); t.seek(1.01); expect(t.at).toBe(60); t.seek(-3); expect(t.at).toBe(0); t.seek(2); expect(t.at).toBeNull();
  expect(t.ago(0.25)!.t).toBeCloseTo(1.75); t.clear(); expect(t.shown).toBeNull(); t.seek(1); expect(t.at).toBeNull(); expect(t.ago(1)).toBeNull();
});

it('a long run keeps a limited number of moments from its whole length, and its newest one', () => {
  const t = new Tape(), n = KEEP * 5 + 3; for (let i = 0; i <= n; i++) t.add(moment(i));
  expect(t.list.length).toBeLessThanOrEqual(KEEP + 1); expect(t.list.length).toBeGreaterThan(KEEP / 2); expect(t.list[0].t).toBe(0); expect(t.now!.t).toBeCloseTo(n / 60); expect(t.all[t.all.length - 1]).toBe(t.now);
  const gaps = new Set(t.list.slice(1).map((m, i) => Math.round((m.t - t.list[i].t) * 60))); expect(gaps.size).toBe(1);
});

it('a single payment is a spike at its own moment, and steady pay is level', () => {
  const all = Array.from({ length: 121 }, (_, i) => moment(i, { Alive: i * 0.01, Goal: i >= 60 ? 5 : 0 })), [alive, goal] = lines(all, 'gain', names);
  expect(goal.values.indexOf(Math.max(...goal.values))).toBe(60); expect(goal.values[60]).toBeCloseTo(50); expect(goal.values[59]).toBe(0); expect(goal.values[70]).toBe(0);
  alive.values.slice(6).forEach(v => expect(v).toBeCloseTo(0.6)); expect(lines(all, 'total', names)[0].values[120]).toBeCloseTo(6.2); expect(lines(all, 'sensors', names)[1].values[3]).toBe(-3);
  const speed = lines(all, 'motion', names)[1].values; expect(speed[0]).toBeCloseTo(1); expect(speed[50]).toBeCloseTo(1); expect(lines([], 'gain', names)).toEqual([]);
});
