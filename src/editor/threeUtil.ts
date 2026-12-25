import * as THREE from 'three';
import type { AgentDef, BodyPart, ControlMode, JointDef, MeshData, SceneObject, Vec3 } from '../model/types';
import { triangulate, edges, prismFromPolygon } from '../geometry/MeshData';
import { childrenOf } from '../skeleton/Skeleton';

export function meshGeometry(m: MeshData): THREE.BufferGeometry {
  const tris = triangulate(m), pos = new Float32Array(tris.length * 9), face = new Float32Array(tris.length * 3);
  tris.forEach(([a, b, c, fi], i) => { pos.set(m.V[a], i * 9); pos.set(m.V[b], i * 9 + 3); pos.set(m.V[c], i * 9 + 6); face[i * 3] = face[i * 3 + 1] = face[i * 3 + 2] = fi; });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('faceIndex', new THREE.BufferAttribute(face, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

export function edgeGeometry(m: MeshData): THREE.BufferGeometry {
  const E = edges(m), pos = new Float32Array(E.length * 6);
  E.forEach(([a, b], i) => { pos.set(m.V[a], i * 6); pos.set(m.V[b], i * 6 + 3); });
  return new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
}

export const ctlColor: Record<ControlMode | 'selected' | 'invalid', number> = {
  stiff: 0x8a94a6, free: 0xd0d6de, ai: 0x4c9aff, timeline: 0xe8c547, hybrid: 0x3ecf6e, selected: 0xf08c2e, invalid: 0xe5484d,
};

/** Each control mode's letter, so the modes can be told apart without seeing colour. */
export const CTL_LETTER: Record<ControlMode, string> = { ai: 'A', timeline: 'T', hybrid: 'H', free: 'P', stiff: 'S' };

export function partGeometry(pt: BodyPart): THREE.BufferGeometry {
  const [x, y, z] = pt.size;
  switch (pt.shape) {
    case 'box': return new THREE.BoxGeometry(x, y, z);
    case 'sphere': return new THREE.SphereGeometry(x / 2, 20, 14);
    case 'capsule': return new THREE.CapsuleGeometry(x / 2, Math.max(0.001, y - x), 6, 14);
    case 'cylinder': return new THREE.CylinderGeometry(x / 2, x / 2, y, 20);
    case 'mesh': return pt.mesh ? meshGeometry(pt.mesh) : new THREE.SphereGeometry(0.05);
  }
}

/** The same automatic collider the simulation uses for a joint without attached geometry. */
export function defaultPartFor(a: AgentDef, j: JointDef): { geo: THREE.BufferGeometry; pos: Vec3; quat: THREE.Quaternion } {
  const kids = childrenOf(a, j.id);
  if (kids.length === 1) {
    const d = new THREE.Vector3(...kids[0].position).sub(new THREE.Vector3(...j.position)), L = d.length();
    if (L > 1e-4) {
      const r = Math.min(0.07, L * 0.18);
      return { geo: new THREE.CapsuleGeometry(r, Math.max(0.001, L * 0.9 - 2 * r), 4, 10), pos: d.clone().multiplyScalar(0.5).toArray() as Vec3, quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()) };
    }
  }
  return { geo: new THREE.SphereGeometry(j.parentId ? 0.06 : 0.1, 14, 10), pos: [0, 0, 0], quat: new THREE.Quaternion() };
}

export function zoneGeometry(o: SceneObject): THREE.BufferGeometry {
  const z = o.zone!;
  if (z.shape === 'sphere') return new THREE.SphereGeometry(0.5, 24, 16);
  if (z.shape === 'polygon' && z.points.length >= 3) return meshGeometry(prismFromPolygon(z.points, Math.max(0.02, z.height)));
  if (z.shape === 'polyline' && z.points.length >= 2) {
    const w = z.pathWidth / 2, pos: number[] = [];
    for (let i = 0; i + 1 < z.points.length; i++) {
      const a = z.points[i], b = z.points[i + 1], dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz) || 1, nx = (-dz / L) * w, nz = (dx / L) * w;
      const q = [[a[0] + nx, 0.01, a[2] + nz], [b[0] + nx, 0.01, b[2] + nz], [b[0] - nx, 0.01, b[2] - nz], [a[0] - nx, 0.01, a[2] - nz]];
      pos.push(...q[0], ...q[2], ...q[1], ...q[0], ...q[3], ...q[2]);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); return g;
  }
  return new THREE.BoxGeometry(1, 1, 1);
}

export function disposeTree(o: THREE.Object3D) {
  o.traverse(c => {
    const m = c as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach(x => x.dispose()); else mat?.dispose();
  });
}

export const v3t = (v: Vec3) => new THREE.Vector3(v[0], v[1], v[2]);
