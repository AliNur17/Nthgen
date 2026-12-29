// The saved training runs of the open project. A change to one is written at once; it is no edit of the project, so undo leaves runs alone.
import { store } from './Store';
import type { Project, SavedRun } from '../model/types';
import { dropRun, keepRun, projectOf } from '../persistence/RunStorage';
import { evaluate, spawnJitter } from '../training/Episode';
import { initPhysics, SIMULATION } from '../physics/Sim';
import { misfit } from '../training/NeuralNetwork';
import { brainShape } from '../agents/AgentIO';

/** Deleted since the project was opened; these can be brought back. */
let deleted: SavedRun[] = [];
export const deletedRuns = () => deleted;
export const forgetDeletedRuns = () => { deleted = []; };

/** The run is stored with the project, or belongs to a project that was never saved: then Save is needed to keep it. */
async function done(p: Project, safe: boolean) {
  if (store.project.id === p.id) { if (!safe || store.savedAt === undefined) store.markUnsaved(); store.emit('project'); }
  return safe && store.savedAt !== undefined;
}
const write = async (run: SavedRun) => { const p = store.project; run.changed = Date.now(); return done(p, await keepRun(p.id, run)); };

/** Add a run, or bring a deleted one back. False when the project still has to be saved to keep it. */
export async function addRun(run: SavedRun) {
  deleted = deleted.filter(r => r !== run);
  store.project.runs = [...store.project.runs, run].sort((a, b) => a.created - b.created);
  return write(run);
}
export function renameRun(run: SavedRun, name: string) { run.name = name; return write(run); }
export async function deleteRun(run: SavedRun) {
  const p = store.project;
  p.runs = p.runs.filter(r => r !== run); deleted.push(run);
  return done(p, await dropRun(p.id, run.id));
}

export const simulationOf = (r: { simulation?: number }) => r.simulation ?? 1;
/** The project a run was trained in, as it was then; null for runs of older versions. */
export const projectOfRun = (r: SavedRun) => projectOf(store.project.id, r);
export const agentOfRun = (p: Project, r: SavedRun) => p.agents.find(a => a.id === (r.config.agentId ?? p.training.agentId)) ?? p.agents[0];
/** Seed of the champion's episode. Older runs did not store it; they get the first one of their training. */
export const championSeed = (r: SavedRun) => r.championSeed ?? r.config.seed * 100003;

/** Score a run's champion with the simulation as it is now, in the project it was trained in if that is known. */
export async function scoreAgain(run: SavedRun) {
  if (!run.champion) throw new Error('This run has no champion brain to score.');
  const p = (await projectOfRun(run)) ?? store.project, a = agentOfRun(p, run);
  if (!a) throw new Error('There is no agent to score the brain with.');
  const shape = brainShape(a), bad = misfit(run.champion, shape.inputs, shape.outputs);
  if (bad?.fatal) throw new Error(`This run cannot be scored again: ${bad.text}`);
  await initPhysics();
  const { fitness } = evaluate(p, a.id, run.champion, championSeed(run), spawnJitter(a, run.config));
  run.again = [...(run.again ?? []).filter(s => s.simulation !== SIMULATION), { simulation: SIMULATION, fitness, at: Date.now() }];
  await write(run);
  return fitness;
}
