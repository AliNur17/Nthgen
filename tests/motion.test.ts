// Free-form rigs: centre-of-mass nodes, centre-to-centre links, ball/slider/pivoted joints, direct motion tests.
import { beforeAll, describe, expect, it } from 'vitest';
import { initPhysics, Sim } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';
import { agentFromObject, ballQuat, childTransform, forwardKinematics, jointById, linkObject, objectToPart, thrustSurface, toBodySpace } from '../src/skeleton/Skeleton';
import { migrate } from '../src/persistence/Serializer';
import { box, centerOfMass } from '../src/geometry/MeshData';
import { newAction, newAgent, newJoint, newPart, newPrimitive, newProject, newSensor } from '../src/model/defaults';
import { sensorLabels, undrivenDofs } from '../src/agents/AgentIO';
import { quat, v3 } from '../src/util/math';
import type { AgentDef, Project, Vec3 } from '../src/model/types';
import { worldTransform } from '../src/scene/SceneUtil';

beforeAll(async () => { await initPhysics(); });

const near = (a: Vec3, b: Vec3, tol: number) => expect(v3.dist(a, b)).toBeLessThan(tol);
const sameRot = (a: number[], b: number[]) => expect(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])).toBeGreaterThan(1 - 1e-6);

/** Body transforms of a freshly built simulation must equal the editor's forward kinematics. */
function expectBuiltPoseMatchesFK(p: Project, a: AgentDef) {
  const sim = new Sim(p, a.id, null, { jitter: 0 }), fk = forwardKinematics(a), tf = sim.transforms();
  for (const j of a.joints) { near(tf.get(j.id)!.p, fk.get(j.id)!.p, 1e-4); sameRot(tf.get(j.id)!.q, fk.get(j.id)!.q); }
  sim.dispose();
}

/** Fixed root with a pivoted ball joint, a slider and a pivoted hinge below the ball. No gravity, so the motors' own convention is tested. */
function freeformRig() {
  const p = newProject(); p.settings.gravity = 0; p.settings.ground = false;
  const a = newAgent('Rig', [0, 2, 0]); a.rootFixed = true; a.spawn.r = [0, 30, 0];
  const r = newJoint('Root', null, [0, 0, 0]);
  const ball = Object.assign(newJoint('Shoulder', r.id, [0, -0.3, 0]), { kind: 'ball', pivot: [0, -0.1, 0], minAngle: -90, maxAngle: 90, motorStrength: 300, damping: 30 } as const);
  const slide = Object.assign(newJoint('Piston', r.id, [0.3, 0, 0]), { kind: 'slider', axis: [1, 0, 0], minAngle: -0.1, maxAngle: 0.2, restAngle: 0.05, motorStrength: 300, damping: 30 } as const);
  const elbow = Object.assign(newJoint('Elbow', ball.id, [0, -0.6, 0]), { pivot: [0, -0.45, 0], restAngle: 20, minAngle: -10, maxAngle: 120, motorStrength: 300, damping: 30 } as Partial<ReturnType<typeof newJoint>>);
  a.joints.push(r, ball, slide, elbow);
  a.parts.push(newPart(r.id, 'box', [0.2, 0.2, 0.2]), newPart(ball.id, 'box', [0.08, 0.3, 0.08]), newPart(slide.id, 'box', [0.1, 0.05, 0.05]), newPart(elbow.id, 'box', [0.06, 0.25, 0.06], [0, -0.05, 0]));
  p.agents.push(a);
  return { p, a, ball, slide, elbow };
}

describe('centre of mass', () => {
  it('uses the enclosed volume, not the point average', () => {
    expect(centerOfMass(box(1, 1, 1, [2, 0, 0]))).toEqual([2, 0, 0].map(x => expect.closeTo(x, 9)));
    // square pyramid, height 2: volume centroid at h/4 = 0.5 (the point average would give 0.4)
    const pyr = { V: [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1], [0, 2, 0]] as Vec3[], E: [], F: [[0, 1, 2, 3], [1, 0, 4], [2, 1, 4], [3, 2, 4], [0, 3, 4]] };
    expect(centerOfMass(pyr)[1]).toBeCloseTo(0.5, 6);
    pyr.F = pyr.F.map(f => [...f].reverse()); // inward winding gives the same answer
    expect(centerOfMass(pyr)[1]).toBeCloseTo(0.5, 6);
    expect(centerOfMass({ V: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], E: [], F: [[0, 1, 2, 3]] })).toEqual([0.5, 0, 0.5]); // flat: point average
  });
});

describe('pivot drag handle', () => {
  it('a pivot dropped at a world point (in any pose) stays there whatever the joint angle', () => {
    const { a, ball, elbow } = freeformRig();
    const pose = { [ball.id]: [30, -20, 45], [elbow.id]: [60] }, w: Vec3 = [0.1, 1.5, 0.05];
    elbow.pivot = toBodySpace(ball, forwardKinematics(a, pose).get(ball.id)!, w);
    for (const ang of [60, -10, 110]) {
      const f = forwardKinematics(a, { ...pose, [elbow.id]: [ang] }).get(elbow.id)!;
      near(v3.add(f.p, quat.rotate(f.q, v3.sub(elbow.pivot, elbow.position))), w, 1e-9);
    }
  });
});

describe('editor and physics agree on the rest pose', () => {
  it('for every template', () => { for (const t of TEMPLATES) { const p = t.build('x'); for (const a of p.agents) expectBuiltPoseMatchesFK(p, a); } });
  it('for ball, slider and pivoted joints with rest offsets and a rotated spawn', () => { const { p, a } = freeformRig(); expectBuiltPoseMatchesFK(p, a); });
});

describe('motion test drives any joint axis', () => {
  it('ball (3 axes), slider and pivoted hinge reach their targets, and the bodies sit where FK says', () => {
    const { p, a, ball, slide, elbow } = freeformRig();
    const sim = new Sim(p, a.id, null, { jitter: 0, episodeSeconds: 10 });
    expect(sim.actionLabels.length).toBe(0); // no actions at all: motion tests don't need them
    sim.manualJoints = { [ball.id]: [30, -20, 25], [slide.id]: [0.15], [elbow.id]: [70] };
    for (let i = 0; i < 6 * p.settings.physicsHz; i++) sim.step(); // gains come from the rest pose, so the bent-elbow twist settles slowly
    expect(sim.done).toBe(false);
    [30, -20, 25].forEach((t, d) => expect(Math.abs(sim.jointAngle(ball.id, d) - t)).toBeLessThan(1.5));
    expect(sim.jointAngle(slide.id)).toBeCloseTo(0.15, 2);
    expect(Math.abs(sim.jointAngle(elbow.id) - 70)).toBeLessThan(1.5);
    // rebuild each child from its parent's physical transform and the measured coordinates: pivots and offsets must match
    const tf = sim.transforms();
    for (const j of [ball, slide, elbow]) {
      const v = j.kind === 'ball' ? [0, 1, 2].map(d => sim.jointAngle(j.id, d)) : [sim.jointAngle(j.id)];
      const want = childTransform(j, jointById(a, j.parentId)!, tf.get(j.parentId!)!, v);
      near(tf.get(j.id)!.p, want.p, 0.01);
      const q = tf.get(j.id)!.q, dot = Math.abs(q[0] * want.q[0] + q[1] * want.q[1] + q[2] * want.q[2] + q[3] * want.q[3]);
      expect(dot).toBeGreaterThan(Math.cos((1 * Math.PI) / 360)); // within 1°
    }
    // a slider target past its limit stops at the limit
    sim.manualJoints[slide.id] = [0.5];
    for (let i = 0; i < p.settings.physicsHz; i++) sim.step();
    expect(sim.jointAngle(slide.id)).toBeLessThan(0.21);
    sim.dispose();
  });

  it('ball coordinates follow Rapier’s per-axis convention (sin of half angle)', () => {
    const q = ballQuat([40, 0, 0]);
    expect(q[0]).toBeCloseTo(Math.sin((20 * Math.PI) / 180)); expect(q[3]).toBeCloseTo(Math.cos((20 * Math.PI) / 180));
  });
});

describe('bodies from scene objects', () => {
  it('An object attached to a body keeps its friction, and what hung on it stays in place', () => {
    const p = newProject(), root = newPrimitive('cube', [0, 1, 0]), pad = newPrimitive('cube', [1, 1, 0]), kid = newPrimitive('sphere', [0, 0.5, 0]);
    pad.physics.friction = 1.7; kid.parentId = pad.id; p.objects.push(root, pad, kid);
    const a = agentFromObject(p, root), part = objectToPart(p, a, pad, a.joints[0].id);
    expect(part.friction).toBe(1.7);
    expect(kid.parentId).toBeNull();
    near(kid.transform.p, [1, 1.5, 0], 1e-9);
  });

  it('connects object centres: nodes at the centres of mass, pivot at the contact, parts keep their world placement', () => {
    const p = newProject();
    const A = newPrimitive('cube', [0, 1, 0], [0.4, 0.4, 0.4]), B = newPrimitive('cube', [0.4, 1, 0], [0.4, 0.4, 0.4]);
    B.transform.r = [0, 0, 30]; // rotated object: the node is still its centre
    p.objects.push(A, B);
    const worldVerts = (o: typeof A) => { const tf = worldTransform(p, o); return o.mesh!.V.map(v => v3.add(tf.p, quat.rotate(tf.q, v))); };
    const before = [worldVerts(A), worldVerts(B)];
    const a = agentFromObject(p, A);
    expect(a.spawn.p).toEqual([0, 1, 0].map(x => expect.closeTo(x, 9)));
    const j = linkObject(p, a, a.joints[0].id, B);
    expect(p.objects.length).toBe(0);
    const fk = forwardKinematics(a);
    near(fk.get(j.id)!.p, [0.4, 1, 0], 1e-9); // B's centre
    // pivot: middle of where the bounds meet: A spans x ≤ 0.2, the rotated B reaches down to x ≈ 0.127
    const piv = v3.add(a.spawn.p, j.pivot!);
    near(piv, [(0.4 - 0.2 * (Math.cos(Math.PI / 6) + Math.sin(Math.PI / 6)) + 0.2) / 2, 1, 0], 1e-6);
    a.parts.forEach((pt, k) => { const f = fk.get(pt.jointId)!; pt.mesh!.V.forEach((v, i) => near(v3.add(f.p, quat.rotate(f.q, v)), before[k][i], 1e-9)); });
    // the built rig simulates: fixed root, gravity on, nothing explodes
    a.rootFixed = true;
    const sim = new Sim(p, a.id, null, { jitter: 0 });
    sim.manualJoints = { [j.id]: [40] };
    for (let i = 0; i < p.settings.physicsHz; i++) sim.step();
    expect(sim.done).toBe(false);
    expect(Math.abs(sim.jointAngle(j.id) - 40)).toBeLessThan(10);
    sim.dispose();
  });

  it('refuses objects that cannot be bodies, with a reason', () => {
    const p = newProject(), lines = newPrimitive('cube'); lines.mesh!.F = [];
    p.objects.push(lines);
    expect(() => agentFromObject(p, lines)).toThrow(/no faces/);
  });
});

describe('brain layout follows joint axes', () => {
  it('ball joints contribute three sensor channels and three actions', () => {
    const { p, a } = freeformRig();
    a.sensors.push(newSensor('jointAngle'), newSensor('jointVelocity'));
    expect(undrivenDofs(a).length).toBe(5); // ball ×3 + slider + elbow
    const sim = new Sim(p, a.id, null, { jitter: 0 });
    expect(sim.sensorValues.length).toBe(sensorLabels(a).length);
    expect(sensorLabels(a).length).toBe(10);
    sim.dispose();
  });
});

describe('model import keeps parts separate', () => {
  it('splits OBJ objects/groups, with global (and negative) indices', async () => {
    const { parseOBJParts } = await import('../src/persistence/ModelImport');
    const obj = ['o Upper', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'f 1 2 3', 'g Lower', 'v 0 -1 0', 'v 1 -1 0', 'f 1 2 -1 -2', '# comment'].join('\n');
    const parts = parseOBJParts(obj);
    expect(parts.map(p => p.name)).toEqual(['Upper', 'Lower']);
    expect(parts[0].mesh.V.length).toBe(3);
    expect(parts[1].mesh.V).toEqual([[0, 0, 0], [1, 0, 0], [1, -1, 0], [0, -1, 0]]); // only the points it uses, re-indexed
    expect(parts[1].mesh.F).toEqual([[0, 1, 2, 3]]);
    expect(() => parseOBJParts('o A\nv 0 0 0\nf 1 2 9')).toThrow(/do not exist/);
    expect(() => parseOBJParts('hello')).toThrow(/No vertices/);
  });

  it('reads a binary glTF: one part per mesh node, node transforms baked in', async () => {
    const { parseGLTF } = await import('../src/persistence/ModelImport');
    // tetrahedron, instanced by two nodes
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0]), idx = new Uint16Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
    const bin = new Uint8Array(72); bin.set(new Uint8Array(pos.buffer), 0); bin.set(new Uint8Array(idx.buffer), 48);
    const json = JSON.stringify({
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0, name: 'Arm', translation: [0, 1, 0] }, { mesh: 0, name: 'Leg', translation: [2, 0, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      buffers: [{ byteLength: 72 }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 24 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }, { bufferView: 1, componentType: 5123, count: 12, type: 'SCALAR' }],
    });
    const jb = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4, ' '));
    const glb = new ArrayBuffer(12 + 8 + jb.length + 8 + bin.length), dv = new DataView(glb);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, glb.byteLength, true);
    dv.setUint32(12, jb.length, true); dv.setUint32(16, 0x4e4f534a, true); new Uint8Array(glb, 20, jb.length).set(jb);
    dv.setUint32(20 + jb.length, bin.length, true); dv.setUint32(24 + jb.length, 0x004e4942, true); new Uint8Array(glb, 28 + jb.length).set(bin);
    const parts = await parseGLTF(glb);
    expect(parts.map(p => p.name)).toEqual(['Arm', 'Leg']);
    expect(parts[0].mesh.F.length).toBe(4);
    near(centerOfMass(parts[0].mesh), [0.25, 1.25, 0.25], 1e-6); // tetra centroid, moved up by its node
    near(centerOfMass(parts[1].mesh), [2.25, 0.25, 0.25], 1e-6);
  });
});

describe('objects connected into an arm hold a pose under gravity', () => {
  it('a ball shoulder keeps its twist while the elbow below it bends', () => {
    const p = newProject();
    const T = newPrimitive('cube', [0, 1, 0], [0.5, 0.6, 0.4]), U = newPrimitive('cube', [0.45, 1.15, 0], [0.4, 0.12, 0.12]), L = newPrimitive('cube', [0.85, 1.15, 0], [0.4, 0.1, 0.1]);
    p.objects.push(T, U, L);
    const a = agentFromObject(p, T); a.rootFixed = true;
    const sh = linkObject(p, a, a.joints[0].id, U), el = linkObject(p, a, sh.id, L);
    // pivots land on the contact faces: shoulder at the torso's side, elbow between the two arm parts (agent space: torso centre = origin)
    near(sh.pivot!, [0.25, 0.15, 0], 1e-6); near(el.pivot!, [0.65, 0.15, 0], 1e-6);
    sh.kind = 'ball';
    const sim = new Sim(p, a.id, null, { jitter: 0, episodeSeconds: 10 });
    sim.manualJoints = { [sh.id]: [0, -50, 40], [el.id]: [60] };
    for (let i = 0; i < 4 * p.settings.physicsHz; i++) sim.step();
    const got = [0, 1, 2].map(d => sim.jointAngle(sh.id, d));
    expect(Math.abs(got[0])).toBeLessThan(15); // twist held (it drooped to ~90° before the inertia floor)
    expect(Math.abs(got[1] + 50)).toBeLessThan(15); expect(Math.abs(got[2] - 40)).toBeLessThan(15);
    sim.dispose();
  });
});

describe('make hazard from an object', () => {
  it('covers the object (rotated too) plus the margin, so a body resting against it is inside', async () => {
    const { hazardBox, worldTransform: wt, zoneContains } = await import('../src/scene/SceneUtil');
    const { newZone } = await import('../src/model/defaults');
    const p = newProject(), cube = newPrimitive('cube', [2, 0.5, 0]);
    cube.transform.r = [0, 45, 0]; p.objects.push(cube);
    const { center, size } = hazardBox(p, cube, 0.2), d = Math.SQRT2; // a unit cube turned 45° spans √2 across
    near(center, [2, 0.5, 0], 1e-9);
    near(size, [d + 0.4, 1.4, d + 0.4], 1e-9);
    const z = newZone('hazard', center); z.transform.s = size; p.objects.push(z);
    // a body centre 0.1 m out from the cube's corner, as when resting against it
    expect(zoneContains(z.zone!, wt(p, z), [2 + d / 2 + 0.1, 0.5, 0])).toBe(true);
    expect(zoneContains(z.zone!, wt(p, z), [2 + d / 2 + 0.3, 0.5, 0])).toBe(false);
  });
});

describe('thrust action', () => {
  const rig = (gravity: number, stiffChild: boolean) => {
    const p = newProject(); p.settings.gravity = gravity; p.settings.ground = false;
    const a = newAgent('Jet', [0, 3, 0]), r = newJoint('Core', null, [0, 0, 0]);
    a.joints.push(r); a.parts.push(newPart(r.id, 'box', [0.4, 0.4, 0.4]));
    let c: ReturnType<typeof newJoint> | null = null;
    if (stiffChild) { c = Object.assign(newJoint('Pod', r.id, [0.6, 0, 0]), { controlMode: 'stiff' } as const); a.joints.push(c); a.parts.push(newPart(c.id, 'box', [0.2, 0.2, 0.2])); }
    p.agents.push(a);
    return { p, a, r, c };
  };
  it('1 = the whole agent’s weight: a full upward thrust holds it still against gravity', () => {
    const { p, a, r } = rig(9.81, false);
    a.actions = [Object.assign(newAction('thrust', [r.id]), { dof: 1 })];
    const sim = new Sim(p, a.id, null, { jitter: 0 }); sim.manualActions = [1];
    const y0 = sim.bodyPos(r.id)[1]; for (let i = 0; i < 120; i++) sim.step();
    expect(Math.abs(sim.bodyPos(r.id)[1] - y0)).toBeLessThan(0.01);
    sim.manualActions = [0]; for (let i = 0; i < 60; i++) sim.step(); // no thrust: it falls
    expect(sim.bodyPos(r.id)[1]).toBeLessThan(y0 - 1);
    sim.dispose();
  });
  it('pushing a stiff (welded) limb moves the whole model rigidly, along the limb’s own axis', () => {
    const { p, a, r, c } = rig(0, true);
    a.actions = [Object.assign(newAction('thrust', [c!.id]), { dof: 2 })]; // the pod's Z axis
    const sim = new Sim(p, a.id, null, { jitter: 0 }); sim.manualActions = [0.5];
    const r0 = sim.bodyPos(r.id), gap0 = v3.dist(r0, sim.bodyPos(c!.id));
    for (let i = 0; i < 59; i++) sim.step();
    const q = sim.bodyQuat(c!.id); sim.step(); // the push uses the pod's rotation at the start of the step
    // the exhaust visual reads this: the pushed body, its world push axis and the level
    expect(sim.thrusts).toEqual([{ actionId: a.actions[0].id, jointId: c!.id, axis: 2, dir: expect.any(Array), u: 0.5, at: null }]);
    near(sim.thrusts[0].dir, quat.rotate(q, [0, 0, 1]), 1e-6);
    const r1 = sim.bodyPos(r.id);
    expect(r1[2] - r0[2]).toBeGreaterThan(0.5); // the root moved though only the pod was pushed
    expect(Math.abs(v3.dist(r1, sim.bodyPos(c!.id)) - gap0)).toBeLessThan(0.01); // still welded
    sim.dispose();
  });
  it('with no mount, the flame starts on the surface opposite the push', () => {
    const { a, r } = rig(0, false); // a 0.4 m box
    expect(thrustSurface(a, r.id, 1)).toEqual([0, -0.2, 0]);    // pushing up: out of the bottom
    expect(thrustSurface(a, r.id, 1, -1)).toEqual([0, 0.2, 0]); // pushing down: out of the top
    expect(thrustSurface(a, r.id, 0)).toEqual([-0.2, 0, 0]);
    a.parts[0].size = [1, 0.2, 0.5]; // a flat slab: its real faces, not a cube around it
    expect(thrustSurface(a, r.id, 1)).toEqual([0, -0.1, 0]);
    a.parts[0].rotation = [0, 0, 90]; // stood on end
    near(thrustSurface(a, r.id, 1), [0, -0.5, 0], 1e-9);
  });
  it('a mount off the push axis twists the body; on the axis it only pushes', () => {
    const fly = (mount: Vec3) => {
      const { p, a, r } = rig(0, false);
      a.actions = [Object.assign(newAction('thrust', [r.id]), { dof: 1, mount })];
      const sim = new Sim(p, a.id, null, { jitter: 0 }); sim.manualActions = [0.2];
      for (let i = 0; i < 29; i++) sim.step();
      const pos = sim.bodyPos(r.id), q = sim.bodyQuat(r.id); sim.step();
      const at = sim.thrusts[0].at!, turned = 2 * Math.acos(Math.min(1, Math.abs(sim.bodyQuat(r.id)[3])));
      sim.dispose();
      return { at, want: v3.add(pos, quat.rotate(q, mount)), turned };
    };
    const side = fly([0.2, 0, 0]), under = fly([0, -0.2, 0]);
    near(side.at, side.want, 1e-6); near(under.at, under.want, 1e-6); // pushed (and the flame starts) at the mount
    expect(side.turned).toBeGreaterThan(0.5);
    expect(under.turned).toBeLessThan(1e-6);
  });
  it('a loaded mount is cleaned: bad numbers become 0, a non-vector is dropped', () => {
    const p = newProject(), a = newAgent('Jet', [0, 1, 0]);
    a.actions = [newAction('thrust', []), newAction('thrust', [])];
    p.agents = [a];
    const raw = JSON.parse(JSON.stringify(p));
    raw.agents[0].actions[0].mount = ['x', 0.5, null]; raw.agents[0].actions[1].mount = 'up';
    const acts = migrate(raw).agents[0].actions;
    expect(acts[0].mount).toEqual([0, 0.5, 0]);
    expect(acts[1].mount).toBeUndefined();
  });
});
