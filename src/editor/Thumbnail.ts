// A small picture of a project, for the cards on the start page.
import * as THREE from 'three';
import type { Project, SceneObject } from '../model/types';
import { forwardKinematics } from '../skeleton/Skeleton';
import { DEG } from '../util/math';
import { AgentVisual } from './AgentVisual';
import { disposeTree, sphere, v3t } from './threeUtil';

export interface Studio { renderer: THREE.WebGLRenderer; background: THREE.Color; gridColor: THREE.Color; build(p: Project, o: SceneObject): THREE.Object3D }

/** The agents with what is around them, seen at an angle. The caller sets its own size on the renderer again afterwards. */
export function drawThumbnail(st: Studio, p: Project, w: number, h: number): HTMLCanvasElement {
  const r = st.renderer, scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(28, w / h, 0.05, 300), box = new THREE.Box3(), out = document.createElement('canvas'), shadows = r.shadowMap.autoUpdate;
  const grid = new THREE.GridHelper(60, 60, 0xffffff, 0xffffff); grid.material.color.copy(st.gridColor);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(5, 10, 7);
  scene.background = st.background; scene.fog = new THREE.Fog(st.background.getHex(), 1, 1); scene.add(grid, sun, new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 1.2));
  for (const a of p.agents) { const v = new AgentVisual(a, { look: { shading: 'material', edges: false } }); v.setPose(forwardKinematics(a)); v.showSkeleton(false); scene.add(v.group); box.expandByObject(v.group); }
  const things = p.objects.filter(o => o.type === 'mesh' || o.type === 'zone').map(o => st.build(p, o)); if (things.length) scene.add(...things);
  // what stands close by is part of the picture; walls and far goals may be cut
  const mid = box.getCenter(new THREE.Vector3()), none = box.isEmpty();
  for (const t of things) { const b = new THREE.Box3().setFromObject(t), size = b.getSize(new THREE.Vector3()); if (none || (Math.max(size.x, size.z) < 2.5 && b.distanceToPoint(mid) < 4)) box.union(b); }
  if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(2, 0.5, 2));
  const { c, r: size } = sphere(box), d = (size * 1.05) / Math.sin((cam.fov * DEG) / 2), at = v3t(c);
  cam.position.copy(at).add(new THREE.Vector3(0.62, 0.42, 0.78).normalize().multiplyScalar(d)); cam.lookAt(at); cam.updateProjectionMatrix();
  Object.assign(scene.fog, { near: d + size, far: d + size * 9 });
  // drawn into a corner of the view's own canvas and copied from there, which needs no second graphics context
  out.width = w; out.height = h; r.shadowMap.autoUpdate = false;
  const k = r.getPixelRatio(); r.setViewport(0, 0, w / k, h / k); r.setScissor(0, 0, w / k, h / k); r.setScissorTest(true); r.render(scene, cam); r.setScissorTest(false);
  out.getContext('2d')!.drawImage(r.domElement, 0, r.domElement.height - h, w, h, 0, 0, w, h);
  r.shadowMap.autoUpdate = shadows; scene.background = null; disposeTree(scene);
  return out;
}
