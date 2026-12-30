// Ready-made rules: ordinary rules with a name and a formula that works, to start from and to change.
import { newReward } from '../model/defaults';
import type { AgentDef, Project, RewardRule } from '../model/types';
import { teamsOf } from '../agents/Setup';

const condition = (name: string, value: number, formula: string, more: Partial<RewardRule> = {}): RewardRule => ({ ...newReward('condition', value, name), formula, ...more });
/** What can be lifted, held or taken: the first loose object. The card lets the user choose another. */
const loose = (p: Project) => p.objects.find(o => o.type === 'mesh' && o.physics.body === 'dynamic')?.id ?? null;

export const READY: { name: string; help: string; make: (p: Project, a: AgentDef) => RewardRule[] }[] = [
  { name: 'Object lifted', help: 'Paid once when the target is 10 cm higher than at the start.', make: p => [condition('Object lifted', 2, 'lift > 0.1', { targetId: loose(p) })] },
  { name: 'Object held', help: 'Paid once when two bodies of the agent hold the target, and nothing else touches it, for half a second.', make: p => [condition('Object held', 5, 'held', { targetId: loose(p), hold: 0.5 })] },
  { name: 'Full turn in the air', help: 'Paid once for a whole turn about any axis without touching anything.', make: () => [condition('Full turn in the air', 5, 'max(abs(airTurnX), abs(airTurnY), abs(airTurnZ)) >= 0.95')] },
  { name: 'Landed upright', help: 'Paid once when the agent has been in the air and then stands upright, almost still, for half a second.', make: p => {
    // standing at the start is no landing, so it waits for a rule about the time in the air
    const before = p.rewards.find(r => r.enabled && r.type === 'condition' && /\bair/.test(r.formula)), flight = before ?? condition('In the air', 1, 'air > 0.3');
    return [...(before ? [] : [flight]), condition('Landed upright', 5, '(air == 0) * (upright > 0.9) * (spin < 1)', { hold: 0.5, after: flight.id })];
  } },
  { name: 'Take out by touch', help: 'Paid when the agent touches the target, for each member if that is a team. It then leaves the scene until the attempt ends.', make: (p, a) => {
    const team = teamsOf(p).find(t => t !== a.team);
    return [{ ...newReward('contact', 1, 'Take out'), targetId: team ? `team:${team}` : loose(p), take: true }];
  } },
];
