// Draws the air around what the view follows: streaks that drift with the wind, grains and haze where there is dust.
import * as THREE from 'three';
import type { AirField } from '../physics/Air';
import type { Vec3 } from '../model/types';
import { v3 } from '../util/math';

/** Half the size of the box around the agent that is filled, in meters. */
const BOX: Vec3 = [7, 3, 7];
/** Of the streaks, the first few show the wind; the others only show where there is dust, the more the denser it is. */
const COUNT = 2000, WIND = 500;
/** A streak is as long as the way of the wind in this time, in seconds. */
const TRACE = 0.12;
/** After this many seconds a streak starts anew somewhere else: eddies would drive them all into the same corners. */
const LIFE = 1.5;

export class AirView {
  private pos = new Float32Array(COUNT * 3); private vel = new Float32Array(COUNT * 3);
  private age = Float32Array.from({ length: COUNT }, () => Math.random() * LIFE);
  private look = new Float32Array(COUNT * 4); // color, and how clearly it shows
  private geometry = new THREE.BufferGeometry();
  private marks = new THREE.Group();
  private turn = 0; private t = -1;
  private haze: { much: number; color: THREE.Color; around: THREE.Vector3 } | null = null;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < COUNT * 3; i++) this.pos[i] = Math.random() * 2 * BOX[i % 3];
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(COUNT * 8), 4).setUsage(THREE.DynamicDrawUsage));
    const look = { vertexColors: true, transparent: true, depthWrite: false };
    // both ends of every streak are points too: the front one is the grain, the other cannot be seen
    this.marks.add(new THREE.LineSegments(this.geometry, new THREE.LineBasicMaterial(look)), new THREE.Points(this.geometry, new THREE.PointsMaterial({ ...look, size: 2, sizeAttenuation: false })));
    for (const m of this.marks.children) { m.frustumCulled = false; m.renderOrder = 10; m.raycast = () => {}; }
    this.marks.visible = false; scene.add(this.marks);
    // The haze is only there while a picture is drawn, so that nothing else has to know of it: not a change of theme, not a thumbnail.
    const fog = scene.fog as THREE.Fog, back = scene.background as THREE.Color, was = { fog: new THREE.Color(), back: new THREE.Color(), near: 0, far: 0 };
    let on = false;
    scene.onBeforeRender = (_r, _s, camera) => {
      if (!this.haze) return;
      const { much, color, around } = this.haze, d = camera.position.distanceTo(around);
      was.fog.copy(fog.color); was.back.copy(back); was.near = fog.near; was.far = fog.far; on = true;
      fog.color.lerp(color, much * 0.6); back.lerp(color, much * 0.6);
      fog.near += (d * 0.7 - fog.near) * much; fog.far += (d + 25 - fog.far) * much; // what the view follows can always be made out
    };
    scene.onAfterRender = () => { if (on) { fog.color.copy(was.fog); back.copy(was.back); fog.near = was.near; fog.far = was.far; on = false; } };
  }

  /** `air` null: nothing to draw, as in the editor. `dt` 0: everything stays where it is and only shows the wind of the moment `t`.
   *  Returns whether there is anything to move. */
  update(dt: number, air: AirField | null, around: Vec3, t: number, most: number): boolean {
    this.marks.visible = !!air;
    if (!air) { this.haze = null; this.t = -1; return false; }
    const here = air(around, t), n = Math.min(COUNT, most);
    this.haze = here.dust > 0 ? { much: 1 - (1 - here.dust) ** 3, color: colorOf(here.color), around: new THREE.Vector3(...around) } : null;
    // the wind of a streak hardly changes from one picture to the next, so a quarter of them get theirs anew; all when the moment is another one
    const all = this.t < 0 || (!dt && t !== this.t) || Math.abs(t - this.t) > 0.5;
    this.t = t; this.turn = (this.turn + 1) % 4;
    const low: Vec3 = [around[0] - BOX[0], around[1] < 0 ? around[1] - BOX[1] : Math.max(0.05, around[1] - BOX[1]), around[2] - BOX[2]];
    const { pos, vel, look } = this, ends = this.geometry.attributes.position as THREE.BufferAttribute, colors = this.geometry.attributes.color as THREE.BufferAttribute, P = ends.array, C = colors.array;
    for (let i = 0; i < n; i++) {
      const a = i * 3, b = i * 4, p = i * 6, c = i * 8;
      const fresh = (this.age[i] += dt) > LIFE; if (fresh) { this.age[i] = 0; for (let k = 0; k < 3; k++) pos[a + k] = low[k] + Math.random() * 2 * BOX[k]; vel.fill(0, a, a + 3); }
      let edge = 1; // it fades towards the sides of the box, where it goes round to the other side
      for (let k = 0; k < 3; k++) {
        const side = 2 * BOX[k], x = (pos[a + k] + vel[a + k] * dt - low[k]) % side, at = x < 0 ? x + side : x;
        pos[a + k] = low[k] + at; if (k !== 1) edge = Math.min(edge, at / 2, (side - at) / 2);
      }
      if (all || fresh || i % 4 === this.turn) {
        const { wind, dust, color } = air([pos[a], pos[a + 1], pos[a + 2]], t); vel.set(wind, a);
        const much = i < COUNT * (1 - (1 - dust) ** 2) ? 1 : i < WIND ? Math.min(0.7, v3.len(wind) / 6) : 0; // still, clear air cannot be seen
        if (much) { if (dust > 0) colorOf(color).toArray(look, b); else look.set(PALE, b); }
        look[b + 3] = much;
      }
      const show = look[b + 3] * edge * Math.sin(Math.PI * this.age[i] / LIFE);
      for (let k = 0; k < 3; k++) { P[p + k] = pos[a + k]; P[p + 3 + k] = pos[a + k] - vel[a + k] * TRACE; C[c + k] = C[c + 4 + k] = look[b + k]; }
      C[c + 3] = show;
    }
    this.geometry.setDrawRange(0, n * 2); ends.needsUpdate = colors.needsUpdate = true;
    return dt > 0;
  }
}

const PALE = [0.75, 0.88, 1];
const seen = new Map<string, THREE.Color>();
const colorOf = (s: string) => { let c = seen.get(s); if (!c) seen.set(s, c = new THREE.Color(s)); return c; };
