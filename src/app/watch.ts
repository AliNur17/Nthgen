// Which agents of a generation are replayed, and when a newer replay takes the place of the one on show.

/** What the Watch row offers. Best next to typical shows whether the whole population learns, or only one lucky agent. */
export type Watched = 'best' | 'typical' | 'all' | 'champion';
interface Scored { result: { fitness: number } }

// shortcut: at most 24 simultaneous sims to stay interactive; raise if rendering gets cheaper
export const AT_ONCE = 24;

/** Best first. Of equal scores the first in the list comes first, as in the choice of the champion. */
export const ranked = <T extends Scored>(generation: readonly T[]): T[] => [...generation].sort((a, b) => b.result.fitness - a.result.fitness);

/** Places in a ranking of n, counted from 0: all of them, or as many as can be shown, evenly spread from the best to the worst. */
export const places = (n: number, max = AT_ONCE) => Array.from({ length: Math.min(n, max) }, (_, i) => (n <= max ? i : Math.round((i * (n - 1)) / (max - 1))));

/** The place of the middle score. Of two in the middle it is the lower one: in a pair, the best is not also the typical one. */
export const middle = (n: number) => Math.floor(n / 2);

/** Real seconds a replay stays on screen before a better one may cut it short: enough to see how the agent moves. */
export const MIN_SHOWN = 4;
/** Only a clear gain cuts a replay short: this share of all the scores have moved since the person chose what to watch.
 *  Otherwise tiny gains, one after the other, would hide how every run ends. The first gain is always clear: it is all there is. */
export const CLEAR_GAIN = 0.05;

export interface OnShow {
  /** The person paused it, looks back in it or steps through it. */
  held: boolean;
  /** All its agents have ended. */
  ended: boolean;
  /** Real seconds it has been running on screen. */
  seconds: number;
  /** What its first agent scored in training. */
  score: number;
  /** The lowest and the highest of these scores since the person chose what to watch. Both, because the best of a generation and the typical one can also get worse. */
  low: number; high: number;
}

/** Whether the replay on show goes on, gives way to a newer one, or plays again. `newer` is the score of the first agent of the newer one, null when there is none. */
export function whatNext(now: OnShow, newer: number | null, training: boolean): 'stay' | 'change' | 'again' {
  if (now.held) return 'stay';
  if (now.ended) return newer !== null ? 'change' : training ? 'again' : 'stay';
  if (newer === null || newer <= now.score || now.seconds < MIN_SHOWN) return 'stay';
  return newer - now.score >= CLEAR_GAIN * (Math.max(now.high, newer) - Math.min(now.low, newer)) ? 'change' : 'stay';
}
