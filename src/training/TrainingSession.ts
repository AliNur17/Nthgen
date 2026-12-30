// Runs evolution: the optimiser lives here (cheap), episodes run in a pool of Web Workers
// (expensive). Falls back to chunked main-thread evaluation when workers are unavailable.
import type { GenerationStats, Project, TrainingConfig } from '../model/types';
import { createEvolver, LEARNER, type Evolver } from './Evolution';
import { cloneGenome, compatible, type Genome } from './NeuralNetwork';
import { brainShape } from '../agents/AgentIO';
import { evaluate, spawnJitter, type EpisodeResult } from './Episode';
import type { Snapshot } from './Checkpoint';
import { initPhysics, SIMULATION } from '../physics/Sim';
import { differing } from '../agents/Setup';

export type TrainState = 'idle' | 'running' | 'paused' | 'stopped' | 'finished' | 'error';
export interface Individual { genome: Genome; result: EpisodeResult; seed: number }

export class TrainingSession {
  state: TrainState = 'idle';
  gen = 0;
  stats: GenerationStats[] = [];
  champion: Individual | null = null;
  lastGeneration: Individual[] = [];
  error = '';
  onUpdate: () => void = () => {};
  private evolver!: Evolver;
  private workers: Worker[] = [];
  private useWorkers = true;
  private job = 0;
  private pending: { results: (EpisodeResult | null)[]; left: number; seedBase: number; t0: number } | null = null;
  /** What is being trained, as it was at the start; later edits to the project do not reach it. */
  project!: Project;
  cfg!: TrainingConfig;
  private skipRequested = false;
  /** Some generation was cut short, so the same settings can give other results next time. */
  skipped = false;
  /** Generations to train; 0 = until stopped. */
  limit = 0;

  get running() { return this.state === 'running'; }
  /** The generation to name, counted from 1: the one in progress, else the last that finished. */
  get shownGen() { return this.gen + (this.state === 'running' || this.state === 'paused' ? 1 : 0); }

  /** Begin, or go on from a snapshot of the same training. `learner`: the rules it was bred by, when an older run is repeated. */
  start(project: Project, seed?: Genome | null, limit = project.training.generations, from?: Snapshot, learner = from ? from.cfg.learner ?? 1 : LEARNER) {
    this.stopWorkers();
    this.project = structuredClone({ ...project, runs: [] });
    this.cfg = { ...project.training, learner };
    const agent = project.agents.find(a => a.id === this.cfg.agentId) ?? project.agents[0];
    if (!agent) throw new Error('Training needs an agent. Create one in Rig mode or start from a template.');
    if (!this.cfg.populationSize || this.cfg.populationSize < 2) throw new Error('Training cannot begin until a population size of at least 2 is set.');
    if (this.cfg.algorithm === 'es' && !(this.cfg.mutationAmount > 0)) throw new Error('The evolution strategy cannot work without noise: set Noise (σ) above 0, for example to 0.1.');
    if (this.cfg.algorithm === 'es' && this.cfg.populationSize < 3) throw new Error('The evolution strategy needs a population of at least 3: the current brain and two variations of it.');
    this.cfg.agentId = agent.id; this.limit = limit; this.skipped = false;
    const shape = brainShape(agent);
    if (!shape.outputs.length) throw new Error('This agent has no enabled actions, so there is nothing to learn.');
    const s = seed && compatible(seed, shape.inputs.length, shape.outputs.length) ? seed : null;
    if (s && s !== agent.savedBrain) this.project.agents.find(a => a.id === agent.id)!.savedBrain = { ...cloneGenome(s), simulation: SIMULATION }; // the copy says what training started from
    this.evolver = createEvolver(this.cfg, shape, s ?? undefined, from?.evolver);
    this.gen = from?.gen ?? 0; this.stats = [...(from?.stats ?? [])]; this.champion = from?.champion ?? null; this.skipped = !!from?.skipped; this.lastGeneration = []; this.error = '';
    const n = this.cfg.workers || Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    this.useWorkers = typeof Worker !== 'undefined';
    if (this.useWorkers) {
      try {
        for (let i = 0; i < n; i++) {
          const w = new Worker(new URL('./evalWorker.ts', import.meta.url), { type: 'module' });
          w.onmessage = e => this.onWorker(e.data);
          w.onerror = ev => { ev.preventDefault(); this.workerFailed(); };
          w.postMessage({ type: 'project', project: this.project });
          this.workers.push(w);
        }
      } catch { this.useWorkers = false; this.stopWorkers(); }
    }
    this.state = 'running';
    this.runGeneration();
    this.onUpdate();
  }

  /** Where the training stands: after its last whole generation, also while the next one runs. */
  snapshot(): Snapshot { return { v: 1, simulation: SIMULATION, cfg: { ...this.cfg }, limit: this.limit, gen: this.gen, skipped: this.skipped, stats: [...this.stats], champion: this.champion, evolver: this.evolver.save() }; }

  pause() { if (this.state === 'running') { this.state = 'paused'; this.onUpdate(); } }
  resume() { if (this.state === 'paused') { this.state = 'running'; if (!this.pending) this.runGeneration(); this.onUpdate(); } }
  stop() { this.state = 'stopped'; this.pending = null; this.job++; this.stopWorkers(); this.onUpdate(); }
  /** Forget all results: they belong to a project that is no longer open. */
  reset() { this.stop(); this.state = 'idle'; this.gen = 0; this.stats = []; this.champion = null; this.lastGeneration = []; this.error = ''; this.onUpdate(); }
  /** Finish the current generation as soon as there is a result; brains that did not run rank below all others. */
  skip() { if (this.pending) { this.skipRequested = true; this.completeIfDone(); } }

  /** A worker or its engine failed to load (e.g. file:// pages block module workers): redo this generation on the main thread. */
  private workerFailed() {
    if (!this.useWorkers) return;
    this.useWorkers = false; this.stopWorkers();
    if (this.pending) { const job = ++this.job; this.pending.results.fill(null); this.pending.left = this.pending.results.length; this.evalOnMainThread(job, 0, this.pending.seedBase, this.jitter()); }
  }

  private stopWorkers() { for (const w of this.workers) w.terminate(); this.workers = []; }

  /** All brains of a generation run under the same conditions: with a random start or noisy sensors, luck would otherwise pick the winner. */
  private seedBase() { return this.cfg.randomizeSpawn ? this.cfg.seed * 100003 + this.gen * 7919 : this.cfg.seed * 100003; }
  /** The generations meet conditions that differ too much to compare their scores: an easy one would keep its winner for good. The brains that are kept run
   *  again in the newest generation, so its best has beaten them under the same conditions. */
  get unlike() { return this.cfg.randomizeSpawn && ((this.cfg.attempts ?? 1) > 1 || differing(this.project).length > 0); }
  private jitter() { return spawnJitter(this.project.agents.find(x => x.id === this.cfg.agentId)!, this.cfg); }

  private runGeneration() {
    if (this.state !== 'running') return;
    if (this.limit > 0 && this.gen >= this.limit) { this.state = 'finished'; this.stopWorkers(); this.onUpdate(); return; }
    const pop = this.evolver.population, job = ++this.job, seedBase = this.seedBase(), jitter = this.jitter();
    this.pending = { results: new Array(pop.length).fill(null), left: pop.length, seedBase, t0: performance.now() };
    if (this.useWorkers && this.workers.length) {
      const chunk = Math.ceil(pop.length / this.workers.length);
      this.workers.forEach((w, i) => {
        const part = pop.slice(i * chunk, (i + 1) * chunk);
        if (part.length) w.postMessage({ type: 'eval', job, offset: i * chunk, genomes: part, agentId: this.cfg.agentId, seed: seedBase, jitter, attempts: this.cfg.attempts });
      });
    } else this.evalOnMainThread(job, 0, seedBase, jitter);
  }

  private async evalOnMainThread(job: number, i: number, seedBase: number, jitter: number) {
    await initPhysics();
    const pop = this.evolver.population, t0 = performance.now();
    while (i < pop.length && performance.now() - t0 < 30) { // ~30 ms slices keep the UI responsive
      if (job !== this.job || !this.pending) return;
      this.pending.results[i] = evaluate(this.project, this.cfg.agentId, pop[i], seedBase, jitter, this.cfg.attempts); this.pending.left--; i++;
    }
    if (this.completeIfDone()) return;
    setTimeout(() => this.evalOnMainThread(job, i, seedBase, jitter), 0);
  }

  private onWorker(m: { type: string; job: number; offset: number; results: EpisodeResult[]; message: string }) {
    if (m.type === 'no-engine') { this.workerFailed(); return; }
    if (m.job !== this.job || !this.pending) return;
    if (m.type === 'error') { this.state = 'error'; this.error = m.message; this.stopWorkers(); this.onUpdate(); return; }
    m.results.forEach((r, k) => { this.pending!.results[m.offset + k] = r; this.pending!.left--; });
    this.completeIfDone();
  }

  private completeIfDone(): boolean {
    const p = this.pending;
    if (!p || (p.left > 0 && !(this.skipRequested && p.left < p.results.length))) return false; // skipping waits for one result, so that a tested brain wins
    this.skipRequested = false; if (p.left > 0) this.skipped = true;
    this.pending = null; this.job++;
    const run = this.evolver.population.map((genome, i) => ({ genome, result: p.results[i] })).filter((x): x is { genome: Genome; result: EpisodeResult } => !!x.result);
    const results = run.map(x => x.result), scores = results.map(r => r.fitness), worst = Math.min(...scores), below = worst - (Math.max(...scores) - worst) * 0.01 - 1e-6;
    this.lastGeneration = run.map(x => ({ genome: cloneGenome(x.genome), result: x.result, seed: p.seedBase }));
    const bestIdx = results.reduce((b, r, i) => (r.fitness > results[b].fitness ? i : b), 0);
    // where conditions differ, the champion runs again in every generation: only one that ended has compared it with the others
    if (!this.champion || !this.cfg.preserveChampion || (this.unlike ? !p.left : results[bestIdx].fitness > this.champion.result.fitness)) this.champion = this.lastGeneration[bestIdx];
    this.stats.push(this.summarize(results, bestIdx, performance.now() - p.t0));
    this.gen++;
    this.evolver.tell(p.results.map(r => r?.fitness ?? (this.cfg.learner! > 1 ? -Infinity : below)));
    this.onUpdate();
    if (this.state === 'running') setTimeout(() => this.runGeneration(), 0);
    return true;
  }

  private summarize(results: EpisodeResult[], bestIdx: number, ms: number): GenerationStats {
    const f = results.map(r => r.fitness).sort((a, b) => a - b), n = f.length;
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    const breakdown: Record<string, number> = {}, failures: Record<string, number> = {}, won: Record<string, number> = {};
    for (const r of results) { for (const [k, v] of Object.entries(r.breakdown)) breakdown[k] = (breakdown[k] ?? 0) + v / n; failures[r.outcome] = (failures[r.outcome] ?? 0) + 1; if (r.success) won[r.outcome] = (won[r.outcome] ?? 0) + 1; }
    const hist = new Array(10).fill(0), lo = f[0], hi = f[n - 1];
    for (const x of f) hist[Math.min(9, Math.floor(((x - lo) / (hi - lo || 1)) * 10))]++;
    const colMean = (key: 'actionActivity' | 'sensorActivity') => { const len = Math.max(0, ...results.map(r => r[key].length)); return Array.from({ length: len }, (_, i) => mean(results.map(r => r[key][i] ?? 0))); };
    return {
      gen: this.gen, best: f[n - 1], avg: mean(f), worst: f[0], median: n % 2 ? f[(n - 1) / 2] : (f[n / 2 - 1] + f[n / 2]) / 2,
      survival: results.filter(r => r.survived).length / n, completion: results.filter(r => r.success).length / n,
      avgDuration: mean(results.map(r => r.duration)), diversity: this.evolver.diversity, species: this.evolver.species,
      mutationRate: this.cfg.mutationRate, mutationAmount: this.evolver.strength, breakdown, bestBreakdown: { ...results[bestIdx].breakdown }, failures, won, histogram: hist,
      actionActivity: colMean('actionActivity'), sensorActivity: colMean('sensorActivity'), ms,
    };
  }

  get workerCount() { return this.useWorkers ? this.workers.length : 0; }
  get algorithmLabel() { return this.evolver?.label ?? ''; }
}
