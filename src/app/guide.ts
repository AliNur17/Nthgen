// Which getting-started step to suggest where. Plain data, so it can be tested; App.ts words and draws it.
import type { AppMode } from '../model/types';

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
