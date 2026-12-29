// Population optimisers sharing one ask/tell interface. Evaluation happens elsewhere (workers),
// so these are cheap and run on the main thread.
import type { TrainingConfig } from '../model/types';
import { rng, type Rng } from '../util/math';
import { pack, unpack, type Packed } from './Checkpoint';
import { cloneGenome, createMLP, crossover, distance, Innovations, mutateAddConnection, mutateAddNode, mutateWeights, type Genome } from './NeuralNetwork';

export interface Evolver {
  population: Genome[];
  /** Feed fitness for the current population (same order) and breed the next one. */
  tell(fitness: number[]): void;
  species: number;
  diversity: number;
  readonly label: string;
  /** All it needs to go on as if it had never stopped. */
  save(): EvolverState;
}
export type EvolverState = { rand: number; species: number; diversity: number } & (
  | { kind: 'ga'; population: Packed }
  | { kind: 'es'; mean: Genome }
  | { kind: 'neat'; population: Packed; reps: Packed; threshold: number; inn: ReturnType<Innovations['save']> });

export interface BrainShape { inputs: string[]; outputs: string[]; hidden: number[]; activation: Genome['activation'] }

export function createEvolver(cfg: TrainingConfig, shape: BrainShape, seed?: Genome, from?: EvolverState): Evolver {
  const r = rng(cfg.seed);
  if (from) {
    const e = from.kind === 'es' ? new EvolutionStrategy(cfg, shape, r, from.mean) : from.kind === 'neat' ? new Neat(cfg, shape, r) : new GeneticAlgorithm(cfg, shape, r);
    e.load(from as never); return e;
  }
  if (cfg.algorithm === 'es') return new EvolutionStrategy(cfg, shape, r, seed);
  if (cfg.algorithm === 'neat') return new Neat(cfg, shape, r, seed);
  return new GeneticAlgorithm(cfg, shape, r, seed); // 'rl' is not offered in the UI (not implemented)
}

function sample(pop: Genome[], r: Rng, n = 12) {
  let s = 0, k = 0;
  for (let i = 0; i < n && pop.length > 1; i++) { const a = pop[r.int(pop.length)], b = pop[r.int(pop.length)]; if (a !== b) { s += distance(a, b); k++; } }
  return k ? s / k : 0;
}

export class GeneticAlgorithm implements Evolver {
  population: Genome[]; species = 1; diversity = 0; label = 'Genetic algorithm';
  constructor(private cfg: TrainingConfig, shape: BrainShape, private r: Rng, seed?: Genome) {
    const inn = new Innovations();
    this.population = Array.from({ length: cfg.populationSize }, (_, i) => {
      if (seed && i === 0) return cloneGenome(seed);
      if (seed) { const g = cloneGenome(seed); mutateWeights(g, r, 0.5, cfg.mutationAmount); return g; }
      return createMLP(shape.inputs, shape.outputs, shape.hidden, shape.activation, r, inn);
    });
    this.diversity = sample(this.population, r);
  }
  save(): EvolverState { return { kind: 'ga', rand: this.r.at(), species: this.species, diversity: this.diversity, population: pack(this.population) }; }
  load(s: EvolverState & { kind: 'ga' }) { this.population = unpack(s.population); this.diversity = s.diversity; this.r.goTo(s.rand); }
  private pick(sorted: { g: Genome; f: number }[]): Genome {
    const n = sorted.length, r = this.r;
    if (this.cfg.selection === 'tournament') { let best = sorted[r.int(n)]; for (let i = 0; i < 2; i++) { const c = sorted[r.int(n)]; if (c.f > best.f) best = c; } return best.g; }
    if (this.cfg.selection === 'rank') { const tot = (n * (n + 1)) / 2; let x = r.next() * tot; for (let i = 0; i < n; i++) { x -= n - i; if (x <= 0) return sorted[i].g; } return sorted[0].g; }
    const min = sorted[n - 1].f, tot = sorted.reduce((s, e) => s + e.f - min + 1e-6, 0); let x = r.next() * tot;
    for (const e of sorted) { x -= e.f - min + 1e-6; if (x <= 0) return e.g; }
    return sorted[0].g;
  }
  tell(fitness: number[]) {
    const sorted = this.population.map((g, i) => ({ g, f: fitness[i] })).sort((a, b) => b.f - a.f);
    const next: Genome[] = sorted.slice(0, Math.min(this.cfg.elitism, sorted.length)).map(e => cloneGenome(e.g));
    while (next.length < this.cfg.populationSize) {
      const a = this.pick(sorted);
      let child = this.r.next() < this.cfg.crossover ? crossover(a, this.pick(sorted), this.r) : cloneGenome(a);
      mutateWeights(child, this.r, this.cfg.mutationRate, this.cfg.mutationAmount);
      next.push(child);
    }
    this.population = next;
    this.diversity = sample(next, this.r);
  }
}

/** OpenAI-style evolution strategy: mirrored Gaussian perturbations of a mean, rank-weighted update.
 *  mutationAmount = noise sigma, mutationRate = learning rate. Member 0 is always the mean. */
export class EvolutionStrategy implements Evolver {
  population: Genome[] = []; species = 1; diversity = 0; label = 'Evolution strategy';
  private mean: Genome; private eps: number[][] = [];
  private before = 0; // where the random numbers of this population began: with the mean, they give it again
  constructor(private cfg: TrainingConfig, shape: BrainShape, private r: Rng, seed?: Genome) {
    this.mean = seed ? cloneGenome(seed) : createMLP(shape.inputs, shape.outputs, shape.hidden, shape.activation, r);
    this.spawn();
  }
  save(): EvolverState { return { kind: 'es', rand: this.before, species: this.species, diversity: this.diversity, mean: cloneGenome(this.mean) }; }
  load(s: EvolverState & { kind: 'es' }) { this.mean = cloneGenome(s.mean); this.r.goTo(s.rand); this.spawn(); }
  private spawn() {
    this.before = this.r.at();
    const n = this.cfg.populationSize - 1, half = Math.ceil(n / 2), W = this.mean.conns.length, sigma = this.cfg.mutationAmount;
    this.eps = [];
    for (let i = 0; i < half; i++) { const e = Array.from({ length: W }, () => this.r.gauss()); this.eps.push(e, e.map(x => -x)); }
    this.eps.length = n;
    this.population = [cloneGenome(this.mean), ...this.eps.map(e => { const g = cloneGenome(this.mean); g.conns.forEach((c, k) => (c.w += sigma * e[k])); return g; })];
    this.diversity = sigma;
  }
  tell(fitness: number[]) {
    const f = fitness.slice(1), order = f.map((_, i) => i).sort((a, b) => f[a] - f[b]), rank = new Array(f.length);
    order.forEach((idx, k) => (rank[idx] = k / Math.max(1, f.length - 1) - 0.5)); // centred ranks are robust to reward scale
    const lr = Math.max(0.001, this.cfg.mutationRate), sigma = this.cfg.mutationAmount;
    this.mean.conns.forEach((c, k) => { let g = 0; for (let i = 0; i < f.length; i++) g += rank[i] * this.eps[i][k]; c.w += (lr / (f.length * sigma)) * g; });
    this.spawn();
  }
}

/** NEAT-style neuro-evolution: starts minimal, grows hidden nodes/connections, speciates. */
export class Neat implements Evolver {
  population: Genome[]; species = 1; diversity = 0; label = 'NEAT-style evolution';
  private inn: Innovations; private threshold = 1.0; private reps: Genome[] = [];
  constructor(private cfg: TrainingConfig, shape: BrainShape, private r: Rng, seed?: Genome) {
    this.inn = new Innovations(seed);
    const base = seed ?? createMLP(shape.inputs, shape.outputs, [], shape.activation, r, this.inn);
    this.inn.absorb(base);
    this.population = Array.from({ length: cfg.populationSize }, (_, i) => { const g = cloneGenome(base); if (i) mutateWeights(g, r, 1, 1); return g; });
  }
  save(): EvolverState { return { kind: 'neat', rand: this.r.at(), species: this.species, diversity: this.diversity, population: pack(this.population), reps: pack(this.reps), threshold: this.threshold, inn: this.inn.save() }; }
  load(s: EvolverState & { kind: 'neat' }) { this.population = unpack(s.population); this.reps = unpack(s.reps); this.threshold = s.threshold; this.inn.load(s.inn); this.species = s.species; this.diversity = s.diversity; this.r.goTo(s.rand); }
  tell(fitness: number[]) {
    const r = this.r, cfg = this.cfg;
    const groups: { rep: Genome; members: { g: Genome; f: number }[] }[] = this.reps.map(rep => ({ rep, members: [] }));
    this.population.forEach((g, i) => {
      const s = groups.find(sp => distance(g, sp.rep) < this.threshold);
      if (s) s.members.push({ g, f: fitness[i] }); else groups.push({ rep: g, members: [{ g, f: fitness[i] }] });
    });
    const live = groups.filter(s => s.members.length);
    this.species = live.length;
    const target = Math.max(2, Math.round(cfg.populationSize / 8));
    this.threshold = Math.max(0.2, this.threshold + (live.length > target ? 0.1 : -0.1)); // steer species count
    const min = Math.min(...fitness);
    const adj = live.map(s => s.members.reduce((a, m) => a + (m.f - min + 1e-3), 0) / s.members.length);
    const total = adj.reduce((a, b) => a + b, 0) || 1;
    const next: Genome[] = [];
    const best = this.population[fitness.indexOf(Math.max(...fitness))];
    if (cfg.elitism > 0) next.push(cloneGenome(best));
    live.forEach((s, si) => {
      s.members.sort((a, b) => b.f - a.f);
      const quota = Math.round((adj[si] / total) * cfg.populationSize);
      const pool = s.members.slice(0, Math.max(1, Math.ceil(s.members.length / 2)));
      if (s.members.length >= 5 && quota > 0) next.push(cloneGenome(s.members[0].g));
      for (let k = 0; k < quota - 1 && next.length < cfg.populationSize; k++) {
        const a = pool[r.int(pool.length)], b = pool[r.int(pool.length)];
        const child = r.next() < cfg.crossover ? crossover(a.f >= b.f ? a.g : b.g, a.f >= b.f ? b.g : a.g, r) : cloneGenome(a.g);
        if (r.next() < 0.8) mutateWeights(child, r, Math.max(cfg.mutationRate, 0.2), cfg.mutationAmount);
        if (r.next() < 0.08) mutateAddConnection(child, r, this.inn);
        if (r.next() < 0.04) mutateAddNode(child, r, this.inn);
        if (r.next() < 0.01 && child.conns.length) { const c = child.conns[r.int(child.conns.length)]; c.on = !c.on; }
        next.push(child);
      }
    });
    while (next.length < cfg.populationSize) { const g = cloneGenome(best); mutateWeights(g, r, 0.5, cfg.mutationAmount); if (r.next() < 0.2) mutateAddNode(g, r, this.inn); next.push(g); }
    this.population = next.slice(0, cfg.populationSize);
    this.reps = live.map(s => s.members[0].g);
    this.diversity = sample(this.population, r);
  }
}
