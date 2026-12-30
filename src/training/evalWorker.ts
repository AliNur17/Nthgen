// Web Worker: evaluates batches of genomes. The genetic algorithm stays on the main thread.
import { initPhysics } from '../physics/Sim';
import { evaluate } from './Episode';
import type { Project } from '../model/types';
import type { Genome } from './NeuralNetwork';

let project: Project | null = null;

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try { await initPhysics(); } catch { (self as unknown as Worker).postMessage({ type: 'no-engine' }); return; } // the page has its engine already and takes over
  try {
    if (m.type === 'project') { project = m.project; return; }
    if (m.type === 'eval' && project) {
      const results = (m.genomes as Genome[]).map(g => evaluate(project!, m.agentId, g, m.seed, m.jitter, m.attempts));
      (self as unknown as Worker).postMessage({ type: 'results', job: m.job, offset: m.offset, results });
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: 'error', job: m.job, message: (err as Error).message });
  }
};
