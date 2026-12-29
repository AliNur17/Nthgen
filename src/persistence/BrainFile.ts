// A trained brain as a file of its own: with its name, what its inputs and outputs are called, and the version of the
// simulation it learned in, so that it can be put into the same body in another project or on another computer.
import type { SerializedGenome } from '../model/types';
import { readGenome } from './check';
import { cloneGenome } from '../training/NeuralNetwork';

const FORMAT = 'nthgen-brain', VERSION = 1;
export interface BrainFile { name: string; agent: string; simulation: number; score?: number; inputs: string[]; outputs: string[]; brain: SerializedGenome }

const labels = (g: SerializedGenome, kind: 'in' | 'out') => g.nodes.filter(n => n.kind === kind).map(n => n.label);
export function brainText(g: SerializedGenome, about: { name: string; agent: string; simulation: number; score?: number }): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, ...about, created: new Date().toISOString(), inputs: labels(g, 'in'), outputs: labels(g, 'out'), brain: cloneGenome(g) }, null, 1);
}

/** Read a brain file, or the exported data of a run, which has its champion in it. */
export function readBrain(text: string): BrainFile {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text); } catch { throw new Error('This is not a brain file: it could not be read.'); }
  if (!raw || typeof raw !== 'object') throw new Error('This is not a brain file.');
  if (Array.isArray(raw.agents) || raw.schemaVersion !== undefined) throw new Error('This is a whole project. Open it with “Import project file…”.');
  if (raw.format === FORMAT && typeof raw.version === 'number' && raw.version > VERSION) throw new Error('This brain was saved by a newer version of Nthgen Lab. Reload the page to get the newest version, then try again.');
  const run = raw.format !== FORMAT, g = readGenome(run ? raw.champion : raw.brain);
  if (!g) throw new Error(run ? 'This is not a brain file.' : 'The brain in this file is damaged.');
  const word = (x: unknown, d: string) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 120) : d), num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  return { name: run ? `${word(raw.name, 'Run')} champion` : word(raw.name, 'Brain'), agent: word(raw.agent, ''), simulation: num(raw.simulation) ?? 1, score: num(raw.score), inputs: labels(g, 'in'), outputs: labels(g, 'out'), brain: cloneGenome(g) };
}

/** Which inputs and outputs are only in the brain, and which only in the agent, in words; empty when both have the same. */
export function unlike(f: BrainFile, inputs: string[], outputs: string[]): string {
  const only = (a: string[], b: string[]) => { const left = [...b]; return a.filter(x => { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); return i < 0; }); };
  const list = (x: string[]) => x.slice(0, 4).map(l => `“${l}”`).join(', ') + (x.length > 4 ? ` and ${x.length - 4} more` : ''), out: string[] = [];
  for (const [what, mine, theirs] of [['inputs', f.inputs, inputs], ['outputs', f.outputs, outputs]] as const) {
    const a = only(mine, theirs), b = only(theirs, mine);
    if (a.length) out.push(`The agent lacks the ${what} ${list(a)}.`);
    if (b.length) out.push(`The brain does not know the ${what} ${list(b)}.`);
  }
  return out.join(' ');
}
