// The 3D viewport: renders the project, overlays and live simulations, and answers picking queries.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { Project, SceneObject, Vec3 } from '../model/types';
import type { Sel, Store } from '../app/Store';
import { AgentVisual } from './AgentVisual';
import { builtInLight, MAX_SPOT_SHADOWS } from '../model/defaults';
import { GroundTrail, ctlColor, disposeTree, edgeGeometry, groundMaterial, lightFixture, meshGeometry, sunLight, v3t, zoneGeometry } from './threeUtil';
import { forwardKinematics, jointById, jointFault, objectCenter, ordered } from '../skeleton/Skeleton';
import { trackValue } from '../animation/Timeline';
import { Outline, type Outlined } from './Outline';
import { ParticleField } from '../particles/ParticleSystem';
import { worldTransform } from '../scene/SceneUtil';
import { DEG, quat, v3 } from '../util/math';
import { flyPose, focusPose, framePose, wheelNotches, zoomOrtho, zoomPose, type Pose } from './nav';
import type { Sim } from '../physics/Sim';

export type DrawPlane = 'ground' | 'top' | 'front' | 'side' | 'camera';
export type Shading = 'solid' | 'wire' | 'material';
export interface Overlays { grid: boolean; axes: boolean; skeleton: boolean; limits: boolean; collision: boolean; sensors: boolean; rewards: boolean; particles: boolean; paths: boolean }

export type ViewName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'persp';
const VIEW_DIR: Record<ViewName, Vec3> = { front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0.0001], bottom: [0, -1, 0.0001], persp: [0.6, 0.5, 0.75] };
const FLY_SECONDS = 0.35;

interface SimView { sim: Sim; vis: AgentVisual; trail: GroundTrail; rays: THREE.LineSegments }

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
  camera: THREE.Camera;
  readonly controls: OrbitControls;
  readonly gizmo: TransformControls;
  readonly gizmoProxy = new THREE.Object3D();
  readonly particles: ParticleField;
  readonly exhaust: ParticleField; // thrust plumes: one pool per thrust action, not tied to scene emitters
  readonly drawLayer = new THREE.Group();
  shading: Shading = 'material';
  overlays: Overlays = { grid: true, axes: true, skeleton: true, limits: true, collision: false, sensors: true, rewards: true, particles: true, paths: true };
  fps = 60;
  /** Called for every frame that is drawn. Returning true asks for the next one: something is moving. */
  onFrame: ((dt: number) => boolean | void)[] = [];
  private objRoot = new THREE.Group();
  private agentRoot = new THREE.Group();
  private overlayRoot = new THREE.Group();
  private outline = new Outline();
  private simRoot = new THREE.Group();
  private editRoot = new THREE.Group();
  private objCache = new Map<string, { hash: string; obj: THREE.Object3D }>();
  private agentCache = new Map<string, { hash: string; vis: AgentVisual }>();
  private sims: SimView[] = [];
  private grid: THREE.Group;
  private originLines: THREE.Line[];
  /** Keep the running agent in view. The camera shifts along with it, so orbiting, panning and zooming still work. */
  follow = true;
  private followFrom: Vec3 = [0, 0, 0];
  private followOff: Vec3 = [0, 0, 0];
  private gridFade = [{ value: 0 }, { value: 0 }, { value: 0 }]; // distance at which each grid level has faded out
  private axes: THREE.AxesHelper;
  private ground: THREE.Mesh;
  private sun = sunLight(0xffffff, 0); private sky = new THREE.AmbientLight(0xb8c4ff, 0); // built in, so a scene needs no lights of its own
  private raycaster = new THREE.Raycaster();
  private last = performance.now();
  private frames = 0; private fpsT = 0;
  private sceneLights: THREE.Light[] = [];
  private fly: { a: Pose; b: Pose; t: number; end: () => void } | null = null;
  private axisView = false; // orthographic because of a snapped view: orbiting out of it returns to perspective
  private envOverride = new Map<string, { p: Vec3; q: [number, number, number, number] }>();

  constructor(readonly host: HTMLElement, readonly store: Store) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', '3D viewport. Drag to orbit, right-drag to pan, wheel to zoom, right-click for a menu.');
    host.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(0x1b1e23);
    this.scene.fog = new THREE.Fog(0x1b1e23, 40, 120);
    this.persp = new THREE.PerspectiveCamera(50, 1, 0.02, 500);
    this.ortho = new THREE.OrthographicCamera(-5, 5, 5, -5, -200, 500);
    this.camera = this.persp;
    const cam = store.project.editor.camera;
    this.persp.position.set(...cam.p);
    this.controls = new OrbitControls(this.persp, this.renderer.domElement);
    this.controls.target.set(...cam.target);
    this.controls.enableDamping = this.follow = !store.reducedMotion;
    this.controls.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
    this.controls.addEventListener('change', () => { this.saveCamera(); this.request(); });
    // The wheel is handled here, before OrbitControls sees it; OrbitControls keeps touch pinch.
    host.addEventListener('wheel', e => { if (e.target !== this.renderer.domElement) return; e.preventDefault(); e.stopPropagation(); this.wheelZoom(e); }, { capture: true, passive: false });
    host.addEventListener('pointerdown', () => { this.fly = null; }, true);
    // whatever a tool, a key or a change of the project does to the picture shows in the next frame
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerleave', 'keydown', 'keyup']) (type.startsWith('key') ? window : host).addEventListener(type, () => this.request(), true);
    for (const t of ['project', 'selection', 'mode', 'frame', 'sim', 'prefs', 'tool', 'meshsel'] as const) store.on(t, () => this.request());
    store.on('hover', () => this.updateOutline());
    store.on('prefs', () => this.readColors()); this.readColors();
    this.renderer.domElement.addEventListener('webglcontextrestored', () => this.request());
    this.gizmo = new TransformControls(this.persp, this.renderer.domElement);
    this.gizmo.addEventListener('dragging-changed', e => { this.controls.enabled = !(e as unknown as { value: boolean }).value; });
    this.scene.add(this.gizmo.getHelper(), this.gizmoProxy);

    // The grid follows the camera (see updateGrid), so each level only has to reach past its own fade distance.
    const faded = (m: THREE.LineBasicMaterial, fade: { value: number }) => {
      m.depthWrite = false; m.transparent = true;
      // each level fades out with distance instead of turning into stripes near the horizon
      m.onBeforeCompile = sh => { sh.uniforms.fade = fade; sh.fragmentShader = `uniform float fade;\n${sh.fragmentShader.replace('#include <fog_fragment>', 'gl_FragColor.a *= 1.0 - smoothstep(fade * 0.4, fade, vFogDepth);')}`; };
    };
    this.grid = new THREE.Group(); this.grid.position.y = 0.001;
    this.grid.add(...([[80, 0.25, 0x2a2f38], [280, 1, 0x3c434e], [400, 5, 0x4a5260]] as const).map(([size, cell, color], i) => {
      const g = new THREE.GridHelper(size, size / cell, color, color); g.renderOrder = -2;
      faded(g.material as THREE.LineBasicMaterial, this.gridFade[i]);
      return g;
    }));
    // brighter lines through the origin: each slides only along itself, so it stays on its world axis
    this.originLines = [[200, 0], [0, 200]].map(([x, z]) => {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-x, 0, -z), new THREE.Vector3(x, 0, z)]), new THREE.LineBasicMaterial({ color: 0x5a6472 }));
      l.renderOrder = -1; faded(l.material, this.gridFade[2]);
      return l;
    });
    this.grid.add(...this.originLines);
    this.axes = new THREE.AxesHelper(1.2); (this.axes.material as THREE.Material).depthTest = false; (this.axes.material as THREE.Material).transparent = true; this.axes.renderOrder = 5; // transparent: drawn after the grid
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), groundMaterial());
    this.ground.rotation.x = -Math.PI / 2; this.ground.receiveShadow = true;
    const sunAt = new THREE.Group(); sunAt.position.set(5, 10, 5); sunAt.add(this.sun);
    this.scene.add(this.grid, this.axes, this.ground, new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 0.35), sunAt, this.sun.target, this.sky, this.objRoot, this.agentRoot, this.overlayRoot, this.outline.quad, this.simRoot, this.editRoot, this.drawLayer);
    this.particles = new ParticleField(this.scene);
    this.exhaust = new ParticleField(this.scene);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  /** The state colors come from tokens.css, so the view, the scene list and the timeline always agree, also in High contrast. */
  private readColors() {
    const css = getComputedStyle(document.body), c = (name: string) => css.getPropertyValue(name).trim();
    this.outline.setColors({ hover: c('--hover'), selected: c('--select-other'), active: c('--select-active') });
    this.request();
  }

  // ---------------- cameras ----------------

  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix();
    const d = this.persp.position.distanceTo(this.controls.target) * 0.45, a = w / h;
    Object.assign(this.ortho, { left: -d * a, right: d * a, top: d, bottom: -d }); this.ortho.updateProjectionMatrix();
    this.particles.setHeight(h); this.exhaust.setHeight(h);
    this.request();
  }
  get isOrtho() { return this.camera === this.ortho; }
  setOrtho(on: boolean) {
    this.axisView = false;
    if (on === this.isOrtho) return;
    if (on) { this.ortho.zoom = 1; this.ortho.position.copy(this.persp.position); this.ortho.quaternion.copy(this.persp.quaternion); this.camera = this.ortho; }
    else { this.persp.position.copy(this.ortho.position); this.camera = this.persp; }
    this.controls.object = this.camera; this.gizmo.camera = this.camera;
    this.resize();
  }
  setView(v: ViewName) {
    const { p, target } = this.pose();
    this.setOrtho(false); // fly in perspective; an axis view turns orthographic on arrival
    this.flyTo({ p: v3.add(target, v3.mul(v3.norm(VIEW_DIR[v]), v3.dist(p, target))), target }, () => { if (v !== 'persp') { this.setOrtho(true); this.axisView = true; } });
  }
  /** Look along an axis; from that very view, look from the other side. */
  toggleView(v: ViewName, opposite: ViewName) {
    const { p, target } = this.pose();
    this.setView(this.axisView && v3.dot(v3.norm(v3.sub(p, target)), v3.norm(VIEW_DIR[v])) > 0.999 ? opposite : v);
  }
  leaveAxisView() { if (this.axisView) this.setOrtho(false); }
  /** Orbit by a pointer movement in pixels (the axis ball). */
  orbitBy(dx: number, dy: number) { this.fly = null; this.leaveAxisView(); this.controls.rotateLeft(dx * 0.015); this.controls.rotateUp(dy * 0.015); }

  private pose(): Pose { return { p: this.camera.position.toArray() as Vec3, target: this.controls.target.toArray() as Vec3 }; }
  private place({ p, target }: Pose) { this.request(); this.camera.position.set(...p); this.controls.target.set(...target); this.camera.lookAt(this.controls.target); }
  /** Drop what is left of the orbit damping. */
  private stopDamping() {
    const at = this.pose(), damping = this.controls.enableDamping;
    this.controls.enableDamping = false; this.controls.update(); this.controls.enableDamping = damping; this.place(at);
  }
  /** Move the camera smoothly; any press or wheel movement stops it. */
  flyTo(b: Pose, done: () => void = () => {}, instant = this.store.reducedMotion) {
    this.stopDamping(); // it would push the camera off the view it flies to
    const a = this.pose();
    const end = () => { this.fly = null; this.place(b); done(); };
    if (instant) end(); else { this.fly = { a, b, t: 0, end }; this.request(); }
  }
  /** Back to the camera stored in the project. */
  restoreCamera() { this.flyTo(this.store.project.editor.camera, undefined, true); }

  private followAgent(dt: number): boolean {
    const s = this.sims[0], want: Vec3 = s && this.follow ? v3.sub(s.sim.rootPos(), this.followFrom) : [0, 0, 0]; want[1] = 0;
    const left = v3.sub(want, this.followOff), move = v3.mul(left, s && Math.hypot(...left) > 1e-3 ? 1 - Math.exp(-dt * 6) : 1); // back at once when the run stops
    if (Math.hypot(...move) < 1e-5) return false;
    this.followOff = v3.add(this.followOff, move);
    const d = v3t(move); this.camera.position.add(d); this.controls.target.add(d);
    if (this.fly) for (const pose of [this.fly.a, this.fly.b]) { pose.p = v3.add(pose.p, move); pose.target = v3.add(pose.target, move); }
    return true;
  }

  /** 0.25 m lines only up close, 1 m lines at working distance, 5 m lines for the wider scene. Moves in 5 m steps, so lines stay on whole world coordinates. */
  private updateGrid() {
    const d = this.camera.position.distanceTo(this.controls.target), [quarter, metre] = this.grid.children;
    [4 + d * 2.6, 9 + d * 3.2, 25 + d * 5].forEach((v, i) => { this.gridFade[i].value = v; });
    quarter.visible = d < 9 && !this.sims.length; metre.visible = d < 30;
    const x = Math.round(this.camera.position.x / 5) * 5, z = Math.round(this.camera.position.z / 5) * 5, [alongX, alongZ] = this.originLines;
    this.grid.position.x = this.ground.position.x = x; this.grid.position.z = this.ground.position.z = z;
    alongX.position.z = -z; alongZ.position.x = -x;
  }

  /** Sunlight only casts shadows in a 30 m square, so during a run the square follows the agent. Light and target
   *  move together, which keeps the direction; 5 m steps keep shadow edges from shimmering. */
  private updateShadows() {
    const r = this.sims.length ? this.sims[0].sim.rootPos() : [0, 0, 0], x = Math.round(r[0] / 5) * 5, z = Math.round(r[2] / 5) * 5;
    for (const l of [this.sun, ...this.sceneLights]) {
      if (!(l instanceof THREE.DirectionalLight) || !l.parent || (l.target.position.x === x && l.target.position.z === z)) continue;
      l.target.position.set(x, 0, z);
      l.parent.updateWorldMatrix(true, false);
      const at = l.parent.localToWorld(THREE.Object3D.DEFAULT_UP.clone()); // where three.js puts a new directional light
      l.position.copy(l.parent.worldToLocal(at.add(l.target.position)));
    }
  }

  private wheelZoom(e: WheelEvent) {
    const n = wheelNotches(e), pose = this.pose(), r = v3.dist(pose.p, pose.target);
    this.fly = null;
    if (!n) return;
    if (this.isOrtho) {
      const m = this.ndc(e), at = new THREE.Vector3(m.x, m.y, 0).unproject(this.camera).toArray() as Vec3, f = v3.norm(v3.sub(pose.target, pose.p));
      this.place(zoomOrtho(pose, v3.sub(at, v3.mul(f, v3.dot(v3.sub(at, pose.target), f))), n)); return;
    }
    const s = this.surfaceHit(e), d = s ? v3.dist(pose.p, s.p) : 0;
    const depth = s && (!s.ground || d <= Math.max(10, r * 2)) ? d : null; // ground near the horizon says nothing about scale
    this.place(zoomPose(pose, this.raycaster.ray.direction.toArray() as Vec3, n, depth));
  }
  /** Fly to whatever is under the cursor: an object, or a spot on it or on the ground. */
  focusAt(ev: { clientX: number; clientY: number }) {
    const s = this.surfaceHit(ev), sel = this.store.meshSel ? null : this.pick(ev), box = sel ? this.boxOf([sel]) : null;
    const to = focusPose(this.pose(), s?.p ?? null, box && !box.isEmpty() ? sphere(box) : null);
    if (to) this.flyTo(to);
  }
  private boxOf(sels: Sel[]) { const b = new THREE.Box3(); for (const o of this.objects3D(sels)) b.expandByObject(o); return b; }
  frameBox(box: THREE.Box3, instant?: boolean) { if (box.isEmpty()) return; const { c, r } = sphere(box); this.flyTo(framePose(this.pose(), c, r), undefined, instant); }
  frameSelected() { const box = this.boxOf(this.store.selection); this.frameBox(box); return !box.isEmpty(); }
  /** Open on the agents themselves, with a little room around them; the whole scene when there are none. */
  frameAgents(instant?: boolean) {
    const b = new THREE.Box3();
    for (const a of this.store.project.agents) { const e = this.agentCache.get(a.id); if (e && a.visible) b.expandByObject(e.vis.group); }
    if (b.isEmpty()) this.fitAll(instant); else this.frameBox(b.expandByVector(b.getSize(new THREE.Vector3()).multiplyScalar(0.2)), instant);
  }
  /** Show the whole scene. Lights are left out: they hang far above it. */
  fitAll(instant?: boolean) {
    const b = new THREE.Box3(), p = this.store.project;
    for (const o of p.objects) { const e = this.objCache.get(o.id); if (e && o.visible && o.type !== 'light') b.expandByObject(e.obj); }
    for (const a of p.agents) { const e = this.agentCache.get(a.id); if (e && a.visible) b.expandByObject(e.vis.group); }
    if (b.isEmpty()) b.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(6, 2, 6));
    this.frameBox(b, instant);
  }
  /** Stored without the follow shift, so a project saved during a run opens where you left the view. */
  saveCamera() { const { p, target } = this.pose(); this.store.project.editor.camera = { p: v3.sub(p, this.followOff), target: v3.sub(target, this.followOff) }; }

  // ---------------- sync ----------------

  sync() {
    const p = this.store.project;
    this.ground.visible = p.settings.ground;
    // scene objects
    const seen = new Set<string>();
    for (const o of p.objects) {
      seen.add(o.id);
      const hash = JSON.stringify([o, o.parentId ? worldTransform(p, o) : 0, this.shading, this.overlays.collision]);
      const ex = this.objCache.get(o.id);
      if (ex && ex.hash === hash) continue;
      if (ex) { this.objRoot.remove(ex.obj); disposeTree(ex.obj); }
      const obj = this.buildObject(p, o);
      this.objRoot.add(obj);
      this.objCache.set(o.id, { hash, obj });
    }
    for (const [id, e] of this.objCache) if (!seen.has(id)) { this.objRoot.remove(e.obj); disposeTree(e.obj); this.objCache.delete(id); }
    this.sceneLights = p.objects.filter(o => o.type === 'light' && o.visible).map(o => this.objCache.get(o.id)!.obj.userData.light as THREE.Light).filter(Boolean);
    let spots = 0;
    for (const l of this.sceneLights) if (l instanceof THREE.SpotLight && l.userData.shadows) l.castShadow = spots++ < MAX_SPOT_SHADOWS;
    const built = builtInLight(p.objects);
    this.sun.intensity = built.sun; this.sun.visible = built.sun > 0; this.sky.intensity = built.sky;
    // agents
    const aseen = new Set<string>();
    for (const a of p.agents) {
      aseen.add(a.id);
      const hash = JSON.stringify([a.joints, a.parts, this.shading === 'wire' || this.overlays.collision]);
      const ex = this.agentCache.get(a.id);
      if (!ex || ex.hash !== hash) {
        if (ex) { this.agentRoot.remove(ex.vis.group); disposeTree(ex.vis.group); }
        const vis = new AgentVisual(a, { pickable: true, wire: this.shading === 'wire' || this.overlays.collision });
        this.agentRoot.add(vis.group);
        this.agentCache.set(a.id, { hash, vis });
      }
      const vis = this.agentCache.get(a.id)!.vis;
      (vis as { agent: typeof a }).agent = a;
      vis.group.visible = a.visible && !this.sims.length;
    }
    for (const [id, e] of this.agentCache) if (!aseen.has(id)) { this.agentRoot.remove(e.vis.group); disposeTree(e.vis.group); this.agentCache.delete(id); }
    this.particles.sync(p.objects.filter(o => o.type === 'emitter' && o.emitter));
    this.updatePose();
    this.updateOverlays();
    this.updateSelection();
  }

  private material(o: SceneObject): THREE.Material {
    const m = o.material, wire = this.shading === 'wire' || m.wireframe;
    if (this.shading === 'solid') return new THREE.MeshLambertMaterial({ color: 0xb8bfc9, wireframe: wire, transparent: m.opacity < 1, opacity: m.opacity });
    return new THREE.MeshStandardMaterial({ color: m.color, roughness: 0.7, metalness: 0.05, emissive: new THREE.Color(m.color), emissiveIntensity: m.emissive, transparent: m.opacity < 1, opacity: m.opacity, wireframe: wire });
  }

  private buildObject(p: Project, o: SceneObject): THREE.Object3D {
    const tf = worldTransform(p, o), g = new THREE.Group();
    g.position.set(...tf.p); g.quaternion.set(tf.q[0], tf.q[1], tf.q[2], tf.q[3]); g.scale.set(...tf.s);
    g.visible = o.visible;
    const sel: Sel = { kind: 'object', id: o.id };
    if (o.type === 'mesh' && o.mesh) {
      const mesh = new THREE.Mesh(meshGeometry(o.mesh), this.material(o));
      mesh.castShadow = mesh.receiveShadow = o.material.opacity >= 1;
      mesh.userData.sel = sel; g.add(mesh);
      if (o.mesh.E.length || !o.mesh.F.length) { // loose edges / point structures stay visible
        const e = new THREE.LineSegments(edgeGeometry({ V: o.mesh.V, E: o.mesh.E, F: [] }), new THREE.LineBasicMaterial({ color: o.material.color }));
        e.userData.sel = sel; g.add(e);
        const pts = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(o.mesh.V.flat(), 3)), new THREE.PointsMaterial({ color: o.material.color, size: 6, sizeAttenuation: false }));
        pts.userData.sel = sel; g.add(pts);
      }
      if (this.overlays.collision && o.physics.body !== 'none') {
        const col = o.physics.body === 'dynamic' ? 0x3ecf6e : o.physics.body === 'kinematic' ? 0xe8c547 : 0x7f8896;
        g.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 1), new THREE.LineBasicMaterial({ color: col })));
      }
    } else if (o.type === 'zone' && o.zone) {
      const geo = zoneGeometry(o);
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: o.material.color, transparent: true, opacity: Math.min(0.45, o.material.opacity), depthWrite: false, side: THREE.DoubleSide }));
      if (o.zone.shape === 'box') m.position.y = 0; // unit box centred on the transform
      m.userData.sel = sel; m.renderOrder = 2; g.add(m);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), new THREE.LineBasicMaterial({ color: o.material.color }));
      edges.userData.sel = sel; g.add(edges);
      if (o.zone.shape === 'polyline' && o.zone.points.length > 1) g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(o.zone.points.map(q => new THREE.Vector3(q[0], 0.03, q[2]))), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.2, gapSize: 0.15 })).computeLineDistances());
    } else if (o.type === 'emitter') {
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.12), new THREE.MeshBasicMaterial({ color: o.emitter?.color ?? '#ffcc55', wireframe: true }));
      m.userData.sel = sel; g.add(m);
    } else if (o.type === 'light' && o.light) {
      const { light, body } = lightFixture(o.light, sel);
      light.userData.shadows = light.castShadow; light.visible = o.visible;
      if (light instanceof THREE.DirectionalLight) this.scene.add(light.target);
      g.add(light, ...body); g.userData.light = light;
    } else if (o.type === 'camera') {
      const c = new THREE.PerspectiveCamera(45, 1.6, 0.1, 0.6);
      const helper = new THREE.CameraHelper(c); g.add(c); g.add(helper);
      const hit = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.3), new THREE.MeshBasicMaterial({ visible: false }));
      hit.userData.sel = sel; g.add(hit);
    } else if (o.type === 'group') {
      const hit = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.25, 0.25), new THREE.MeshBasicMaterial({ color: 0x7f8896, wireframe: true }));
      hit.userData.sel = sel; g.add(hit);
    }
    g.userData.objectId = o.id;
    return g;
  }

  /** Editor pose: FK at spawn, joint angles from timeline tracks at the current frame. */
  updatePose() {
    this.request();
    const p = this.store.project;
    for (const a of p.agents) {
      const vis = this.agentCache.get(a.id)?.vis; if (!vis) continue;
      const pose: Record<string, number[]> = {};
      for (const j of a.joints) { const v = trackValue(p.animation, `joint:${a.id}:${j.id}:angle`, this.store.frame); if (v) pose[j.id] = v; }
      vis.setPose(forwardKinematics(a, pose));
      const sel = new Set(this.store.selection.filter(s => s.kind === 'joint' && s.agentId === a.id).map(s => s.id));
      const invalid = new Set(a.joints.filter(j => jointFault(a, j)).map(j => j.id));
      vis.setJointColors(sel, invalid);
      vis.showSkeleton(this.overlays.skeleton, this.store.mode === 'rig');
    }
    // animated objects follow their tracks while scrubbing
    for (const o of p.objects) {
      const e = this.objCache.get(o.id); if (!e) continue;
      const pv = trackValue(p.animation, `obj:${o.id}:position`, this.store.frame), rv = trackValue(p.animation, `obj:${o.id}:rotation`, this.store.frame), sv = trackValue(p.animation, `obj:${o.id}:scale`, this.store.frame);
      const ov = this.envOverride.get(o.id);
      if (ov) { e.obj.position.set(...ov.p); e.obj.quaternion.set(...ov.q); continue; }
      if (!pv && !rv && !sv) continue;
      const tf = worldTransform(p, o, { p: pv as Vec3 | undefined, r: rv as Vec3 | undefined, s: sv as Vec3 | undefined });
      e.obj.position.set(...tf.p); e.obj.quaternion.set(...tf.q); e.obj.scale.set(...tf.s);
    }
  }

  // ---------------- overlays ----------------

  updateOverlays() {
    this.request();
    disposeTree(this.overlayRoot); this.overlayRoot.clear();
    this.grid.visible = this.overlays.grid; this.axes.visible = this.overlays.axes;
    const p = this.store.project;
    // Rig mode: every mesh object shows its centre-of-mass node, the point a body built from it is jointed at
    if (this.store.mode === 'rig' && this.overlays.skeleton && !this.sims.length) for (const o of p.objects) {
      if (o.type !== 'mesh' || !o.visible || !o.mesh?.F.length) continue;
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.045), new THREE.MeshBasicMaterial({ color: 0x38d1c4, depthTest: false, transparent: true, opacity: 0.85, wireframe: true }));
      m.position.set(...objectCenter(p, o)); m.renderOrder = 20; this.overlayRoot.add(m);
    }
    for (const a of p.agents) {
      if (!a.visible || this.sims.length) continue;
      const fk = forwardKinematics(a);
      // spawn marker
      const sp = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.3, 32), new THREE.MeshBasicMaterial({ color: 0xb18cff, side: THREE.DoubleSide, transparent: true, opacity: 0.8 }));
      sp.rotation.x = -Math.PI / 2; sp.position.set(a.spawn.p[0], 0.01, a.spawn.p[2]); this.overlayRoot.add(sp);
      const arrow = new THREE.ArrowHelper(v3t(quat.rotate(quat.fromEulerDeg(a.spawn.r), [1, 0, 0])), new THREE.Vector3(a.spawn.p[0], 0.02, a.spawn.p[2]), 0.6, 0xb18cff, 0.15, 0.1);
      this.overlayRoot.add(arrow);
      if (this.overlays.limits) {
        const selJ = this.store.selection.filter(s => s.kind === 'joint' && s.agentId === a.id).map(s => s.id);
        for (const j of a.joints) {
          if (!j.parentId || j.controlMode === 'stiff' || (selJ.length && !selJ.includes(j.id))) continue;
          const f = fk.get(j.id)!, par = fk.get(j.parentId)!, pj = jointById(a, j.parentId)!;
          const col = jointFault(a, j) ? ctlColor.invalid : ctlColor[j.controlMode];
          const line = (pts: THREE.Vector3[]) => { const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: selJ.length ? 1 : 0.45 })); ln.renderOrder = 21; this.overlayRoot.add(ln); };
          if (j.kind === 'slider') { // travel range along the axis
            const ax = quat.rotate(par.q, v3.norm(j.axis)), zero = v3.sub(f.p, v3.mul(ax, j.restAngle));
            line([v3t(v3.add(zero, v3.mul(ax, j.minAngle))), v3t(v3.add(zero, v3.mul(ax, j.maxAngle)))]);
            if (selJ.includes(j.id)) this.overlayRoot.add(new THREE.ArrowHelper(v3t(ax), v3t(f.p), 0.25, 0xffffff, 0.05, 0.03));
            continue;
          }
          // arcs of the allowed range around the pivot (one per axis; three for a ball joint)
          const pivot = v3t(v3.add(par.p, quat.rotate(par.q, v3.sub(j.pivot ?? j.position, pj.position)))), rest = j.kind === 'ball' ? 0 : j.restAngle;
          const kid = a.joints.find(c => c.parentId === j.id);
          for (const a0 of j.kind === 'ball' ? ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) : [v3.norm(j.axis)]) {
            const axis = v3t(quat.rotate(par.q, a0));
            let ref = v3t(f.p).sub(pivot);
            if (ref.lengthSq() < 1e-6) ref = kid ? v3t(quat.rotate(par.q, v3.sub(kid.position, j.position))) : new THREE.Vector3(0, -1, 0);
            ref = ref.sub(axis.clone().multiplyScalar(ref.dot(axis))); if (ref.lengthSq() < 1e-8) ref = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(1, 0, 0));
            ref.normalize().multiplyScalar(0.16);
            const pts: THREE.Vector3[] = [pivot.clone()];
            const lo = Math.max(-180, j.minAngle - rest), hi = Math.min(180, j.maxAngle - rest);
            for (let k = 0; k <= 24; k++) { const ang = (lo + ((hi - lo) * k) / 24) * DEG; pts.push(pivot.clone().add(ref.clone().applyAxisAngle(axis, ang))); }
            pts.push(pivot.clone());
            line(pts);
            if (hi - lo > 0 && hi - lo < 355) { // the allowed swing as a filled wedge; a joint that spins freely has none
              const fan = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(pts.slice(1, -1).flatMap((q, k, arc) => (k ? [pivot, arc[k - 1], q] : []))), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: (selJ.length ? 0.4 : 0.24) / (j.kind === 'ball' ? 2 : 1), depthTest: false, depthWrite: false }));
              fan.renderOrder = 18; this.overlayRoot.add(fan);
            }
            if (selJ.includes(j.id)) this.overlayRoot.add(new THREE.ArrowHelper(axis, pivot, 0.25, 0xffffff, 0.05, 0.03));
          }
        }
      }
      if (this.overlays.sensors) {
        for (const s of a.sensors) {
          if (!s.enabled || !s.debug || s.type !== 'raycast') continue;
          const f = fk.get(s.jointId ?? ordered(a)[0]?.id ?? '') ?? fk.values().next().value; if (!f) continue;
          const n = Math.max(1, s.resolution), pts: THREE.Vector3[] = [];
          for (let i = 0; i < n; i++) { const ang = n === 1 ? 0 : (-s.angle / 2 + (s.angle * i) / (n - 1)) * DEG; const d = quat.rotate(f.q, quat.rotate(quat.axisAngle([0, 1, 0], ang), s.direction)); pts.push(v3t(f.p), v3t(f.p).add(v3t(v3.norm(d)).multiplyScalar(s.range))); }
          this.overlayRoot.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x38d1c4, transparent: true, opacity: 0.5 })));
        }
      }
      if (this.overlays.rewards) {
        const root = fk.get(ordered(a)[0]?.id ?? '');
        for (const r of p.rewards) {
          if (!r.enabled || !['targetDistance', 'pathProgress', 'goalEnter'].includes(r.type) || !root) continue;
          const tgt = p.objects.find(o => o.id === r.targetId) ?? p.objects.find(o => o.zone?.role === 'goal' || o.zone?.role === 'finish');
          if (!tgt) continue;
          const tp = worldTransform(p, tgt).p;
          const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([v3t(root.p), v3t(tp)]), new THREE.LineDashedMaterial({ color: 0x3ecf6e, dashSize: 0.15, gapSize: 0.12, transparent: true, opacity: 0.7 }));
          ln.computeLineDistances(); this.overlayRoot.add(ln);
        }
      }
    }
  }

  updateSelection() {
    this.updateOutline();
    this.updatePose();
    this.updateMeshEdit();
  }
  /** Outlines for the selection and for what the pointer is on. During a run they lie around the running agent. */
  updateOutline() {
    this.request();
    const { selection, active, hover, meshSel } = this.store, things: Outlined[] = selection.filter(s => s.id !== meshSel?.objectId).map(s => ({ shapes: this.shapes(s), state: s === active ? 'active' : 'selected' }));
    if (hover && !this.store.isSelected(hover.kind, hover.id)) things.push({ shapes: this.shapes(hover), state: 'hover' });
    this.outline.set(things.filter(t => t.shapes.length));
  }
  /** What something looks like in the scene. */
  private shapes(s: Sel): THREE.Object3D[] {
    if (s.kind === 'object') {
      const out: THREE.Object3D[] = [];
      this.objCache.get(s.id)?.obj.traverse(c => { const m = c as THREE.Mesh; if ((m.isMesh || (c as THREE.Line).isLine || (c as THREE.Points).isPoints) && !m.userData.halo && (m.material as THREE.Material).visible) out.push(c); });
      return out;
    }
    if (s.kind !== 'agent' && s.kind !== 'joint' && s.kind !== 'part') return [];
    const id = s.kind === 'agent' ? s.id : s.agentId, run = this.sims[0]?.sim.agent.id === id ? this.sims[0].vis : null, vis = run ?? this.agentCache.get(id ?? '')?.vis;
    if (!vis) return [];
    if (s.kind === 'joint') return [...(this.overlays.skeleton ? [vis.markers.get(s.id)] : []), ...vis.solids.filter(x => x.joint === s.id && !x.part).map(x => x.mesh)].filter(x => !!x);
    return vis.solids.filter(x => s.kind === 'agent' || x.part === s.id).map(x => x.mesh);
  }

  private objects3D(sels: Sel[]): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const s of sels) {
      if (s.kind === 'object') { const e = this.objCache.get(s.id); if (e) out.push(e.obj); }
      if (s.kind === 'agent') { const v = this.agentCache.get(s.id); if (v) out.push(v.vis.group); }
      if (s.kind === 'joint' || s.kind === 'part') { const v = this.agentCache.get(s.agentId!); const f = s.kind === 'joint' ? v?.vis.frames.get(s.id) : v?.vis.pickables.find(m => m.userData.sel?.id === s.id); if (f) out.push(f); }
    }
    return out;
  }
  objectNode(id: string) { return this.objCache.get(id)?.obj ?? null; }
  agentVisual(id: string) { return this.agentCache.get(id)?.vis ?? null; }

  // ---------------- mesh edit display ----------------

  updateMeshEdit() {
    this.request();
    disposeTree(this.editRoot); this.editRoot.clear();
    const ms = this.store.meshSel; if (!ms) return;
    const o = this.store.project.objects.find(x => x.id === ms.objectId); const node = this.objCache.get(ms.objectId)?.obj;
    if (!o?.mesh || !node) return;
    this.editRoot.position.copy(node.position); this.editRoot.quaternion.copy(node.quaternion); this.editRoot.scale.copy(node.scale);
    const m = o.mesh;
    const e = new THREE.LineSegments(edgeGeometry(m), new THREE.LineBasicMaterial({ color: 0x0b0d10, depthTest: true }));
    this.editRoot.add(e);
    const selEdges: number[] = [];
    for (const f of m.F) f.forEach((a, i) => { const b = f[(i + 1) % f.length]; if (ms.verts.has(a) && ms.verts.has(b)) selEdges.push(...m.V[a], ...m.V[b]); });
    for (const [a, b] of m.E) if (ms.verts.has(a) && ms.verts.has(b)) selEdges.push(...m.V[a], ...m.V[b]);
    if (selEdges.length) { const se = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(selEdges, 3)), new THREE.LineBasicMaterial({ color: 0xffa64d, depthTest: false })); se.renderOrder = 30; this.editRoot.add(se); }
    if (ms.mode === 'face') {
      const faces = m.F.map((f, i) => (f.every(v => ms.verts.has(v)) ? i : -1)).filter(i => i >= 0);
      if (faces.length) { const fm = new THREE.Mesh(meshGeometry({ V: m.V, E: [], F: faces.map(i => m.F[i]) }), new THREE.MeshBasicMaterial({ color: 0xf08c2e, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 })); fm.renderOrder = 29; this.editRoot.add(fm); }
      const dots = m.F.map(f => { const c = f.reduce((s, i) => v3.add(s, m.V[i]), [0, 0, 0] as Vec3); return v3.mul(c, 1 / f.length); });
      this.editRoot.add(new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(dots.flat(), 3)), new THREE.PointsMaterial({ color: 0x9aa5b4, size: 4, sizeAttenuation: false, depthTest: false })));
    }
    {
      const col = new Float32Array(m.V.length * 3);
      m.V.forEach((_, i) => { const c = ms.verts.has(i) ? [1, 0.6, 0.2] : [0.05, 0.05, 0.06]; col.set(c, i * 3); });
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(m.V.flat(), 3)).setAttribute('color', new THREE.BufferAttribute(col, 3));
      const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: ms.mode === 'vertex' ? 7 : 4, sizeAttenuation: false, vertexColors: true, depthTest: false }));
      pts.renderOrder = 31; this.editRoot.add(pts);
    }
  }

  // ---------------- simulations ----------------

  setSims(sims: Sim[]) {
    for (const s of this.sims) { this.simRoot.remove(s.vis.group, s.trail, s.rays); for (const o of [s.vis.group, s.trail, s.rays]) disposeTree(o); }
    this.sims = sims.map((sim, i) => {
      const vis = new AgentVisual(sim.agent, { ghost: i === 0 ? 1 : 0.2, markers: 0.55 });
      const trail = new GroundTrail(i === 0 ? 0xe9edf2 : 0x4c9aff, i === 0 ? 0.9 : 0.3);
      const rays = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }));
      rays.frustumCulled = false; // they move with the agent, away from their first cached bounds
      this.simRoot.add(vis.group, trail, rays);
      return { sim, vis, trail, rays };
    });
    if (sims.length) this.followFrom = sims[0].rootPos(); else this.followAgent(0); // undo the shift now: a project opened next sets its own camera
    this.envOverride.clear();
    for (const a of this.agentCache.values()) a.vis.group.visible = !sims.length && a.vis.agent.visible;
    this.updateOverlays();
    this.updateSims();
    this.updateOutline();
  }
  updateSims() {
    this.envOverride.clear();
    this.sims.forEach((s, i) => {
      s.vis.setPose(s.sim.transforms());
      s.vis.showSkeleton(this.overlays.skeleton && i === 0);
      if (this.overlays.paths) { const r = s.sim.rootPos(); s.trail.extend(r[0], r[2]); }
      s.trail.visible = this.overlays.paths;
      if (this.overlays.sensors && i === 0) {
        const rays = s.sim.rays, g = s.rays.geometry; // the same two buffers for the whole run
        if ((g.getAttribute('position')?.count ?? 0) < rays.length * 2) { g.dispose(); for (const n of ['position', 'color']) g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(rays.length * 6), 3)); }
        const pos = g.getAttribute('position'), col = g.getAttribute('color');
        rays.forEach((r, k) => { const [a, b, c] = r.hit ? [1, 0.35, 0.3] : [0.25, 0.85, 0.75]; pos.setXYZ(2 * k, ...r.from); pos.setXYZ(2 * k + 1, ...r.to); col.setXYZ(2 * k, a, b, c); col.setXYZ(2 * k + 1, a, b, c); });
        if (rays.length) pos.needsUpdate = col.needsUpdate = true;
        g.setDrawRange(0, rays.length * 2);
        s.rays.visible = rays.length > 0;
      } else s.rays.visible = false;
      if (i === 0) for (const [id, t] of s.sim.envTransforms()) this.envOverride.set(id, t);
    });
    if (this.sims.length) this.updatePose();
  }
  get simCount() { return this.sims.length; }

  // ---------------- picking ----------------

  ndc(ev: { clientX: number; clientY: number }) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }
  pick(ev: { clientX: number; clientY: number }): Sel | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    this.raycaster.params.Line = { threshold: 0.05 }; this.raycaster.params.Points = { threshold: 0.08 };
    const p = this.store.project, cands: THREE.Object3D[] = [];
    this.objRoot.traverse(c => { if (c.userData.sel) { const o = p.objects.find(x => x.id === c.userData.sel.id); if (o && o.visible && !o.locked) cands.push(c); } });
    for (const a of this.agentCache.values()) if (a.vis.agent.visible && !a.vis.agent.locked && a.vis.group.visible) cands.push(...a.vis.pickables);
    const hits = this.raycaster.intersectObjects(cands, false).filter(h => (h.object as THREE.Mesh).visible !== false);
    // joint markers sit inside limbs: prefer them when hit
    const joint = hits.find(h => h.object.userData.sel?.kind === 'joint' && (h.object as THREE.Mesh).geometry.type === 'SphereGeometry' && (h.object as THREE.Mesh).material instanceof THREE.MeshBasicMaterial);
    return (joint ?? hits[0])?.object.userData.sel ?? null;
  }
  /** Face index of the edited mesh under the cursor. */
  pickFace(ev: { clientX: number; clientY: number }, objectId: string): number | null {
    const node = this.objCache.get(objectId)?.obj; if (!node) return null;
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const mesh = node.children.find(c => (c as THREE.Mesh).isMesh) as THREE.Mesh | undefined; if (!mesh) return null;
    const h = this.raycaster.intersectObject(mesh, false)[0];
    if (!h || h.faceIndex === undefined || h.faceIndex === null) return null;
    return (mesh.geometry.attributes.faceIndex as THREE.BufferAttribute).getX(h.faceIndex * 3);
  }
  /** Surface or plane point under the cursor. */
  planePoint(ev: { clientX: number; clientY: number }, plane: DrawPlane, through: Vec3 = [0, 0, 0]): Vec3 | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const n = plane === 'front' ? new THREE.Vector3(0, 0, 1) : plane === 'side' ? new THREE.Vector3(1, 0, 0) : plane === 'camera' ? this.camera.getWorldDirection(new THREE.Vector3()).negate() : new THREE.Vector3(0, 1, 0);
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, plane === 'ground' ? new THREE.Vector3(0, through[1] * 0, 0) : v3t(through));
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(pl, out) ? (out.toArray() as Vec3) : null;
  }
  surfacePoint(ev: { clientX: number; clientY: number }): Vec3 | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const hits = this.raycaster.intersectObjects([...this.objRoot.children], true).filter(h => (h.object as THREE.Mesh).isMesh && h.object.visible);
    if (hits[0]) return hits[0].point.toArray() as Vec3;
    return this.planePoint(ev, 'ground');
  }
  /** The nearest visible surface under the cursor, agents and running simulations included; otherwise the ground. */
  private surfaceHit(ev: { clientX: number; clientY: number }): { p: Vec3; ground: boolean } | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));
    const h = this.raycaster.intersectObjects([this.objRoot, this.agentRoot, this.simRoot], true).find(x => (x.object as THREE.Mesh).isMesh && shown(x.object));
    if (h) return { p: h.point.toArray() as Vec3, ground: false };
    const g = this.planePoint(ev, 'ground');
    return g ? { p: g, ground: true } : null;
  }
  toScreen(p: Vec3) {
    const v = v3t(p).project(this.camera), r = this.renderer.domElement.getBoundingClientRect();
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height, behind: v.z > 1 };
  }

  // ---------------- loop ----------------

  private waiting = false; private drawing = false; private again = false;
  /** Draw the next frame. Nothing is drawn unless it is asked for here, or something that moves goes on (see onFrame). */
  request() {
    if (this.drawing) { this.again = true; return; }
    if (this.waiting) return;
    this.last = Math.max(this.last, performance.now() - 17); // time spent idle is not time for a movement
    this.waiting = true; requestAnimationFrame(this.frame);
  }
  /** Nothing moves and nothing has been drawn for half a second. */
  get idle() { return !this.waiting && performance.now() - this.last > 500; }

  private frame = () => {
    this.waiting = false; this.drawing = true; this.again = this.store.prefs.alwaysDraw;
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.frames++; this.fpsT += dt;
    if (this.fpsT >= 1) { this.fps = this.frames / this.fpsT; this.frames = 0; this.fpsT = 0; }
    let moving = this.followAgent(dt) || !!this.fly;
    const fl = this.fly;
    if (!fl) this.controls.update();
    else if ((fl.t += dt / FLY_SECONDS) >= 1) fl.end();
    else this.place(flyPose(fl.a, fl.b, fl.t * fl.t * (3 - 2 * fl.t)));
    for (const f of this.onFrame) if (f(dt)) moving = true;
    if (this.isOrtho) { const d = this.camera.position.distanceTo(this.controls.target) * 0.45, a = this.persp.aspect; if (Math.abs(this.ortho.top - d) > 1e-3) { Object.assign(this.ortho, { left: -d * a, right: d * a, top: d, bottom: -d }); this.ortho.updateProjectionMatrix(); } }
    this.updateGrid();
    this.updateShadows();
    this.outline.prepare(this.renderer, this.camera);
    this.renderer.render(this.scene, this.camera);
    const more = moving || this.again;
    if (!more) this.stopDamping(); // too slow to see, but it would add up to a small jump at the next frame
    this.drawing = false;
    if (more) { this.waiting = true; requestAnimationFrame(this.frame); }
  };
}

const sphere = (b: THREE.Box3) => ({ c: b.getCenter(new THREE.Vector3()).toArray() as Vec3, r: b.getSize(new THREE.Vector3()).length() / 2 });
