import { beforeAll, expect, it } from 'vitest';
import { newPrimitive, newReward, newSensor, newZone } from '../src/model/defaults';
import type { RewardType, SensorType } from '../src/model/types';
import { initPhysics, Sim } from '../src/physics/Sim';
import { limitMarks, middleOf, momentOf, physicsView, plannedView, ruleMarks, sensorMarks } from '../src/physics/Moment';
import { TEMPLATES } from '../src/templates/templates';

beforeAll(async () => { await initPhysics(); });
const make = (id: string) => TEMPLATES.find(t => t.id === id)!.build('P');
const SENSORS: SensorType[] = ['position', 'velocity', 'rotation', 'jointAngle', 'jointVelocity', 'raycast', 'targetDistance', 'groundContact', 'collision', 'boundaryProximity', 'timeRemaining', 'objectProximity', 'clock', 'angularVelocity', 'relativePosition', 'touch', 'airflow'];
const RULES: RewardType[] = ['goalEnter', 'boundaryLeave', 'hazardTouch', 'targetDistance', 'velocity', 'stability', 'upright', 'groundContact', 'energy', 'survival', 'pathProgress', 'collisionCount', 'completionTime', 'formula', 'condition', 'contact'];

it('every type of sensor and rule has a drawing, before the start and during a run, on every template', () => {
  for (const t of TEMPLATES) {
    const p = t.build('P'), a = p.agents[0]; if (!a) continue;
    a.sensors = SENSORS.filter(type => a.joints.length > 1 || !type.startsWith('joint')).map(type => ({ ...newSensor(type), debug: true })); a.savedBrain = null; p.rewards = RULES.map(type => ({ ...newReward(type, 1), formula: 'x' }));
    const sim = new Sim(p, a.id, null, { episodeSeconds: 2 });
    for (let k = 0; k < 40; k += 20) {
      for (const s of a.sensors) { const m = sensorMarks(sim, s); expect(m.length, `${t.id} ${s.type}`).toBeGreaterThan(0); for (const x of m) for (const v of [...x.from, ...(x.to ?? [])]) expect(Number.isFinite(v), `${t.id} ${s.type}`).toBe(true); }
      for (const r of p.rewards) { const m = ruleMarks(sim, r, 1); expect(m.length, `${t.id} ${r.type}`).toBeGreaterThan(0); expect(m[0].text).toMatch(/: \+0\.00|: [+−]\d/); }
      for (let i = 0; i < 20; i++) sim.step();
    }
    sim.dispose();
  }
});

it('lines end where the simulation measures to', () => {
  const p = make('quadruped'), a = p.agents[0], wall = newPrimitive('cube', [3, 0.5, 0]), edge = newZone('boundary', [0, 0, 0], 'box'); edge.transform.s = [10, 4, 6];
  p.objects.push(wall, edge); a.sensors = [Object.assign(newSensor('objectProximity'), { targetId: wall.id, normalize: false, height: true, range: 50 }), Object.assign(newSensor('boundaryProximity'), { normalize: false, range: 50 }), Object.assign(newSensor('targetDistance'), { normalize: false, height: false, range: 50 })];
  const sim = new Sim(p, a.id, null), at = sim.rootPos(), [near, bound, goal] = a.sensors.map(s => sensorMarks(sim, s)), len = (m: typeof near) => Math.hypot(...m[0].to!.map((v, i) => v - m[0].from[i]));
  expect(near[0].to![0]).toBeCloseTo(2.5); expect(len(near)).toBeCloseTo(sim.sensorValues[0], 4); expect(near[0].text).toBe(`${len(near).toFixed(2)} m`);
  expect(Math.abs(bound[0].to![2])).toBeCloseTo(3); expect(len(bound)).toBeCloseTo(sim.sensorValues[3], 3);
  expect(goal[0].to![1]).toBeCloseTo(at[1]); expect(len(goal)).toBeCloseTo(sim.sensorValues[4], 4); // without height the line runs level
  sim.dispose();
});

it('feet that stand on the ground are marked at the ground', () => {
  const p = make('quadruped'), a = p.agents[0]; a.sensors = [newSensor('groundContact')]; const sim = new Sim(p, a.id, null, { episodeSeconds: 3 });
  for (let i = 0; i < 90; i++) sim.step();
  const m = sensorMarks(sim, a.sensors[0]).filter(x => x.on); expect(m.length).toBeGreaterThan(0); for (const x of m) expect(Math.abs(x.from[1])).toBeLessThan(0.05);
  sim.dispose();
});

it('a moment keeps its values when the simulation goes on, and knows what a rule pays per second', () => {
  const p = make('quadruped'), sim = new Sim(p, p.agents[0].id, null, { episodeSeconds: 3 }); for (let i = 0; i < 10; i++) sim.step();
  const m = momentOf(sim), was = JSON.stringify([m, [...m.bodies]]); for (let i = 0; i < 30; i++) sim.step();
  expect(JSON.stringify([m, [...m.bodies]])).toBe(was);
  const now = momentOf(sim, m), pay = p.rewards.find(r => sim.breakdown[sim.names.get(r.id)!])!, name = sim.names.get(pay.id)!, per = (now.breakdown[name] - (m.breakdown[name] ?? 0)) / (now.t - m.t);
  expect(now.marks.find(x => x.of === pay.id && x.text)!.text).toContain(`${Math.abs(per).toFixed(2)} per s`); expect(now.marks.some(x => x.of === pay.id)).toBe(true);
  sim.dispose();
});

it('shows the shape that physics uses, not the mesh', () => {
  const p = make('quadruped'), ball = newPrimitive('sphere', [3, 0.5, 0]); ball.physics.collider = 'box'; ball.physics.body = 'dynamic'; const cube = newPrimitive('cube', [5, 0.5, 0]); p.objects.push(ball, cube);
  const sim = new Sim(p, p.agents[0].id, null), v = physicsView(sim), of = (id: string) => v.shapes.find(s => s.body === id);
  expect(of(ball.id)).toMatchObject({ kind: 'dynamic', form: 'box' }); of(ball.id)!.size.forEach(x => expect(x).toBeCloseTo(1, 1));
  expect(v.shapes.filter(s => s.kind === 'static').some(s => Math.abs(s.pose.p[0] - 5) < 1e-6 && s.form === 'box')).toBe(true);
  expect(v.shapes.filter(s => s.kind === 'agent').length).toBeGreaterThanOrEqual(p.agents[0].joints.length);
  const c = middleOf(v.masses, id => sim.transforms().get(id))!, r = sim.rootPos(); expect(Math.hypot(c[0] - r[0], c[2] - r[2])).toBeLessThan(0.3); expect(c[1]).toBeLessThan(r[1]);
  sim.dispose();
});

it('taking a moment at every step costs little', () => {
  const p = make('quadruped'), sim = new Sim(p, p.agents[0].id, null, { episodeSeconds: 5 }), steps: number[] = [], moments: number[] = [], quarter = (l: number[]) => l.sort((a, b) => a - b)[l.length >> 2];
  while (!sim.done) { const a = performance.now(); sim.step(); const b = performance.now(); momentOf(sim); steps.push(b - a); moments.push(performance.now() - b); }
  // compared with the physics step beside it, because a slow or busy computer slows both; the lower quarter, because pauses by other programs lengthen steps and moments unevenly and make the middle jump
  const step = quarter(steps), moment = quarter(moments); sim.dispose();
  expect(moment, `a moment took ${moment.toFixed(2)} ms, the physics step beside it ${step.toFixed(2)} ms`).toBeLessThan(step); // about half of it is usual
});

it('the shapes and masses of a project at rest are those it runs with', () => {
  for (const t of TEMPLATES) {
    const p = t.build('P'), a = p.agents[0]; if (!a) continue; a.savedBrain = null; const hull = newPrimitive('sphere', [6, 1, 0]); hull.physics.body = 'dynamic'; hull.physics.collider = 'convex'; p.objects.push(hull);
    const sim = new Sim(p, a.id, null), run = physicsView(sim), rest = plannedView(p), agents = new Set(a.joints.map(j => j.id));
    const list = (v: typeof run) => v.shapes.filter(s => s.kind === 'agent' && agents.has(s.body!)).map(s => [s.body, s.form, ...s.size.map(x => x.toFixed(3))].join(' ')).sort();
    expect(list(rest), t.id).toEqual(list(run)); expect(rest.shapes.filter(s => s.kind !== 'agent').length, t.id).toBe(run.shapes.filter(s => s.kind !== 'agent').length);
    for (const m of run.masses) { const r = rest.masses.find(x => x.body === m.body)!; expect(r.mass, t.id).toBeCloseTo(m.mass, 3); r.com.forEach((v, i) => expect(v).toBeCloseTo(m.com[i], 3)); }
    expect(rest.shapes.find(s => s.body === hull.id)).toMatchObject({ form: 'mesh' }); expect(rest.shapes.find(s => s.body === hull.id)!.indices!.length).toBeGreaterThan(30);
    sim.dispose();
  }
});

it('a joint at the end of its range is marked', () => {
  const p = make('quadruped'), a = p.agents[0]; a.rootFixed = true; a.spawn.p[1] = 3; const sim = new Sim(p, a.id, null, { episodeSeconds: 3 }), j = a.joints.find(x => x.parentId && x.kind === 'hinge' && x.controlMode !== 'stiff')!;
  expect(limitMarks(a, momentOf(sim)).filter(m => m.of === j.id).some(m => m.on)).toBe(false);
  sim.manualJoints = { [j.id]: [j.maxAngle + 20] }; for (let i = 0; i < 90; i++) sim.step();
  const marks = limitMarks(a, momentOf(sim)).filter(m => m.of === j.id); expect(marks.length).toBeGreaterThan(3); expect(marks.every(m => m.on)).toBe(true); sim.dispose();
});
