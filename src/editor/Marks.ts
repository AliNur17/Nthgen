// Draws what a running simulation measures (the marks of a moment), and what the physics engine works with.
import * as THREE from 'three';
import type { Mark, Mass, PhysicsView, Pose, Shape } from '../physics/Moment';
import { middleOf } from '../physics/Moment';
import type { Vec3 } from '../model/types';
import { v3 } from '../util/math';
import { disposeTree, v3t } from './threeUtil';

export interface Drawn { mark: Mark; color: number; strength: number; dashed?: boolean }

/** Lines or points whose number changes from frame to frame, in buffers that only grow. */
class Bag<T extends THREE.LineSegments | THREE.Points> {
  private pos: number[] = []; private col: number[] = []; private c = new THREE.Color();
  constructor(readonly obj: T, order: number) { obj.frustumCulled = false; obj.renderOrder = order; obj.visible = false; }
  put(p: Vec3, color: number, strength: number) { this.c.setHex(color); this.pos.push(...p); this.col.push(this.c.r, this.c.g, this.c.b, strength); }
  show() {
    const n = this.pos.length / 3, g = this.obj.geometry as THREE.BufferGeometry;
    if ((g.getAttribute('position')?.count ?? 0) < n) { g.dispose(); for (const [name, k] of [['position', 3], ['color', 4]] as const) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * 2 * k), k)); }
    if (n) for (const [name, from] of [['position', this.pos], ['color', this.col]] as const) { const a = g.getAttribute(name) as THREE.BufferAttribute; (a.array as Float32Array).set(from); a.needsUpdate = true; }
    g.setDrawRange(0, n); this.obj.visible = n > 0; this.pos.length = this.col.length = 0;
  }
}

function disc(paint: (g: CanvasRenderingContext2D, n: number) => void): THREE.CanvasTexture { const c = document.createElement('canvas'), n = (c.width = c.height = 64); paint(c.getContext('2d')!, n); return new THREE.CanvasTexture(c); }
const DASH = 0.27; // metres from one dash to the next
export class MarkLayer {
  readonly group = new THREE.Group();
  private solid = new Bag(new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true })), 19); // rays end where they hit, so things may cover them
  private over = new Bag(new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: false })), 22);
  private dots = new Bag(new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ vertexColors: true, transparent: true, depthTest: false, size: 9, sizeAttenuation: false })), 23);
  constructor() {
    this.dots.obj.material.map = disc((g, n) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(n / 2, n / 2, n / 2 - 2, 0, 2 * Math.PI); g.fill(); });
    this.group.add(this.solid.obj, this.over.obj, this.dots.obj); }

  draw(all: Drawn[], rays: Drawn[]) {
    for (const { mark: m, color, strength } of rays) { this.solid.put(m.from, color, strength); this.solid.put(m.to!, color, strength); }
    const line = (a: Vec3, b: Vec3, d: Drawn) => { this.over.put(a, d.color, d.strength); this.over.put(b, d.color, d.strength); };
    for (const d of all) {
      const { from, to, arrow } = d.mark; if (!to) { this.dots.put(from, d.color, d.strength); continue; }
      const way = v3.sub(to, from), L = v3.len(way); if (L < 1e-5) continue;
      const n = d.dashed ? Math.min(200, Math.ceil(L / DASH)) : 1;
      for (let i = 0; i < n; i++) line(v3.lerp(from, to, i / n), v3.lerp(from, to, n > 1 ? (i + 0.6) / n : 1), d);
      if (!arrow) continue;
      const u = v3.norm(v3.cross(way, Math.abs(way[1]) < 0.9 * L ? [0, 1, 0] : [1, 0, 0])), w = v3.norm(v3.cross(way, u)), k = Math.min(0.09, L * 0.4), back = v3.sub(to, v3.mul(way, k / L));
      for (const [x, s] of [[u, 1], [u, -1], [w, 1], [w, -1]] as [Vec3, number][]) line(to, v3.add(back, v3.mul(x, s * k * 0.45)), d);
    }
    for (const b of [this.solid, this.over, this.dots]) b.show();
  }
}

// ---------------- physics ----------------

const COLOR: Record<Shape['kind'], number> = { agent: 0x4c9aff, static: 0x9aa5b8, dynamic: 0x3ecf6e, kinematic: 0xe8c547 };
/** A part of a circle around y at height h, or, turned up, around z. */
function ring(r: number, h: number, up = false, from = 0, to = 2 * Math.PI): THREE.Vector3[] {
  const n = 24, at = (i: number) => { const w = from + ((to - from) * i) / n; return up ? new THREE.Vector3(Math.cos(w) * r, h + Math.sin(w) * r, 0) : new THREE.Vector3(Math.cos(w) * r, h, Math.sin(w) * r); };
  return Array.from({ length: n }, (_, i) => [at(i), at(i + 1)]).flat();
}
const turned = (pts: THREE.Vector3[]) => pts.map(p => new THREE.Vector3(p.z, p.y, p.x));

function outline(s: Shape, solid: THREE.BufferGeometry): THREE.BufferGeometry {
  const [r, h] = s.size, half = h / 2;
  if (s.form === 'ball') { const up = ring(r, 0, true); return new THREE.BufferGeometry().setFromPoints([...ring(r, 0), ...up, ...turned(up)]); }
  if (s.form === 'capsule') { const side = [...ring(r, half, true, 0, Math.PI), ...ring(r, -half, true, Math.PI, 2 * Math.PI), ...[r, -r].flatMap(x => [new THREE.Vector3(x, -half, 0), new THREE.Vector3(x, half, 0)])]; return new THREE.BufferGeometry().setFromPoints([...ring(r, half), ...ring(r, -half), ...side, ...turned(side)]); }
  return new THREE.EdgesGeometry(solid, 12);
}
function solidOf(s: Shape): THREE.BufferGeometry {
  const [a, b, c] = s.size;
  switch (s.form) {
    case 'ball': return new THREE.SphereGeometry(a, 24, 16);
    case 'box': return new THREE.BoxGeometry(a, b, c);
    case 'capsule': return new THREE.CapsuleGeometry(a, b, 6, 20);
    case 'cylinder': return new THREE.CylinderGeometry(a, a, b, 24);
    case 'cone': return new THREE.ConeGeometry(a, b, 24);
    case 'mesh': { const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(s.vertices!, 3)); if (s.indices) g.setIndex(new THREE.BufferAttribute(s.indices, 1)); return g; }
  }
}
/** The sign for a middle of mass: a disc in four parts. */
const middleSign = () => disc((g, n) => {
  for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#14161a' : '#fff'; g.beginPath(); g.moveTo(n / 2, n / 2); g.arc(n / 2, n / 2, n / 2 - 5, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2); g.fill(); }
  g.strokeStyle = '#fff'; g.lineWidth = 4; g.beginPath(); g.arc(n / 2, n / 2, n / 2 - 4, 0, 2 * Math.PI); g.stroke();
});

/** Collision shapes as the engine has them, the middle of each body's mass, and the point each agent balances on. */
export class PhysicsLayer {
  readonly group = new THREE.Group();
  private bodies = new Map<string, THREE.Group>(); private parts: { of: string; is: THREE.Object3D }[] = []; private masses: Mass[] = []; private agents: { id: string; sign: THREE.Points; drop: THREE.Line; at: Vec3 | null; mass: number }[] = [];
  private sign: THREE.CanvasTexture | null = null;

  set(view: PhysicsView | null) {
    disposeTree(this.group); this.group.clear(); this.bodies.clear(); this.parts = []; this.masses = view?.masses ?? []; this.agents = []; if (!view) return;
    for (const s of view.shapes) {
      const home = this.home(s.body), solid = solidOf(s), color = COLOR[s.kind], g = new THREE.Group();
      const face = new THREE.Mesh(solid, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })), edge = new THREE.LineSegments(outline(s, solid), new THREE.LineBasicMaterial({ color }));
      face.renderOrder = 16; edge.renderOrder = 17; g.add(face, edge); g.position.set(...s.pose.p); g.quaternion.set(...s.pose.q); home.add(g); this.parts.push({ of: s.of, is: g });
    }
    for (const m of this.masses) {
      const dot = new THREE.Points(new THREE.BufferGeometry().setFromPoints([v3t(m.com)]), new THREE.PointsMaterial({ color: 0xffffff, size: 5, sizeAttenuation: false, depthTest: false, transparent: true })); dot.renderOrder = 24; dot.name = 'middle'; this.home(m.body).add(dot); this.parts.push({ of: m.agent, is: dot });
    }
    for (const id of new Set(this.masses.map(m => m.agent))) {
      const sign = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), new THREE.PointsMaterial({ map: (this.sign ??= middleSign()), size: 20, sizeAttenuation: false, depthTest: false, transparent: true })), drop = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false }));
      sign.renderOrder = 25; drop.renderOrder = 24; sign.name = 'balance'; sign.frustumCulled = drop.frustumCulled = false; this.group.add(sign, drop);
      this.agents.push({ id, sign, drop, at: null, mass: this.masses.filter(m => m.agent === id).reduce((n, m) => n + m.mass, 0) });
    }
  }
  private home(body: string | null) { const key = body ?? ''; let g = this.bodies.get(key); if (!g) { g = new THREE.Group(); this.bodies.set(key, g); this.group.add(g); } return g; }

  /** `gone`: objects and agents that were taken out of the scene. */
  pose(of: (id: string) => Pose | undefined, gone: ReadonlySet<string> = new Set()) {
    for (const x of this.parts) x.is.visible = !gone.has(x.of);
    for (const [id, g] of this.bodies) { const t = id ? of(id) : null; if (t) { g.position.set(...t.p); g.quaternion.set(...t.q); } }
    for (const a of this.agents) {
      const at = (a.at = gone.has(a.id) ? null : middleOf(this.masses.filter(m => m.agent === a.id), of)); a.sign.visible = a.drop.visible = !!at; if (!at) continue;
      a.sign.position.set(...at); a.drop.position.set(...at); a.drop.scale.y = Math.max(1e-3, at[1]);
    }
  }
  get labels() { return this.agents.filter(a => a.at).map(a => ({ at: a.at!, text: `${a.mass.toFixed(a.mass < 10 ? 2 : 1)} kg`, rank: 3, shift: [44, 0] as [number, number] })); }
}
