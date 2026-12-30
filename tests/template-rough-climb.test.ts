// Whether the climb of the template is as steep, stepped and loose as it says, and can be done with its own legs.
import { beforeAll, describe, expect, it } from 'vitest';
import { setupIssues } from '../src/agents/Setup';
import type { Project, SceneObject } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, Sim } from '../src/physics/Sim';
import { templateById } from '../src/templates/templates';
import { quat } from '../src/util/math';

beforeAll(async () => { await initPhysics(); });

const make = () => templateById('rough-climb').build('Climb');
const find = (p: Project, name: string) => p.objects.find(o => o.name === name)!;
const loose = (p: Project) => p.objects.filter(o => o.physics.body === 'dynamic');
const K = { swing: 2.04, hip: 0.213, lift: 1.881, front: 0.402, back: 0.248, lag: 0.433, pitch: -1.63, steerFront: 0.642, steerBack: 2.022 };
/** A trot by the clock, steered by bending the back knee on one side more. Found by trying; no brain and no help from outside. */
function trot(s: Sim) {
  const f = quat.rotate(s.bodyQuat(null), [1, 0, 0]), off = Math.atan2(f[2], f[0]) + 0.4 * s.rootPos()[2], at = (half: number) => (2 * Math.PI * s.t) / 0.36 + half * Math.PI;
  s.manualActions = [...[0, 1].map(half => K.hip + K.swing * Math.sin(at(half))),
    ...[[1, 1, 0], [1, -1, 1], [0, 1, 1], [0, -1, 0]].map(([front, left, half]) => (front ? K.front : K.back) + K.lift * Math.cos(at(half) - K.lag) + (front ? K.pitch : -K.pitch) * f[1] + (front ? K.steerFront : K.steerBack) * left * off)].map(Math.tanh);
}
const start = (p: Project, seed: number) => new Sim(p, null, null, { seed, jitter: p.agents[0].spawn.jitter });
const places = (s: Sim, os: SceneObject[]) => os.map(o => s.placeOf(o)), far = (a: number[][], b: number[][]) => a.map((x, i) => Math.hypot(...x.map((v, k) => v - b[i][k])));

describe('Rough terrain climb', () => {
  it('is an ordinary project without faults', () => {
    const p = make();
    expect(deserialize(serialize(p))).toEqual(JSON.parse(serialize(p)));
    for (const use of ['preview', 'train'] as const) expect(setupIssues(p, p.agents[0], use)).toEqual([]);
  });
  it('rises at least 1.5 m, over two ledges of at least 12 cm', () => {
    const p = make(); p.objects = p.objects.filter(o => !loose(p).includes(o));
    for (const seed of [1, 2, 3, 4]) {
      const s = start(p, seed), top = (x: number, z: number) => 5 - s.world.castRay({ origin: { x, y: 5, z }, dir: { x: 0, y: -1, z: 0 } } as never, 9, true)!.timeOfImpact;
      expect(top(find(p, 'Goal').transform.p[0], 0)).toBeGreaterThanOrEqual(1.5);
      for (const n of [1, 2]) {
        const l = find(p, `Ledge ${n}`), edge = s.placeOf(l)[0] - 0.45;
        for (let z = -1.5; z <= 1.5; z += 0.25) expect(top(edge + 0.02, z) - top(edge - 0.02, z)).toBeGreaterThan(0.12);
      }
      s.dispose();
    }
  });
  it('has stones that lie still until something moves them, and lie elsewhere in every attempt', () => {
    const p = make(), stones = loose(p); p.rewards = []; expect(stones.length).toBe(20); // nothing that ends the attempt of a robot that only stands
    const s = start(p, 5), first = places(s, stones); while (s.t < 3) s.step();
    const rest = places(s, stones); while (s.t < 5) s.step(); expect(Math.max(...far(rest, places(s, stones)))).toBeLessThan(0.03);
    const other = start(p, 6); expect(Math.max(...far(first, places(other, stones)))).toBeGreaterThan(0.05); s.dispose(); other.dispose();
  });
  it('can be climbed by moving the legs, which pushes stones about', () => {
    const p = make(), stones = loose(p);
    const runs = [900000001, 900000014, 900000027, 900000040].map(seed => {
      const s = start(p, seed); let from: number[][] = []; while (!s.done) { trot(s); s.step(); if (s.steps === 120) from = places(s, stones); }
      const out = { outcome: s.outcome, pushed: far(from, places(s, stones)).filter(d => d > 0.05).length }; s.dispose(); return out;
    });
    expect(runs.some(r => r.outcome === 'Reached goal' && r.pushed >= 3)).toBe(true);
  }, 60000);
  it('is not met by standing, or below the goal', () => {
    const p = make(), s = start(p, 3).run(); expect(s.outcome).toBe('Falls behind'); s.dispose();
    const a = p.agents[0], goal = find(p, 'Goal'); a.spawn.p = [goal.transform.p[0], a.spawn.p[1], 3]; goal.transform.p[2] = 3; // on the floor under it
    const low = start(p, 3).run(); expect(low.success).toBe(false); low.dispose();
  });
});
