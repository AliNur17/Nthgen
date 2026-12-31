// The ramp roll: a driver that only uses the car's own nine controls can do it, and it cannot be done without the fans or the gas.
import { beforeAll, describe, expect, it } from 'vitest';
import { setupIssues } from '../src/agents/Setup';
import type { Project, Vec3 } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, Sim } from '../src/physics/Sim';
import { roadsterLoop } from '../src/templates/roadster-loop';
import { clamp, quat } from '../src/util/math';

beforeAll(() => initPhysics());

const build = () => roadsterLoop.build(roadsterLoop.name);
/** The output that opens a valve this far (-1 to 1), past its dead zone. */
const valve = (u: number) => (Math.abs(u) < 0.01 ? 0 : Math.sign(u) * (0.4 + 0.6 * Math.min(1, Math.abs(u))));
/** Drives up the middle, lets go at the top, rolls and levels the car with its corner thrusters and brakes the fall with them. */
function attempt(p: Project, seed: number, brake = true) {
  const s = new Sim(p, null, null, { seed }); let off = -1;
  try {
    while (!s.done) {
      const q = s.bodyQuat(null), at = s.rootPos(), v = s.bodyVel(null), w = quat.rotate(quat.inv(q), s.bodySpin(null)), [fwd, up, side] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map(a => quat.rotate(q, a));
      if (off < 0 && at[1] > 15 && at[0] < 0.4) off = s.t;
      if (off < 0) s.manualActions = [0.86, clamp(at[2] * 0.25 + fwd[2] * 3, -1, 1), 1, 0, 0, 0, 0, 0, 0];
      else {
        const roll = clamp(Math.atan2(side[1], up[1]) * 5 - w[0] * 2.6, -4, 4) / 20, pitch = up[1] > 0 ? clamp(-Math.asin(clamp(fwd[1], -1, 1)) * 4 - w[2] * 2, -4, 4) / 14 : clamp(-w[2] * 2, -4, 4) / 14;
        const lift = s.t - off < 0.12 ? 0.3 : brake && up[1] > 0.6 ? clamp((-v[1] - (Math.sqrt(18 * Math.max(0, at[1] - 0.6)) + 0.8) * 0.85) * 0.8, 0, 1) : 0;
        const slide = up[1] > 0.9 && at[1] > 1 ? clamp(-(v[2] + at[2] * 0.5) * side[2] * 0.6, -1, 1) : 0;
        s.manualActions = [0, 0, -1, ...[lift + pitch - roll, lift + pitch + roll, lift - pitch - roll, lift - pitch + roll, slide, slide].map(valve)];
      }
      s.step();
    }
    return { outcome: s.outcome, success: s.success, met: p.rewards.filter(r => s.met.has(r.id)).length, gas: s.propellantLeft() };
  } finally { s.dispose(); }
}

it('is an ordinary project that is ready to train', () => {
  const p = build();
  expect(deserialize(serialize(p))).toEqual(p);
  for (const use of ['preview', 'train'] as const) expect(setupIssues(p, p.agents[0], use)).toEqual([]);
});

describe('the stunt', () => {
  it('can be driven by hand from different starts, stage by stage', () => {
    for (const seed of [1, 2, 3]) { const r = attempt(build(), seed); expect(r).toMatchObject({ success: true, met: 5 }); expect(r.gas).toBeGreaterThan(0.05); expect(r.gas).toBeLessThan(0.6); }
  });
  it('needs the fans to hang from the ramp, the gas to roll, and the brake to stay whole', () => {
    const weak = build(); weak.agents[0].actions.find(a => a.type === 'suction')!.maxForce = 14000; expect(attempt(weak, 1).met).toBe(0);
    const dry = build(); for (const a of dry.agents[0].actions) if (a.type === 'thrust') a.propellant = 100; expect(attempt(dry, 1)).toMatchObject({ success: false, met: 2 });
    expect(attempt(build(), 1, false)).toMatchObject({ outcome: 'Wrecked', success: false });
  });
});
