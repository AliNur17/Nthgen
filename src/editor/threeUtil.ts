import * as THREE from 'three';
import type { AgentDef, BodyPart, ControlMode, JointDef, LightProps, MeshData, SceneObject, Vec3, ZoneRole } from '../model/types';
import { triangulate, edges, prismFromPolygon } from '../geometry/MeshData';
import { childrenOf } from '../skeleton/Skeleton';
import { lightProps } from '../model/defaults';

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

/** How surfaces are drawn: the shading, and whether creases get a dark line. */
export interface Look { shading: 'solid' | 'wire' | 'material'; edges: boolean }
const DARK = 0x0b0d10;
/** Marks something drawn on top of a thing: never picked, and not part of its outline. */
function trim<T extends THREE.Object3D>(o: T): T { o.raycast = () => {}; o.userData.halo = true; return o; }

/** A thin dark shell, 6 mm at any scale, so that bodies that cross or touch stay apart. */
export function shell(geo: THREE.BufferGeometry, scale: Vec3 = [1, 1, 1]) {
  geo.computeBoundingBox();
  const size = geo.boundingBox!.getSize(new THREE.Vector3()), c = geo.boundingBox!.getCenter(new THREE.Vector3()), k = (s: number, by: number) => 1 + 0.012 / Math.max(0.02, s * Math.abs(by));
  const m = trim(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: DARK, side: THREE.BackSide })));
  m.scale.set(k(size.x, scale[0]), k(size.y, scale[1]), k(size.z, scale[2]));
  m.position.set(c.x * (1 - m.scale.x), c.y * (1 - m.scale.y), c.z * (1 - m.scale.z));
  return m;
}
/** Dark lines along the creases. The angle is just above the one between the facets of a round limb or a 12-sided column. */
export const creases = (geo: THREE.BufferGeometry) => trim(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 31), new THREE.LineBasicMaterial({ color: DARK })));
/** Solid view: one neutral gray, a step lighter or darker from thing to thing. */
export function solidGray(id: string) { let n = 0; for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0; return new THREE.Color().setHSL(0.6, 0.06, 0.42 + (n % 5) * 0.045); }
/** Every edge has a face on both sides; only then does the inside never show. */
export function isClosed(m: MeshData) {
  const n = new Map<string, number>();
  for (const f of m.F) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = a < b ? `${a}|${b}` : `${b}|${a}`; n.set(k, (n.get(k) ?? 0) + 1); });
  return n.size > 0 && [...n.values()].every(x => x === 2);
}

/** Line and gap in meters: kinds of zones differ by their border, not only by color. */
const DASH: Partial<Record<ZoneRole, [number, number]>> = { finish: [0.4, 0.15], hazard: [0.12, 0.1], penalty: [0.12, 0.1], boundary: [0.05, 0.12], spawn: [0.05, 0.12] };
export function zoneBorder(geo: THREE.BufferGeometry, scale: Vec3, role: ZoneRole, color: string) {
  const e = new THREE.EdgesGeometry(geo, 20), dash = DASH[role];
  if (!dash) return new THREE.LineSegments(e, new THREE.LineBasicMaterial({ color }));
  const p = e.getAttribute('position'), at = new Float32Array(p.count), d = (i: number, k: 0 | 1 | 2) => (p.getComponent(i + 1, k) - p.getComponent(i, k)) * scale[k];
  for (let i = 0; i < p.count; i += 2) at[i + 1] = Math.hypot(d(i, 0), d(i, 1), d(i, 2)); // real lengths, so that a stretched zone keeps its pattern
  e.setAttribute('lineDistance', new THREE.BufferAttribute(at, 1));
  return new THREE.LineSegments(e, new THREE.LineDashedMaterial({ color, dashSize: dash[0], gapSize: dash[1] }));
}

/** Sunlight whose shadows cover a 30 m square around its target. */
export function sunLight(color: THREE.ColorRepresentation, intensity: number) {
  const l = new THREE.DirectionalLight(color, intensity);
  l.castShadow = true; l.shadow.mapSize.set(2048, 2048); Object.assign(l.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, far: 60 });
  return l;
}

/** The ground: invisible except for shadows and the pools that spotlights and bulbs throw on it. */
export function groundMaterial() {
  // Zones and planes lie at exactly the same height. The ground always loses to them: without the offset both win in patches, which change with every movement of the camera.
  const m = new THREE.ShadowMaterial({ opacity: 0.28, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 8 });
  m.premultipliedAlpha = true; // so one pass can both darken (alpha) and add light (colour)
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vEye;\nvoid main() {').replace('#include <project_vertex>', '#include <project_vertex>\nvEye = mvPosition.xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'varying vec3 vEye;\nvoid main() {')
      .replace('gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );', `
        float mask = getShadowMask();
        vec3 up = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), pool = vec3( 0.0 );
        IncidentLight il;
        #if NUM_SPOT_LIGHTS > 0
        for ( int i = 0; i < NUM_SPOT_LIGHTS; i ++ ) { getSpotLightInfo( spotLights[ i ], vEye, il ); pool += il.color * max( dot( up, il.direction ), 0.0 ); }
        #endif
        #if NUM_POINT_LIGHTS > 0
        for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) { getPointLightInfo( pointLights[ i ], vEye, il ); pool += il.color * max( dot( up, il.direction ), 0.0 ); }
        #endif
        gl_FragColor = vec4( pool * 0.11 * mix( 0.35, 1.0, mask ), opacity * ( 1.0 - mask ) );`)
      .replace('#include <fog_fragment>', '#ifdef USE_FOG\ngl_FragColor *= 1.0 - smoothstep( fogNear, fogFar, vFogDepth );\n#endif')
      .replace('#include <premultiplied_alpha_fragment>', '');
  };
  return m;
}

/** A light fixture: the light itself, and a body to see and click. Beams leave a spotlight along -Y, a ground light along +Y. */
export function lightFixture(props: LightProps, sel: unknown): { light: THREE.Light; body: THREE.Object3D[] } {
  const L = lightProps(props), add = (geo: THREE.BufferGeometry, mat: THREE.Material) => { const m = new THREE.Mesh(geo, mat); m.userData.sel = sel; return m; };
  if (L.kind === 'spot') {
    const light = new THREE.SpotLight(L.color, L.intensity * 20, L.range, (Math.min(170, L.angle) / 2) * Math.PI / 180, L.softness);
    light.position.set(0, 0, 0); light.target.position.set(0, -1, 0);
    light.castShadow = L.shadows; light.shadow.mapSize.set(1024, 1024); light.shadow.camera.near = 0.3; light.shadow.bias = -0.0005;
    const housing = add(new THREE.CylinderGeometry(0.1, 0.2, 0.34, 20), new THREE.MeshStandardMaterial({ color: 0x3a414d, roughness: 0.6 })); housing.position.y = 0.17;
    const lens = add(new THREE.CircleGeometry(0.18, 20), new THREE.MeshBasicMaterial({ color: L.color })); lens.rotation.x = Math.PI / 2; lens.position.y = -0.005;
    return { light, body: [light.target, housing, lens] };
  }
  if (L.kind === 'ground') {
    // shines up from one radius below the disc, so the beam is as wide as the disc there and nothing above gets too close to the source
    const light = new THREE.SpotLight(L.color, L.intensity * 4 * L.radius ** 2, L.radius + L.range, Math.PI / 4, 0.7);
    light.position.set(0, -L.radius, 0); light.target.position.set(0, 1, 0);
    const glow = (r: number, a: number, order: number) => {
      const geo = new THREE.CircleGeometry(r, 64), n = geo.getAttribute('position').count, c = new THREE.Color(L.color), col = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b, i === 0 || r === L.radius ? a : 0], i * 4); // vertex 0 is the centre
      geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
      const m = add(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 }));
      m.rotation.x = -Math.PI / 2; m.position.y = 0.004; m.renderOrder = order;
      return m;
    };
    const k = Math.min(1, L.intensity / 2), halo = glow(L.radius * 2.5, 0.35 * k, 1);
    halo.raycast = () => {}; halo.userData.halo = true; // only the disc is clickable and outlined
    return { light, body: [light.target, halo, glow(L.radius, 0.15 + 0.35 * k, 1.5)] };
  }
  const light = L.kind === 'directional' ? sunLight(L.color, L.intensity) : L.kind === 'point' ? new THREE.PointLight(L.color, L.intensity * 4, L.range) : new THREE.AmbientLight(L.color, L.intensity);
  return { light, body: [add(new THREE.SphereGeometry(0.12, 10, 8), new THREE.MeshBasicMaterial({ color: L.color, wireframe: true }))] };
}

/** Line on the ground behind a moving agent. It keeps every point, however far the agent goes. */
export class GroundTrail extends THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial> {
  private used = 0;
  constructor(color: number, opacity: number) {
    super(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
    this.frustumCulled = false; // three.js never refreshes the cached bounds, so a growing line would vanish once its start left the view
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(512 * 3), 3));
    this.geometry.setDrawRange(0, 0);
  }
  /** Adds a point once the agent has moved at least 3 cm along the ground. */
  extend(x: number, z: number) {
    let at = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const n = this.used;
    if (n && Math.hypot(x - at.getX(n - 1), z - at.getZ(n - 1)) <= 0.03) return;
    if (n === at.count) {
      const bigger = new Float32Array(at.array.length * 2); bigger.set(at.array);
      this.geometry.dispose(); // frees the old GPU buffer
      at = new THREE.BufferAttribute(bigger, 3); this.geometry.setAttribute('position', at);
    }
    at.setXYZ(n, x, 0.02, z); at.addUpdateRange(n * 3, 3); at.needsUpdate = true;
    this.geometry.setDrawRange(0, ++this.used);
  }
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

/** The ball around a box. */
export const sphere = (b: THREE.Box3) => ({ c: b.getCenter(new THREE.Vector3()).toArray() as Vec3, r: b.getSize(new THREE.Vector3()).length() / 2 });
export function disposeTree(o: THREE.Object3D) {
  o.traverse(c => {
    if (c instanceof THREE.Light || c instanceof THREE.InstancedMesh) c.dispose(); // frees its shadow map, or where its copies stand
    const m = c as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach(x => x.dispose()); else mat?.dispose();
  });
}

export const v3t = (v: Vec3) => new THREE.Vector3(v[0], v[1], v[2]);
