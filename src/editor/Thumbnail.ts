// A small picture of a project, for the cards on the start page.
import * as THREE from 'three';
import type { Project, SceneObject } from '../model/types';
import { forwardKinematics } from '../skeleton/Skeleton';
import { DEG } from '../util/math';
import { AgentVisual } from './AgentVisual';
import { disposeTree } from './threeUtil';

export interface Studio { renderer: THREE.WebGLRenderer; background: THREE.Color; gridColor: THREE.Color; build(p: Project, o: SceneObject): THREE.Object3D }

/** Where the camera may stand, seen from the agent: from low down, and from higher up for when something is in the way. */
const SIDES = [0.3, 1.1].flatMap(y => [[0.62, 0.78], [0.62, -0.78], [-0.62, 0.78], [-0.62, -0.78], [0.92, 0.4], [-0.92, 0.4], [0.92, -0.4], [-0.92, -0.4]].map(([x, z]) => new THREE.Vector3(x, y, z).normalize()));
/** Points spread over the picture, to see what is in it. */
const LOOK = [-0.5, 0, 0.3, 0.55, 0.8].flatMap(y => [-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9].map(x => [x, y]));
const radius = (b: THREE.Box3) => b.getSize(new THREE.Vector3()).length() / 2;
const corners = (b: THREE.Box3) => Array.from({ length: 8 }, (_, i) => new THREE.Vector3(i & 1 ? b.min.x : b.max.x, i & 2 ? b.min.y : b.max.y, i & 4 ? b.min.z : b.max.z));

/** The faces of a mesh in the scene. */
function triangles(m: THREE.Mesh) {
  const at = m.geometry.attributes.position, i = m.geometry.index, v = Array.from({ length: at.count }, (_, k) => new THREE.Vector3().fromBufferAttribute(at, k).applyMatrix4(m.matrixWorld)), n = (k: number) => v[i ? i.getX(k) : k];
  return Array.from({ length: Math.floor((i ? i.count : at.count) / 3) }, (_, k) => ({ of: m, v: [n(3 * k), n(3 * k + 1), n(3 * k + 2)] }));
}
/** Put the camera on one side of some points, as near as seeing them all allows. Returns how far that is. */
function fit(cam: THREE.PerspectiveCamera, points: THREE.Vector3[], side: THREE.Vector3) {
  const at = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3()), right = new THREE.Vector3(0, 1, 0).cross(side).normalize(), up = side.clone().cross(right), v = 0.74 * Math.tan((cam.fov * DEG) / 2);
  let d = 0;
  for (let i = 0; i < 3; i++) {
    const seen = points.map(q => { const c = q.clone().sub(at); return [c.dot(right), c.dot(up), c.dot(side)]; });
    d = Math.max(...seen.map(([x, y, z]) => z + Math.max(Math.abs(y) / v, Math.abs(x) / (v * cam.aspect))));
    for (const [k, axis] of [[0, right], [1, up]] as const) { const on = seen.map(c => c[k] / (d - c[2])); at.addScaledVector(axis, ((Math.min(...on) + Math.max(...on)) / 2) * d); } // to the middle of the picture
  }
  cam.position.copy(at).addScaledVector(side, d); cam.lookAt(at); cam.updateMatrixWorld();
  return d;
}

/** The trained agent, large, with what stands close by. The caller sets its own size on the renderer again afterwards. */
export function drawThumbnail(st: Studio, p: Project, w: number, h: number): HTMLCanvasElement {
  const r = st.renderer, scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(28, w / h, 0.02, 300), box = new THREE.Box3(), out = document.createElement('canvas'), shadows = r.shadowMap.autoUpdate;
  const grid = new THREE.GridHelper(60, 60, 0xffffff, 0xffffff); grid.material.color.copy(st.gridColor);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(5, 10, 7);
  const air = p.settings.air, dust = air?.dust ?? 0, back = st.background.clone(); if (dust) back.lerp(new THREE.Color(air!.color), 0.7 * Math.sqrt(dust));
  scene.background = back; scene.add(grid, sun, new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 1.2));
  const visuals = p.agents.map(a => { const v = new AgentVisual(a, { look: { shading: 'material', edges: false } }); v.setPose(forwardKinematics(a)); v.showSkeleton(false); scene.add(v.group); return v; });
  const things = p.objects.filter(o => o.type === 'mesh' || o.type === 'zone').map(o => ({ solid: o.type === 'mesh' && o.material.opacity > 0.5, group: st.build(p, o) })); for (const t of things) scene.add(t.group);
  scene.updateMatrixWorld(true);

  const lead = visuals[Math.max(0, p.agents.findIndex(a => a.id === p.training.agentId))], body = lead?.solids.map(s => s.mesh) ?? [];
  for (const m of body) box.expandByObject(m, true);
  // what stands close by is part of the picture while the agent stays large in it; walls and far goals may be cut
  const room = lead ? radius(box) * 1.5 : Infinity, mid = box.getCenter(new THREE.Vector3()), points = body.flatMap(m => { m.geometry.computeBoundingBox(); return corners(m.geometry.boundingBox!).map(c => c.applyMatrix4(m.matrixWorld)); });
  const near = [...visuals.filter(v => v !== lead).map(v => v.group), ...things.map(t => t.group).filter(g => g.visible)].map(g => new THREE.Box3().setFromObject(g)).sort((a, b) => a.distanceToPoint(mid) - b.distanceToPoint(mid));
  const own = points.length;
  for (const b of near) { const both = box.clone().union(b); if (radius(both) <= room) { box.copy(both); points.push(...corners(b)); } }
  if (!points.length) points.push(...corners(box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(2, 0.5, 2))));

  // the side from which the least stands before the agent; of those that are free, the one that shows the agent broad and most of what is around it, but not only a wall
  const walls = [...visuals.filter(v => v !== lead).flatMap(v => v.solids.map(s => s.mesh)), ...things.filter(t => t.solid && t.group.visible).flatMap(t => t.group.children.filter(c => c instanceof THREE.Mesh))];
  const faces = walls.flatMap(triangles), parts = body.filter((_, i) => i % Math.ceil(body.length / 8) === 0).map(m => m.getWorldPosition(new THREE.Vector3())), ray = new THREE.Ray(), on = new THREE.Vector3();
  /** What a line from one point to another meets first. `picture`: as it is seen, without what shows its back. */
  const meets = (among: typeof faces, from: THREE.Vector3, to: THREE.Vector3, picture: boolean) => {
    let hit: THREE.Mesh | null = null, far = from.distanceTo(to); ray.origin.copy(from); ray.lookAt(to);
    for (const { of, v: [a, b, c] } of among) if (ray.intersectTriangle(a, b, c, picture, on)) { const at = on.distanceTo(from); if (at < far) { far = at; hit = of; } }
    return hit;
  };
  let best = SIDES[0], least = Infinity; const all = [...faces, ...body.flatMap(triangles)];
  if (faces.length) for (const side of SIDES) {
    if (least <= 0 && side.y > 0.6) break;
    const d = fit(cam, points, side), before = parts.filter(q => meets(faces, q, cam.position, false)).length * 100;
    if (before && before > least) continue;
    const around = LOOK.map(([x, y]) => meets(all, cam.position, new THREE.Vector3(x, y, 0.5).unproject(cam).sub(cam.position).setLength(d + 25).add(cam.position), true)).filter(m => m && !body.includes(m));
    const across = points.slice(0, own).map(q => q.clone().project(cam).x), broad = Math.max(...across) - Math.min(...across); // of a picture that is 2 wide
    const n = before - 40 * broad - 3 * new Set(around).size - Math.min(around.length, LOOK.length - around.length);
    if (n < least) { least = n; best = side; }
  }
  const d = fit(cam, points, best), size = radius(box);
  scene.fog = dust ? new THREE.Fog(back.getHex(), 0, d * (1 + 5 / dust)) : new THREE.Fog(back.getHex(), d + size, Math.max(d + size * 9, 25));
  // drawn into a corner of the view's own canvas and copied from there, which needs no second graphics context
  out.width = w; out.height = h; r.shadowMap.autoUpdate = false;
  const k = r.getPixelRatio(); r.setViewport(0, 0, w / k, h / k); r.setScissor(0, 0, w / k, h / k); r.setScissorTest(true); r.render(scene, cam); r.setScissorTest(false);
  out.getContext('2d')!.drawImage(r.domElement, 0, r.domElement.height - h, w, h, 0, 0, w, h);
  r.shadowMap.autoUpdate = shadows; scene.background = null; disposeTree(scene);
  return out;
}
