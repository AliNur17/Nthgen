import { describe, it, expect } from 'vitest';
import { flyPose, focusPose, wheelNotches, zoomOrtho, zoomPose, type Pose } from '../src/editor/nav';
import { v3 } from '../src/util/math';
import type { Vec3 } from '../src/model/types';

const near = (a: Vec3, b: Vec3, eps = 1e-6) => a.forEach((x, i) => expect(Math.abs(x - b[i])).toBeLessThan(eps));
const dist = (p: Pose) => v3.len(v3.sub(p.p, p.target));
const view: Pose = { p: [0, 0, 10], target: [0, 0, 0] };
const ray = v3.norm([0.3, -0.2, -1]);

describe('zoomPose', () => {
  it('returns to the same place when zooming in and out over the same point', () => {
    const inn = zoomPose(view, ray, 1, 8);
    const moved = v3.len(v3.sub(inn.p, view.p));
    expect(moved).toBeGreaterThan(1);
    near(zoomPose(inn, ray, -1, 8 - moved).p, view.p);
    near(zoomPose(zoomPose(view, ray, 1, null), ray, -1, null).p, view.p);
  });
  it('moves along the cursor ray, so the point under the cursor stays put', () => {
    const out = zoomPose(view, ray, 2, 8);
    near(v3.norm(v3.sub(out.p, view.p)), ray);
  });
  it('never stalls or breaks when scrolling into a wall', () => {
    let pose = view, last = pose.p;
    for (let i = 0; i < 200; i++) {
      pose = zoomPose(pose, [0, 0, -1], 1, Math.max(0, pose.p[2]));
      expect(pose.p.every(Number.isFinite) && pose.target.every(Number.isFinite)).toBe(true);
      expect(last[2] - pose.p[2]).toBeGreaterThan(0.01);
      expect(dist(pose)).toBeGreaterThan(0.2);
      last = pose.p;
    }
  });
  it('steps by the pivot distance when nothing is under the cursor', () => {
    expect(v3.len(v3.sub(zoomPose(view, ray, 1, null).p, view.p))).toBeLessThan(2);
  });
  it('puts the pivot at the depth of what is under the cursor', () => {
    expect(dist(zoomPose({ p: [0, 0, 10], target: [0, 0, 9] }, [0, 0, -1], 1, 10))).toBeGreaterThan(5);
  });
  it('stops zooming out eventually', () => {
    let pose = view;
    for (let i = 0; i < 300; i++) pose = zoomPose(pose, [0, 0, -1], -1, null);
    expect(dist(pose)).toBeLessThanOrEqual(300);
    expect(v3.len(pose.p)).toBeLessThan(400);
  });
});

describe('zoomOrtho', () => {
  it('scales about the anchor, so it keeps its place on screen', () => {
    const anchor: Vec3 = [2, 1, 0], out = zoomOrtho(view, anchor, 1), k = dist(out) / dist(view);
    expect(k).toBeLessThan(1);
    near(v3.sub(anchor, out.target), v3.mul(v3.sub(anchor, view.target), k));
  });
});

describe('flyPose', () => {
  it('starts and ends exactly on the given views', () => {
    const b: Pose = { p: [5, 5, 5], target: [1, 0, 2] };
    near(flyPose(view, b, 0).p, view.p); near(flyPose(view, b, 1).p, b.p); near(flyPose(view, b, 1).target, b.target);
  });
  it('swings around the target instead of cutting through it', () => {
    for (const b of [[0, 0, -10], [10, 0, 0], [0, 10, 0]] as Vec3[]) for (const t of [0.25, 0.5, 0.75]) expect(dist(flyPose(view, { p: b, target: [0, 0, 0] }, t))).toBeCloseTo(10, 5);
  });
});

describe('focusPose', () => {
  it('centres an object and keeps the viewing direction', () => {
    const out = focusPose(view, [3, 0, 1], { c: [3, 0, 0], r: 1 })!;
    near(out.target, [3, 0, 0]);
    near(v3.norm(v3.sub(out.p, out.target)), [0, 0, 1]);
    expect(dist(out)).toBeLessThan(10);
  });
  it('goes to the clicked spot when framing the whole object would back away', () => {
    const out = focusPose(view, [4, 0, 2], { c: [0, 0, 0], r: 30 })!;
    near(out.target, [4, 0, 2]);
    expect(dist(out)).toBeLessThanOrEqual(10);
  });
  it('goes to a bare spot, and ignores spots near the horizon', () => {
    near(focusPose(view, [4, 0, 2], null)!.target, [4, 0, 2]);
    expect(focusPose(view, [0, 0, -900], null)).toBeNull();
    expect(focusPose(view, null, null)).toBeNull();
  });
});

describe('wheelNotches', () => {
  it('treats mice, line-based wheels and trackpad pinches alike, and limits bursts', () => {
    expect(wheelNotches({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(1);
    expect(wheelNotches({ deltaY: 3, deltaMode: 1, ctrlKey: false })).toBeLessThan(0);
    expect(wheelNotches({ deltaY: -2, deltaMode: 0, ctrlKey: true })).toBeCloseTo(0.2);
    expect(wheelNotches({ deltaY: -5000, deltaMode: 0, ctrlKey: false })).toBe(3);
  });
});
