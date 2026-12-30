// Headless evaluation of one genome: the unit of work shipped to training workers.
import type { AgentDef, Project, TrainingConfig } from '../model/types';
import { Sim } from '../physics/Sim';
import type { Genome } from './NeuralNetwork';

export interface EpisodeResult {
  fitness: number; outcome: string; success: boolean; survived: boolean; duration: number;
  breakdown: Record<string, number>; actionActivity: number[]; sensorActivity: number[];
}

/** How far the starting pose varies in training. */
export const spawnJitter = (a: AgentDef, cfg: TrainingConfig) => a.spawn.jitter || (cfg.randomizeSpawn ? 0.25 : 0);

const NEXT = 104729; // from the seed of one attempt to that of the next
/** One brain, tried as often as the training says, each time under other random conditions. The first attempt has the given seed. */
export function evaluate(project: Project, agentId: string | null, g: Genome, seed: number, jitter: number, attempts = 1): EpisodeResult {
  const tries = Array.from({ length: attempts }, (_, k) => attempt(project, agentId, g, seed + k * NEXT, jitter)), n = tries.length; if (n === 1) return tries[0];
  const mean = (of: (r: EpisodeResult) => number) => tries.reduce((s, r) => s + of(r), 0) / n, most = (of: (r: EpisodeResult) => boolean) => tries.filter(of).length * 2 > n, success = most(r => r.success);
  // it ended the way most attempts with the same result did
  const like = tries.filter(r => r.success === success).map(r => r.outcome), often = (o: string) => like.filter(x => x === o).length;
  return {
    fitness: mean(r => r.fitness), success, survived: most(r => r.survived), duration: mean(r => r.duration), outcome: like.reduce((a, b) => (often(b) > often(a) ? b : a)),
    breakdown: Object.fromEntries([...new Set(tries.flatMap(r => Object.keys(r.breakdown)))].map(k => [k, mean(r => r.breakdown[k] ?? 0)])),
    actionActivity: tries[0].actionActivity.map((_, i) => mean(r => r.actionActivity[i])), sensorActivity: tries[0].sensorActivity.map((_, i) => mean(r => r.sensorActivity[i])),
  };
}

function attempt(project: Project, agentId: string | null, g: Genome, seed: number, jitter: number): EpisodeResult {
  const sim = new Sim(project, agentId, g, { seed, jitter });
  const act = new Array(sim.actionLabels.length).fill(0), sen = new Array(sim.sensorLabels.length).fill(0);
  try {
    while (!sim.done) {
      sim.step();
      sim.actionValues.forEach((v, i) => (act[i] += Math.abs(v)));
      sim.sensorValues.forEach((v, i) => (sen[i] += Math.abs(v)));
    }
    const n = Math.max(1, sim.steps);
    return { fitness: Number.isFinite(sim.reward) ? sim.reward : -1e6, outcome: sim.outcome, success: sim.success, survived: sim.survived, duration: sim.t, breakdown: { ...sim.breakdown }, actionActivity: act.map(x => x / n), sensorActivity: sen.map(x => x / n) };
  } finally { sim.dispose(); }
}
