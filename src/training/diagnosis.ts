// What a training shows, in plain words: how the episodes ended, what never paid, and what outweighs the rest.
import type { GenerationStats, Project, RewardType } from '../model/types';
import { payNames } from '../physics/Sim';

export interface Finding { level: 'good' | 'info' | 'warn'; text: string }

const ENDED: Record<string, string> = {
  'Timed out': 'ran until the time was up', 'Reached goal': 'reached the goal', 'Fell over': 'fell over', 'Hit hazard': 'hit a hazard', 'Left boundary': 'left the boundary',
  'Physics instability': 'were stopped because the physics became unstable', 'Invalid action': 'were stopped because the brain gave no usable number',
};
/** Paid for being there, whatever the agent does. */
const IDLE: RewardType[] = ['survival', 'upright', 'stability', 'groundContact'];
/** Good when it stays at nothing. */
const MISHAPS: RewardType[] = ['hazardTouch', 'boundaryLeave', 'collisionCount'];
const ENOUGH = 5; // generations before "never" means something

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const n = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;

/** What the results up to and including the last given generation show. `p` is the project they were trained in. */
export function diagnose(stats: GenerationStats[], p: Project, episodeSeconds = p.training.episodeSeconds): Finding[] {
  const g = stats[stats.length - 1], out: Finding[] = []; if (!g) return out;
  const add = (level: Finding['level'], text: string) => { out.push({ level, text }); };
  const a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0], names = payNames(p);

  const ends = Object.entries(g.failures).sort((x, y) => y[1] - x[1]), total = ends.reduce((s, e) => s + e[1], 0);
  if (total) {
    const [what, count] = ends[0], share = count / total, bad = what !== 'Timed out' && what !== 'Reached goal';
    const tip = share < 0.5 ? '' : what === 'Fell over' ? ' Pay for staying upright, or allow a larger tilt in the failure conditions.'
      : what === 'Left boundary' && !a?.sensors.some(s => s.enabled && s.type === 'boundaryProximity') ? ' It has no sensor that notices the edge: add Boundary proximity.'
        : what === 'Physics instability' ? ' Raise the physics rate, or make very light bodies heavier.' : '';
    add(what === 'Reached goal' ? 'good' : bad && share >= 0.5 ? 'warn' : 'info', `${count === total ? `All ${total}` : `${count} of ${total}`} ${ENDED[what] ?? `ended with “${what}”`}. An episode lasted ${g.avgDuration.toFixed(1)} of ${episodeSeconds} s on average.${tip}`);
  }

  const zones = p.objects.filter(o => o.zone), goal = zones.some(o => ['goal', 'finish'].includes(o.zone!.role));
  if (goal && stats.length >= ENOUGH && stats.every(s => !s.completion)) add('warn', `No agent has reached the goal in ${stats.length} generations.`);

  // what each rule and zone gave: names are unique within a project
  const pays = [...p.rewards.filter(r => r.enabled && r.value > 0 && !MISHAPS.includes(r.type) && r.type !== 'energy'), ...zones.filter(o => o.zone!.value > 0 && ['goal', 'finish', 'reward', 'path'].includes(o.zone!.role))].map(x => names.get(x.id)!);
  const never = pays.filter(x => !stats.some(s => s.breakdown[x] || s.bestBreakdown[x]));
  if (never.length && stats.length >= ENOUGH) add('warn', `${list(never.map(x => `“${x}”`))} ${never.length > 1 ? 'have' : 'has'} not paid once in ${stats.length} generations, so ${never.length > 1 ? 'they teach' : 'it teaches'} nothing yet.`);

  const paid = Object.entries(g.breakdown).filter(e => Number.isFinite(e[1])), plus = paid.reduce((s, e) => s + Math.max(0, e[1]), 0), worst = paid.reduce((m, e) => (e[1] < m[1] ? e : m), ['', 0] as [string, number]);
  const meant = p.rewards.find(r => names.get(r.id) === worst[0]), away = meant && meant.value > 0 && (meant.type === 'targetDistance' || meant.type === 'velocity' || meant.type === 'pathProgress');
  if (-worst[1] > Math.max(plus, 0.05)) add('warn', away ? `“${worst[0]}” is below zero, at ${n(worst[1])} per episode on average: most agents move the wrong way.` : `“${worst[0]}” takes away more than everything else gives: ${n(worst[1])} against ${n(plus)} per episode. The best way to score may be to do as little as possible.`);

  const idle = new Set(p.rewards.filter(r => IDLE.includes(r.type)).map(r => names.get(r.id)!)), best = Object.entries(g.bestBreakdown), up = best.reduce((s, e) => s + Math.max(0, e[1]), 0);
  const free = best.filter(e => idle.has(e[0]) && e[1] > 0).sort((x, y) => y[1] - x[1]), share = up > 0 ? free.reduce((s, e) => s + e[1], 0) / up : 0;
  if (share >= 0.8 && pays.some(x => !idle.has(x))) add('info', `${Math.round(share * 100)} % of what the best agent earned came from ${list(free.map(e => `“${e[0]}”`))}, which also pays an agent that stands still. Give the rules for what it should do more weight.`);
  return out;
}
