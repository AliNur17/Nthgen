import { beforeAll, describe, expect, it } from 'vitest';
import { newPrimitive, newProject } from '../src/model/defaults';
import { migrate } from '../src/persistence/Serializer';
import type { ColliderType, MeshData, PrimitiveKind, PrimitiveParams, Vec3 } from '../src/model/types';
import { primitiveMesh, triangulate } from '../src/geometry/MeshData';
import { isClosed } from '../src/editor/threeUtil';
import { v3 } from '../src/util/math';
import { initPhysics, Sim } from '../src/physics/Sim';
import { templateById } from '../src/templates/templates';

beforeAll(initPhysics);
const KINDS: PrimitiveKind[] = ['cube', 'sphere', 'cylinder', 'cone', 'capsule', 'plane', 'roundedBox', 'ramp', 'stairs', 'terrain', 'rock', 'gap', 'curve', 'letterN'], COLLIDERS: ColliderType[] = ['auto', 'box', 'sphere', 'convex', 'mesh'];

describe('objects without a volume', () => {
  it('either run or are named in the message', () => {
    const bad: string[] = [];
    for (const kind of KINDS) for (const collider of COLLIDERS) for (const [size, scale] of [[[0, 1, 1], [1, 1, 1]], [[1, 0, 1], [1, 1, 1]], [[1, 1, 1], [0, 1, 1]], [[1, 1, 1], [1, 0, 1]], [[1, 1, 1], [-1, 1, 1]]] as [Vec3, Vec3][]) {
      const p = templateById('quadruped').build('x'), o = newPrimitive(kind, [3, 1, 0]);
      o.name = 'Flat thing'; o.primitive!.size = size; o.mesh = primitiveMesh(o.primitive!); o.transform.s = scale; o.physics.collider = collider; p.objects.push(o);
      try { const s = new Sim(p, p.agents[0].id, null); for (let i = 0; i < 5; i++) s.step(); if (!s.rootPos().every(Number.isFinite)) throw new Error('the agent’s position is not a number'); s.dispose(); }
      catch (e) { if (!(e as Error).message.startsWith('“Flat thing” has no shape')) bad.push(`${kind} ${collider} size ${size} scale ${scale}: ${(e as Error).message}`); }
    }
    expect(bad).toEqual([]);
  });
});

describe('saved shapes', () => {
  it('open again without anything to repair', () => {
    const p = newProject('x'), repairs: string[] = []; p.objects.push(...KINDS.map(k => newPrimitive(k))); const text = JSON.stringify(p.objects);
    expect(JSON.stringify(migrate(JSON.parse(JSON.stringify(p)), repairs).objects)).toBe(text); expect(repairs).toEqual([]);
    p.objects.at(-1)!.primitive!.gap = -1; expect(migrate(JSON.parse(JSON.stringify(p)), repairs).objects.at(-1)!.primitive!.gap).toBe(0.5); expect(repairs).toHaveLength(1);
  });
});

describe('course pieces', () => {
  /** Volume inside the faces, by their direction: right only when the shape is closed and every face looks outwards. */
  const volume = (m: MeshData) => triangulate(m).reduce((s, [a, b, c]) => s + v3.dot(m.V[a], v3.cross(m.V[b], m.V[c])) / 6, 0), size: Vec3 = [3, 1.2, 2], full = 3 * 1.2 * 2;
  it('are closed and look outwards', () => {
    for (const [pr, share] of [[{ kind: 'ramp', segments: 1 }, 1 / 2], [{ kind: 'stairs', segments: 5 }, 6 / 10], [{ kind: 'stairs', segments: 1 }, 1], [{ kind: 'stairs', segments: 64 }, 65 / 128], [{ kind: 'gap', segments: 1, gap: 0.6 }, 2.4 / 3]] as [Pick<PrimitiveParams, 'kind' | 'segments' | 'gap'>, number][]) { const m = primitiveMesh({ ...pr, size }); expect(isClosed(m), pr.kind).toBe(true); expect(volume(m), `${pr.kind} ${pr.segments}`).toBeCloseTo(full * share, 6); }
  });
  it('carry what stands on them, and leave the gap open', () => {
    const top = (kind: PrimitiveKind, x: number) => { const p = templateById('quadruped').build('x'), o = newPrimitive(kind, [0, newPrimitive(kind).primitive!.size[1] / 2, 20]); p.objects.push(o); const ball = newPrimitive('sphere', [x, 1.6, 20], [0.1, 0.1, 0.1]); ball.physics.body = 'dynamic'; ball.physics.friction = 5; ball.physics.damping = 5; p.objects.push(ball); const s = new Sim(p, p.agents[0].id, null); for (let i = 0; i < 90; i++) s.step(); const y = s.envBodies.get(ball.id)!.translation().y; s.dispose(); return y; };
    expect(top('stairs', -0.8)).toBeCloseTo(0.25, 1); expect(top('stairs', 0.8)).toBeCloseTo(1.05, 1); expect(top('gap', 0)).toBeCloseTo(0.05, 1); expect(top('gap', 1.2)).toBeCloseTo(0.55, 1);
  });
});
