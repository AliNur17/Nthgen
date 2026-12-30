// The air: wind that differs from place to place and from moment to moment, and dust. It depends only on the project and the
// seed of the attempt, so that training, replays, sensors and the picture all meet the same air.
import type { Project, Vec3 } from '../model/types';
import type { Rng } from '../util/math';
import type { Sim, ZoneRt } from './Sim';

export type AirField = (at: Vec3, t: number) => { wind: Vec3; dust: number };

/** null: still and clear everywhere, and nothing is worked out. */
export function airField(_p: Project, _zones: readonly ZoneRt[], _seed: number): AirField | null { return null; }

/** The push of the air on the bodies of an agent, and on loose objects when the simulation has them. */
export function pushAir(_sim: Sim, _air: AirField) {}

/** How far a ray gets before the dust ends it. */
export function sight(_air: AirField, _from: Vec3, _dir: Vec3, range: number, _t: number, _r: Rng): number { return range; }
