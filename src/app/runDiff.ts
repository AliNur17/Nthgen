// What was different between training runs: their settings, and the projects they were trained in.
import type { AgentDef, GenerationStats, Project, TrainingConfig } from '../model/types';
import { words } from '../persistence/check';
import { takingPart } from '../agents/AgentIO';
import { teamsOf } from '../agents/Setup';

/** A run to compare. `project` is null when no copy of it was kept. */
export interface Compared { config: TrainingConfig; simulation?: number; project: Project | null }
/** One thing that is not the same in all runs, with its value in each. */
export interface Difference { what: string; values: string[] }

const ALGORITHMS = { ga: 'Genetic algorithm', es: 'Evolution strategy', neat: 'NEAT-style', rl: 'Reinforcement learning' };
const LABELS: Record<string, string> = { value: 'weight', solverIterations: 'physics quality', physicsHz: 'physics rate',
  hold: 'hold time', ends: 'ends the attempt', take: 'takes it out', after: 'only after', change: 'pays for changes', local: 'body’s own axes', joins: 'joins the run', move: 'place' };
const label = (k: string) => LABELS[k] ?? words(k).replace(/ ids?$/, '');
/** These say nothing about how a run goes. */
const SKIP = new Set(['id', 'name', 'meta', 'color', 'material', 'locked', 'debug', 'collection', 'emitter', 'light', 'savedBrain', 'track']);
const GROUPS: Record<string, string> = { spawn: 'start', vary: 'varying' };
const OPAQUE = '\0'; // marks a value too long to show; what differs is then called version A, B, …

interface Fact { what: string; value: string; /** What is compared: a thing that was only given another name is still the same thing. */ raw: string; /** Key of the thing this belongs to. */ of?: string }
type Facts = Map<string, Fact>;

function show(v: unknown, names: Map<string, string>): string {
  if (v === null || v === '') return 'none';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'number') return String(+v.toFixed(4));
  if (typeof v === 'string') return names.get(v) ?? v;
  if (Array.isArray(v) && v.length < 9 && v.every(x => typeof x === 'number' || typeof x === 'string')) return v.map(x => show(x, names)).join(', ') || 'none';
  return OPAQUE + JSON.stringify(v);
}
const raw = (v: unknown) => (v === null || v === '' || typeof v === 'boolean' ? show(v, new Map()) : JSON.stringify(v));
const fact = (what: string, v: unknown, names = new Map<string, string>(), of?: string): Fact => ({ what, value: show(v, names), raw: raw(v), of });

function training(c: TrainingConfig, simulation: number, agent?: string): Facts {
  const out: Facts = new Map(), add = (key: string, what: string, value: unknown) => out.set(key, fact(what, value));
  add('algorithm', 'Algorithm', ALGORITHMS[c.algorithm]);
  if (agent) add('agent', 'Agent', agent);
  add('population', 'Population', c.populationSize); add('generations', 'Generations', c.generations || 'until stopped'); add('episode', 'Episode length', `${c.episodeSeconds} s`);
  // the evolution strategy reads the same two numbers in another way, and has no use for the rest
  add('rate', c.algorithm === 'es' ? 'Learning rate' : 'Mutation rate', c.mutationRate); add('amount', c.algorithm === 'es' ? 'Noise (σ)' : 'Mutation amount', c.mutationAmount);
  if (c.algorithm !== 'es') { add('crossover', 'Crossover', c.crossover); add('elitism', 'Elitism', c.elitism); }
  if (c.algorithm === 'ga') add('selection', 'Selection', c.selection);
  add('seed', 'Random seed', c.seed); add('keep', 'Keep champion', c.preserveChampion); add('spawn', 'New conditions each generation', c.randomizeSpawn); add('attempts', 'Attempts per brain', c.attempts ?? 1);
  add('simulation', 'Simulation', `version ${simulation}`);
  add('learner', 'Way of breeding', (c.learner ?? 1) < 2 ? 'version 1, always equally strong changes' : `version ${c.learner}, changes follow the results`);
  return out; // the number of workers changes only how long it takes
}

function setup(p: Project, agentId: string | null): Facts {
  const out: Facts = new Map(), a = p.agents.find(x => x.id === agentId) ?? p.agents[0];
  const names = new Map<string, string>();
  for (const t of teamsOf(p)) names.set(`team:${t}`, `Team ${t}`);
  for (const list of [p.objects, p.agents, p.rewards, p.animation.ranges, ...p.agents.flatMap(x => [x.joints, x.parts, x.sensors, x.actions])]) for (const x of list) names.set(x.id, x.name);
  const fields = (key: string, what: string, v: object, of?: string, prefix = '') => {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined || SKIP.has(k)) continue;
      const nested = x !== null && typeof x === 'object' && !Array.isArray(x) && k !== 'mesh', name = prefix ? `${prefix} ${label(k)}` : label(k);
      if (nested) fields(`${key}/${k}`, what, x, of, GROUPS[k] ?? ''); else out.set(`${key}/${k}`, fact(`${what}: ${name}`, x, names, of));
    }
  };
  const things = (kind: string, list: { id: string; name: string }[], owner?: AgentDef) => { for (const x of list) { const key = `${kind}/${x.id}`, what = `${kind} “${x.name}”${owner ? ` of “${owner.name}”` : ''}`; out.set(key, fact(what, 'there', names, owner && `Agent/${owner.id}`)); fields(key, what, x, key); } };
  const { gravity, physicsHz, solverIterations, groundFriction, ground, air } = p.settings;
  for (const [what, v] of [['Gravity', gravity], ['Physics rate', physicsHz], ['Physics quality', solverIterations], ['Ground plane', ground], ['Ground friction', groundFriction]] as const) out.set(what, fact(what, v));
  if (air) fields('Air', 'Air', air);
  things('Rule', p.rewards);
  if (a) {
    const { joints, parts, sensors, actions, visible: _, joins: __, ...rest } = a;
    out.set('start', fact('Starts from', a.savedBrain ? a.savedBrain.conns.map(c => [c.from, c.to, c.w, c.on]) : 'random brains'));
    fields('Agent', 'Agent', rest);
    things('Joint', joints); things('Body', parts); things('Sensor', sensors); things('Action', actions);
  }
  // agents that join the run are part of what the brain has to deal with
  if (a) for (const g of takingPart(p, a)) {
    const { joints, parts, sensors, actions, visible: _, ...rest } = g, key = `Agent/${g.id}`; things('Agent', [rest]);
    if (g.joins === 'brain') out.set(`${key}/brain`, fact(`Agent “${g.name}”: brain`, g.savedBrain ? g.savedBrain.conns.map(c => [c.from, c.to, c.w, c.on]) : 'none', names, key));
    if (g.joins !== 'still') things('Sensor', sensors, g);
    things('Joint', joints, g); things('Body', parts, g); things('Action', actions, g);
  }
  things('Object', p.objects.filter(o => !['light', 'emitter', 'camera'].includes(o.type)));
  if (p.animation.tracks.length) out.set('Animation', fact('Animation', [p.animation.fps, p.animation.tracks, p.animation.ranges]));
  return out;
}

/** Everything that is not the same in all these runs. Projects are compared only between runs that have a copy of theirs. */
export function differences(runs: Compared[]): Difference[] {
  const agent = (r: Compared) => r.project?.agents.find(a => a.id === r.config.agentId)?.name;
  const several = new Set(runs.map(r => r.config.agentId)).size > 1;
  const compare = (facts: (Facts | null)[]) => {
    const keys = new Set(facts.flatMap(f => (f ? [...f.keys()] : []))), out: Difference[] = [];
    for (const key of keys) {
      const got = facts.map(f => f?.get(key)), first = got.find(x => x)!, known = facts.map((f, i) => ({ f, x: got[i] })).filter(k => k.f);
      if (first.of && known.some(k => !k.f!.has(first.of!))) continue; // the thing itself is missing in one: that is said once
      const onOff = got.some(x => x?.value === 'on' || x?.value === 'off'), gone = got.some(x => x?.value === 'there') ? 'not there' : onOff ? 'off' : 'none';
      const values = facts.map((f, i) => (!f ? 'not known' : got[i]?.value ?? gone));
      if (new Set(got.flatMap((x, i) => (facts[i] ? [x?.raw ?? gone] : []))).size < 2) continue;
      const versions = [...new Set(values.filter(v => v.startsWith(OPAQUE)))];
      const what = [...new Set(got.flatMap(x => (x ? [x.what] : [])))];
      out.push({ what: first.of || what.length > 2 ? first.what : what.join(' / '), values: values.map(v => (v.startsWith(OPAQUE) ? (key === 'start' ? 'saved brain ' : 'version ') + String.fromCharCode(65 + versions.indexOf(v)) : v)) });
    }
    return out;
  };
  return [...compare(runs.map(r => training(r.config, r.simulation ?? 1, several ? agent(r) ?? 'another agent' : undefined))), ...compare(runs.map(r => r.project && setup(r.project, r.config.agentId)))];
}

/** The first generation, counted from 1, in which two runs scored differently; 0 when they agree as far as both go. */
export function partAt(a: GenerationStats[], b: GenerationStats[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i].best !== b[i].best || a[i].avg !== b[i].avg || a[i].worst !== b[i].worst) return i + 1;
  return 0;
}
