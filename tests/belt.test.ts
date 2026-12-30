// The belt drawn around the wheels of a tracked drive.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AgentVisual } from '../src/editor/AgentVisual';
import { around } from '../src/editor/Belt';
import { newAction, newAgent, newJoint, newPart } from '../src/model/defaults';
import { forwardKinematics } from '../src/skeleton/Skeleton';
import type { AgentDef, Vec3 } from '../src/model/types';

/** Three wheels a side of 20 cm radius, 1 m from the first to the last. */
function cart(tracks: number[][]): AgentDef {
  const a = newAgent('Cart', [2, 1, 3]), root = newJoint('Body', null, [0, 0, 0]); a.spawn.r = [0, 40, 0]; a.joints.push(root);
  for (const z of [-0.3, 0.3]) for (const x of [-0.5, 0, 0.5]) { const w = Object.assign(newJoint('Wheel', root.id, [x, 0, z]), { minAngle: -180, maxAngle: 180 }); a.joints.push(w); a.parts.push(Object.assign(newPart(w.id, 'cylinder', [0.4, 0.1, 0.4]), { rotation: [90, 0, 0] as Vec3 })); }
  a.actions = tracks.map(t => Object.assign(newAction('jointSpeed', t.map(i => a.joints[i + 1].id)), { track: true }));
  return a;
}
const draw = (a: AgentDef, angle = 0, v = new AgentVisual(a, { look: { shading: 'material', edges: false } })) => { v.setPose(forwardKinematics(a, Object.fromEntries(a.joints.slice(1).map(j => [j.id, [angle]])))); return v; };
const belts = (v: AgentVisual) => v.group.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh);
/** Where the links are, in the frame of the agent. */
const links = (a: AgentDef, b: THREE.InstancedMesh) => { const root = new THREE.Matrix4().compose(new THREE.Vector3(...a.spawn.p), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 40 * Math.PI / 180, 0)), new THREE.Vector3(1, 1, 1)).invert(), m = new THREE.Matrix4(); return Array.from({ length: b.count }, (_, i) => { b.getMatrixAt(i, m); return new THREE.Vector3().setFromMatrixPosition(m).applyMatrix4(root); }); };

describe('belts', () => {
  it('go around the wheels on the tightest line', () => {
    const line = around([{ x: 0, y: 0, r: 1 }, { x: 2, y: 0.5, r: 0.5 }, { x: 4, y: 0, r: 1 }]), area = line.reduce((s, p, i) => { const q = line[(i + 1) % line.length]; return s + (p.x * q.y - q.x * p.y) / 2; }, 0);
    expect(line[0]).toEqual({ x: 5, y: 0 }); expect(area).toBeGreaterThan(8 + Math.PI * 0.99); expect(area).toBeLessThan(8 + Math.PI); // two half circles and the square between them, counterclockwise
  });
  it('stand around the wheels of each side, also when one action drives both', () => {
    for (const tracks of [[[0, 1, 2], [3, 4, 5]], [[0, 1, 2, 3, 4, 5]]]) {
      const a = cart(tracks), all = belts(draw(a)); expect(all).toHaveLength(2);
      all.forEach((b, i) => { for (const p of links(a, b)) { expect(p.z).toBeCloseTo(i ? 0.3 : -0.3, 5); const x = Math.max(0, Math.abs(p.x) - 0.5); expect(Math.hypot(x, p.y)).toBeGreaterThan(0.198); expect(Math.hypot(x, p.y)).toBeLessThan(0.2001); } });
      const size = new THREE.Box3().setFromObject(all[0]).getSize(new THREE.Vector3()); expect(size.y).toBeGreaterThan(0.4); expect(size.y).toBeLessThan(0.45);
    }
  });
  it('run with the wheels, by as much as the wheels turn, and need no new geometry for it', () => {
    const a = cart([[0, 1, 2]]), v = draw(a), [b] = belts(v), before = links(a, b), geo = b.geometry; draw(a, 3, v); const after = links(a, b);
    // the axle points along +Z: turning by a positive angle takes the lower side to the right
    before.forEach((p, i) => { if (p.y < -0.199 && Math.abs(p.x) < 0.4) { expect(after[i].x - p.x).toBeCloseTo(0.2 * 3 * Math.PI / 180, 4); expect(after[i].y).toBeCloseTo(p.y, 6); } });
    for (let t = 3; t <= 400; t += 7) draw(a, t > 180 ? t - 360 : t, v);
    expect(belts(v)[0].geometry).toBe(geo); expect(links(a, b).every(p => Number.isFinite(p.x + p.y + p.z))).toBe(true);
  });
  it('need two wheels side by side, and the setting', () => {
    expect(belts(draw(cart([[0]])))).toHaveLength(0); expect(belts(draw(cart([[0, 3]])))).toHaveLength(0);
    const a = cart([[0, 1]]); a.actions[0].track = undefined; expect(belts(draw(a))).toHaveLength(0); a.actions[0].track = true; a.joints[2].axis = [0, 1, 0]; expect(belts(draw(a))).toHaveLength(0);
  });
});
