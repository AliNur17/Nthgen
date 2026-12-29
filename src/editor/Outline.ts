// Outlines around what is selected or under the pointer: the same width at any distance and for any shape, and visible
// through other objects. The things are drawn flat into a small mask picture; one pass over the view then colors
// every point that lies just outside of them. Nothing is drawn when nothing is outlined.
import * as THREE from 'three';

export type OutlineState = 'hover' | 'selected' | 'active';
export interface Outlined { shapes: THREE.Object3D[]; state: OutlineState }
const RANK: Record<OutlineState, number> = { hover: 1, selected: 2, active: 3 }; // where two meet, the higher one is seen
const REACH = 2.5; // CSS pixels: a line of 2, and half a pixel to smooth its outer edge

const flat = (rank: number, id: number) => new THREE.ShaderMaterial({
  uniforms: { v: { value: new THREE.Vector2(rank / 255, id / 255) } }, side: THREE.DoubleSide, toneMapped: false,
  vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = 6.0; }',
  fragmentShader: 'uniform vec2 v; void main() { gl_FragColor = vec4(v, 0.0, 1.0); }',
});

export class Outline {
  /** Lies over the whole view; part of the scene, so that it is drawn together with everything else. */
  readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private mask = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  private scene = new THREE.Scene();
  private copies: { copy: THREE.Object3D; of: THREE.Object3D }[] = [];
  private flats = new Map<string, THREE.ShaderMaterial>(); // kept: building a shader takes longer than a frame

  constructor() {
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { mask: { value: this.mask.texture }, reach: { value: new THREE.Vector2() }, colors: { value: [0, 1, 2, 3].map(() => new THREE.Vector3()) } },
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        uniform sampler2D mask; uniform vec2 reach; uniform vec3 colors[4]; varying vec2 at;
        vec2 read(vec2 p) { return floor(texture2D(mask, p).rg * 255.0 + 0.5); } // rank, number of the thing
        void main() {
          vec2 here = read(at); float best = 0.0, cover = 0.0;
          for (int i = 0; i < 16; i++) {
            float a = float(i) * 0.3926991;
            vec2 near = read(at + vec2(cos(a), sin(a)) * reach);
            if (near.x > 0.0 && near.y != here.y && (near.x > here.x || (near.x == here.x && near.y > here.y))) { best = max(best, near.x); cover += 0.375; } // the share of the circle that is on the thing says how close it is
          }
          if (best == 0.0) discard;
          gl_FragColor = vec4(colors[int(best)], min(1.0, cover));
        }`,
    }));
    this.quad.frustumCulled = false; this.quad.renderOrder = 60; this.quad.visible = false; this.quad.raycast = () => {};
  }

  setColors(c: Record<OutlineState, string>) {
    for (const s of Object.keys(RANK) as OutlineState[]) { const rgb = new THREE.Color(c[s]).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace); this.quad.material.uniforms.colors.value[RANK[s]].set(rgb.r, rgb.g, rgb.b); }
  }

  set(things: Outlined[]) {
    this.scene.clear(); this.copies = [];
    things.forEach(({ shapes, state }, i) => {
      const key = `${state}|${(i % 250) + 1}`, m = this.flats.get(key) ?? flat(RANK[state], (i % 250) + 1);
      this.flats.set(key, m);
      for (const of of shapes) {
        const o = of as THREE.Mesh, l = of as THREE.LineSegments;
        const copy = o.isMesh ? new THREE.Mesh(o.geometry, m) : l.isLineSegments ? new THREE.LineSegments(l.geometry, m) : (of as THREE.Line).isLine ? new THREE.Line(l.geometry, m) : new THREE.Points(l.geometry, m);
        copy.matrixAutoUpdate = copy.matrixWorldAutoUpdate = copy.frustumCulled = false;
        this.scene.add(copy); this.copies.push({ copy, of });
      }
    });
    this.quad.visible = this.copies.length > 0;
  }

  /** Call before the scene is drawn. The outlines follow whatever has moved since. */
  prepare(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    if (!this.quad.visible) return;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.mask.width !== size.x || this.mask.height !== size.y) this.mask.setSize(size.x, size.y);
    this.quad.material.uniforms.reach.value.set(1 / size.x, 1 / size.y).multiplyScalar(REACH * renderer.getPixelRatio());
    for (const { copy, of } of this.copies) { of.updateWorldMatrix(true, false); copy.matrixWorld.copy(of.matrixWorld); }
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.mask); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(this.scene, camera); renderer.setRenderTarget(null);
    renderer.shadowMap.autoUpdate = shadows;
  }
}
