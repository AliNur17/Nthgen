// What the agent on show did in every step so far. While a run is paused it can be looked back at, and played again.
import type { Moment } from '../physics/Moment';

/** At most this many moments are kept: one minute at 60 steps a second. A longer run keeps every second one, then every fourth. */
export const KEEP = 3600;

export class Tape {
  list: Moment[] = [];
  /** The newest moment, also when it is not in the list. */
  now: Moment | null = null;
  /** The moment that is looked at instead of the newest one. */
  at: number | null = null;
  private every = 1; private count = 0;

  clear() { this.list = []; this.now = this.at = null; this.every = 1; this.count = 0; }
  add(m: Moment) {
    this.now = m;
    if (this.count++ % this.every) return;
    this.list.push(m);
    if (this.list.length > KEEP) { this.list = this.list.filter((_, i) => i % 2 === 0); this.every *= 2; }
  }
  /** What is on show. */
  get shown() { return this.at === null ? this.now : this.list[this.at] ?? this.now; }
  /** All moments in order, with the newest at the end. */
  get all() { const { list, now } = this; return now && list[list.length - 1] !== now ? [...list, now] : list; }
  /** The last moment at or before a time. */
  indexAt(t: number) { let lo = 0, hi = this.list.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.list[mid].t <= t + 1e-9) lo = mid; else hi = mid - 1; } return Math.max(0, lo); }
  /** Look at a time; at or after the end that is the newest moment again. */
  seek(t: number) { this.at = !this.now || t >= this.now.t - 1e-9 ? null : this.indexAt(t); }
  /** The moment about so many seconds before the newest one. */
  ago(seconds: number) { return this.now ? this.list[this.indexAt(this.now.t - seconds)] ?? null : null; }
}

/** What a plot can show. `gain`: reward per second, from rule to rule; the values of the others are those of the moment. */
export type PlotKind = 'gain' | 'total' | 'sensors' | 'actions' | 'joints' | 'motion';
export const PLOTS: [PlotKind, string][] = [['gain', 'Reward per second'], ['total', 'Reward so far'], ['sensors', 'Sensors'], ['actions', 'Actions'], ['joints', 'Joint angles'], ['motion', 'Height and speed']];
const SPAN = 0.1; // seconds that a gain is measured over, so that a single payment is a spike with a size that can be read

/** One line for each thing of a kind: its value at every moment. */
export function lines(all: Moment[], kind: PlotKind, names: { sensors: string[]; actions: string[]; joints: string[] }): { name: string; values: number[] }[] {
  const last = all[all.length - 1]; if (!last) return [];
  if (kind === 'motion') return [
    { name: 'Height (m)', values: all.map(m => m.root[1]) },
    { name: 'Speed (m/s)', values: all.map((m, i) => { const b = all[Math.max(0, i - 1)], n = b === m ? all[1] ?? m : m, dt = n.t - b.t; return dt > 0 ? Math.hypot(...n.root.map((v, k) => v - b.root[k])) / dt : 0; }) }];
  if (kind === 'sensors' || kind === 'actions' || kind === 'joints') return names[kind].map((name, i) => ({ name, values: all.map(m => m[kind][i] ?? 0) }));
  const rules = Object.keys(last.breakdown);
  if (kind === 'total') return [{ name: 'Total', values: all.map(m => m.reward) }, ...(rules.length > 1 ? rules.map(name => ({ name, values: all.map(m => m.breakdown[name] ?? 0) })) : [])];
  let from = 0; const before = all.map(m => { while (all[from + 1] && all[from + 1].t <= m.t - SPAN + 1e-9) from++; return from; });
  return rules.map(name => ({ name, values: all.map((m, i) => (i ? ((m.breakdown[name] ?? 0) - (all[before[i]].breakdown[name] ?? 0)) / Math.max(SPAN, m.t - all[before[i]].t) : 0)) }));
}
