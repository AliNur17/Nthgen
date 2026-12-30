import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { dragShift, isDrag, isSecond, type Eye, type Spot } from '../src/editor/Walk';
import { v3, type Quat } from '../src/util/math';
import type { Vec3 } from '../src/model/types';

const FOV = Math.tan((25 * Math.PI) / 180); // half the height of the picture, as the view has it
const near = (a: Vec3, b: Vec3, eps = 1e-6) => a.forEach((x, i) => expect(Math.abs(x - b[i]), `${a} is not ${b}`).toBeLessThan(eps));
/** A camera as three.js turns it towards its target. */
const eye = (p: Vec3, target: Vec3, flat = false): Eye => { const c = new THREE.PerspectiveCamera(); c.position.set(...p); c.lookAt(...target); return { p, target, q: c.quaternion.toArray() as Quat, flat }; };
/** A camera at a height, looking down by an angle, turned around the vertical. */
const at = (height: number, down: number, turn = 0.7, r = 6): Eye => { const a = (down * Math.PI) / 180, p: Vec3 = [3, height, -2]; return eye(p, v3.add(p, v3.mul([Math.cos(a) * Math.sin(turn), -Math.sin(a), Math.cos(a) * Math.cos(turn)], r))); };
/** The spot on the ground that is seen at a place of the picture. */
const seen = (e: Eye, [x, y]: Spot): Vec3 => { const d = new THREE.Vector3(x, y, -1).applyQuaternion(new THREE.Quaternion(...e.q)), t = -e.p[1] / d.y; expect(t).toBeGreaterThan(0); return [e.p[0] + d.x * t, 0, e.p[2] + d.z * t]; };
const moved = (e: Eye, by: Vec3): Eye => ({ ...e, p: v3.add(e.p, by), target: v3.add(e.target, by) });

describe('dragging the ground', () => {
  it('keeps the spot under the pointer, whatever the height and the angle of the camera', () => {
    for (const height of [0.8, 3, 12, 60]) for (const down of [25, 40, 65, 89.9]) for (const turn of [0, 0.7, 2.5, -1.9]) {
      const e = at(height, down, turn, height / Math.sin((down * Math.PI) / 180)), a: Spot = [0.2, -0.1], b: Spot = [-0.3, -FOV], by = dragShift(e, a, b);
      near(seen(moved(e, by), b), seen(e, a), 1e-3 * height); expect(Math.abs(by[1])).toBeLessThan(1e-9);
    }
  });
  it('moves ahead for a drag down, back for a drag up, and to the other side for a drag sideways', () => {
    const e = eye([0, 3, 6], [0, 0, 0]), down = dragShift(e, [0, 0], [0, -0.1]), up = dragShift(e, [0, 0], [0, 0.1]), right = dragShift(e, [0, 0], [0.1, 0]);
    expect(down[2]).toBeLessThan(-0.1); expect(up[2]).toBeGreaterThan(0.1); expect(right[0]).toBeLessThan(-0.1); near([down[0], 0, right[2]], [0, 0, 0]);
  });
  it('works looking straight down, where ahead is up in the picture', () => {
    const e = eye([1, 8, 2], [1, 0, 2.0008]); near(dragShift(e, [0, 0.1], [0, -0.1]), v3.mul(v3.norm([0, 0, 1]), 1.6), 1e-2);
    const other = eye([1, 8, 2], [1, 0, 1.9992]); near(dragShift(other, [0, 0.1], [0, -0.1]), [0, 0, -1.6], 1e-2);
  });
  it('adds up: many small steps end where one big one does, and the way back ends at the start', () => {
    const e = at(3, 20); let p = e, last: Spot = [0.1, -0.3];
    for (const to of [[0, 0], [0.4, 0.3], [-0.2, FOV], [0.3, 0.1]] as Spot[]) { p = moved(p, dragShift(p, last, to)); last = to; }
    near(p.p, v3.add(e.p, dragShift(e, [0.1, -0.3], last))); near(moved(p, dragShift(p, last, [0.1, -0.3])).p, e.p);
  });
  it('does not shoot away at the horizon or in the sky', () => {
    for (const height of [0, 0.02, 1, 3, 20]) for (const down of [-30, 0, 4, 15, 30]) {
      const e = at(height, down), most = 10 * Math.max(6, height) * 1.0001; let before = -Infinity;
      for (let y = -FOV; y <= FOV; y += 0.01) {
        const by = dragShift(e, [0, y + 0.01], [0, y]), ahead = v3.dot(by, [Math.sin(0.7), 0, Math.cos(0.7)]);
        expect(ahead).toBeGreaterThan(0); expect(v3.len(by) / 0.01).toBeLessThanOrEqual(most); // it always moves, and never faster than this
        expect(v3.len(by)).toBeGreaterThanOrEqual(before - 1e-9); before = v3.len(by); // without a jump back where the limit begins
        expect(v3.len(dragShift(e, [0, y], [0.01, y])) / 0.01).toBeLessThanOrEqual(most);
      }
    }
  });
  it('also holds the ground from below', () => {
    const e = eye([0, -3, 6], [0, 0, 0]), a: Spot = [0.1, 0], b: Spot = [-0.1, 0.2]; near(seen(moved(e, dragShift(e, a, b)), b), seen(e, a), 1e-6);
  });
});

describe('dragging a straight view', () => {
  it('slides the picture in its plane by just as many meters', () => {
    near(dragShift(eye([0, 1, 8], [0, 1, 0], true), [1, 2], [3, 1]), [-2, 1, 0]); // front
    near(dragShift(eye([8, 1, 0], [0, 1, 0], true), [1, 2], [3, 1]), [0, 1, 2]); // side: right in the picture is away from Z
    near(dragShift(eye([0, 8, 0.0008], [0, 0, 0], true), [1, 2], [3, 1]), [-2, 0, -1], 1e-3); // top
  });
  it('stays in the plane of a slanted view', () => {
    const e = eye([4, 5, 6], [0, 0, 0], true), by = dragShift(e, [0, 0], [1.5, -2]);
    expect(Math.abs(v3.dot(by, v3.norm(v3.sub(e.target, e.p))))).toBeLessThan(1e-9); expect(v3.len(by)).toBeCloseTo(2.5);
  });
});

describe('the second press', () => {
  const a = { x: 100, y: 100, t: 1000, touch: false };
  it('comes soon and at the same place', () => {
    expect(isSecond(a, { ...a, x: 103, t: 1300 })).toBe(true);
    expect(isSecond(a, { ...a, t: 1600 })).toBe(false); expect(isSecond(a, { ...a, x: 110, t: 1300 })).toBe(false);
    expect(isSecond({ ...a, touch: true }, { ...a, x: 115, t: 1300, touch: true })).toBe(true); expect(isSecond(a, { ...a, t: 1300, touch: true })).toBe(false);
  });
  it('is a drag by its way, not by its time', () => { expect(isDrag(a, 103, 104)).toBe(false); expect(isDrag(a, 104, 104)).toBe(true); expect(isDrag({ ...a, touch: true }, 104, 104)).toBe(false); });
});
