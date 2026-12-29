import type { Vec3 } from '../model/types';

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const DEG = Math.PI / 180;
/** The factor nearest to `f` that puts the longest side on a grid of `step`, never zero. A press exactly on the centre gives no usable factor: no change. */
export const evenScale = (longest: number, f: number, step: number) => (Number.isFinite(f) ? (Math.max(1, Math.round((longest * f) / step)) * step) / longest : 1);

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: Vec3) => Math.hypot(a[0], a[1], a[2]),
  norm: (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  dist: (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)],
};

/** Quaternion [x,y,z,w] helpers, enough for FK and sensors without pulling three.js into workers. */
export type Quat = [number, number, number, number];
export const quat = {
  id: (): Quat => [0, 0, 0, 1],
  axisAngle: (ax: Vec3, a: number): Quat => { const n = v3.norm(ax), s = Math.sin(a / 2); return [n[0] * s, n[1] * s, n[2] * s, Math.cos(a / 2)]; },
  mul: (a: Quat, b: Quat): Quat => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ],
  inv: (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]],
  rotate: (q: Quat, v: Vec3): Vec3 => {
    const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
    return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
  },
  fromEulerDeg: (e: Vec3): Quat => {
    const [x, y, z] = e.map(d => (d * DEG) / 2), c1 = Math.cos(x), c2 = Math.cos(y), c3 = Math.cos(z), s1 = Math.sin(x), s2 = Math.sin(y), s3 = Math.sin(z);
    return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3]; // XYZ order, matches three.js
  },
  /** The angles that `fromEulerDeg` turns into q. */
  toEulerDeg: ([x, y, z, w]: Quat): Vec3 => {
    const m13 = 2 * (x * z + w * y), b = Math.asin(Math.max(-1, Math.min(1, m13)));
    const [a, c] = Math.abs(m13) < 0.9999999 ? [Math.atan2(-2 * (y * z - w * x), 1 - 2 * (x * x + y * y)), Math.atan2(-2 * (x * y - w * z), 1 - 2 * (y * y + z * z))]
      : [Math.atan2(2 * (y * z + w * x), 1 - 2 * (x * x + z * z)), 0]; // looking straight along the axis: only the sum of the two counts
    return [a / DEG, b / DEG, c / DEG];
  },
  /** signed rotation of q around unit axis (swing-twist decomposition) */
  twist: (q: Quat, axis: Vec3): number => {
    const d = q[0] * axis[0] + q[1] * axis[1] + q[2] * axis[2];
    let a = 2 * Math.atan2(d, q[3]);
    if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI;
    return a;
  },
};

/** Seeded PRNG (mulberry32) so training runs are reproducible from the seed. */
export function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return {
    next,
    /** Where the sequence is; a generator that is put there goes on with the same numbers. */
    at: () => s, goTo: (state: number) => { s = state >>> 0; },
    range: (a: number, b: number) => a + (b - a) * next(),
    int: (n: number) => Math.floor(next() * n),
    gauss: () => { const u = 1 - next(), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); },
  };
}
export type Rng = ReturnType<typeof rng>;
