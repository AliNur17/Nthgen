// The two drone templates: one drone and one course in two places. Success is possible, and only by flying there.
import { beforeAll, describe, expect, it } from 'vitest';
import { brainShape } from '../src/agents/AgentIO';
import type { Project } from '../src/model/types';
import { airField } from '../src/physics/Air';
import { initPhysics, Sim } from '../src/physics/Sim';
import { cityWind } from '../src/templates/city-wind';
import { sandstorm } from '../src/templates/sandstorm';
import { evaluate, spawnJitter } from '../src/training/Episode';
import { createMLP } from '../src/training/NeuralNetwork';
import { quat, rng, v3 } from '../src/util/math';

beforeAll(async () => { await initPhysics(); });
const both = [cityWind, sandstorm], SEEDS = [3, 14, 15, 92, 65, 35, 89, 79];

/** What the drone, its course and its training are: the project without what only stands or blows around, and with ids by order. */
function task(p: Project) {
  const ids = new Map<string, number>(), { air: _air, seed: _seed, ...settings } = p.settings, { seed: _s, ...training } = p.training; // each has the random seed that works best for it
  const rules = p.objects.filter(o => o.type !== 'mesh' && o.type !== 'light' && o.zone?.role !== 'air');
  return JSON.parse(JSON.stringify({ settings, rules, agents: p.agents, rewards: p.rewards, animation: p.animation, training, camera: p.editor.camera }), (k, v) => (/^(id|jointId|agentId|targetId|parentId)$/.test(k) && v ? ids.get(v) ?? (ids.set(v, ids.size), ids.size - 1) : k === 'jointIds' ? v.map((x: string) => ids.get(x)) : v));
}

/** A brain without hidden neurons, its weights worked out by hand: hold the height and the middle, stay level against the wind, lean forward up to a speed. */
function byHand(p: Project, pace = 2.5, climb = 0) {
  const a = p.agents[0], s = brainShape(a), g = createMLP(s.inputs, s.outputs, [], s.activation, rng(1)), range = Object.fromEntries(a.sensors.map(x => [x.name, x.range])), label = new Map(g.nodes.map(n => [n.id, n.label]));
  const sim = new Sim(p, a.id, null, { seed: 1, jitter: 0 }), mass = sim.rootBody().mass(); sim.dispose();
  for (const act of a.actions) {
    const [x, , z] = act.mount!, spin = Math.sign(act.reaction!), arm = 4 * x * x, half = (act.max - act.min) / 2, G = range.Turning, S = range.Speed, P = range.Place, W = range['Wind felt'];
    const lean = { x: 1.6 * x / arm, z: 1.6 * z / arm }; // newtons at this rotor for leaning toward +X and +Z
    const w: Record<string, number> = {
      bias: mass * 9.81 / 4 - (act.max + act.min) / 2 * act.maxForce! - lean.x * 1.6 * pace / 9.81 + climb,
      'Tilt and heading.up.x': lean.x, 'Tilt and heading.up.z': lean.z, 'Turning.x': 0.1 * lean.z * G, 'Turning.z': -0.1 * lean.x * G,
      'Speed.vx': lean.x * 1.6 * S / 9.81, 'Speed.vz': lean.z * 2.8 * S / 9.81, 'Place.z': lean.z * 4 * P / 9.81, 'Wind felt.x': lean.x * 0.2 * W / 9.81, 'Wind felt.z': lean.z * 0.25 * W / 9.81,
      'Place.y': -mass * 5 * P / 4, 'Speed.vy': -mass * 3.5 * S / 4, 'Tilt and heading.fwd.z': 0.6 * spin, 'Turning.y': -0.4 * spin * G,
    };
    for (const c of g.conns) if (label.get(c.to) === act.name) { const from = label.get(c.from)!; c.w = (w[from] ?? 0) / act.maxForce! / half; delete w[from]; }
    expect(Object.keys(w)).toEqual([]);
  }
  return g;
}
const fly = (p: Project, g: ReturnType<typeof byHand>) => SEEDS.map(seed => evaluate(p, p.agents[0].id, g, seed, spawnJitter(p.agents[0], p.training)));

it('they are the same task: only the surroundings and the air differ', () => {
  const [city, storm] = both.map(t => t.build('x'));
  expect(task(storm)).toEqual(task(city));
  expect(storm.settings.air).not.toEqual(city.settings.air);
  expect(v3.len(storm.settings.air!.wind)).toBeGreaterThan(v3.len(city.settings.air!.wind)); expect(city.settings.air!.dust).toBe(0); expect(storm.settings.air!.dust).toBeGreaterThan(0.2);
});

it('sand blurs where the drone thinks it is and shortens its rays, but not its sense of balance', () => {
  const [clear, blurred] = both.map(t => {
    const p = t.build('x'), a = p.agents[0], sim = new Sim(p, a.id, byHand(p), { seed: 5, jitter: 0 }), at = (l: string) => sim.sensorLabels.indexOf(l), off = { place: 0, tilt: 0, ray: 0 }; let n = 0;
    for (; n < 240 && !sim.done; n++) {
      sim.step(); const v = sim.sensorValues, up = quat.rotate(sim.bodyQuat(null), [0, 1, 0]), d = sim.rootPos();
      off.place += Math.abs(v[at('Place.z')] * a.sensors.find(s => s.name === 'Place')!.range - d[2]); off.tilt += Math.abs(v[at('Tilt and heading.up.x')] - up[0]);
      for (const r of sim.rays) if (r.hit && v3.dist(r.from, r.to) < 1.2) off.ray++; // nothing solid is that near
    }
    sim.dispose(); return { place: off.place / n, tilt: off.tilt / n, ray: off.ray / n };
  });
  expect(clear.place).toBeLessThan(1e-6); expect(clear.ray).toBe(0);
  expect(blurred.place).toBeGreaterThan(0.03); expect(blurred.ray).toBeGreaterThan(0.05);
  expect(clear.tilt).toBeLessThan(1e-6); expect(blurred.tilt).toBeLessThan(1e-6);
});

describe.each(both)('$name', t => {
  it('has a course of at least 20 m in a corridor of at most 3 by 3 m that ends the attempt', () => {
    const p = t.build('x'), a = p.agents[0], lane = p.objects.find(o => o.zone?.role === 'boundary')!, end = p.objects.find(o => o.zone?.role === 'finish')!;
    expect(end.transform.p[0] - end.transform.s[0] / 2 - a.spawn.p[0] - spawnJitter(a, p.training)).toBeGreaterThanOrEqual(20);
    expect(lane.transform.s[1]).toBeLessThanOrEqual(3); expect(lane.transform.s[2]).toBeLessThanOrEqual(3); expect(a.failure.boundaryEnds && a.failure.goalEnds && end.zone!.endEpisode).toBe(true);
    expect(p.objects.some(o => o.zone?.role === 'air')).toBe(true); expect(p.training.randomizeSpawn).toBe(true); expect(p.training.generations).toBeGreaterThan(0);
  });
  it('has air that differs by place, by time and by attempt', () => {
    const p = t.build('x'), sim = new Sim(p, p.agents[0].id, null, { seed: 1, jitter: 0 }), one = airField(p, sim.zones, 1)!, two = airField(p, sim.zones, 2)!, wind = (f: typeof one, x: number, at: number) => f([x, 3, 0], at).wind;
    const across = [4.5, 8.5, 12.5].map(x => { let s = 0; for (let i = 0; i < 100; i++) s += wind(one, x, i / 5)[2] / 100; return s; });
    expect(Math.max(...across) - Math.min(...across)).toBeGreaterThan(5); // a draught on one side, shelter, and one on the other side
    expect(v3.dist(wind(one, 18, 1), wind(one, 18, 2.5))).toBeGreaterThan(0.3); expect(v3.dist(wind(one, 18, 1), wind(two, 18, 1))).toBeGreaterThan(0.3);
    sim.dispose();
  });
  it('can be flown by a brain of the shape it has', () => {
    const p = t.build('x'), r = fly(p, byHand(p));
    expect(p.agents[0].brain.hidden).toEqual([]);
    expect(r.filter(x => x.success).length).toBeGreaterThanOrEqual(6); // of 8
    expect(r.filter(x => x.success).every(x => x.outcome === 'Reached goal')).toBe(true);
  });
  it('is not solved by doing nothing, dropping, climbing away or a random brain', () => {
    const p = t.build('x'), a = p.agents[0], s = brainShape(a), still = createMLP(s.inputs, s.outputs, [], s.activation, rng(1)); for (const c of still.conns) c.w = 0;
    const all = (w: number) => { const g = structuredClone(still); for (const c of g.conns) if (g.nodes.find(n => n.id === c.from)!.kind === 'bias') c.w = w; return g; };
    for (const g of [still, all(-9), all(9), byHand(p, 2.5, 3), ...[1, 2, 3].map(k => createMLP(s.inputs, s.outputs, [], s.activation, rng(k)))]) expect(fly(p, g).filter(x => x.success).length).toBe(0);
  });
});
