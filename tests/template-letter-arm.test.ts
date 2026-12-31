// The arm that stands letters up: three hinges and a gripper, letters that lie any way up, and a lying one that is stood up through
// nothing but the arm's own four controls.
import { beforeAll, describe, expect, it } from 'vitest';
import { setupIssues } from '../src/agents/Setup';
import type { Project } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, Sim } from '../src/physics/Sim';
import { letterArm } from '../src/templates/letter-arm';
import { clamp } from '../src/util/math';
import { play } from './scenes';

beforeAll(() => initPhysics());

const build = () => letterArm.build(letterArm.name), DEG = Math.PI / 180;
const joint = (p: Project, name: string) => p.agents[0].joints.find(j => j.name === name)!, letters = (p: Project) => p.objects.filter(o => o.team === 'Letters');

it('is an ordinary project that is ready to train, with three hinges and a gripper on the forearm', () => {
  const p = build(), a = p.agents[0]; expect(deserialize(serialize(p))).toEqual(p);
  for (const use of ['preview', 'train'] as const) expect(setupIssues(p, a, use)).toEqual([]);
  const chain = ['Base', 'Shoulder', 'Elbow'].map(n => joint(p, n)); expect(chain.map(j => j.maxAngle - j.minAngle)).toEqual([360, 180, 150]);
  chain.forEach((j, i) => i && expect(j.parentId).toBe(chain[i - 1].id));
  const grip = joint(p, 'Gripper'); expect([grip.parentId, grip.controlMode]).toEqual([chain[2].id, 'stiff']); // bolted on: it cannot turn
  const rest = a.joints.filter(j => j.parentId && j !== grip && !chain.includes(j)); expect(rest.map(j => [j.name, j.parentId])).toEqual([['Left finger', grip.id], ['Right finger', grip.id]]);
  expect(a.joints.every(j => j.kind === 'hinge')).toBe(true); // nothing slides or telescopes
});

it('the letters fall any way up, and lie differently in every attempt', () => {
  const p = build(), ups = [1, 2, 3, 4, 5, 6].map(seed => play(p, 2, s => letters(p).map(o => s.leastUpright(o.id)), { sim: { seed } })).flat();
  expect(ups.filter(u => u < 0.9).length).toBeGreaterThan(12); expect(new Set(ups.map(u => u.toFixed(6))).size).toBeGreaterThan(6);
});

describe('standing a letter up', () => {
  /** Grips the first letter, which lies on its back with its top away from the arm, carries it outward until it is upright, and lets go. The others stand already. */
  function stand(open = false) {
    const p = build(), [first, ...others] = letters(p), at = 0.25; for (const o of [first, ...others]) { delete o.vary; o.transform.r = [0, 0, 0]; } first.transform.p = [at, 0.03, 0]; first.transform.r = [-90, 0, -90];
    const s = new Sim(p, null, null, { episodeSeconds: 20 }), H = 0.24, A = 0.42, B = 0.41; let from = [0, 0.3, 0.3, 1], i = 0, low = 1;
    const way = [[2, at, 0.2, 1], [3.5, at, 0.03, 1], [4.5, at, 0.03, -1], [6, at + 0.1, 0.25, -1], [9, 0.74, 0.16, -1], [11, 0.765, 0.085, -1], [12.5, 0.765, 0.085, -1], [13.5, 0.765, 0.085, 1], [15, 0.72, 0.3, 1], [20, 0.5, 0.4, 1]];
    const go = (name: string, want: number, scale: number) => clamp(((want - s.jointAngle(joint(p, name).id)) * DEG) / scale, -1, 1);
    try {
      while (!s.done) {
        while (i < way.length - 1 && s.t > way[i][0]) from = way[i++];
        const k = clamp((s.t - from[0]) / (way[i][0] - from[0]), 0, 1), [, r, y, grip] = way[i].map((x, n) => from[n] + (x - from[n]) * k), d = Math.min(Math.hypot(r, y - H), 0.829);
        const shoulder = (Math.atan2(y - H, r) + Math.acos((d * d + A * A - B * B) / (2 * d * A))) / DEG, elbow = Math.acos((A * A + B * B - d * d) / (2 * A * B)) / DEG - 180;
        s.manualActions = [go('Base', 0, 0.3), go('Shoulder', shoulder, 0.25), go('Elbow', elbow, 0.35), open ? 1 : grip]; s.step();
        if (s.t > 1 && s.t < 3) low = Math.min(low, s.leastUpright(first.id));
      }
      return { low, outcome: s.outcome, success: s.success, up: s.leastUpright(first.id), met: p.rewards.filter(x => s.met.has(x.id)).map(x => x.name) };
    } finally { s.dispose(); }
  }
  it('can be done with the three hinges and the gripper, and ends the attempt when every letter stands', () => {
    const r = stand(); expect(Math.abs(r.low)).toBeLessThan(0.05); expect(r).toMatchObject({ success: true, outcome: 'Every letter stands' }); expect(r.up).toBeGreaterThan(0.99619); expect(r.met).toContain('Grips Letter 1');
  });
  it('does not happen by itself when the gripper never closes', () => { expect(stand(true).success).toBe(false); });
});
