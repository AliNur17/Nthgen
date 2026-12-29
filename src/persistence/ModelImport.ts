// Model import: each part of a file (OBJ object/group, glTF mesh) becomes its own mesh, in world space, so every
// part gets its own centre-of-mass node and can be jointed to the others.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MeshData, Vec3 } from '../model/types';

export interface ImportedPart { name: string; mesh: MeshData }

/** Wavefront OBJ (v / f / o / g lines; n-gons kept). Indices are global in the file; each part keeps the points it uses. */
export function parseOBJParts(text: string): ImportedPart[] {
  const V: Vec3[] = [], groups: { name: string; F: number[][] }[] = [];
  let cur: { name: string; F: number[][] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim().split(/\s+/);
    if (t[0] === 'v' && t.length >= 4) V.push([+t[1], +t[2], +t[3]]);
    else if ((t[0] === 'o' || t[0] === 'g') && t.length >= 2) { cur = { name: t.slice(1).join(' '), F: [] }; groups.push(cur); }
    else if (t[0] === 'f' && t.length >= 4) {
      if (!cur) { cur = { name: 'Mesh', F: [] }; groups.push(cur); }
      cur.F.push(t.slice(1).map(x => { const i = parseInt(x.split('/')[0], 10); return i < 0 ? V.length + i : i - 1; }));
    }
  }
  if (!V.length) throw new Error('No vertices found in this OBJ file.');
  if (V.some(v => v.some(c => !Number.isFinite(c)))) throw new Error('This OBJ file contains invalid vertex data.');
  const parts = groups.filter(g => g.F.length);
  if (!parts.length) return [{ name: 'Mesh', mesh: { V, E: [], F: [] } }]; // a point cloud still imports
  return parts.map(g => {
    if (g.F.some(f => f.some(i => !(i >= 0 && i < V.length)))) throw new Error(`Part “${g.name}” refers to points that do not exist in this OBJ file.`);
    const map = new Map<number, number>(), pv: Vec3[] = [];
    const F = g.F.map(f => f.map(i => { if (!map.has(i)) { map.set(i, pv.length); pv.push([...V[i]]); } return map.get(i)!; }));
    return { name: g.name, mesh: { V: pv, E: [], F } };
  });
}

/** glTF 2.0 (.glb, or .gltf with embedded data). Node transforms are baked in; materials, skins and animation are ignored. */
export async function parseGLTF(data: ArrayBuffer | string): Promise<ImportedPart[]> {
  // the browser hands over the chosen file only, not the ones next to it
  const text = typeof data === 'string' ? data : new Uint8Array(data)[0] === 0x7b ? new TextDecoder().decode(data) : '';
  let apart: string | undefined; try { apart = (JSON.parse(text || '{}').buffers as { uri?: string }[] | undefined)?.find(b => b.uri && !b.uri.startsWith('data:'))?.uri; } catch { /* the loader says what is wrong with it */ }
  if (apart) throw new Error(`This glTF file keeps its shapes in a second file, “${apart}”. Use .glb, or a .gltf whose buffers are embedded.`);
  let gltf;
  try { gltf = await new GLTFLoader().parseAsync(data, ''); }
  catch (e) { throw new Error(`This glTF file could not be read (${(e as Error).message}). Use .glb, or a .gltf whose buffers are embedded.`); }
  gltf.scene.updateMatrixWorld(true);
  const out: ImportedPart[] = [];
  gltf.scene.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry?.attributes.position) return;
    // keep positions only, then weld duplicates so faces share points (connected topology for editing)
    let g = new THREE.BufferGeometry().setAttribute('position', m.geometry.attributes.position.clone());
    if (m.geometry.index) g.setIndex(m.geometry.index.clone());
    g.applyMatrix4(m.matrixWorld);
    g = mergeVertices(g);
    const pos = g.attributes.position, idx = g.index;
    const V: Vec3[] = Array.from({ length: pos.count }, (_, i) => [pos.getX(i), pos.getY(i), pos.getZ(i)]);
    const n = idx ? idx.count : pos.count, F: number[][] = [], mirrored = m.matrixWorld.determinant() < 0; // a mirrored part shows the backs of its faces
    for (let i = 0; i + 2 < n; i += 3) {
      const f = idx ? [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)] : [i, i + 1, i + 2];
      if (f[0] !== f[1] && f[1] !== f[2] && f[0] !== f[2]) F.push(mirrored ? f.reverse() : f);
    }
    if (V.length) out.push({ name: m.name || o.parent?.name || `Mesh ${out.length + 1}`, mesh: { V, E: [], F } });
  });
  if (!out.length) throw new Error('This glTF file contains no meshes.');
  return out;
}
