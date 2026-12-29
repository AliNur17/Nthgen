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

export function evaluate(project: Project, agentId: string | null, g: Genome, seed: number, jitter: number): EpisodeResult {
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
