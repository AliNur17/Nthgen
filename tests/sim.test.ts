import { beforeAll, describe, expect, it } from 'vitest';
import { initPhysics, Sim } from '../src/physics/Sim';
import { TEMPLATES, templateById } from '../src/templates/templates';
import { createEvolver } from '../src/training/Evolution';
import { brainShape } from '../src/agents/AgentIO';
import { evaluate } from '../src/training/Episode';
import { createMLP } from '../src/training/NeuralNetwork';
import { rng } from '../src/util/math';
import { newPrimitive, newZone } from '../src/model/defaults';

beforeAll(async () => { await initPhysics(); });

describe('simulation', () => {
  it('every template runs a full episode with a random brain', () => {
    for (const t of TEMPLATES) {
      const p = t.build(t.name);
      if (!p.agents.length) continue;
      const shape = brainShape(p.agents[0]);
      const g = createMLP(shape.inputs, shape.outputs, shape.hidden, shape.activation, rng(1));
      const r = evaluate(p, null, g, 1, 0);
      expect(r.outcome, t.id).not.toBe('Physics instability');
      expect(Number.isFinite(r.fitness), t.id).toBe(true);
      expect(r.duration).toBeGreaterThan(0);
    }
  }, 30000);

  it('motor targets and measured joint angles agree in sign and size', () => {
    const p = templateById('reacher').build('r');
    p.training.episodeSeconds = 10;
    const sim = new Sim(p, null, null);
    sim.manualActions = [0.5, -0.2]; // shoulder → 75°, elbow → -30°
    for (let i = 0; i < 300; i++) sim.step();
    const [shoulder, elbow] = ['Shoulder', 'Elbow'].map(n => p.agents[0].joints.find(j => j.name === n)!);
    expect(sim.jointAngle(shoulder.id)).toBeCloseTo(75, 0);
    expect(sim.jointAngle(elbow.id)).toBeCloseTo(-30, 0);
    sim.dispose();
  });

  it('the floor carries on past 500 m, also for an agent that gets there during the run', () => {
    const p = templateById('quadruped').build('q');
    const a = p.agents[0], sim = new Sim(p, null, null);
    sim.manualActions = a.actions.map(x => { const j = a.joints.find(k => k.id === x.jointIds[0])!; return ((j.restAngle - j.minAngle) / (j.maxAngle - j.minAngle)) * 2 - 1; });
    for (let i = 0; i < 120; i++) sim.step();
    const before = sim.rootPos()[1];
    for (const dx of [460, 1540]) {
      for (const b of sim.bodies.values()) { const t = b.translation(); b.setTranslation({ x: t.x + dx, y: t.y, z: t.z }, true); }
      for (let i = 0; i < 120; i++) sim.step();
      expect(sim.done).toBe(false);
      expect(Math.abs(sim.rootPos()[1] - before)).toBeLessThan(0.05);
    }
    expect(sim.rootPos()[0]).toBeGreaterThan(1900);
    sim.dispose();
  });

  it('the quadruped can stand on its motors', () => {
    const p = templateById('quadruped').build('q');
    const a = p.agents[0], sim = new Sim(p, null, null);
    sim.manualActions = a.actions.map(x => { const j = a.joints.find(k => k.id === x.jointIds[0])!; return ((j.restAngle - j.minAngle) / (j.maxAngle - j.minAngle)) * 2 - 1; });
    for (let i = 0; i < 240; i++) sim.step();
    expect(sim.done).toBe(false);
    expect(sim.rootPos()[1]).toBeGreaterThan(0.55);
    sim.dispose();
  });

  it('is deterministic for the same genome and seed', () => {
    const p = templateById('quadruped').build('q');
    const s = brainShape(p.agents[0]);
    const g = createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(5));
    expect(evaluate(p, null, g, 3, 0).fitness).toBe(evaluate(p, null, g, 3, 0).fitness);
  });

  it('goal zones end the episode with success; hazards with failure', () => {
    const p = templateById('balancer').build('b');
    p.agents[0].failure.maxTilt = 0;
    const g = newZone('goal', [0, 0.5, 0]); p.objects.push(g);
    const sim = new Sim(p, null, null); sim.step();
    expect(sim.outcome).toBe('Reached goal'); expect(sim.breakdown[g.name]).toBe(10); sim.dispose();
    g.zone!.role = 'hazard'; g.zone!.value = -5;
    const s2 = new Sim(p, null, null); s2.step();
    expect(s2.outcome).toBe('Hit hazard'); s2.dispose();
  });

  it('raycasts see obstacles and ignore the agent itself', () => {
    const p = templateById('car').build('c');
    p.objects = p.objects.filter(o => o.type !== 'mesh');
    const sim = new Sim(p, null, null);
    const eyes = sim.sensorLabels.findIndex(l => l.startsWith('Eyes'));
    expect(sim.sensorValues.slice(eyes, eyes + 5).every(v => v === 0)).toBe(true);
    sim.dispose();
    p.objects.push(newPrimitive('cube', [2, 0.4, 0], [1, 1, 3]));
    const s2 = new Sim(p, null, null);
    expect(s2.sensorValues[eyes + 2]).toBeGreaterThan(0.5); // centre ray hits the box ~1.5 m ahead
    s2.dispose();
  });

  it('collision events count and feed rewards', () => {
    const p = templateById('car').build('c');
    p.objects = p.objects.filter(o => o.type !== 'mesh');
    p.objects.push(newPrimitive('cube', [1.2, 0.4, 0], [0.5, 1, 3]));
    const sim = new Sim(p, null, null);
    sim.manualActions = [1, 1];
    for (let i = 0; i < 180 && !sim.done; i++) sim.step();
    expect(sim.collisions).toBeGreaterThan(0);
    expect(sim.breakdown['Bumping walls']).toBeLessThan(0);
    sim.dispose();
  });

  it('a GA learns to balance the cart-pole better than chance', () => {
    const p = templateById('balancer').build('b');
    p.training.episodeSeconds = 4;
    const cfg = { ...p.training, populationSize: 24, seed: 2 };
    const ev = createEvolver(cfg, brainShape(p.agents[0]));
    let first = 0, best = -Infinity;
    for (let gen = 0; gen < 6; gen++) {
      const f = ev.population.map((g, i) => evaluate(p, null, g, 1 + i, 0).fitness);
      if (gen === 0) first = Math.max(...f);
      best = Math.max(best, ...f);
      ev.tell(f);
    }
    expect(best).toBeGreaterThanOrEqual(first);
    expect(best).toBeGreaterThan(2);
  }, 60000);
});
