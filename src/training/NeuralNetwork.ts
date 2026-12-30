// One network representation for every algorithm: a feed-forward graph genome. A fixed MLP is
// just a fully connected layered graph; NEAT grows the same structure. The viewer and the
// brain editor therefore always show and modify the network that actually drives the agent.
import type { SerializedGenome } from '../model/types';
import type { Rng } from '../util/math';

export type Genome = SerializedGenome;
type Act = Genome['activation'];

const ACT: Record<Act, (x: number) => number> = {
  tanh: Math.tanh, relu: x => (x > 0 ? x : 0.01 * x), sigmoid: x => 1 / (1 + Math.exp(-x)),
};

/** Shared innovation registry so identical structural mutations get identical numbers within a run. */
export class Innovations {
  private conn = new Map<string, number>();
  private split = new Map<number, number>();
  nextInnov = 0; nextNode = 0;
  constructor(g?: Genome) { if (g) this.absorb(g); }
  absorb(g: Genome) {
    for (const c of g.conns) { this.conn.set(c.from + '>' + c.to, c.innov); this.nextInnov = Math.max(this.nextInnov, c.innov + 1); }
    for (const n of g.nodes) this.nextNode = Math.max(this.nextNode, n.id + 1);
  }
  save() { return { conn: [...this.conn], split: [...this.split], nextInnov: this.nextInnov, nextNode: this.nextNode }; }
  load(s: ReturnType<Innovations['save']>) { this.conn = new Map(s.conn); this.split = new Map(s.split); this.nextInnov = s.nextInnov; this.nextNode = s.nextNode; }
  connInnov(from: number, to: number) { const k = from + '>' + to; if (!this.conn.has(k)) this.conn.set(k, this.nextInnov++); return this.conn.get(k)!; }
  splitNode(innov: number) { if (!this.split.has(innov)) this.split.set(innov, this.nextNode++); return this.split.get(innov)!; }
}

export function createMLP(inputs: string[], outputs: string[], hidden: number[], activation: Act, rand: Rng, inn = new Innovations()): Genome {
  const g: Genome = { nodes: [], conns: [], activation };
  let id = 0;
  const bias = { id: id++, kind: 'bias' as const, label: 'bias', layer: 0 };
  g.nodes.push(bias);
  const layers: number[][] = [inputs.map(l => { g.nodes.push({ id, kind: 'in', label: l, layer: 0 }); return id++; })];
  hidden.forEach((n, li) => layers.push(Array.from({ length: n }, (_, k) => { g.nodes.push({ id, kind: 'hidden', label: `h${li + 1}.${k + 1}`, layer: li + 1 }); return id++; })));
  layers.push(outputs.map(l => { g.nodes.push({ id, kind: 'out', label: l, layer: hidden.length + 1 }); return id++; }));
  inn.nextNode = Math.max(inn.nextNode, id);
  for (let L = 1; L < layers.length; L++) {
    const src = [...layers[L - 1], bias.id], scale = 1 / Math.sqrt(src.length);
    for (const to of layers[L]) for (const from of src) g.conns.push({ from, to, w: rand.gauss() * scale * (from === bias.id ? 0.1 : 1), on: true, innov: inn.connInnov(from, to) });
  }
  return g;
}

/** Compiled network: forward pass in topological (layer) order; node values are kept for the live viewer. */
export class Network {
  readonly values: Float64Array;
  private order: number[];
  private index = new Map<number, number>();
  private incoming: { src: number; w: number }[][];
  private inIdx: number[]; private outIdx: number[]; private biasIdx: number;
  private act: (x: number) => number;
  constructor(public genome: Genome) {
    genome.nodes.forEach((n, i) => this.index.set(n.id, i));
    this.values = new Float64Array(genome.nodes.length);
    this.order = genome.nodes.map((_, i) => i).filter(i => genome.nodes[i].kind === 'hidden' || genome.nodes[i].kind === 'out').sort((a, b) => genome.nodes[a].layer - genome.nodes[b].layer);
    this.incoming = genome.nodes.map(() => []);
    for (const c of genome.conns) if (c.on) { const s = this.index.get(c.from), t = this.index.get(c.to); if (s !== undefined && t !== undefined) this.incoming[t].push({ src: s, w: c.w }); }
    this.inIdx = genome.nodes.map((n, i) => (n.kind === 'in' ? i : -1)).filter(i => i >= 0);
    this.outIdx = genome.nodes.map((n, i) => (n.kind === 'out' ? i : -1)).filter(i => i >= 0);
    this.biasIdx = genome.nodes.findIndex(n => n.kind === 'bias');
    this.act = ACT[genome.activation] ?? Math.tanh;
  }
  forward(x: ArrayLike<number>, out: number[] = []): number[] {
    const v = this.values;
    this.inIdx.forEach((n, k) => (v[n] = x[k] ?? 0));
    if (this.biasIdx >= 0) v[this.biasIdx] = 1;
    for (const n of this.order) {
      let s = 0; for (const c of this.incoming[n]) s += v[c.src] * c.w;
      v[n] = this.genome.nodes[n].kind === 'out' ? Math.tanh(s) : this.act(s);
    }
    this.outIdx.forEach((n, k) => (out[k] = v[n]));
    return out;
  }
  get inputCount() { return this.inIdx.length; }
  get outputCount() { return this.outIdx.length; }
}

export const cloneGenome = (g: Genome): Genome => ({ activation: g.activation, nodes: g.nodes.map(n => ({ ...n })), conns: g.conns.map(c => ({ ...c })) });

/** True if the genome's inputs/outputs match the given labels (a saved brain still fits the agent). */
export function compatible(g: Genome, inputs: number, outputs: number) {
  return g.nodes.filter(n => n.kind === 'in').length === inputs && g.nodes.filter(n => n.kind === 'out').length === outputs;
}

/** Why a brain does not suit an agent with these inputs and outputs, in words; null when it does. `fatal`: it cannot run at all. */
export function misfit(g: Genome, inputs: string[], outputs: string[]): { fatal: boolean; text: string } | null {
  const own = (kind: 'in' | 'out') => g.nodes.filter(n => n.kind === kind).map(n => n.label), ins = own('in'), outs = own('out');
  if (!compatible(g, inputs.length, outputs.length)) return { fatal: true, text: `the brain has ${ins.length} input${ins.length === 1 ? '' : 's'} and ${outs.length} output${outs.length === 1 ? '' : 's'}, the agent now ${inputs.length} and ${outputs.length}.` };
  const at = [...ins, ...outs].findIndex((l, i) => l !== [...inputs, ...outputs][i]);
  return at < 0 ? null : { fatal: false, text: `the brain learned with “${[...ins, ...outs][at]}” where the agent now has “${[...inputs, ...outputs][at]}”.` };
}

export function mutateWeights(g: Genome, r: Rng, rate: number, amount: number) {
  for (const c of g.conns) if (r.next() < rate) { if (r.next() < 0.1) c.w = r.gauss(); else c.w += r.gauss() * amount; c.w = Math.max(-8, Math.min(8, c.w)); }
}

/** Change some weights by a random step of this size, at least one. Unlike mutateWeights it never replaces a weight altogether: that costs a trained brain
 *  what it has learned, however small the steps have become. */
export function nudgeWeights(g: Genome, r: Rng, rate: number, size: number) {
  if (!(rate > 0) || !g.conns.length) return;
  let changed = false; const nudge = (c: Genome['conns'][number]) => { c.w = Math.max(-8, Math.min(8, c.w + r.gauss() * size)); changed = true; };
  for (const c of g.conns) if (r.next() < rate) nudge(c);
  if (!changed) nudge(g.conns[r.int(g.conns.length)]);
}

export function mutateAddConnection(g: Genome, r: Rng, inn: Innovations): boolean {
  for (let tries = 0; tries < 20; tries++) {
    const a = g.nodes[r.int(g.nodes.length)], b = g.nodes[r.int(g.nodes.length)];
    if (a.layer >= b.layer || b.kind === 'in' || b.kind === 'bias') continue; // feed-forward only
    if (g.conns.some(c => c.from === a.id && c.to === b.id)) continue;
    g.conns.push({ from: a.id, to: b.id, w: r.gauss() * 0.5, on: true, innov: inn.connInnov(a.id, b.id) });
    return true;
  }
  return false;
}

export function mutateAddNode(g: Genome, r: Rng, inn: Innovations): boolean {
  const on = g.conns.filter(c => c.on); if (!on.length) return false;
  const c = on[r.int(on.length)], id = inn.splitNode(c.innov);
  if (g.nodes.some(n => n.id === id)) return false;
  const from = g.nodes.find(n => n.id === c.from)!, to = g.nodes.find(n => n.id === c.to)!;
  c.on = false;
  g.nodes.push({ id, kind: 'hidden', label: `n${id}`, layer: (from.layer + to.layer) / 2 });
  g.conns.push({ from: c.from, to: id, w: 1, on: true, innov: inn.connInnov(c.from, id) }, { from: id, to: c.to, w: c.w, on: true, innov: inn.connInnov(id, c.to) });
  return true;
}

/** Crossover aligned by innovation number; `a` is the fitter parent and donates disjoint genes. */
export function crossover(a: Genome, b: Genome, r: Rng): Genome {
  const bm = new Map(b.conns.map(c => [c.innov, c]));
  const child = cloneGenome(a);
  child.conns = a.conns.map(c => { const o = bm.get(c.innov); const pick = o && r.next() < 0.5 ? o : c; return { ...pick, from: c.from, to: c.to, innov: c.innov, on: o && (!c.on || !o.on) ? r.next() > 0.75 : pick.on }; });
  return child;
}

export function distance(a: Genome, b: Genome): number {
  const bm = new Map(b.conns.map(c => [c.innov, c.w]));
  let match = 0, wd = 0;
  for (const c of a.conns) { const w = bm.get(c.innov); if (w !== undefined) { match++; wd += Math.abs(c.w - w); } }
  const N = Math.max(a.conns.length, b.conns.length, 1), disjoint = a.conns.length + b.conns.length - 2 * match;
  return disjoint / N + 0.4 * (match ? wd / match : 0);
}
