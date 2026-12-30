// The air: wind that differs from place to place and from moment to moment, and dust. It depends only on the project and the
// seed of the attempt, so that training, replays, sensors and the picture all meet the same air.
import RAPIER from '@dimforge/rapier3d-compat';
import type { AirProps, BodyPart, Project, SensorDef, Vec3 } from '../model/types';
import { quat, rng, v3, type Quat, type Rng } from '../util/math';
import { activeAt, frameAt } from '../animation/Timeline';
import { bounds } from '../geometry/MeshData';
import { isShown, zoneGap } from '../scene/SceneUtil';
import type { Sim, ZoneRt } from './Sim';

/** `color` is that of the dust. */
export type AirField = (at: Vec3, t: number) => { wind: Vec3; dust: number; color: string };

/** Half the density of air times the drag of a box. */
const DRAG = 0.6;
/** Meters over which the air of a zone fades into the air around it, so that no body is hit by a wall of wind. */
const EDGE = 0.3;
/** How far a ray gets on average where the dust is 1, in meters. */
export const DUST_REACH = 10;
/** What dust of 1 adds to the values of a sensor that looks at a distance. */
const DUST_NOISE = 0.1;
const FAR = new Set<SensorDef['type']>(['position', 'velocity', 'targetDistance', 'objectProximity', 'relativePosition']);
const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** null: still and clear everywhere, and nothing is worked out. */
export function airField(p: Project, zones: readonly ZoneRt[], seed: number): AirField | null {
  const make = currents(seed), an = p.animation, world = p.settings.air && { air: p.settings.air, waves: make(p.settings.air) };
  const own = zones.filter(z => z.o.zone!.role === 'air' && z.o.zone!.air && isShown(p, z.o)).reverse().map(z => ({ // the last in the list counts first
    o: z.o, tf: z.tf, air: z.o.zone!.air!, waves: make(z.o.zone!.air!), timed: !!z.o.rangeId || an.tracks.some(t => t.target === `obj:${z.o.id}:active`),
    reach: ['box', 'sphere'].includes(z.o.zone!.shape) ? v3.len(z.tf.s) / 2 + EDGE : Infinity, // nothing farther from its middle is in it
  }));
  if (!world && !own.length) return null;
  let place: Vec3 = [NaN, 0, 0], when = 0, last: ReturnType<AirField>; // the rays and sensors of one body all ask for the same place
  return (at, t) => {
    if (t === when && at[0] === place[0] && at[1] === place[1] && at[2] === place[2]) return last;
    const wind: Vec3 = [0, 0, 0]; let left = 1, dust = 0, color = '';
    const add = ({ air, waves }: { air: AirProps; waves: Wave[] }, share: number) => {
      blow(wind, air.wind, waves, at, t, share); dust += air.dust * share; left -= share;
      if (air.dust > 0) color ||= air.color;
    };
    for (const z of own) {
      if (left <= 0) break;
      if (v3.dist(at, z.tf.p) > z.reach) continue;
      const near = 1 - zoneGap(z.o.zone!, z.tf, at) / EDGE;
      if (near > 0 && (!z.timed || activeAt(p, z.o, frameAt(an, t)))) add(z, left * near);
    }
    if (world && left > 0) add(world, left);
    place = [at[0], at[1], at[2]]; when = t; return (last = { wind, dust, color });
  };
}

/** One part of the changing wind: `to` at its strongest, along `k` (radians per meter) and time (`w`, radians per second). */
interface Wave { to: Vec3; k: Vec3; w: number; at: number }
/** Gusts and eddies are sums of sine waves that travel through space. Every seed has its own. */
function currents(seed: number) {
  const r = rng(seed ^ 0x6a09e667);
  const any = (flat: boolean) => ({ dir: v3.norm([r.gauss(), flat ? 0 : r.gauss(), r.gauss()]), at: r.range(0, 2 * Math.PI) }), gusts = [any(true), any(true)], eddies = AXES.map(() => [any(false), any(false), any(false)]);
  return (a: AirProps): Wave[] => {
    const along = v3.len(a.wind) ? v3.norm(a.wind) : AXES[0], half = Math.PI / a.scale; // half a wave is as long as the scale: that far apart, the wind has nothing in common
    return [
      // the second gust is out of step with the first, so that none is like the one before; both together reach the full strength
      ...gusts.map(({ dir, at }, i) => ({ to: v3.mul(along, a.gust * [0.65, 0.35][i]), k: v3.mul(dir, half), w: 2 * Math.PI / a.period * [1, 1.618][i], at })),
      // three eddies in each direction, with the turbulence as their standard deviation; the wind carries them along, and they change on their way
      ...eddies.flatMap((three, axis) => three.map(({ dir, at }, i) => {
        const k = v3.mul(dir, half * [0.7, 1.1, 1.7][i]), d = v3.dot(k, a.wind), own = v3.len(k) * a.turbulence;
        return { to: v3.mul(AXES[axis], a.turbulence * Math.sqrt(2 / 3)), k, w: d < 0 ? d - own : d + own, at };
      })),
    ].filter(x => v3.len(x.to) > 0);
  };
}
function blow(out: Vec3, steady: Vec3, waves: Wave[], p: Vec3, t: number, share: number) {
  let [x, y, z] = steady;
  for (const { to, k, w, at } of waves) { const s = Math.sin(k[0] * p[0] + k[1] * p[1] + k[2] * p[2] - w * t + at); x += to[0] * s; y += to[1] * s; z += to[2] * s; }
  out[0] += x * share; out[1] += y * share; out[2] += z * share;
}

/** The middle of a collider and half its size, in its own axes. */
function boxOf(c: RAPIER.Collider): { mid: Vec3; half: Vec3 } {
  const e = c.halfExtents(), r = c.radius(), h = c.halfHeight();
  if (e) return { mid: [0, 0, 0], half: [e.x, e.y, e.z] };
  if (r) return { mid: [0, 0, 0], half: [r, h === undefined ? r : c.shapeType() === RAPIER.ShapeType.Capsule ? h + r : h, r] };
  const V = c.vertices(), b = bounds(Array.from({ length: V.length / 3 }, (_, i): Vec3 => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]]));
  return { mid: v3.mul(v3.add(b.min, b.max), 0.5), half: v3.mul(v3.sub(b.max, b.min), 0.5) };
}

/** The area a body turns to the air along each of its own axes: that of its shapes, but no more than one box around them all, as some stand behind others. */
function areasOf(b: RAPIER.RigidBody, parts: BodyPart[]): Vec3 {
  const sum: Vec3 = [0, 0, 0], lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < b.numColliders(); i++) {
    if (parts[i]?.aero) continue; // its plate has a force of its own
    const c = b.collider(i), { mid, half: [x, y, z] } = boxOf(c), t = c.translationWrtParent()!, r = c.rotationWrtParent()!, q: Quat = [r.x, r.y, r.z, r.w];
    const m = v3.add([t.x, t.y, t.z], quat.rotate(q, mid)), side = AXES.map(a => quat.rotate(q, a));
    for (let k = 0; k < 3; k++) {
      const [a, b, c] = side.map(s => Math.abs(s[k])), reach = a * x + b * y + c * z;
      sum[k] += 4 * (a * y * z + b * x * z + c * x * y); lo[k] = Math.min(lo[k], m[k] - reach); hi[k] = Math.max(hi[k], m[k] + reach);
    }
  }
  const s = v3.sub(hi, lo);
  return [Math.min(sum[0], s[1] * s[2]), Math.min(sum[1], s[0] * s[2]), Math.min(sum[2], s[0] * s[1])];
}
/** `held`: the strongest push the body has been at rest under. */
const known = new WeakMap<RAPIER.RigidBody, { area: Vec3; mass: number; held: number }>();

function push(b: RAPIER.RigidBody, parts: () => BodyPart[], air: AirField, t: number, dt: number) {
  let k = known.get(b); if (!k) known.set(b, (k = { area: areasOf(b, parts()), mass: b.mass(), held: 0 }));
  const { area, mass } = k, p = b.translation(), r = b.rotation(), v = b.linvel(), q: Quat = [r.x, r.y, r.z, r.w], { wind, dust } = air([p.x, p.y, p.z], t);
  const thick = DRAG * (1 + 0.3 * dust) * dt / mass;
  const f = quat.rotate(q, quat.rotate(quat.inv(q), v3.sub(wind, [v.x, v.y, v.z])).map((s, i) => {
    const c = thick * area[i] * Math.abs(s); return (mass / dt) * s * c / (1 + c); // at most what takes the body to the speed of the air in this step
  }) as Vec3);
  // a push never keeps a body awake: what stays in place under it falls asleep, which saves most of its cost, until a stronger one comes
  const size = v3.len(f), asleep = b.isSleeping();
  if (asleep && size <= 1.1 * k.held) return;
  k.held = Math.hypot(v.x, v.y, v.z) > 0.1 ? 0 : Math.max(k.held, size);
  b.addForce({ x: f[0], y: f[1], z: f[2] }, asleep);
}

/** The push of the air on the bodies of all agents and on loose objects. */
export function pushAir(sim: Sim, air: AirField) {
  const moves = (b: RAPIER.RigidBody) => b.isDynamic() && b.isEnabled();
  for (const s of [sim, ...sim.others]) for (const [id, b] of s.bodies) if (moves(b)) push(b, () => s.agent.parts.filter(pt => pt.jointId === id), air, sim.t, sim.dt);
  for (const b of sim.envBodies.values()) {
    b.resetForces(false); // a force stays until it is taken back, and nobody else does it for objects
    if (moves(b) && !(b.isSleeping() && sim.steps % 8)) push(b, () => [], air, sim.t, sim.dt); // now and then is enough to see whether to wake one
  }
}

/** How far a ray gets before the dust ends it. A number is only drawn where there is dust. */
export function sight(air: AirField, from: Vec3, _dir: Vec3, range: number, t: number, r: Rng): number {
  // shortcut: the dust where the ray starts counts for all of its way; sample along the way when dust begins right in front of a sensor
  const { dust } = air(from, t);
  return dust > 0 ? Math.min(range, -DUST_REACH / dust * Math.log(1 - r.next())) : range;
}

/** The standard deviation of the noise that dust adds to a sensor, in the units of `SensorDef.noise`. */
export const dustNoise = (air: AirField, type: SensorDef['type'], at: Vec3, t: number) => (FAR.has(type) ? DUST_NOISE * air(at, t).dust : 0);

/** The air that a body feels: that of the wind minus its own movement, in its own axes, m/s. */
export function airflow(sim: Sim, jointId: string | null): Vec3 {
  const wind: Vec3 = sim.air ? sim.air(sim.bodyPos(jointId), sim.t).wind : [0, 0, 0];
  return quat.rotate(quat.inv(sim.bodyQuat(jointId)), v3.sub(wind, sim.bodyVel(jointId)));
}
