// CPU particles rendered as one THREE.Points per emitter. Emitters run continuously ('always'),
// inside their time range ('timeline'), or burst on simulation events.
import * as THREE from 'three';
import { emitterDefaults } from '../model/defaults';
import type { EmitterProps, ParticlePreset, SceneObject, Vec3 } from '../model/types';

export const PARTICLE_PRESETS: Record<ParticlePreset, Partial<EmitterProps>> = {
  sparks: { rate: 60, burst: 40, speed: 3.5, spread: 50, gravity: -6, drag: 0.4, lifespan: 0.7, size: 0.05, sizeEnd: 0.1, color: '#ffd166', colorEnd: '#ff5a1f', blend: 'additive', collide: true },
  smoke: { rate: 20, burst: 20, speed: 0.6, spread: 25, gravity: 0.6, drag: 0.8, lifespan: 3, size: 0.25, sizeEnd: 3, color: '#8a8f99', colorEnd: '#3a3d44', opacity: 0.45, blend: 'normal', collide: false },
  fire: { rate: 80, burst: 40, speed: 1.2, spread: 18, gravity: 2.5, drag: 1.2, lifespan: 0.8, size: 0.25, sizeEnd: 0.05, color: '#ffcf4a', colorEnd: '#d1261b', blend: 'additive', collide: false },
  dust: { rate: 25, burst: 30, speed: 0.8, spread: 80, gravity: -0.4, drag: 1.5, lifespan: 1.8, size: 0.12, sizeEnd: 0.5, color: '#b59b7a', colorEnd: '#6d5c47', opacity: 0.5, blend: 'normal', collide: true },
  bubbles: { rate: 12, burst: 20, speed: 0.4, spread: 30, gravity: 0.9, drag: 0.6, lifespan: 3, size: 0.1, sizeEnd: 0.16, color: '#bfe8ff', colorEnd: '#7cc6ff', opacity: 0.7, blend: 'normal', collide: false },
  confetti: { rate: 50, burst: 120, speed: 4.5, spread: 40, gravity: -4, drag: 1.0, lifespan: 2.2, size: 0.07, sizeEnd: 0.07, color: '#ff4d8d', colorEnd: '#4dc3ff', colorVar: 0.6, blend: 'normal', collide: true },
  energy: { rate: 90, burst: 60, speed: 1.6, spread: 180, gravity: 0, drag: 2, lifespan: 0.6, size: 0.08, sizeEnd: 0.01, color: '#7ff7ff', colorEnd: '#4c5bff', blend: 'additive', collide: false },
  trail: { rate: 60, burst: 10, speed: 0.05, spread: 10, gravity: 0, drag: 3, lifespan: 1.0, size: 0.08, sizeEnd: 0.0, color: '#4c9aff', colorEnd: '#b18cff', blend: 'additive', collide: false },
  debris: { rate: 20, burst: 35, speed: 3, spread: 60, gravity: -9.8, drag: 0.1, lifespan: 2, size: 0.09, sizeEnd: 0.09, color: '#7d7466', colorEnd: '#4a453d', blend: 'normal', collide: true },
};

/** The values an emitter gets from a preset. What a preset does not name has its usual value, not the one of the preset before. */
export function presetValues(preset: ParticlePreset): Partial<EmitterProps> {
  const looks = new Set(Object.values(PARTICLE_PRESETS).flatMap(x => Object.keys(x)));
  return { ...Object.fromEntries(Object.entries(emitterDefaults()).filter(([k]) => looks.has(k))), ...PARTICLE_PRESETS[preset], preset };
}

const VERT = `attribute float size; attribute vec4 rgba; varying vec4 vC; uniform float scale;
void main(){ vC = rgba; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`;
const FRAG = `varying vec4 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float r = dot(d,d); if (r > 0.25) discard; gl_FragColor = vec4(vC.rgb, vC.a * (1.0 - r * 3.2)); }`;

interface Pool { def: SceneObject; pts: THREE.Points; pos: Float32Array; vel: Float32Array; age: Float32Array; life: Float32Array; size: Float32Array; rgba: Float32Array; base: Float32Array; alive: number; acc: number }

export class ParticleField {
  private pools = new Map<string, Pool>();
  total = 0;
  maxTotal = 20000;
  constructor(private scene: THREE.Scene, private scaleUniform = { value: 600 }) {}

  setHeight(px: number) { this.scaleUniform.value = px * 0.9; }

  /** Rebuild pools to match the project's emitters (keeps live particles of unchanged emitters). */
  sync(emitters: SceneObject[]) {
    const ids = new Set(emitters.map(e => e.id));
    const drop = (id: string, p: Pool) => { this.scene.remove(p.pts); p.pts.geometry.dispose(); (p.pts.material as THREE.Material).dispose(); this.pools.delete(id); this.total -= p.alive; }; // its particles make room for others
    for (const [id, p] of this.pools) if (!ids.has(id)) drop(id, p);
    for (const e of emitters) {
      const ex = this.pools.get(e.id);
      const max = Math.max(1, Math.min(20000, e.emitter!.maxParticles | 0));
      if (ex && ex.pos.length === max * 3 && (ex.pts.material as THREE.ShaderMaterial).blending === blendOf(e.emitter!)) { ex.def = e; continue; }
      if (ex) drop(e.id, ex);
      const g = new THREE.BufferGeometry();
      const pos = new Float32Array(max * 3), size = new Float32Array(max), rgba = new Float32Array(max * 4);
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('size', new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('rgba', new THREE.BufferAttribute(rgba, 4).setUsage(THREE.DynamicDrawUsage));
      g.setDrawRange(0, 0);
      const m = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { scale: this.scaleUniform }, transparent: true, depthWrite: false, blending: blendOf(e.emitter!) });
      const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.renderOrder = 10;
      this.scene.add(pts);
      this.pools.set(e.id, { def: e, pts, pos, vel: new Float32Array(max * 3), age: new Float32Array(max), life: new Float32Array(max), size, rgba, base: new Float32Array(max * 4), alive: 0, acc: 0 });
    }
  }

  emit(id: string, n: number, at: Vec3) {
    const p = this.pools.get(id); if (!p) return;
    const e = p.def.emitter!, max = p.age.length;
    const c0 = new THREE.Color(e.color), dir = new THREE.Vector3(...e.direction).normalize();
    if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
    for (let k = 0; k < n && p.alive < max && this.total < this.maxTotal; k++) {
      const i = p.alive++; this.total++;
      p.pos.set(at, i * 3);
      // random direction inside a cone of `spread` degrees around dir
      const sp = (e.spread * Math.PI) / 180, th = Math.random() * 2 * Math.PI, cz = 1 - Math.random() * (1 - Math.cos(sp)), sz = Math.sqrt(1 - cz * cz);
      const local = new THREE.Vector3(sz * Math.cos(th), cz, sz * Math.sin(th)).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
      const s = e.speed * (0.6 + Math.random() * 0.8);
      p.vel.set([local.x * s, local.y * s, local.z * s], i * 3);
      p.age[i] = 0; p.life[i] = e.lifespan * (0.7 + Math.random() * 0.6);
      p.size[i] = e.size * (1 + (Math.random() - 0.5) * 2 * e.sizeVar);
      const cv = (Math.random() - 0.5) * e.colorVar;
      const c = c0.clone().offsetHSL(cv, 0, 0);
      p.base.set([c.r, c.g, c.b, p.size[i]], i * 4);
    }
  }

  /** Advance particles. `sources` gives the world position and whether each emitter emits continuously this frame. */
  update(dt: number, sources: Map<string, { at: Vec3; continuous: boolean }>) {
    for (const [id, p] of this.pools) {
      const e = p.def.emitter!, src = sources.get(id);
      if (src?.continuous && p.def.visible) { p.acc += e.rate * dt; const n = Math.floor(p.acc); p.acc -= n; if (n) this.emit(id, n, src.at); }
      const cEnd = new THREE.Color(e.colorEnd), drag = Math.max(0, 1 - e.drag * dt);
      for (let i = 0; i < p.alive; i++) {
        p.age[i] += dt;
        if (p.age[i] >= p.life[i]) { // swap-remove
          const j = --p.alive; this.total--;
          p.pos.copyWithin(i * 3, j * 3, j * 3 + 3); p.vel.copyWithin(i * 3, j * 3, j * 3 + 3); p.base.copyWithin(i * 4, j * 4, j * 4 + 4);
          p.age[i] = p.age[j]; p.life[i] = p.life[j]; i--; continue;
        }
        const k = i * 3;
        p.vel[k + 1] += e.gravity * dt;
        p.vel[k] *= drag; p.vel[k + 1] *= drag; p.vel[k + 2] *= drag;
        p.pos[k] += p.vel[k] * dt; p.pos[k + 1] += p.vel[k + 1] * dt; p.pos[k + 2] += p.vel[k + 2] * dt;
        if (e.collide && p.pos[k + 1] < 0) { p.pos[k + 1] = 0; p.vel[k + 1] *= -0.4; p.vel[k] *= 0.7; p.vel[k + 2] *= 0.7; } // ground plane only
        const t = p.age[i] / p.life[i], b = i * 4;
        p.size[i] = p.base[b + 3] * (1 + (e.sizeEnd / Math.max(1e-6, e.size) - 1) * t);
        p.rgba[b] = p.base[b] + (cEnd.r - p.base[b]) * t; p.rgba[b + 1] = p.base[b + 1] + (cEnd.g - p.base[b + 1]) * t; p.rgba[b + 2] = p.base[b + 2] + (cEnd.b - p.base[b + 2]) * t;
        p.rgba[b + 3] = e.opacity * (t < 0.1 ? t / 0.1 : 1 - (t - 0.1) / 0.9);
      }
      const g = p.pts.geometry;
      g.setDrawRange(0, p.alive);
      (g.attributes.position as THREE.BufferAttribute).needsUpdate = true; (g.attributes.size as THREE.BufferAttribute).needsUpdate = true; (g.attributes.rgba as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  clear() { for (const p of this.pools.values()) { this.total -= p.alive; p.alive = 0; p.pts.geometry.setDrawRange(0, 0); } this.total = Math.max(0, this.total); }
}

const blendOf = (e: EmitterProps) => (e.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending);
