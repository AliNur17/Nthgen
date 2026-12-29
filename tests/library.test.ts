// The library: what is kept from a scene, and the copies that come out of it.
import { describe, expect, it } from 'vitest';
import { newPrimitive, newProject } from '../src/model/defaults';
import { contents, pack, unpack } from '../src/persistence/Library';
import { boxOf } from '../src/scene/Arrange';
import { worldTransform } from '../src/scene/SceneUtil';
import { templateById } from '../src/templates/templates';
import { store } from '../src/app/Store';
import * as Ops from '../src/app/Ops';
import type { Vec3 } from '../src/model/types';

describe('the library', () => {
  it('keeps a group with its parts, standing on the ground around the origin', () => {
    const p = newProject('x'), a = newPrimitive('cube', [5, 2, 5], [2, 1, 1]), b = newPrimitive('sphere', [0, 1, 0]), up = newPrimitive('cube', [1, 0, 0]); b.parentId = a.id; a.parentId = up.id; up.transform.r = [0, 90, 0]; a.name = 'Tree'; a.locked = true; a.rangeId = 'r'; p.objects.push(up, a, b);
    const was = boxOf(p, [a.id]), out = pack(p, [a.id, b.id], [], 'Tree'), top = out.objects[0], now = boxOf(out, [top.id]);
    expect(out.objects).toHaveLength(2); expect(out.objects[1].parentId).toBe(top.id); expect(top.id).not.toBe(a.id); expect([top.parentId, top.locked, top.rangeId]).toEqual([null, false, null]);
    expect(now.min[1]).toBeCloseTo(0, 6); [0, 2].forEach(i => expect(now.min[i] + now.max[i]).toBeCloseTo(0, 6)); [0, 1, 2].forEach(i => expect(now.max[i] - now.min[i]).toBeCloseTo(was.max[i] - was.min[i], 5)); expect(a.locked).toBe(true);
    const one = unpack(JSON.stringify(out), [3, 0, 0]), two = unpack(JSON.stringify(out), [3, 0, 0]), ids = [...one.objects, ...two.objects].map(o => o.id); expect(new Set(ids).size).toBe(4); expect(worldTransform({ ...p, objects: one.objects }, one.objects[1]).p[0]).toBeCloseTo(3 + worldTransform(out, out.objects[1]).p[0], 6);
  });
  it('takes a trained agent from one project to another, without what it pointed to', () => {
    const from = templateById('quadruped').build('from'), a = from.agents[0]; a.savedBrain = { sizes: [2, 1], weights: [1, 2, 3] } as unknown as typeof a.savedBrain; a.sensors[0].targetId = from.objects[0].id;
    const text = JSON.stringify(pack(from, [], [a.id], 'Walker')); expect(contents(JSON.parse(text))).toBe('1 agent, trained');
    store.load(newProject('to')); Ops.insertFrom({ name: 'Walker', project: text }, [4, 0, 4] as Vec3); Ops.insertFrom({ name: 'Walker', project: text }, [4, 0, 4] as Vec3);
    const [x, y] = store.project.agents; expect(x.joints.map(j => j.name)).toEqual(a.joints.map(j => j.name)); expect(x.sensors[0].targetId).toBeNull(); expect(store.project.training.agentId).toBe(x.id); expect(x.spawn.p[1]).toBeCloseTo(a.spawn.p[1], 6); expect(x.spawn.p).not.toEqual(y.spawn.p); expect(x.parts.every(pt => x.joints.some(j => j.id === pt.jointId))).toBe(true); expect(x.joints[0].id).not.toBe(y.joints[0].id);
    expect(store.history().steps).toHaveLength(2);
  });
  it('says so when an entry is damaged', () => { expect(() => unpack('{"objects":[],"agents":[]}', [0, 0, 0])).toThrow('nothing usable'); });
});
