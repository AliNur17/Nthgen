// Whether the task of the template can be done with its own joints and motors, and only by doing it.
import { beforeAll, describe, expect, it } from 'vitest';
import { setupIssues } from '../src/agents/Setup';
import type { Project, Vec3 } from '../src/model/types';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, Sim } from '../src/physics/Sim';
import { templateById } from '../src/templates/templates';

beforeAll(async () => { await initPhysics(); });

const make = () => templateById('pick-and-lift').build('Pick');
const block = (p: Project) => p.objects.find(o => o.name === 'Orange block')!;
const DEG = 180 / Math.PI;
/** What the three arm actions have to put out to bring the gripper to a place, seen from the shoulder: a speed for as long as a joint is not there. */
function reach(p: Project, sim: Sim, [x, y, z]: Vec3): number[] {
  const [, shoulder, elbow, lift] = p.agents[0].joints, E = elbow.position, G = lift.position, L1 = Math.hypot(E[0], E[2]), L2 = Math.hypot(G[0] - E[0], G[2] - E[2]), d = Math.min(L1 + L2 - 1e-6, Math.hypot(x, z));
  const upper = Math.atan2(z, x) - Math.acos((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)), fore = Math.atan2(z - L1 * Math.sin(upper), x - L1 * Math.cos(upper));
  const s = (Math.atan2(E[2], E[0]) - upper) * DEG, e = (Math.atan2(G[2] - E[2], G[0] - E[0]) - fore) * DEG - s;
  return [[shoulder, s / DEG / 6], [elbow, e / DEG / 6], [lift, y - G[1]]].map(([j, v], i) => { const joint = j as typeof lift, now = sim.jointAngle(joint.id) / (i < 2 ? DEG * 6 : 1); return Math.max(-1, Math.min(1, (8 * ((v as number) - now)) / p.agents[0].actions[i].scale)); });
}
/** Lowers the open gripper over the block, closes it and rises; with `keep` it lets go that long after it began to rise, once, and starts again. */
function pick(p: Project, seed: number, keep = Infinity, rise = 0.35) {
  const s = new Sim(p, null, null, { seed, jitter: p.agents[0].spawn.jitter }), t = block(p);
  let from = 0, at = s.placeOf(t), most = 0;
  while (!s.done) {
    const k = s.t - from; if (k > 2.3 + keep) { from = s.t; keep = Infinity; continue; }
    if (k < 1.2) at = s.placeOf(t);
    const y = k < 0.8 ? 0.25 : k < 1.6 ? 0.25 - (k - 0.8) * 0.2625 : k < 2.3 ? 0.04 : 0.04 + Math.min(1, k - 2.3) * rise;
    s.manualActions = [...reach(p, s, [at[0] - s.spawnP[0], y - s.spawnP[1], at[2] - s.spawnP[2]]), k > 1.9 ? 1 : -1];
    s.step(); most = Math.max(most, s.placeOf(t)[1]);
  }
  const out = { success: s.success, outcome: s.outcome, t: s.t, most, breakdown: s.breakdown }; s.dispose(); return out;
}

describe('Pick and lift', () => {
  it('is an ordinary project without faults', () => {
    const p = make();
    expect(deserialize(serialize(p))).toEqual(JSON.parse(serialize(p)));
    for (const use of ['preview', 'train'] as const) expect(setupIssues(p, p.agents[0], use)).toEqual([]);
  });
  it('puts the blocks somewhere else in every attempt', () => {
    const p = make(), at = [1, 2, 3, 4, 5, 6].map(seed => { const s = new Sim(p, null, null, { seed }), x = p.objects.filter(o => o.vary).map(o => s.placeOf(o)); s.dispose(); return x; });
    for (const k of [0, 2]) { const xs = at.map(a => a[0][k]); expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.08); }
    expect(new Set(at.map(a => a[3][0])).size).toBe(6);
  });
  it('can be done from every place of the block, by lowering, closing and rising', () => {
    const p = make(), got = [11, 12, 13, 14, 15, 16, 17, 18].map(seed => pick(p, seed));
    expect(got.map(g => g.outcome)).toEqual(got.map(() => 'Held up'));
  });
  it('goes on after a drop, and counts the next try', () => {
    const s = pick(make(), 11, 1); // lets go in the air before a second has passed at the top
    expect(s.success).toBe(true); expect(s.t).toBeGreaterThan(6);
  });
  it('is not met by resting, by holding too low, or by a block that flies', () => {
    const p = make(), still = new Sim(p, null, null, { seed: 3 }).run(); expect(still.outcome).toBe('Timed out'); still.dispose();
    const low = pick(p, 11, Infinity, 0.2); expect(low.most).toBeGreaterThan(0.15); expect(low.success).toBe(false);
    p.settings.gravity = 0; const s = new Sim(p, null, null, { seed: 3 }), b = s.envBodies.get(block(p).id)!; b.setLinvel({ x: 0, y: 0.2, z: 0.3 }, true);
    s.run(); expect(s.placeOf(block(p))[1]).toBeGreaterThan(0.4); expect(s.success).toBe(false); s.dispose();
  });
});
