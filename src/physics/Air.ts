// The air: wind that differs from place to place and from moment to moment, and dust. It depends only on the project and the
// seed of the attempt, so that training, replays, sensors and the picture all meet the same air.
import type { Project, SensorDef, Vec3 } from '../model/types';
import { quat, v3, type Rng } from '../util/math';
import type { Sim, ZoneRt } from './Sim';

export type AirField = (at: Vec3, t: number) => { wind: Vec3; dust: number };

/** null: still and clear everywhere, and nothing is worked out. */
export function airField(_p: Project, _zones: readonly ZoneRt[], _seed: number): AirField | null { return null; }

/** The push of the air on the bodies of an agent, and on loose objects when the simulation has them. */
export function pushAir(_sim: Sim, _air: AirField) {}

/** How far a ray gets before the dust ends it. */
export function sight(_air: AirField, _from: Vec3, _dir: Vec3, range: number, _t: number, _r: Rng): number { return range; }

/** Standard deviation that dust adds to what a sensor measures; 0 for those that do not look at a distance. */
export const dustNoise = (_air: AirField, _type: SensorDef['type'], _at: Vec3, _t: number): number => 0;

/** Air velocity minus the body's own, in the body's own axes, m/s. */
export function airflow(sim: Sim, jointId: string | null): Vec3 {
  const p = sim.bodyPos(jointId), wind = sim.air ? sim.air(p, sim.t).wind : ([0, 0, 0] as Vec3);
  return quat.rotate(quat.inv(sim.bodyQuat(jointId)), v3.sub(wind, sim.bodyVel(jointId)));
}
