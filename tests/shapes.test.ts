import { beforeAll, describe, expect, it } from 'vitest';
import { newPrimitive } from '../src/model/defaults';
import type { ColliderType, PrimitiveKind, Vec3 } from '../src/model/types';
import { primitiveMesh } from '../src/geometry/MeshData';
import { initPhysics, Sim } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';

beforeAll(initPhysics);
const KINDS: PrimitiveKind[] = ['cube', 'sphere', 'cylinder', 'cone', 'capsule', 'plane', 'roundedBox'], COLLIDERS: ColliderType[] = ['auto', 'box', 'sphere', 'convex', 'mesh'];

describe('objects without a volume', () => {
  it('either run or are named in the message', () => {
    const bad: string[] = [];
    for (const kind of KINDS) for (const collider of COLLIDERS) for (const [size, scale] of [[[0, 1, 1], [1, 1, 1]], [[1, 0, 1], [1, 1, 1]], [[1, 1, 1], [0, 1, 1]], [[1, 1, 1], [1, 0, 1]], [[1, 1, 1], [-1, 1, 1]]] as [Vec3, Vec3][]) {
      const p = TEMPLATES[1].build('x'), o = newPrimitive(kind, [3, 1, 0]);
      o.name = 'Flat thing'; o.primitive!.size = size; o.mesh = primitiveMesh(o.primitive!); o.transform.s = scale; o.physics.collider = collider; p.objects.push(o);
      try { const s = new Sim(p, p.agents[0].id, null); for (let i = 0; i < 5; i++) s.step(); if (!s.rootPos().every(Number.isFinite)) throw new Error('the agent’s position is not a number'); s.dispose(); }
      catch (e) { if (!(e as Error).message.startsWith('“Flat thing” has no shape')) bad.push(`${kind} ${collider} size ${size} scale ${scale}: ${(e as Error).message}`); }
    }
    expect(bad).toEqual([]);
  }, 30000);
});
