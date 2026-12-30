// Visual for an agent: one frame per joint body (parts are children), joint markers, pivots, bones.
// Driven either by forward kinematics (editor) or by simulation body transforms.
import * as THREE from 'three';
import type { AgentDef, Vec3 } from '../model/types';
import type { Quat } from '../util/math';
import { Belt } from './Belt';
import { creases, ctlColor, CTL_LETTER, defaultPartFor, partGeometry, shell, solidGray, type Look } from './threeUtil';
import { jointFault, ordered } from '../skeleton/Skeleton';
import type { Sel } from '../app/Store';

const letters = new Map<string, THREE.Texture>();
/** A joint's control-mode letter, drawn on its marker in Rig mode. */
function letter(ch: string, size: number) {
  let map = letters.get(ch);
  if (!map) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d')!; g.font = '700 58px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#0b0d10'; g.fillText(ch, 32, 35);
    letters.set(ch, map = new THREE.CanvasTexture(c));
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }));
  s.scale.setScalar(size); s.renderOrder = 22; s.visible = false; s.name = ch; s.raycast = () => {};
  return s;
}

export class AgentVisual {
  readonly group = new THREE.Group();
  readonly frames = new Map<string, THREE.Object3D>();
  readonly markers = new Map<string, THREE.Mesh>();
  private bones: THREE.LineSegments;
  private parentOf = new Map<string, string>();
  private pivots = new Map<string, THREE.Vector3>(); // child-local pivot offset per joint
  readonly pickables: THREE.Object3D[] = [];
  /** The body shapes, without markers and bones. A joint without parts has its default shape here, under no part. */
  readonly solids: { mesh: THREE.Mesh; joint: string; part?: string }[] = [];
  private belts: Belt[] = [];

  constructor(readonly agent: AgentDef, opts: { ghost?: number; pickable?: boolean; look: Look }) {
    const op = opts.ghost ?? 1, { shading, edges } = opts.look, wireframe = shading === 'wire';
    const body = (id: string, color: THREE.ColorRepresentation, opacity: number) => { const m = { transparent: opacity < 1, opacity, wireframe, depthWrite: op === 1 /* ghosts stand in one another: hiding each other, a different one would win in every picture */, polygonOffset: edges, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }; return shading === 'solid' ? new THREE.MeshLambertMaterial({ color: solidGray(id), ...m }) : new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...m }); };
    for (const j of ordered(agent)) {
      const f = new THREE.Group(); f.name = j.name;
      this.frames.set(j.id, f); this.group.add(f);
      if (j.parentId) this.parentOf.set(j.id, j.parentId);
      const parts = agent.parts.filter(p => p.jointId === j.id);
      if (parts.length) for (const pt of parts) {
        const m = new THREE.Mesh(partGeometry(pt), body(pt.id, pt.color, op));
        m.position.set(...pt.offset); m.rotation.set(...(pt.rotation.map(d => (d * Math.PI) / 180) as Vec3));
        m.castShadow = op === 1;
        if (op === 1 && !wireframe) m.add(shell(m.geometry));
        if (op === 1 && edges) m.add(creases(m.geometry));
        if (opts.pickable) { m.userData.sel = { kind: 'part', id: pt.id, agentId: agent.id } satisfies Sel; this.pickables.push(m); }
        this.solids.push({ mesh: m, joint: j.id, part: pt.id }); f.add(m);
      } else {
        const d = defaultPartFor(agent, j);
        const m = new THREE.Mesh(d.geo, body(j.id, 0x9aa5b4, 0.55 * op));
        if (op === 1 && edges) m.add(creases(m.geometry));
        m.position.set(...d.pos); m.quaternion.copy(d.quat);
        if (opts.pickable) { m.userData.sel = { kind: 'joint', id: j.id, agentId: agent.id } satisfies Sel; this.pickables.push(m); }
        this.solids.push({ mesh: m, joint: j.id }); f.add(m);
      }
      // marker shape tells the joint type apart without relying on colour: sphere hinge, octahedron ball, cube slider
      const r = j.parentId ? 0.035 : 0.05; // sizeMarkers sets the size that is seen
      const geo = j.kind === 'ball' ? new THREE.OctahedronGeometry(r * 1.5) : j.kind === 'slider' ? new THREE.BoxGeometry(r * 1.8, r * 1.8, r * 1.8) : new THREE.SphereGeometry(r, 12, 8);
      const mk = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: ctlColor[j.controlMode], depthTest: false, transparent: true, opacity: op }));
      if (j.parentId && j.pivot && j.kind !== 'slider') {
        const off = new THREE.Vector3(j.pivot[0] - j.position[0], j.pivot[1] - j.position[1], j.pivot[2] - j.position[2]);
        this.pivots.set(j.id, off);
        const pv = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 * op }));
        pv.position.copy(off); pv.renderOrder = 20; pv.name = 'pivot';
        if (opts.pickable) { pv.userData.sel = { kind: 'joint', id: j.id, agentId: agent.id, pivot: true } satisfies Sel; this.pickables.push(pv); }
        f.add(pv);
      }
      mk.renderOrder = 20;
      if (opts.pickable) { mk.userData.sel = { kind: 'joint', id: j.id, agentId: agent.id } satisfies Sel; this.pickables.push(mk); }
      if (opts.pickable && j.parentId) mk.add(letter(jointFault(agent, j) ? '!' : CTL_LETTER[j.controlMode], r * 1.9));
      mk.userData.r = r; this.markers.set(j.id, mk); f.add(mk);
    }
    this.belts = Belt.of(agent, this.frames, this.solids, () => body(agent.id, 0x3b414a, op));
    for (const b of this.belts) { b.mesh.castShadow = op === 1; this.group.add(b.mesh); }
    const pos = new Float32Array(Math.max(1, this.parentOf.size) * 12);
    this.bones = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)), new THREE.LineBasicMaterial({ color: 0xdfe6ee, depthTest: false, transparent: true, opacity: 0.8 * op }));
    this.bones.renderOrder = 19; this.bones.frustumCulled = false;
    this.group.add(this.bones);
  }

  setPose(tf: Map<string, { p: Vec3; q: Quat }>) {
    for (const [id, f] of this.frames) { const t = tf.get(id); if (!t) continue; f.position.set(...t.p); f.quaternion.set(t.q[0], t.q[1], t.q[2], t.q[3]); }
    const arr = this.bones.geometry.attributes.position as THREE.BufferAttribute; let i = 0;
    // bones run centre to centre, bending at the pivot when it is not at the node
    for (const [c, p] of this.parentOf) {
      const a = this.frames.get(p)!.position, f = this.frames.get(c)!, b = f.position, off = this.pivots.get(c);
      const m = off ? off.clone().applyQuaternion(f.quaternion).add(b) : b;
      arr.setXYZ(i++, a.x, a.y, a.z); arr.setXYZ(i++, m.x, m.y, m.z); arr.setXYZ(i++, m.x, m.y, m.z); arr.setXYZ(i++, b.x, b.y, b.z);
    }
    arr.needsUpdate = true;
    for (const b of this.belts) b.update();
  }

  private chosen = new Set<string>();
  setJointColors(selected: Set<string>, invalid: Set<string>) {
    this.chosen = selected;
    for (const j of this.agent.joints) (this.markers.get(j.id)?.material as THREE.MeshBasicMaterial | undefined)?.color.setHex(selected.has(j.id) ? ctlColor.selected : invalid.has(j.id) ? ctlColor.invalid : ctlColor[j.controlMode]);
  }
  /** Markers are as many pixels wide at any distance; seen from far away they shrink with the body instead of covering it. */
  sizeMarkers(px: number, meters: (at: THREE.Vector3) => number) {
    const at = new THREE.Vector3();
    for (const [id, m] of this.markers) {
      if (!m.visible) continue;
      const w = Math.min(0.12, px * meters(m.getWorldPosition(at))) * (this.parentOf.has(id) ? 1 : 1.3), pv = this.pivots.has(id) ? this.frames.get(id)!.getObjectByName('pivot') : null;
      m.scale.setScalar((w / 2 / (m.userData.r as number)) * (this.chosen.has(id) ? 1.4 : 1)); pv?.scale.setScalar(w / 3 / 0.022);
    }
  }
  /** See through the body to its joints. */
  seeThrough(on: boolean) {
    for (const b of this.belts) b.mesh.visible = !on;
    for (const { mesh, part } of this.solids) {
      const m = mesh.material as THREE.Material, opacity = part ? (on ? 0.5 : 1) : on ? 0.35 : 0.55;
      if (m.opacity === opacity) continue;
      if (part) { m.transparent = on; m.needsUpdate = true; } // the default bodies always are
      m.opacity = opacity; for (const c of mesh.children) c.visible = !on;
    }
  }

  showSkeleton(on: boolean, modes = false) { this.bones.visible = on; for (const m of this.markers.values()) { m.visible = on; for (const l of m.children) l.visible = modes || l.name === '!'; } for (const f of this.frames.values()) { const pv = f.getObjectByName('pivot'); if (pv) pv.visible = on; } }
}
