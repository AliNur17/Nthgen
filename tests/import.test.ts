// Imported models are solid and complete, or the message says what is missing; particles make room when their emitter goes.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { emitterDefaults, newEmitter } from '../src/model/defaults';
import type { MeshData, ParticlePreset } from '../src/model/types';
import { box, triangulate } from '../src/geometry/MeshData';
import { parseGLTF } from '../src/persistence/ModelImport';
import { PARTICLE_PRESETS, ParticleField, presetValues } from '../src/particles/ParticleSystem';

const volume = (m: MeshData) => triangulate(m).reduce((s, [a, b, c]) => s + new THREE.Vector3(...m.V[a]).dot(new THREE.Vector3(...m.V[b]).cross(new THREE.Vector3(...m.V[c]))) / 6, 0);
/** A cube of 1 m as .glb, once for each scale. */
function glb(scales: number[][]): ArrayBuffer {
  const m = box(1, 1, 1), pos = new Float32Array(m.V.flat()), idx = new Uint16Array(triangulate(m).flatMap(t => t.slice(0, 3))), bin = new Uint8Array(pos.byteLength + idx.byteLength); bin.set(new Uint8Array(pos.buffer)); bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const json = JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: scales.map((_, i) => i) }], nodes: scales.map(scale => ({ mesh: 0, scale })), meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, { bufferView: 1, componentType: 5123, count: idx.length, type: 'SCALAR' }] });
  const text = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4)), out = new ArrayBuffer(28 + text.length + bin.length), v = new DataView(out), u = new Uint8Array(out);
  [0x46546c67, 2, out.byteLength, text.length, 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true)); u.set(text, 20); v.setUint32(20 + text.length, bin.length, true); v.setUint32(24 + text.length, 0x004e4942, true); u.set(bin, 28 + text.length);
  return out;
}

describe('glTF', () => {
  it('mirrored parts are as solid as the others', async () => { for (const p of await parseGLTF(glb([[1, 1, 1], [-1, 1, 1], [-1, -1, -1], [-1, -2, 1]]))) expect(Math.sign(volume(p.mesh))).toBe(1); });
  it('names the second file that is missing', async () => {
    const text = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'ship.bin', byteLength: 8 }] });
    for (const data of [text, new TextEncoder().encode(text).buffer as ArrayBuffer]) await expect(parseGLTF(data)).rejects.toThrow(/second file, “ship.bin”.*\.glb/);
    await expect(parseGLTF('{ broken')).rejects.toThrow(/could not be read/);
  });
});

describe('particles', () => {
  it('a preset gives the same look whatever was chosen before', () => {
    const names = Object.keys(PARTICLE_PRESETS) as ParticlePreset[];
    for (const a of names) for (const b of names) expect({ ...emitterDefaults(), ...presetValues(a), ...presetValues(b) }).toEqual({ ...emitterDefaults(), ...presetValues(b) });
    for (const k of ['trigger', 'attach', 'maxParticles', 'threshold']) expect(presetValues('fire')).not.toHaveProperty(k); // these say when and where, not how it looks
  });
  it('an emitter that is deleted or changed gives its room back', () => {
    const f = new ParticleField(new THREE.Scene()), make = (max: number) => { const e = newEmitter(); e.emitter = { ...e.emitter!, maxParticles: max, lifespan: 20 }; return e; }, a = make(20000), b = make(20000);
    f.sync([a]); f.emit(a.id, 20000, [0, 0, 0]); expect(f.total).toBe(20000); f.sync([b]); expect(f.total).toBe(0); f.emit(b.id, 500, [0, 0, 0]); expect(f.total).toBe(500);
    b.emitter!.maxParticles = 100; f.sync([b]); f.emit(b.id, 500, [0, 0, 0]); expect(f.total).toBe(100);
  });
});
