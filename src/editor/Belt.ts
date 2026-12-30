// The belt of a tracked drive: links on the tightest line around wheels that one action turns together. Only a picture: the grip is that of the wheels.
import * as THREE from 'three';
import type { AgentDef, JointDef } from '../model/types';

/** The joints whose wheels get a belt, one list per action. */
export const trackedJoints = (a: AgentDef): string[][] => a.actions.filter(x => x.type === 'jointSpeed' && x.track).map(x => x.jointIds);

export interface Circle { x: number; y: number; r: number }
const ROUND = 32;
/** The line around circles, counterclockwise, from the point furthest along +x. */
export function around(circles: Circle[]): { x: number; y: number }[] {
  const pts = circles.flatMap(c => Array.from({ length: ROUND }, (_, i) => { const a = (i / ROUND) * Math.PI * 2; return { x: c.x + c.r * Math.cos(a), y: c.y + c.r * Math.sin(a) }; })).sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (ps: typeof pts) => {
    const out: typeof pts = [];
    for (const p of ps) { for (let n = out.length; n > 1 && (out[n - 1].x - out[n - 2].x) * (p.y - out[n - 2].y) - (out[n - 1].y - out[n - 2].y) * (p.x - out[n - 2].x) <= 1e-12; n--) out.pop(); out.push(p); }
    return out;
  };
  const low = half(pts), high = half(pts.reverse());
  return [...high.slice(0, -1), ...low.slice(0, -1)];
}

/** A wheel in the frame of its body: a point on its axle halfway through its width, the axle, how far it reaches from it, and half its width. */
interface Wheel { frame: THREE.Object3D; mid: THREE.Vector3; axis: THREE.Vector3; r: number; half: number; /** The point, as built. */ at: THREE.Vector3 }

function wheel(j: JointDef, frame: THREE.Object3D, solids: THREE.Mesh[]): Wheel {
  const axis = new THREE.Vector3(...j.axis).normalize(), node = new THREE.Vector3(...j.position), hub = j.pivot ? new THREE.Vector3(...j.pivot).sub(node) : new THREE.Vector3(), v = new THREE.Vector3();
  let r = 0, lo = Infinity, hi = -Infinity;
  for (const m of solids) {
    m.updateMatrix(); const at = m.geometry.getAttribute('position');
    for (let i = 0; i < at.count; i++) { v.fromBufferAttribute(at, i).applyMatrix4(m.matrix).sub(hub); const t = v.dot(axis); lo = Math.min(lo, t); hi = Math.max(hi, t); r = Math.max(r, v.addScaledVector(axis, -t).length()); }
  }
  const mid = hub.addScaledVector(axis, (lo + hi) / 2);
  return { frame, mid, axis, r, half: (hi - lo) / 2, at: node.add(mid) };
}

export class Belt {
  readonly mesh: THREE.InstancedMesh;
  private far: Wheel; // with the first wheel it gives the direction the belt is measured from
  private turned: number | null = null;
  private phase = 0; // how far the links are from one place to the next, 0 to 1

  /** One belt for every row of at least two wheels: axles about parallel, and wheels in one plane. */
  static of(a: AgentDef, frames: Map<string, THREE.Object3D>, solids: { mesh: THREE.Mesh; joint: string }[], material: () => THREE.Material): Belt[] {
    return trackedJoints(a).flatMap(ids => {
      const rows: Wheel[][] = [];
      for (const j of a.joints) {
        const f = frames.get(j.id); if (!f || !ids.includes(j.id) || j.kind !== 'hinge') continue;
        const w = wheel(j, f, solids.filter(s => s.joint === j.id).map(s => s.mesh));
        const row = rows.find(([o]) => Math.abs(o.axis.dot(w.axis)) > 0.97 && Math.abs(w.at.clone().sub(o.at).dot(o.axis)) < o.half + w.half);
        if (!row) { rows.push([w]); continue; }
        if (row[0].axis.dot(w.axis) < 0) w.axis.negate();
        row.push(w);
      }
      return rows.filter(r => r.length > 1).map(r => new Belt(r, material()));
    });
  }

  private constructor(private wheels: Wheel[], material: THREE.Material) {
    const [w] = wheels, dist = (o: Wheel) => o.at.distanceTo(w.at); this.far = wheels.reduce((b, o) => (dist(o) > dist(b) ? o : b));
    const long = this.line(o => o.at, o => o.axis).long, n = Math.min(160, Math.max(12, Math.round(long / (0.35 * Math.min(...wheels.map(o => o.r)))))), p = long / n, h = p * 0.2, wide = 2 * Math.max(...wheels.map(o => o.half)) * 1.04;
    // a plate with a rib across it; its outer face lies just outside the wheels
    const profile = [[-0.54, -1], [0.54, -1], [0.54, 0.15], [0.17, 0.15], [0.12, 1], [-0.12, 1], [-0.17, 0.15], [-0.54, 0.15]].map(([x, y]) => new THREE.Vector2(x * p, y * h));
    this.mesh = new THREE.InstancedMesh(new THREE.ExtrudeGeometry(new THREE.Shape(profile), { depth: wide, bevelEnabled: false }).translate(0, 0, -wide / 2), material, n);
    this.mesh.frustumCulled = false; this.mesh.raycast = () => {}; // a press goes to the wheels
  }

  /** The line around the wheels in the plane across their axles: X goes from the first wheel to the furthest one, Z along the axle. */
  private line(point: (w: Wheel) => THREE.Vector3, axle: (w: Wheel) => THREE.Vector3) {
    const at = this.wheels.map(point), z = this.wheels.reduce((s, w) => s.add(axle(w)), new THREE.Vector3()).normalize(), x = at[this.wheels.indexOf(this.far)].clone().sub(at[0]); x.addScaledVector(z, -x.dot(z)).normalize();
    const y = z.clone().cross(x), pts = around(at.map((c, i) => { const d = c.clone().sub(at[0]); return { x: d.dot(x), y: d.dot(y), r: this.wheels[i].r }; }));
    return { from: at[0], x, y, z, pts, long: pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + Math.hypot(q.x - p.x, q.y - p.y); }, 0) };
  }

  /** Lay the links around the wheels where they are now, moved on by as much as the first wheel has turned. */
  update() {
    const { from, x, y, z, pts, long } = this.line(w => w.mid.clone().applyQuaternion(w.frame.quaternion).add(w.frame.position), w => w.axis.clone().applyQuaternion(w.frame.quaternion));
    const n = this.mesh.count, p = long / n, [w] = this.wheels, spoke = (Math.abs(w.axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).cross(w.axis).applyQuaternion(w.frame.quaternion), turned = Math.atan2(spoke.dot(y), spoke.dot(x));
    const by = turned - (this.turned ?? turned), step = by - Math.PI * 2 * Math.round(by / (Math.PI * 2)); this.turned = turned;
    this.phase += (step * w.r) / p; this.phase -= Math.floor(this.phase);
    const m = new THREE.Matrix4(), back = z.clone().negate(), along = new THREE.Vector3(), out = new THREE.Vector3();
    for (let i = 0, k = 0, passed = 0; i < pts.length && k < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], l = Math.hypot(b.x - a.x, b.y - a.y), tx = (b.x - a.x) / l, ty = (b.y - a.y) / l;
      along.copy(x).multiplyScalar(tx).addScaledVector(y, ty); out.copy(x).multiplyScalar(ty).addScaledVector(y, -tx);
      for (; k < n && (k + this.phase) * p <= passed + l + (i === pts.length - 1 ? 1e-6 : 0); k++) {
        const s = (k + this.phase) * p - passed;
        this.mesh.setMatrixAt(k, m.makeBasis(along, out, back).setPosition(from.x + x.x * a.x + y.x * a.y + along.x * s, from.y + x.y * a.x + y.y * a.y + along.y * s, from.z + x.z * a.x + y.z * a.y + along.z * s));
      }
      passed += l;
    }
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.boundingBox = null; // worked out again when somebody asks how far the agent reaches
  }
}
