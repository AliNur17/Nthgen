// Population optimisers sharing one ask/tell interface. Evaluation happens elsewhere (workers),
// so these are cheap and run on the main thread.
import type { TrainingConfig } from '../model/types';
import { rng, type Rng } from '../util/math';
import { pack, unpack, type Packed } from './Checkpoint';
import { cloneGenome, createMLP, crossover, distance, Innovations, mutateAddConnection, mutateAddNode, mutateWeights, nudgeWeights, type Genome } from './NeuralNetwork';

/** Version of the rules that breed the next generation, kept with the settings of every training. Runs without a number were bred by the first
 *  rules (the classes GeneticAlgorithm, EvolutionStrategy and Neat); these stay exactly as they are, so that such a run can be repeated and go on. */
export const LEARNER = 2;

export interface Evolver {
  population: Genome[];
  /** Feed fitness for the current population (same order) and breed the next one. Since learner 2, -Infinity marks a brain that did not run. */
  tell(fitness: number[]): void;
  species: number;
  diversity: number;
  /** Size of the weight changes that made the current population. */
  readonly strength: number;
  readonly label: string;
  /** All it needs to go on as if it had never stopped. */
  save(): EvolverState;
}
export type EvolverState = { rand: number; species: number; diversity: number } & (
  | { kind: 'ga'; population: Packed }
  | { kind: 'es'; mean: Genome }
  | { kind: 'neat'; population: Packed; reps: Packed; threshold: number; inn: ReturnType<Innovations['save']> }
  | { kind: 'ga2'; population: Packed; past: Past }
  | { kind: 'es2'; mean: Genome; champion: { g: Genome; f: number } | null; drift: Drift; past: Past }
  | { kind: 'neat2'; population: Packed; reps: Packed; threshold: number; inn: ReturnType<Innovations['save']>; past: Past });

export interface BrainShape { inputs: string[]; outputs: string[]; hidden: number[]; activation: Genome['activation'] }

export function createEvolver(cfg: TrainingConfig, shape: BrainShape, seed?: Genome, from?: EvolverState): Evolver {
  const r = rng(cfg.seed);
  if (from ? from.kind.endsWith('2') : (cfg.learner ?? 1) > 1) {
    const kind = from?.kind ?? cfg.algorithm + '2', e = kind === 'es2' ? new FollowingES(cfg, shape, r, seed) : kind === 'neat2' ? new FollowingNeat(cfg, shape, r, seed) : new FollowingGA(cfg, shape, r, seed);
    if (from) e.load(from as never); return e;
  }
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

interface Scored { g: Genome; f: number }
/** A parent out of a list with the best first. */
function pick(sorted: Scored[], how: TrainingConfig['selection'], r: Rng): Scored {
  const n = sorted.length;
  if (how === 'tournament') { let best = sorted[r.int(n)]; for (let i = 0; i < 2; i++) { const c = sorted[r.int(n)]; if (c.f > best.f) best = c; } return best; }
  if (how === 'rank') { const tot = (n * (n + 1)) / 2; let x = r.next() * tot; for (let i = 0; i < n; i++) { x -= n - i; if (x <= 0) return sorted[i]; } return sorted[0]; }
  const min = sorted[n - 1].f, tot = sorted.reduce((s, e) => s + e.f - min + 1e-6, 0); let x = r.next() * tot;
  for (const e of sorted) { x -= e.f - min + 1e-6; if (x <= 0) return e; }
  return sorted[0];
}

export class GeneticAlgorithm implements Evolver {
  population: Genome[]; species = 1; diversity = 0; label = 'Genetic algorithm';
  get strength() { return this.cfg.mutationAmount; }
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
  tell(fitness: number[]) {
    const sorted = this.population.map((g, i) => ({ g, f: fitness[i] })).sort((a, b) => b.f - a.f);
    const next: Genome[] = sorted.slice(0, Math.min(this.cfg.elitism, sorted.length)).map(e => cloneGenome(e.g));
    while (next.length < this.cfg.populationSize) {
      const a = pick(sorted, this.cfg.selection, this.r).g;
      let child = this.r.next() < this.cfg.crossover ? crossover(a, pick(sorted, this.cfg.selection, this.r).g, this.r) : cloneGenome(a);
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
  get strength() { return this.cfg.mutationAmount; }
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
  get strength() { return this.cfg.mutationAmount; }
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

// ---------- Learner 2: results decide ----------
// Chance still proposes changes, as in nature; what was scored decides which brains are changed, and how strongly.

/** What learner 2 knows about the current population. `before`: the score of each brain's parent, of a brain that was kept its own; null when there is none.
 *  The first `kept` brains were taken over unchanged. `told`: some scores have differed. `seeded`: training began with a trained brain. */
interface Past { k: number; before: (number | null)[]; kept: number; told: boolean; seeded: boolean }

/** Where the mean of the evolution strategy has been going, a running average over generations, and how much of an average it is yet. */
interface Drift { by: number[]; full: number }

const PARENTS = 0.25;           // only the best quarter of a generation has children
const FIFTH = 0.2, PACE = 0.3;  // Rechenberg's rule: if more than a fifth of the changes help, dare larger ones, else take smaller ones
const MOMENTUM = 0.6;           // of the evolution strategy where the start varies: how much of the last direction stays
const LEAST = 0.05, MOST = 3;   // limits of the strength, as a multiple of the one in the settings
const best = <T extends Scored>(list: T[], part = PARENTS) => list.slice(0, Math.max(2, Math.ceil(list.length * part)));

abstract class Following {
  protected past: Past;
  constructor(protected cfg: TrainingConfig, protected shape: BrainShape, protected r: Rng, seed?: Genome) { this.past = { k: 1, before: [], kept: 0, told: false, seeded: !!seed }; }
  get strength() { return this.cfg.mutationAmount * this.past.k; }
  /** At least one brain is kept when the champion is to be kept, whatever the elitism. It runs again in every generation, so all are compared under the same conditions. */
  protected get keeps() { return Math.min(Math.max(this.cfg.elitism, this.cfg.preserveChampion ? 1 : 0), this.cfg.populationSize - 1); }
  /** Scores to rank by. A kept brain that did not run has the score it had, so that skipping a generation cannot lose the champion; others come last. */
  protected scores(fitness: number[]) {
    const ran = fitness.filter(f => f > -Infinity), low = Math.min(...ran), below = low - (Math.max(...ran) - low) * 0.01 - 1e-6;
    return fitness.map((f, i) => (f > -Infinity ? f : i < this.past.kept ? this.past.before[i] ?? below : below));
  }
  /** Before any two scores have differed there is nobody to follow: then only new tries help. Breeding would make all brains alike for no reason. */
  protected lost(fitness: number[]) {
    const ran = fitness.filter(f => f > -Infinity);
    if (!this.past.told) this.past.told = ran.some(f => f !== ran[0]);
    return !this.past.told;
  }
  /** Larger or smaller changes next time, by how many were better than what they were made from. The same score says nothing about the size. */
  protected learnStrength(fitness: number[], before = this.past.before) {
    let n = 0, better = 0;
    fitness.forEach((f, i) => { const b = before[i]; if (i >= this.past.kept && b !== null && b !== undefined && f > -Infinity && f !== b) { n++; if (f > b) better++; } });
    if (n) this.past.k = Math.min(MOST, Math.max(LEAST, this.past.k * Math.exp((PACE * (better / n - FIFTH)) / (1 - FIFTH))));
  }
  /** New brains to try: variations of the trained brain that training began with, else random ones. */
  protected newBrain(first: Genome) {
    if (!this.past.seeded) return createMLP(this.shape.inputs, this.shape.outputs, this.shape.hidden, this.shape.activation, this.r);
    const g = cloneGenome(first); mutateWeights(g, this.r, 0.5, this.cfg.mutationAmount); return g;
  }
  protected setPast(p: Past) { this.past = structuredClone(p); }
}

/** Genetic algorithm: the best quarter has children, the best brains stay, and the strength of mutation follows the results. */
export class FollowingGA extends Following implements Evolver {
  population: Genome[]; species = 1; diversity = 0; label = 'Genetic algorithm';
  constructor(cfg: TrainingConfig, shape: BrainShape, r: Rng, seed?: Genome) {
    super(cfg, shape, r, seed);
    this.population = Array.from({ length: cfg.populationSize }, (_, i) => (seed && i === 0 ? cloneGenome(seed) : this.newBrain(seed!)));
    this.diversity = sample(this.population, r);
  }
  save(): EvolverState { return { kind: 'ga2', rand: this.r.at(), species: this.species, diversity: this.diversity, population: pack(this.population), past: structuredClone(this.past) }; }
  load(s: EvolverState & { kind: 'ga2' }) { this.population = unpack(s.population); this.diversity = s.diversity; this.setPast(s.past); this.r.goTo(s.rand); }
  tell(fitness: number[]) {
    const { cfg, r, past } = this;
    if (this.lost(fitness)) { this.population = this.population.map((g, i) => (i ? this.newBrain(this.population[0]) : g)); this.diversity = sample(this.population, r); return; }
    this.learnStrength(fitness);
    const f = this.scores(fitness), sorted = this.population.map((g, i) => ({ g, f: f[i] })).sort((a, b) => b.f - a.f), parents = best(sorted);
    const kept = sorted.slice(0, this.keeps), next = kept.map(e => cloneGenome(e.g)); past.kept = kept.length; past.before = kept.map(e => e.f);
    while (next.length < cfg.populationSize) {
      let a = pick(parents, cfg.selection, r), child: Genome;
      if (r.next() < cfg.crossover) { let b = pick(parents, cfg.selection, r); if (b.f > a.f) [a, b] = [b, a]; child = crossover(a.g, b.g, r); } else child = cloneGenome(a.g);
      nudgeWeights(child, r, cfg.mutationRate, this.strength);
      next.push(child); past.before.push(a.f);
    }
    this.population = next; this.diversity = sample(next, r);
  }
}

/** Evolution strategy: samples around a mean brain, in pairs of opposite changes. The mean moves to where the best quarter of them lies, the better a sample
 *  the more it counts. Where the start varies it keeps some of the direction it had (momentum), so that one lucky start does not throw it about. Noise = the size of the samples' changes; it follows the results. A learning rate of 0.1 moves the mean all the way there.
 *  Member 0 is the mean, the last one the champion. */
export class FollowingES extends Following implements Evolver {
  population: Genome[] = []; species = 1; diversity = 0; label = 'Evolution strategy';
  private mean: Genome; private eps: number[][] = []; private champion: Scored | null = null; private drift: Drift = { by: [], full: 0 };
  private start = 0; // where the random numbers of this population began: with the mean, they give it again
  constructor(cfg: TrainingConfig, shape: BrainShape, r: Rng, seed?: Genome) {
    super(cfg, shape, r, seed);
    this.mean = seed ? cloneGenome(seed) : this.newBrain(null!); this.spawn();
  }
  save(): EvolverState { return { kind: 'es2', rand: this.start, species: this.species, diversity: this.diversity, mean: cloneGenome(this.mean), champion: this.champion && structuredClone(this.champion), drift: structuredClone(this.drift), past: structuredClone(this.past) }; }
  load(s: EvolverState & { kind: 'es2' }) { this.mean = cloneGenome(s.mean); this.champion = structuredClone(s.champion); this.drift = structuredClone(s.drift); this.setPast(s.past); this.r.goTo(s.rand); this.spawn(); }
  private spawn() {
    this.start = this.r.at();
    // with fewer than two samples there is no pair to compare: then the champion is only remembered
    const N = this.cfg.populationSize, guest = this.champion && this.cfg.preserveChampion && N > 3 ? [cloneGenome(this.champion.g)] : [], n = N - 1 - guest.length, W = this.mean.conns.length, sigma = this.strength;
    this.eps = [];
    for (let i = 0; i < Math.ceil(n / 2); i++) { const e = Array.from({ length: W }, () => this.r.gauss()); this.eps.push(e, e.map(x => -x)); }
    this.eps.length = n;
    this.population = [cloneGenome(this.mean), ...this.eps.map(e => { const g = cloneGenome(this.mean); g.conns.forEach((c, k) => (c.w += sigma * e[k])); return g; }), ...guest];
    this.diversity = sigma;
  }
  tell(fitness: number[]) {
    const n = this.eps.length, top = fitness.indexOf(Math.max(...fitness)), guest = fitness[n + 1] ?? -Infinity;
    if (this.lost(fitness)) { if (!this.past.seeded) this.mean = this.newBrain(null!); this.spawn(); return; }
    // the champion runs again next to the others; where it did not, its score still counts
    const held = this.champion && (guest > -Infinity ? guest : this.champion.f), old = this.champion;
    if (!old || fitness[top] > held!) this.champion = { g: cloneGenome(this.population[top]), f: fitness[top] }; else old.f = held!;
    const samples = fitness.slice(1, n + 1).map((f, i) => ({ f, i })).filter(s => s.f > -Infinity).sort((a, b) => b.f - a.f || a.i - b.i), parents = samples.slice(0, Math.max(1, Math.floor(samples.length * PARENTS)));
    if (parents.length) {
      const share = parents.map((_, k) => Math.log(parents.length + 0.5) - Math.log(k + 1)), all = share.reduce((a, b) => a + b, 0), pace = Math.min(3, Math.max(0.001, this.cfg.mutationRate) * 10);
      const { drift } = this, stay = this.cfg.randomizeSpawn ? MOMENTUM : 0; drift.full = stay * drift.full + 1 - stay;
      this.mean.conns.forEach((c, k) => {
        let d = 0; parents.forEach((s, j) => (d += (share[j] / all) * this.eps[s.i][k]));
        drift.by[k] = stay * (drift.by[k] ?? 0) + (1 - stay) * d * this.strength;
        c.w = Math.max(-8, Math.min(8, c.w + (pace * drift.by[k]) / drift.full));
      });
    }
    if (fitness[0] > -Infinity) this.learnStrength(fitness.slice(0, n + 1), [null, ...this.eps.map(() => fitness[0])]);
    this.spawn();
  }
}

/** NEAT: as before it starts minimal, grows and keeps species apart. The champion's species is bred first and half of it from the champion itself,
 *  parents come from the best quarter of a species, and the strength of mutation follows the results. */
export class FollowingNeat extends Following implements Evolver {
  population: Genome[]; species = 1; diversity = 0; label = 'NEAT-style evolution';
  private inn: Innovations; private threshold = 1.0; private reps: Genome[] = [];
  constructor(cfg: TrainingConfig, shape: BrainShape, r: Rng, seed?: Genome) {
    super(cfg, shape, r, seed);
    this.inn = new Innovations(seed);
    const base = seed ?? createMLP(shape.inputs, shape.outputs, [], shape.activation, r, this.inn);
    this.inn.absorb(base); this.population = this.around(base);
  }
  /** Variations of one brain. A trained one is changed a little, so that what it knows is not lost at once. */
  private around(base: Genome) { return Array.from({ length: this.cfg.populationSize }, (_, i) => { if (i && this.past.seeded) return this.newBrain(base); const g = cloneGenome(base); if (i) mutateWeights(g, this.r, 1, 1); return g; }); }
  save(): EvolverState { return { kind: 'neat2', rand: this.r.at(), species: this.species, diversity: this.diversity, population: pack(this.population), reps: pack(this.reps), threshold: this.threshold, inn: this.inn.save(), past: structuredClone(this.past) }; }
  load(s: EvolverState & { kind: 'neat2' }) { this.population = unpack(s.population); this.reps = unpack(s.reps); this.threshold = s.threshold; this.inn.load(s.inn); this.species = s.species; this.diversity = s.diversity; this.setPast(s.past); this.r.goTo(s.rand); }
  tell(fitness: number[]) {
    const { cfg, r, past } = this, N = cfg.populationSize;
    if (this.lost(fitness)) { this.population = this.around(this.population[0]); this.diversity = sample(this.population, r); return; }
    this.learnStrength(fitness);
    const f = this.scores(fitness), groups: { rep: Genome; members: Scored[] }[] = this.reps.map(rep => ({ rep, members: [] }));
    this.population.forEach((g, i) => { const s = groups.find(sp => distance(g, sp.rep) < this.threshold); if (s) s.members.push({ g, f: f[i] }); else groups.push({ rep: g, members: [{ g, f: f[i] }] }); });
    const live = groups.filter(s => s.members.length); for (const s of live) s.members.sort((a, b) => b.f - a.f);
    this.species = live.length;
    this.threshold = Math.max(0.2, this.threshold + (live.length > Math.max(2, Math.round(N / 8)) ? 0.1 : -0.1)); // steer species count
    const order = [...live].sort((a, b) => b.members[0].f - a.members[0].f), champion = order[0].members[0], low = Math.min(...f); // the champion's species comes first, so it always has its share
    const share = order.map(s => s.members.reduce((a, m) => a + (m.f - low + 1e-3), 0) / s.members.length), all = share.reduce((a, b) => a + b, 0);
    const next: Genome[] = [], before: number[] = [], keep = (m: Scored) => { next.push(cloneGenome(m.g)); before.push(m.f); };
    if (this.keeps) keep(champion);
    const quota = order.map((_, i) => Math.round((share[i] / all) * (N - 1)));
    order.forEach((s, i) => { if (i && s.members.length >= 5 && quota[i] > 1 && next.length < N - 1) keep(s.members[0]); });
    past.kept = next.length;
    const breed = (a: Scored, b: Scored) => {
      if (b.f > a.f) [a, b] = [b, a];
      const child = a !== b && r.next() < cfg.crossover ? crossover(a.g, b.g, r) : cloneGenome(a.g);
      let grown = false; if (r.next() < 0.08) grown = mutateAddConnection(child, r, this.inn); if (r.next() < 0.04) grown = mutateAddNode(child, r, this.inn) || grown;
      if (!grown || r.next() < 0.8) nudgeWeights(child, r, Math.max(cfg.mutationRate, 0.2), this.strength);
      next.push(child); before.push(a.f);
    };
    order.forEach((s, i) => { const parents = best(s.members).slice(0, s.members.length); for (let k = 0; k < quota[i] && next.length < N; k++) breed(i === 0 && k < quota[i] / 2 ? champion : parents[r.int(parents.length)], parents[r.int(parents.length)]); });
    while (next.length < N) breed(champion, champion);
    this.population = next; past.before = before; this.reps = live.map(s => s.members[0].g); this.diversity = sample(next, r);
  }
}
