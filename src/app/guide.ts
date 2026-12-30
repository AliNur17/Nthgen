// Which getting-started step to suggest where. Plain data, so it can be tested; App.ts words and draws it.
// And how learning by evolution is explained, in one place, so that every panel says the same.
import type { AppMode } from '../model/types';

/** What happens in a generation. True for every algorithm on offer: they differ in how the good brains are varied. */
export const GENERATION = 'Each generation, every brain tries the task for one episode and gets a score. The best brain is kept, the next generation is made of changed copies of the good ones, and it starts again.';
/** The same for the evolution strategy, which has one brain in the middle instead of many parents. */
export const GENERATION_ES = 'Each generation, every brain tries the task for one episode and gets a score. All of them are changed copies of one brain in the middle, which then moves toward the best ones. The best brain found so far is kept, and it starts again.';
/** Why there is chance in it, and what gives it a direction. */
export const CHANCE = 'The changes are random, but what stays is not: the scores decide. So the rewards must tell a better try from a worse one, also before anyone reaches the goal.';
/** Why the chart shows both lines. */
export const CURVES = 'Best shows how far the training has come, average what the population as a whole has learned. If only the best rises, a single brain is ahead; when the average follows, the others have learned it too.';
/** For the evolution strategy, whose average is that of a cloud around one brain. */
export const CURVES_ES = 'Best shows how far the training has come. The average stays lower: it counts every change that was only tried, in all directions around the brain in the middle.';

/** The mode each checklist step is done in, in the order the workflow runs. */
const STEPS: [step: string, modes: AppMode[]][] = [
  ['agent', ['build', 'rig']], ['objective', ['build']], ['changeObject', ['build']],
  ['preview', ['experiment']], ['reward', ['experiment']], ['training', ['train']],
];
const ORDER: AppMode[] = ['project', 'build', 'rig', 'animate', 'experiment', 'train', 'analyze'];

/** The next open step for this mode, else the first one further on. Never sends anyone back to an earlier mode. */
export function nextStep(mode: AppMode, checklist: Record<string, boolean>): string | null {
  const open = STEPS.filter(([k]) => checklist[k] === false), at = ORDER.indexOf(mode);
  return (open.find(([, m]) => m.includes(mode)) ?? open.find(([, m]) => m.every(x => ORDER.indexOf(x) > at)))?.[0] ?? null;
}
