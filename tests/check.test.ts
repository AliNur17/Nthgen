import { describe, expect, it } from 'vitest';
import { brainShape, jointPose } from '../src/agents/AgentIO';
import { setupIssues } from '../src/agents/Setup';
import { evaluateTrack, describeTarget, rangeMembers } from '../src/animation/Timeline';
import { primitiveMesh } from '../src/geometry/MeshData';
import { newEmitter, newObject, newProject, newRange } from '../src/model/defaults';
import type { Project } from '../src/model/types';
import { deserialize, ImportError, migrate, serialize } from '../src/persistence/Serializer';
import { worldTransform } from '../src/scene/SceneUtil';
import { forwardKinematics } from '../src/skeleton/Skeleton';
import { TEMPLATES } from '../src/templates/templates';
import { createMLP } from '../src/training/NeuralNetwork';
import { rng } from '../src/util/math';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const plain = (p: Project) => JSON.parse(serialize(p));

/** A template with something of everything a project can hold. */
function full(): Project {
  const p = TEMPLATES.find(t => t.id === 'reacher')!.build('Full'), a = p.agents[0]; a.brain.hidden = [2]; const sh = brainShape(a);
  const light = newObject('light', 'Lamp'), group = newObject('group', 'Box'), id = p.objects[0].id; light.light = { kind: 'spot', intensity: 1, color: '#ffffff', angle: 30 }; p.objects[0].parentId = group.id;
  p.objects.push(newEmitter(), light, group);
  for (const o of p.objects) if (o.primitive) { o.primitive.segments = 3; o.mesh = primitiveMesh(o.primitive); } // small, so that thousands of variants are quick
  a.savedBrain = createMLP(sh.inputs, sh.outputs, sh.hidden, sh.activation, rng(1));
  p.animation.ranges.push(newRange('R', 0, 30)); p.animation.markers.push({ id: 'm', name: 'M', frame: 3 });
  p.animation.tracks.push({ id: 't', target: `obj:${id}:position`, locked: false, keys: [{ frame: 0, value: [0, 0, 0], interp: 'linear' }, { frame: 9, value: [1, 0, 0], interp: 'step' }] });
  p.runs.push({ id: 'r', name: 'Run', created: 1, algorithm: 'ga', config: { ...p.training }, champion: structuredClone(a.savedBrain), championFitness: 2, stats: [{ gen: 0, best: 1, avg: 1, worst: 0, median: 1, survival: 1, completion: 0, avgDuration: 2, diversity: 1, species: 1, mutationRate: 0.1, breakdown: { a: 1 }, bestBreakdown: { a: 1 }, failures: {}, histogram: [1, 2], actionActivity: [1], sensorActivity: [1], ms: 5 }] });
  return p;
}
/** What the app does with a project while it opens and draws it. */
function use(p: Project) {
  const finite = (v: number[]) => { if (!v.every(Number.isFinite)) throw new Error('not a number: ' + v); };
  for (const o of p.objects) { const t = worldTransform(p, o); finite([...t.p, ...t.q, ...t.s]); for (const f of o.mesh?.F ?? []) for (const i of f) finite(o.mesh!.V[i]); o.name.toLowerCase(); o.collection.toLowerCase(); o.zone?.points.forEach(finite); }
  for (const a of p.agents) {
    for (const f of forwardKinematics(a, Object.fromEntries(a.joints.map(j => [j.id, jointPose(p, a, j, 5)]))).values()) finite([...f.p, ...f.q]);
    setupIssues(p, a); const s = brainShape(a); createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(1)); a.parts.forEach(x => { finite(x.size); finite(x.offset); if (!a.joints.some(j => j.id === x.jointId)) throw new Error('loose part'); });
  }
  for (const t of p.animation.tracks) { describeTarget(p, t.target).toLowerCase(); finite(evaluateTrack(t, 4) ?? []); }
  for (const r of p.animation.ranges) { rangeMembers(p, r.id); finite([r.start, r.end]); r.name.toLowerCase(); }
  for (const m of p.animation.markers) finite([m.frame]);
  for (const r of p.rewards) { r.name.toLowerCase(); finite([r.value]); r.formula.trim(); }
  for (const r of p.runs) { finite([r.championFitness]); r.stats.forEach(s => { finite([s.best, s.avg, s.worst, ...s.histogram, ...Object.values(s.breakdown), ...Object.values(s.failures)]); }); r.champion?.nodes.length; }
  finite([...p.editor.camera.p, ...p.editor.camera.target]); Object.keys(p.editor.checklist); p.meta.name.trim(); p.meta.description.trim();
}
const paths = (x: Json, at: (string | number)[] = []): (string | number)[][] => (x && typeof x === 'object' ? [at, ...(Array.isArray(x) ? x.slice(0, 2).flatMap((v, i) => paths(v, [...at, i])) : Object.entries(x).flatMap(([k, v]) => paths(v, [...at, k])))] : [at]);

describe('the check of project data', () => {
  it('changes nothing in a sound project', () => {
    for (const p of [full(), ...TEMPLATES.map(t => t.build('x'))]) { const repairs: string[] = []; expect(deserialize(serialize(p), repairs)).toEqual(plain(p)); expect(repairs).toEqual([]); }
  });
  it('refuses what is no project', () => { for (const x of [[], {}, null, 'text', { a: 1 }]) expect(() => migrate(x)).toThrow(ImportError); });
  it('turns any single wrong value into a usable project, and says so', () => {
    const text = serialize(full()), all = paths(JSON.parse(text)).filter(p => p.length && p[0] !== 'schemaVersion'), failed: string[] = [];
    let silent = 0;
    for (const path of all) for (const wrong of [null, 'text', -1e9, [], {}, [null], undefined] as unknown[]) {
      const raw = JSON.parse(text); let o = raw; for (const k of path.slice(0, -1)) o = o[k];
      const was = JSON.stringify(o[path.at(-1)!]); if (wrong === undefined) { if (Array.isArray(o)) o.splice(path.at(-1) as number, 1); else delete o[path.at(-1)!]; } else o[path.at(-1)!] = wrong;
      const repairs: string[] = [];
      try { const p = migrate(raw, repairs); use(p); if (JSON.stringify(plain(migrate(plain(p)))) !== JSON.stringify(plain(p))) throw new Error('a second check changes it again'); }
      catch (e) { failed.push(`${path.join('.')} = ${JSON.stringify(wrong)} (was ${was?.slice(0, 40)}): ${(e as Error).message}`); }
      if (!repairs.length) silent++;
    }
    expect(all.length).toBeGreaterThan(300); expect(failed.slice(0, 12)).toEqual([]); expect(silent).toBeLessThan(all.length * 7);
  }, 60000);
  it('names what it repaired', () => {
    const raw = plain(full()), repairs: string[] = []; raw.objects[0].transform.p = 'here'; raw.agents[0].joints[1].parentId = 'nobody'; raw.runs.push(null); raw.editor.mode = 'paint';
    migrate(raw, repairs);
    const joint = raw.agents[0].joints[1].name;
    expect(repairs).toEqual([`Object “${raw.objects[0].name}”: position`, `Agent “${raw.agents[0].name}”: joint “${joint}” had a parent that does not exist`, 'an unreadable entry in saved runs was left out', 'Project: mode']);
  });
  it('rebuilds a shape whose stored points are damaged', () => {
    const o = { ...plain(newProject()), objects: [] as unknown[] };
    o.objects = [{ id: 's', name: 'Ball', type: 'mesh', primitive: { kind: 'sphere', size: [1, 1, 1], segments: 8 }, mesh: { V: [[null, null, null]], E: [], F: [[0, 1, 2]] } }];
    const s = migrate(o).objects[0]; expect(s.mesh!.V.length).toBeGreaterThan(20); expect(s.mesh!.V.flat().every(Number.isFinite)).toBe(true);
  });
});
