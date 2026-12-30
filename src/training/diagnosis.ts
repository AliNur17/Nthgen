// What a training shows, in plain words: how the episodes ended, whether the population learns, what outweighs the rest, and what never paid.
import type { AgentDef, GenerationStats, Project, RewardType } from '../model/types';
import { IDLE, goalsOf, unguided, winningRules } from '../agents/Setup';
import { payNames } from '../physics/Sim';

export interface Finding { level: 'good' | 'info' | 'warn'; text: string }

const ENDED: Record<string, string> = {
  'Timed out': 'ran until the time was up', 'Reached goal': 'reached the goal', 'Fell over': 'fell over', 'Hit hazard': 'hit a hazard', 'Left boundary': 'left the boundary',
  'Physics instability': 'were stopped because the physics became unstable', 'Invalid action': 'were stopped because the brain gave no usable number',
};
/** The rule that gave its name to an end, for the words only. */
const endedBy = (p: Project, what: string) => { const names = payNames(p); return p.rewards.find(r => r.enabled && r.ends && (r.type === 'condition' || r.type === 'contact') && names.get(r.id) === what); };
/** How the attempts that ended like this went: with success, until the time was up, or with a failure. A rule can have any name, so the text does not tell; only runs without `won` had no other success than the goal. */
export function ending(g: Pick<GenerationStats, 'failures' | 'won'>, what: string): 'success' | 'time' | 'failure' {
  const won = g.won ? (g.won[what] ?? 0) : what === 'Reached goal' ? g.failures[what] : 0;
  return won * 2 > g.failures[what] ? 'success' : what === 'Timed out' ? 'time' : 'failure';
}
/** Good when it stays at nothing. */
const MISHAPS: RewardType[] = ['hazardTouch', 'boundaryLeave', 'collisionCount'];
const ENOUGH = 5; // generations before "never" means something
const PATIENCE = 15; // generations without progress before it is called a standstill; a longer training gets a third of its length
const MOST = 4; // findings; more are not read

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const n = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
const size = (g: GenerationStats) => Object.values(g.failures).reduce((s, x) => s + x, 0);
/** All agents of a generation scored the same, but for rounding. Smaller differences than this are still enough to rank by. */
const same = (g: GenerationStats) => g.best - g.worst <= 1e-3 * Math.max(Math.abs(g.best), Math.abs(g.worst)) + 1e-9;

/** How a row of scores went: the mean of its later half against its earlier half. It counts as a rise or fall when it is three
 *  times what the ups and downs, from one generation to the next or within the later half, would give by chance, and visible on
 *  the scale of the training. */
export function trend(xs: number[], scale: number): { way: -1 | 0 | 1; from: number; to: number } {
  const h = Math.floor(xs.length / 2), from = mean(xs.slice(0, h)), to = mean(xs.slice(-h)), steps = xs.slice(1).map((x, i) => x - xs[i]);
  const spread = mean(xs.slice(-h).map(x => (x - to) ** 2)) * (h / (h - 1)), chance = Math.sqrt(Math.max(mean(steps.map(d => d * d)) / 2, spread) * (2 / h)), d = to - from;
  return { way: h < 3 || Math.abs(d) <= Math.max(3 * chance, 0.05 * scale) ? 0 : d > 0 ? 1 : -1, from, to };
}

/** Whether the population learns: at most one finding, and none as long as the results do not say. */
function progress(stats: GenerationStats[], p: Project, a: AgentDef | undefined): (Finding & { is: 'equal' | 'learning' | 'solved' | 'stalled' }) | null {
  const N = stats.length, last = stats[N - 1], pop = size(last), s2 = (v: number) => v.toFixed(2).replace('-', '−'), lost = a && unguided(p, a);
  if (!last.completion && stats.every(same) && stats.reduce((s, g) => s + size(g), 0) >= 20) {
    const paid = Object.keys(last.breakdown).filter(k => last.breakdown[k]);
    return { is: 'equal', level: 'warn', text: `All ${pop} agents scored the same${N > 1 ? ` in each of ${N} generations` : ''}, so there is nothing to select by: which brains go on is a draw of lots. ${
      lost ? `“${lost.zone.name}” pays only on arrival. Add a rule that pays for getting nearer to it, such as Target distance.`
        : paid.length ? `${list(paid.map(k => `“${k}”`))} ${paid.length > 1 ? 'pay' : 'pays'} every agent alike. Add a rule that pays more the better an agent does.` : 'Nothing was paid at all. Look in a preview whether the agent moves, and pay for a first small step.'}` };
  }
  const best = stats.map(g => g.best), avg = stats.map(g => g.avg), scale = Math.max(...best) - Math.min(...avg), w = Math.min(20, N), up = trend(best.slice(-w), scale), all = trend(avg.slice(-w), scale);
  if (best.slice(-w).filter((x, i, row) => i > 0 && x > Math.max(...row.slice(0, i)) + 0.01 * scale).length < 2) up.way = 0; // the best is kept, so one lucky jump would look like a rise for a long time
  const wait = Math.max(PATIENCE, Math.ceil(N / 3)), before = best.slice(0, -wait), stands = before.length >= ENOUGH && Math.max(...best.slice(-wait)) - Math.max(...before) <= 0.02 * scale && trend(avg.slice(-wait), scale).way < 1;
  if (!stands && all.way > 0) return { is: 'learning', level: 'good', text: `The population is learning: over the last ${w} generations the average rose from ${s2(all.from)} to ${s2(all.to)}${up.way > 0 ? `, and the best from ${s2(up.from)} to ${s2(up.to)}` : ''}.` };
  if (!stands && up.way > 0 && p.training.algorithm === 'es') return { is: 'learning', level: 'info', text: `The best score rose from ${s2(up.from)} to ${s2(up.to)} over the last ${w} generations. The average says little here: an evolution strategy tries changes in every direction around one brain, and most of them score lower.` };
  if (!stands && up.way > 0 && all.way === 0) return { is: 'learning', level: 'info', text: `The best score rose from ${s2(up.from)} to ${s2(up.to)} over the last ${w} generations, but the average has not followed yet: a few brains found something, and most changes to them still make it worse.` };
  if (!stands) return null;
  const still = `for ${wait} generations: the best stays at ${s2(Math.max(...best.slice(-wait)))} and the average near ${s2(mean(avg.slice(-wait)))}.`;
  if (mean(stats.slice(-ENOUGH).map(g => g.completion)) >= 0.5) return { is: 'solved', level: 'good', text: `Most agents ${winningRules(p).length ? 'succeed' : 'reach the goal'}, and nothing has improved ${still} The task is learned; more training will change little.` };
  const goal = a && goalsOf(p, a)[0], senses = a?.sensors.some(s => s.enabled && ['targetDistance', 'relativePosition', 'raycast', 'position', 'objectProximity'].includes(s.type));
  return { is: 'stalled', level: 'warn', text: `No progress ${still} ${
    lost ? `No rule pays for getting nearer to “${lost.zone.name}”. Add one, such as Target distance.`
      : goal && !last.completion && !senses ? `The brain has no sensor that tells it where “${goal.zone.name}” is. Add Target distance as a sensor.`
        : pop < 30 ? `A population of ${pop} is small: more brains try more in each generation.` : 'More of the same will hardly help: train again with another random seed, or change what is paid or sensed.'}` };
}

/** What the results up to and including the last given generation show. `p` is the project they were trained in. */
export function diagnose(stats: GenerationStats[], p: Project, episodeSeconds = p.training.episodeSeconds): Finding[] {
  const g = stats[stats.length - 1], out: Finding[] = []; if (!g) return out;
  const add = (level: Finding['level'], text: string) => { out.push({ level, text }); };
  const a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0], names = payNames(p);

  const ends = Object.entries(g.failures).sort((x, y) => y[1] - x[1]), total = ends.reduce((s, e) => s + e[1], 0);
  if (total) {
    const [what, count] = ends[0], share = count / total, how = ending(g, what), by = endedBy(p, what);
    const tip = share < 0.5 || by ? '' : what === 'Fell over' ? ' Pay for staying upright, or allow a larger tilt in the failure conditions.'
      : what === 'Left boundary' && !a?.sensors.some(s => s.enabled && s.type === 'boundaryProximity') ? ' It has no sensor that notices the edge: add Boundary proximity.'
        : what === 'Physics instability' ? ' Raise the physics rate, or make very light bodies heavier.' : '';
    add(how === 'success' ? 'good' : how === 'failure' && share >= 0.5 ? 'warn' : 'info', `${count === total ? `All ${total}` : `${count} of ${total}`} ${by ? `met “${what}”, which ends an attempt` : ENDED[what] ?? `ended with “${what}”`}. An episode lasted ${g.avgDuration.toFixed(1)} of ${episodeSeconds} s on average.${tip}`);
  }

  const state = progress(stats, p, a); if (state) add(state.level, state.text);

  // what each rule and zone gave: names are unique within a project
  const zones = p.objects.filter(o => o.zone), goals = zones.filter(o => ['goal', 'finish'].includes(o.zone!.role)), wins = winningRules(p);
  const pays = [...p.rewards.filter(r => r.enabled && r.value > 0 && !MISHAPS.includes(r.type) && r.type !== 'energy'), ...zones.filter(o => o.zone!.value > 0 && ['goal', 'finish', 'reward', 'path'].includes(o.zone!.role))].map(x => names.get(x.id)!);
  const paid = Object.entries(g.breakdown).filter(e => Number.isFinite(e[1])), plus = paid.reduce((s, e) => s + Math.max(0, e[1]), 0), worst = paid.reduce((m, e) => (e[1] < m[1] ? e : m), ['', 0] as [string, number]);
  const meant = p.rewards.find(r => names.get(r.id) === worst[0]), away = meant && meant.value > 0 && (meant.type === 'targetDistance' || meant.type === 'velocity' || meant.type === 'pathProgress');
  if (-worst[1] > Math.max(plus, 0.05)) add('warn', away ? `“${worst[0]}” is below zero, at ${n(worst[1])} per episode on average: most agents move the wrong way.` : `“${worst[0]}” takes away more than everything else gives: ${n(worst[1])} against ${n(plus)} per episode. The best way to score may be to do as little as possible.`);

  const idle = new Set(p.rewards.filter(r => IDLE.includes(r.type) && !r.after).map(r => names.get(r.id)!)), best = Object.entries(g.bestBreakdown), up = best.reduce((s, e) => s + Math.max(0, e[1]), 0);
  const free = best.filter(e => idle.has(e[0]) && e[1] > 0).sort((x, y) => y[1] - x[1]), share = up > 0 ? free.reduce((s, e) => s + e[1], 0) / up : 0;
  if (share >= 0.8 && pays.some(x => !idle.has(x))) add('info', `${Math.round(share * 100)} % of what the best agent earned came from ${list(free.map(e => `“${e[0]}”`))}, which also pays an agent that stands still. Give the rules for what it should do more weight.`);

  // what never happened, once there were enough generations to say so; the first finding may have said it already
  if (stats.length < ENOUGH || state?.is === 'equal') return out.slice(0, MOST);
  const missed = goals.length + wins.length > 0 && stats.every(s => !s.completion), quote = (xs: string[]) => list(xs.map(x => `“${x}”`)), have = (xs: string[]) => (xs.length > 1 ? 'have' : 'has');
  const arrive = new Set([...goals, ...wins, ...p.rewards.filter(r => r.type === 'goalEnter' || r.type === 'completionTime')].map(x => names.get(x.id)!)), never = pays.filter(x => !stats.some(s => s.breakdown[x] || s.bestBreakdown[x]));
  const due = missed ? never.filter(x => arrive.has(x)) : [], waits = new Set(p.rewards.filter(r => never.includes(names.get(r.after ?? '') ?? '')).map(r => names.get(r.id)!)), rest = never.filter(x => !due.includes(x) && !waits.has(x)); // a later stage cannot pay before the earlier one has
  if (missed) add(state?.is === 'learning' ? 'info' : 'warn', `No agent has ${wins.length ? 'succeeded' : 'reached the goal'} in ${stats.length} generations${due.length ? `, so ${quote(due)} ${have(due)} not paid yet` : ''}.`);
  if (rest.length) add('warn', `${quote(rest)} ${have(rest)} not paid once in ${stats.length} generations, so ${rest.length > 1 ? 'they teach' : 'it teaches'} nothing yet.`);
  return out.slice(0, MOST);
}
