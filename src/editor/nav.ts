// Camera moves as pure maths: where the camera and its pivot go for a wheel step, a flight or a focus.
import type { Vec3 } from '../model/types';
import { clamp, lerp, quat, v3 } from '../util/math';

export interface Pose { p: Vec3; target: Vec3 }

const PER_NOTCH = 0.85;            // distance left after one wheel notch
const MIN_STEP = 0.05;             // metres per notch, so zooming never stalls at a surface
const MIN_R = 0.25, MAX_R = 300;   // camera-to-pivot distance
const MAX_HIT = 200;               // a spot further away than this is the horizon, not a destination

/** Wheel movement in mouse notches: positive zooms in. Covers line-based wheels and trackpad pinches (ctrlKey). */
export function wheelNotches(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }) {
  const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1) * (e.ctrlKey ? 10 : 1);
  return clamp(-px / 100, -3, 3);
}

/** Zoom along the cursor ray. The step follows the distance to what is under the cursor, which also becomes the pivot's depth. */
export function zoomPose(pose: Pose, ray: Vec3, notches: number, depth: number | null): Pose {
  const off = v3.sub(pose.target, pose.p), r = v3.len(off), f = v3.norm(off);
  if (notches < 0 && r >= MAX_R) return pose;
  const k = PER_NOTCH ** notches, least = MIN_STEP * notches;
  let step = (depth ?? r) * (1 - k);
  if (Math.abs(step) < Math.abs(least)) step = least;
  const p = v3.add(pose.p, v3.mul(ray, step));
  return { p, target: v3.add(p, v3.mul(f, clamp((depth === null ? r : depth * v3.dot(ray, f)) * k, MIN_R, MAX_R))) };
}

/** Zoom an orthographic view, whose size follows the pivot distance, about a world point that keeps its place on screen. */
export function zoomOrtho(pose: Pose, anchor: Vec3, notches: number): Pose {
  const off = v3.sub(pose.p, pose.target), r = v3.len(off), k = clamp(r * PER_NOTCH ** notches, MIN_R, MAX_R) / r;
  const target = v3.add(anchor, v3.mul(v3.sub(pose.target, anchor), k));
  return { p: v3.add(target, v3.mul(off, k)), target };
}

/** A view between two others (t from 0 to 1). It swings around the pivot rather than cutting through it. */
export function flyPose(a: Pose, b: Pose, t: number): Pose {
  if (t >= 1) return b;
  const oa = v3.sub(a.p, a.target), ob = v3.sub(b.p, b.target), da = v3.norm(oa), db = v3.norm(ob);
  const ang = Math.acos(clamp(v3.dot(da, db), -1, 1));
  let axis = v3.cross(da, db);
  if (v3.len(axis) < 1e-5) axis = Math.abs(da[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; // same or opposite directions
  const target = v3.lerp(a.target, b.target, t);
  return { p: v3.add(target, v3.mul(quat.rotate(quat.axisAngle(axis, ang * t), da), lerp(v3.len(oa), v3.len(ob), t))), target };
}

/** The view that shows a sphere from the current direction. */
export function framePose(pose: Pose, c: Vec3, r: number, back = 1): Pose { // back: how much farther away, where there is less room
  return { p: v3.add(c, v3.mul(v3.norm(v3.sub(pose.p, pose.target)), Math.max(0.5, r) * 2.6 * back)), target: c };
}

/** Double-click: centre the clicked object, or the clicked spot when that is bare or showing the whole object would back away. */
export function focusPose(pose: Pose, hit: Vec3 | null, box: { c: Vec3; r: number } | null, back = 1): Pose | null {
  if (!hit) return box ? framePose(pose, box.c, box.r, back) : null;
  const d = v3.dist(pose.p, hit);
  if (box) { const f = framePose(pose, box.c, box.r, back); if (v3.dist(f.p, f.target) <= d) return f; }
  if (d > MAX_HIT) return null;
  const off = v3.sub(pose.p, pose.target);
  return { p: v3.add(hit, v3.mul(v3.norm(off), Math.min(v3.len(off), Math.max(1, d / 2)))), target: hit };
}
