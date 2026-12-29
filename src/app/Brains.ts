// Trained brains as files: out of an agent or a run, and into an agent.
import { store } from './Store';
import { brainShape } from '../agents/AgentIO';
import { brainText, readBrain, unlike, type BrainFile } from '../persistence/BrainFile';
import { downloadText, pickFile } from '../persistence/ProjectStorage';
import { SIMULATION } from '../physics/Sim';
import { cloneGenome, misfit, type Genome } from '../training/NeuralNetwork';
import { toast } from '../ui/dom';

export const fileName = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'brain';

export function exportBrain(g: Genome, about: { name: string; agent: string; simulation?: number; score?: number }) {
  downloadText(`${fileName(about.name)}.brain.json`, brainText(g, { ...about, simulation: about.simulation ?? 1 })); toast(`Exported “${about.name}”.`, 'success', 1800);
}

/** Put the brain of a file into an agent of the open project, or say why it cannot be there. */
export function takeBrain(f: BrainFile, agentId: string) {
  const a = store.project.agents.find(x => x.id === agentId); if (!a) throw new Error('There is no agent to load the brain into.');
  const sh = brainShape(a), bad = misfit(f.brain, sh.inputs, sh.outputs);
  if (bad?.fatal) throw new Error(`“${f.name}” does not fit ${a.name}: ${bad.text} ${unlike(f, sh.inputs, sh.outputs)}`.trim());
  store.commit('Import brain', () => { a.savedBrain = { ...cloneGenome(f.brain), simulation: f.simulation, name: f.name }; });
  const old = f.simulation !== SIMULATION ? ` It learned in simulation ${f.simulation}; this is simulation ${SIMULATION}, so it may score lower until it is trained further.` : '';
  if (bad) toast(`Loaded “${f.name}” into ${a.name}, but it may act differently: ${bad.text}${old}`, 'warn', 8000);
  else toast(`Loaded “${f.name}” into ${a.name}.${old} Previews and new training runs start from it.`, old ? 'warn' : 'success', old ? 8000 : 5000);
}
export async function importBrain(agentId: string) {
  const text = await pickFile('.json,application/json'); if (text === null) return;
  try { takeBrain(readBrain(text), agentId); } catch (e) { toast((e as Error).message, 'error', 9000); }
}
