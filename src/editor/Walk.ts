// Moving through the scene by hand: press twice, hold the second time and drag, and the ground comes along with the pointer. Pure maths.
import type { Vec3 } from '../model/types';
import { quat, v3, type Quat } from '../util/math';

/** A press of the mouse button, a pen or a finger: where in the window, and when. */
export interface Press { x: number; y: number; t: number; touch: boolean }
/** The camera. Flat: without perspective, as in the straight views. */
export interface Eye { p: Vec3; target: Vec3; q: Quat; flat: boolean }
/** A place in the picture, to the right and up from its middle: in meters in a flat view, else in meters for every meter of depth. */
export type Spot = [x: number, y: number];

const TWICE = 500; // ms from press to press, what most systems take for a double-click
const FASTEST = 10; // how many times faster than the orbit target the ground may go by; close to the horizon a pixel covers many meters

/** Whether two presses are a double-click. A finger does not hit the same spot as well as a mouse does. */
export const isSecond = (a: Press, b: Press) => a.touch === b.touch && b.t - a.t < TWICE && Math.hypot(b.x - a.x, b.y - a.y) < (b.touch ? 30 : 6);
/** Whether a press has gone too far for a click. */
export const isDrag = (a: Press, x: number, y: number) => Math.hypot(x - a.x, y - a.y) > (a.touch ? 8 : 5);

/** How far the camera moves for what was at one place of the picture to come to another: the ground, or in a flat view the picture itself.
 *  Height and angle stay. Going back to the first place takes the camera back too, also from beyond the horizon. */
export function dragShift({ p, target, q, flat }: Eye, from: Spot, to: Spot): Vec3 {
  const right = quat.rotate(q, [1, 0, 0]), up = quat.rotate(q, [0, 1, 0]);
  if (flat) return v3.add(v3.mul(right, from[0] - to[0]), v3.mul(up, from[1] - to[1]));
  const r = v3.dist(p, target), h = Math.max(Math.abs(p[1]), r * 0.05), side = p[1] < 0 ? -1 : 1; // side: from below, the ground is a ceiling
  const sin = quat.rotate(q, [0, 0, 1])[1], cos = Math.max(up[1], 1e-6), least = Math.sqrt(h / (FASTEST * Math.max(r, h)));
  // where the ray through a place meets the ground, seen from the camera; flatter rays go on at the speed of the flattest one that counts
  const ground = ([x, y]: Spot) => {
    const steep = side * (sin - y * cos), d = Math.max(steep, least), at = steep < least ? (sin - side * least) / cos : y;
    return { ahead: h * ((cos + at * sin) / d + (side * (y - at)) / least ** 2), across: (h * x) / d };
  };
  const a = ground(from), b = ground(to), ahead: Vec3 = [right[2], 0, -right[0]]; // level, also when the camera looks straight down
  return v3.add(v3.mul(ahead, a.ahead - b.ahead), v3.mul(right, a.across - b.across));
}
