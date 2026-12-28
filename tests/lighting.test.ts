import { describe, it, expect } from 'vitest';
import { aimRotation, builtInLight, newObject } from '../src/model/defaults';
import type { LightKind, Vec3 } from '../src/model/types';
import { TEMPLATES } from '../src/templates/templates';
import { quat, v3 } from '../src/util/math';

const light = (kind: LightKind, intensity: number, visible = true) => { const o = newObject('light', kind); o.light = { kind, intensity, color: '#ffffff' }; o.visible = visible; return o; };

describe('built-in light', () => {
  it('lights a scene without fixtures, and every template', () => {
    expect(builtInLight([])).toEqual({ sun: 2.2, sky: 0.6 });
    for (const t of TEMPLATES) expect(builtInLight(t.build(t.name).objects).sun, t.id).toBe(2.2);
  });
  it('gives way to the Sun and Ambient of older projects, so they look the same', () => {
    expect(builtInLight([light('directional', 2.2), light('ambient', 0.6)])).toEqual({ sun: 0, sky: 0 });
  });
  it('comes back when those are hidden or dimmed, and ignores other fixtures', () => {
    expect(builtInLight([light('directional', 2.2, false), light('spot', 5), light('ground', 5)])).toEqual({ sun: 2.2, sky: 0.6 });
    expect(builtInLight([light('directional', 0.2)]).sun).toBeCloseTo(2);
  });
});

it('aimRotation points the beam (-Y) at the target', () => {
  for (const [at, to] of [[[3, 6, 3], [0, 0, 0]], [[-4, 2, 1], [5, 0, -7]], [[0, 5, 0], [0, 0, 0]], [[1, 0, 1], [2, 4, 3]]] as [Vec3, Vec3][]) {
    const beam = quat.rotate(quat.fromEulerDeg(aimRotation(at, to)), [0, -1, 0]), want = v3.norm(v3.sub(to, at));
    beam.forEach((x, i) => expect(x).toBeCloseTo(want[i], 5));
  }
});
