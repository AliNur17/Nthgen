// The ramp flip: success is within reach of the wheels and thrusters it has, and nothing but the flip and the landing counts.
import { beforeAll, describe, expect, it } from 'vitest';
import { setupIssues } from '../src/agents/Setup';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, Sim } from '../src/physics/Sim';
import { rampFlip } from '../src/templates/ramp-flip';
import type { Project } from '../src/model/types';
import { clamp, quat } from '../src/util/math';

beforeAll(() => initPhysics());

type Drive = (s: Sim) => [wheels: number, nose: number, tail: number];
const build = () => rampFlip.build(rampFlip.name);
/** One attempt under conditions of its own. */
function attempt(p: Project, seed: number, drive: Drive, each?: (s: Sim) => void) {
  const s = new Sim(p, null, null, { seed });
  try { while (!s.done) { s.manualActions = drive(s); s.step(); each?.(s); } return { outcome: s.outcome, success: s.success, met: p.rewards.filter(r => s.met.has(r.id)).map(r => r.name), x: s.rootPos()[0], t: s.t }; } finally { s.dispose(); }
}
/** Full speed, and from the edge on a turn that is braked in time: the fastest from which the thrusters can still stop it. */
function stunt(p: Project): Drive {
  let last = 0, turns = 0, down = false; const edge = p.objects.find(o => o.name === 'Ramp edge')!, brake = 18; // rad/s²
  return s => {
    const q = s.bodyQuat(null), up = quat.rotate(q, [0, 1, 0]), pitch = Math.atan2(quat.rotate(q, [1, 0, 0])[1], up[1]), end = s.placed(edge).tf.p[0] + edge.primitive!.size[0] / 2;
    if (pitch - last > Math.PI) turns--; else if (last - pitch > Math.PI) turns++; last = pitch;
    down ||= turns < 0 && s.standing() > 0; if (down || s.rootPos()[0] < end - 0.55) return [1, 0, 0];
    const left = pitch + (turns + 1) * 2 * Math.PI, w = quat.rotate(quat.inv(q), s.bodySpin(null))[2], u = clamp((-Math.sign(left) * Math.min(11, Math.sqrt(2 * brake * Math.abs(left))) - w) * 1.5, -1, 1);
    return [1, u, -u];
  };
}
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

it('is an ordinary project that is ready to train', () => {
  const p = build();
  expect(deserialize(serialize(p))).toEqual(p);
  for (const use of ['preview', 'train'] as const) expect(setupIssues(p, p.agents[0], use)).toEqual([]);
});

describe('the flip', () => {
  it('can be done: by hand, most attempts under different conditions succeed, stage by stage', () => {
    const p = build(), runs = SEEDS.map(seed => attempt(p, seed, stunt(p))), won = runs.filter(r => r.success);
    expect(won.length, runs.map(r => r.outcome).join()).toBeGreaterThanOrEqual(SEEDS.length / 2);
    for (const r of won) { expect(r.outcome).toBe('Landed on its wheels'); expect(r.met).toEqual(['At the ramp edge', 'Full turn in the air', 'Landed on its wheels']); }
  });

  it('is not done by standing still, by driving, or by the thrusters alone', () => {
    const p = build(), tries: Record<string, Drive> = {
      still: () => [0, 0, 0], drive: () => [1, 0, 0], slowly: () => [0.4, 0, 0], back: () => [-1, 0, 0],
      push: () => [1, 1, 1], lift: () => [0, 1, 1], tumble: () => [0, 1, -1], roll: () => [0, -1, 1], rock: s => [0, Math.sin(s.t * 6), -Math.sin(s.t * 6)],
    };
    for (const [name, drive] of Object.entries(tries)) for (const seed of [1, 2]) { const r = attempt(p, seed, drive); expect(r.success, name).toBe(false); expect(r.met, name).not.toContain('Full turn in the air'); }
  });

  it('needs the ramp: beside it a turn does not count', () => {
    const p = build(); p.agents[0].spawn.p[2] = 5; let high = 0;
    for (const seed of [1, 2]) expect(attempt(p, seed, stunt(p), s => { high = Math.max(high, s.rootPos()[1]); }).met).toEqual([]);
    expect(high).toBeLessThan(1);
    // even a whole turn high in the air does not count for a car that was not at the edge
    p.agents[0].spawn.p = [0, 8, 5]; let turned = 0;
    const r = attempt(p, 1, () => [0, 1, -1], s => { turned += quat.rotate(quat.inv(s.bodyQuat(null)), s.bodySpin(null))[2] * s.dt; });
    expect(turned).toBeGreaterThan(0.9 * 2 * Math.PI); expect(r).toMatchObject({ met: ['Crashed'], success: false });
  });

  it('ends as a failure when the body touches the ground', () => {
    const p = build(); p.agents[0].spawn.r = [180, 0, 0];
    expect(attempt(p, 1, () => [0, 0, 0])).toMatchObject({ outcome: 'Crashed', success: false });
  });

  it('cannot be flown: both thrusters together do not carry the car', () => {
    const p = build(); let high = 0; attempt(p, 1, () => [0, 1, 1], s => { high = Math.max(high, s.rootPos()[1]); });
    expect(high).toBeLessThan(0.45);
  });

  it('differs from attempt to attempt: the start, and place, turn and grip of the ramp', () => {
    const p = build(), at = (seed: number) => { const s = new Sim(p, null, null, { seed }); try { const o = s.placed(p.objects.find(x => x.name === 'Ramp')!); return [...s.spawnP, ...o.tf.p, ...o.tf.q]; } finally { s.dispose(); } };
    const a = at(1), b = at(2); for (const i of [0, 2, 3, 7]) expect(a[i], String(i)).not.toBe(b[i]);
    expect(at(1)).toEqual(a);
  });
});
