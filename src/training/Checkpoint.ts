// The state of a training between two generations. A training that goes on from it gives the same results as one that never stopped.
import type { GenerationStats, TrainingConfig } from '../model/types';
import type { EvolverState } from './Evolution';
import type { Genome } from './NeuralNetwork';
import type { EpisodeResult } from './Episode';

export interface Snapshot {
  /** Of this format. */
  v: 1; simulation: number; cfg: TrainingConfig; limit: number; gen: number; skipped: boolean;
  stats: GenerationStats[]; champion: { genome: Genome; result: EpisodeResult; seed: number } | null; evolver: EvolverState;
}

/** Many brains that mostly have the same connections: these are written once, with the weights of each brain as plain numbers. */
export interface Packed { shapes: Omit<Genome, never>[]; members: { shape: number; w: Float64Array; off: number[] }[] }

const alike = (a: Genome, b: Genome) => a.activation === b.activation && a.nodes.length === b.nodes.length && a.conns.length === b.conns.length
  && a.conns.every((c, i) => { const d = b.conns[i]; return c.from === d.from && c.to === d.to && c.innov === d.innov; }) && a.nodes.every((n, i) => { const m = b.nodes[i]; return n.id === m.id && n.kind === m.kind && n.layer === m.layer && n.label === m.label; });
export function pack(genomes: Genome[]): Packed {
  const out: Packed = { shapes: [], members: [] };
  for (const g of genomes) {
    let shape = out.shapes.findIndex(s => alike(s, g));
    if (shape < 0) { shape = out.shapes.length; out.shapes.push({ activation: g.activation, nodes: g.nodes.map(n => ({ ...n })), conns: g.conns.map(c => ({ ...c, w: 0, on: true })) }); }
    out.members.push({ shape, w: Float64Array.from(g.conns, c => c.w), off: g.conns.flatMap((c, i) => (c.on ? [] : [i])) });
  }
  return out;
}
export const unpack = (p: Packed): Genome[] => p.members.map(m => {
  const s = p.shapes[m.shape], g: Genome = { activation: s.activation, nodes: s.nodes.map(n => ({ ...n })), conns: s.conns.map((c, i) => ({ ...c, w: m.w[i] })) };
  for (const i of m.off) g.conns[i].on = false;
  return g;
});
