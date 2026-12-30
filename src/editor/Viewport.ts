// The 3D viewport: renders the project, overlays and live simulations, and answers picking queries.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { isTouch } from '../ui/phone';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { Project, SceneObject, Vec3 } from '../model/types';
import type { Sel, Store } from '../app/Store';
import { AgentVisual } from './AgentVisual';
import { builtInLight, MAX_SPOT_SHADOWS } from '../model/defaults';
import { GroundTrail, creases, ctlColor, disposeTree, edgeGeometry, groundMaterial, isClosed, lightFixture, meshGeometry, shell, solidGray, sunLight, v3t, zoneBorder, zoneGeometry, type Look } from './threeUtil';
import { layersFor, shows, type Layers } from './layers';
import { Labels, degrees, meters, zoneIcon, type Label } from './Labels';
import { forwardKinematics, jointById, jointFault, objectCenter, ordered } from '../skeleton/Skeleton';
import { findTrack, trackValue } from '../animation/Timeline';
import { Outline, type Outlined } from './Outline';
import { catchLine, type Caught } from './catch';
import { ParticleField } from '../particles/ParticleSystem';
import { isShown, worldTransform } from '../scene/SceneUtil';
import { DEG, quat, v3, type Quat } from '../util/math';
import { flyPose, focusPose, framePose, wheelNotches, zoomOrtho, zoomPose, type Pose } from './nav';
import { dragShift, type Spot } from './Walk';
import type { Sim } from '../physics/Sim';
import { limitMarks, physicsView, plannedView, type Moment, type PhysicsView } from '../physics/Moment';
import { MarkLayer, PhysicsLayer, type Drawn } from './Marks';

export type DrawPlane = 'ground' | 'top' | 'front' | 'side' | 'camera';
export type Shading = Look['shading'];

export type ViewName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'persp';
const VIEW_DIR: Record<ViewName, Vec3> = { front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0.0001], bottom: [0, -1, 0.0001], persp: [0.6, 0.5, 0.75] };
const FLY_SECONDS = 0.35;

interface SimView { sim: Sim; vis: AgentVisual; trail: GroundTrail }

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
  overlays: Layers;
  fps = 60;
  /** Called for every frame that is drawn. Returning true asks for the next one: something is moving. */
  onFrame: ((dt: number) => boolean | void)[] = [];
  private objRoot = new THREE.Group();
  private agentRoot = new THREE.Group();
  private overlayRoot = new THREE.Group();
  private outline = new Outline();
  /** Text attached to points in the scene. */
  readonly labels = new Labels();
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
  private followLow = 0; // how far down the view may go: only to an agent that starts below the picture
  private gridFade = [{ value: 0 }, { value: 0 }, { value: 0 }]; // distance at which each grid level has faded out
  private axisColors: Record<'x' | 'y' | 'z' | 'none', THREE.Color> = { x: new THREE.Color(), y: new THREE.Color(), z: new THREE.Color(), none: new THREE.Color() };
  private ground: THREE.Mesh;
  private sun = sunLight(0xffffff, 0); private sky = new THREE.AmbientLight(0xb8c4ff, 0); // built in, so a scene needs no lights of its own
  private raycaster = new THREE.Raycaster();
  private last = performance.now();
  private frames = 0; private fpsT = 0;
  private sceneLights: THREE.Light[] = [];
  private fly: { a: Pose; b: Pose; t: number; end: () => void; shift: [from: number, to: number] } | null = null;
  private axisView = false; // orthographic because of a snapped view: orbiting out of it returns to perspective
  private envOverride = new Map<string, { p: Vec3; q: [number, number, number, number] }>();

  constructor(readonly host: HTMLElement, readonly store: Store) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(1.5, devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', '3D viewport. Drag to orbit, press twice and drag to move through the scene, right-drag to pan, wheel to zoom, right-click for a menu.');
    host.append(this.renderer.domElement, this.labels.el);
    this.scene.background = new THREE.Color(); this.scene.fog = new THREE.Fog(0, 40, 120); // colors: readColors
    this.overlays = layersFor(store.mode, store.prefs.layers);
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
    store.on('hover', () => { this.updateMarks(); this.updateOutline(); });
    for (const t of ['mode', 'prefs'] as const) store.on(t, () => this.setLayers());
    store.on('prefs', () => { this.colorsRead = false; });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => this.request());
    this.gizmo = new TransformControls(this.persp, this.renderer.domElement); if (isTouch()) this.gizmo.setSize(1.3);
    this.gizmo.addEventListener('dragging-changed', e => { this.controls.enabled = !(e as unknown as { value: boolean }).value; });
    this.scene.add(this.gizmo.getHelper(), this.gizmoProxy);

    // The grid follows the camera (see updateGrid), so each level only has to reach past its own fade distance.
    const faded = (m: THREE.LineBasicMaterial, fade: { value: number }) => {
      m.depthWrite = false; m.transparent = true;
      // each level fades out with distance instead of turning into stripes near the horizon
      // and stays behind a surface at the height of the ground, by the depth of about two pixels of ground: less would show it in pieces. One pixel is as deep everywhere in the picture and depends only on the height of the camera.
      m.onBeforeCompile = sh => { sh.uniforms.fade = fade; sh.vertexShader = sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\ngl_Position.z += projectionMatrix[3][3] == 1.0 ? 2e-4 : -projectionMatrix[3][2] * 0.0025 * gl_Position.w / max(abs(cameraPosition.y), 0.5);'); sh.fragmentShader = `uniform float fade;\n${sh.fragmentShader.replace('#include <fog_fragment>', 'gl_FragColor.a *= 1.0 - smoothstep(fade * 0.4, fade, vFogDepth);')}`; };
    };
    this.grid = new THREE.Group(); this.grid.position.y = 0.001;
    this.grid.add(...([[80, 0.25], [280, 1], [400, 5]] as const).map(([size, cell], i) => {
      const g = new THREE.GridHelper(size, size / cell, 0xffffff, 0xffffff); g.renderOrder = -2; // white: the material carries the color
      faded(g.material as THREE.LineBasicMaterial, this.gridFade[i]);
      return g;
    }));
    // the lines through the origin, in the colors of the axis ball: each slides only along itself, so it stays on its world axis
    this.originLines = [[200, 0], [0, 200]].map(([x, z]) => {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-x, 0, -z), new THREE.Vector3(x, 0, z)]), new THREE.LineBasicMaterial());
      l.renderOrder = -1; faded(l.material, this.gridFade[2]);
      return l;
    });
    this.grid.add(...this.originLines);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), groundMaterial());
    this.ground.rotation.x = -Math.PI / 2; this.ground.receiveShadow = true;
    const sunAt = new THREE.Group(); sunAt.position.set(5, 10, 5); sunAt.add(this.sun);
    this.scene.add(this.grid, this.ground, new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 0.35), sunAt, this.sun.target, this.sky, this.objRoot, this.agentRoot, this.overlayRoot, this.outline.quad, this.simRoot, this.marks.group, this.physics.group, this.editRoot, this.drawLayer);
    this.particles = new ParticleField(this.scene);
    this.exhaust = new ParticleField(this.scene);

    new ResizeObserver(() => { this.resize(); cancelAnimationFrame(this.next); this.frame(); }).observe(host); // drawn at once: a canvas is empty after it has changed its size
    this.resize();
  }

  /** The colors come from tokens.css, so the view, the scene list and the timeline always agree, also in High contrast. */
  private colorsRead = false;
  private readColors() {
    const css = getComputedStyle(document.body), c = (name: string) => css.getPropertyValue(name).trim(), ax = this.axisColors;
    this.outline.setColors({ hover: c('--hover'), selected: c('--select-other'), active: c('--select-active') });
    (this.scene.background as THREE.Color).set(c('--scene')); this.scene.fog!.color.set(c('--scene'));
    this.grid.children.slice(0, 3).forEach((g, i) => ((g as THREE.LineSegments).material as THREE.LineBasicMaterial).color.set(c(`--grid-${i + 1}`)));
    ax.x.set(c('--axis-x')); ax.y.set(c('--axis-y')); ax.z.set(c('--axis-z')); ax.none.set(c('--grid-3'));
    this.gizmo.setColors(ax.x, ax.y, ax.z, c('--hover'));
    this.colorsRead = true;
  }

  /** What the mode shows, with the person's own choices for it. */
  private setLayers() {
    const next = layersFor(this.store.mode, this.store.prefs.layers), changed = JSON.stringify(next) !== JSON.stringify(this.overlays);
    this.overlays = next; if (changed) { this.sync(); this.drawMarks(); }
  }
  private get look(): Look { return { shading: this.overlays.collision ? 'wire' : this.shading, edges: this.shading !== 'wire' && !this.overlays.collision && shows(this.overlays.edges, this.shading === 'solid') }; }

  /** A small picture of a project: its agents with what is around them, seen at an angle. */
  thumbnail(p: Project, w: number, h: number): HTMLCanvasElement {
    const r = this.renderer, scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(28, w / h, 0.05, 300), box = new THREE.Box3(), out = document.createElement('canvas'), shadows = r.shadowMap.autoUpdate;
    if (!this.colorsRead) this.readColors();
    this.resize(); // the page may only just have got its size
    const grid = new THREE.GridHelper(60, 60, 0xffffff, 0xffffff); grid.material.color.copy((this.grid.children[1] as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>).material.color);
    const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(5, 10, 7);
    scene.background = this.scene.background; scene.fog = new THREE.Fog((this.scene.background as THREE.Color).getHex(), 1, 1); scene.add(grid, sun, new THREE.HemisphereLight(0xdfe8ff, 0x30343c, 1.2));
    for (const a of p.agents) { const v = new AgentVisual(a, { look: { shading: 'material', edges: false } }); v.setPose(forwardKinematics(a)); v.showSkeleton(false); scene.add(v.group); box.expandByObject(v.group); }
    const things = p.objects.filter(o => o.type === 'mesh' || o.type === 'zone').map(o => this.buildObject(p, o)); if (things.length) scene.add(...things);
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
    r.shadowMap.autoUpdate = shadows; scene.background = null; disposeTree(scene); this.resize();
    return out;
  }

  // ---------------- cameras ----------------

  /** Of the view, in CSS pixels. Kept, because asking the page for it in every frame makes it lay itself out each time. */
  private size = { w: 1, h: 1 };
  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    if (w !== this.size.w) { this.size = { w, h }; this.shift = this.room().shift; }
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix();
    const d = this.persp.position.distanceTo(this.controls.target) * 0.45, a = w / h;
    Object.assign(this.ortho, { left: -d * a, right: d * a, top: d, bottom: -d }); this.ortho.updateProjectionMatrix();
    this.setShift(this.shift);
    this.particles.setHeight(h); this.exhaust.setHeight(h);
    this.request();
  }
  /** What the panels at the edges cover of the width, and how much taller the view can become, in CSS pixels. */
  insets: () => [left: number, right: number, below: number] = () => [0, 0, 0];
  /** How far right of the middle the camera's center is, so that what it frames is centered between the panels.
   *  It changes only when something is framed: a panel that opens never moves the picture. */
  private shift = 0;
  private setShift(x: number) { const { w, h } = this.size; this.shift = x; for (const c of [this.persp, this.ortho]) if (x) c.setViewOffset(w, h, -x, 0, w, h); else c.clearViewOffset(); }
  /** Where the uncovered part is, and how much farther away the camera must be for a thing to fit into it, also when a phone's sheet is lowered again. */
  private room() {
    const { w, h } = this.size, [l, r, below] = this.insets(), free = w - l - r, tall = h + below;
    return free < 240 ? { shift: 0, back: Math.max(1, tall / w) } : { shift: (l - r) / 2, back: Math.max(1, tall / free) };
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

  pose(): Pose { return { p: this.camera.position.toArray() as Vec3, target: this.controls.target.toArray() as Vec3 }; }
  private place({ p, target }: Pose) { this.request(); this.camera.position.set(...p); this.controls.target.set(...target); this.camera.lookAt(this.controls.target); this.camera.updateMatrixWorld(); } // clicks are looked up with this matrix, also when no frame follows
  /** Drop what is left of the orbit damping. */
  private stopDamping() {
    const at = this.pose(), damping = this.controls.enableDamping;
    this.controls.enableDamping = false; this.controls.update(); this.controls.enableDamping = damping; this.place(at);
  }
  /** Move the camera smoothly; any press or wheel movement stops it. */
  flyTo(b: Pose, done: () => void = () => {}, instant = this.store.reducedMotion, recenter = false) {
    this.stopDamping(); // it would push the camera off the view it flies to
    const a = this.pose();
    const from = this.shift, to = recenter ? this.room().shift : from;
    const end = () => { this.fly = null; this.setShift(to); this.place(b); done(); };
    if (instant) end(); else { this.fly = { a, b, t: 0, end, shift: [from, to] }; this.request(); }
  }
  /** Back to the camera stored in the project. */
  restoreCamera() { this.flyTo(this.store.project.editor.camera, undefined, true, true); }

  /** A run starts. The camera keeps its place beside the agent, but an agent that would start out of the picture is brought into the middle.
   *  From another run the view glides over, or it cuts when the start is far away: rushing there shows nothing and can make people dizzy. */
  private followNew(at: Vec3) {
    this.camera.updateMatrixWorld();
    const c = v3t(v3.add(at, this.followOff)).project(this.camera), seen = Math.max(Math.abs(c.x), Math.abs(c.y), Math.abs(c.z)) < 1, middle = v3.sub(this.controls.target.toArray() as Vec3, this.followOff);
    this.followFrom = seen ? at : middle; this.followLow = seen ? 0 : Math.min(0, at[1] - middle[1]);
    this.followAgent(0, true);
  }
  private followAgent(dt: number, fresh = false): boolean {
    const s = this.sims[0], want: Vec3 = s && this.follow ? v3.sub(this.runRoot(), this.followFrom) : [0, 0, 0];
    const away = this.camera.position.distanceTo(this.controls.target);
    want[1] = Math.max(s && this.follow ? this.followLow : 0, want[1] - 0.15 * away); // up only when it climbs: a hop must not rock the view
    const left = v3.sub(want, this.followOff), far = Math.hypot(...left), cut = !s || far <= 1e-3 || (fresh && (far > away || this.store.reducedMotion)); // back at once when the run stops
    const move = v3.mul(left, cut ? 1 : 1 - Math.exp(-dt * 6));
    if (Math.hypot(...move) < 1e-5) return false;
    this.followOff = v3.add(this.followOff, move);
    const d = v3t(move); this.camera.position.add(d); this.controls.target.add(d);
    if (this.fly) for (const pose of [this.fly.a, this.fly.b]) { pose.p = v3.add(pose.p, move); pose.target = v3.add(pose.target, move); }
    return true;
  }

  /** 0.25 m lines only up close, 1 m lines at working distance, 5 m lines for the wider scene. Moves in 5 m steps, so lines stay on whole world coordinates.
   *  Seen straight from the front or the side, the grid stands upright behind everything. */
  private updateGrid() {
    const cam = this.camera.position, d = cam.distanceTo(this.controls.target), [quarter, metre] = this.grid.children, [a, b] = this.originLines, snap = (v: number) => Math.round(v / 5) * 5;
    const dir = v3t(v3.norm(v3.sub(this.controls.target.toArray() as Vec3, cam.toArray() as Vec3))), up = !this.isOrtho ? null : Math.abs(dir.z) > 0.9999 ? 'z' : Math.abs(dir.x) > 0.9999 ? 'x' : null;
    [4 + d * 2.6, 9 + d * 3.2, 25 + d * 5].forEach((v, i) => { this.gridFade[i].value = up ? 1e6 : v; });
    quarter.visible = d < 9 && !this.sims.length; metre.visible = d < 30;
    const x = snap(cam.x), y = snap(cam.y), z = snap(cam.z), back = up ? this.controls.target[up] + Math.sign(dir[up]) * 100 : 0;
    this.ground.position.x = x; this.ground.position.z = z;
    // a runs along the grid's own X, b along its own Z; both stay on a world axis
    if (up === 'z') { this.grid.position.set(x, y, back); this.grid.rotation.set(Math.PI / 2, 0, 0); a.position.z = y; b.position.x = -x; }
    else if (up === 'x') { this.grid.position.set(back, y, z); this.grid.rotation.set(0, 0, Math.PI / 2); a.position.z = -z; b.position.x = -y; }
    else { this.grid.position.set(x, 0.001, z); this.grid.rotation.set(0, 0, 0); a.position.z = -z; b.position.x = -x; }
    const color = (l: THREE.Line, axis: 'x' | 'y' | 'z') => (l.material as THREE.LineBasicMaterial).color.copy(this.axisColors[this.overlays.axes ? axis : 'none']);
    color(a, up === 'x' ? 'y' : 'x'); color(b, up === 'z' ? 'y' : 'z');
  }

  /** How many meters one pixel covers at a point. */
  metersPerPixel(at: THREE.Vector3) {
    const { h } = this.size;
    if (this.isOrtho) return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    return (2 * Math.max(0.02, at.clone().applyMatrix4(this.persp.matrixWorldInverse).z * -1) * Math.tan((this.persp.fov * DEG) / 2)) / h;
  }
  private placeLabels() {
    const { w: width, h: height } = this.size, v = new THREE.Vector3();
    this.labels.place({ width, height }, p => { const far = v.set(...p).distanceTo(this.camera.position); v.project(this.camera); return { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height, behind: v.z > 1, far }; });
  }
  private sizeMarkers() {
    this.camera.updateMatrixWorld(); // also sets its inverse
    const size = (v: AgentVisual, px: number) => v.sizeMarkers(px, at => this.metersPerPixel(at));
    if (this.sims.length) size(this.sims[0].vis, 8); else for (const e of this.agentCache.values()) if (e.vis.group.visible) size(e.vis, this.store.mode === 'rig' ? 15 : 10); // in Rig they carry letters
  }

  /** Sunlight only casts shadows in a 30 m square, so during a run the square follows the agent. Light and target
   *  move together, which keeps the direction; 5 m steps keep shadow edges from shimmering. */
  private updateShadows() {
    const r = this.sims.length ? this.runRoot() : [0, 0, 0], x = Math.round(r[0] / 5) * 5, z = Math.round(r[2] / 5) * 5;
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
  /** Where the pointer is in the picture, seen from the camera. */
  spot(ev: { clientX: number; clientY: number }): Spot {
    const m = this.ndc(ev), v = new THREE.Vector3(m.x, m.y, 0).applyMatrix4(this.camera.projectionMatrixInverse), deep = this.isOrtho ? 1 : -v.z;
    return [v.x / deep, v.y / deep];
  }
  /** The pointer takes hold of the scene: whatever still moves the camera ends. */
  holdScene() { this.fly = null; this.stopDamping(); }
  /** The scene comes along with the pointer. Camera and target shift together and are not set, so following a running agent goes on. */
  dragScene(from: Spot, to: Spot) {
    const d = v3t(dragShift({ ...this.pose(), q: this.camera.quaternion.toArray() as Quat, flat: this.isOrtho }, from, to));
    this.camera.position.add(d); this.controls.target.add(d); this.request();
  }
  /** Fly to whatever is under the cursor: an object, or a spot on it or on the ground. */
  focusAt(ev: { clientX: number; clientY: number }) {
    const s = this.surfaceHit(ev), sel = this.store.meshSel ? null : this.pick(ev), box = sel ? this.boxOf([sel]) : null;
    const to = focusPose(this.pose(), s?.p ?? null, box && !box.isEmpty() ? sphere(box) : null, this.room().back);
    if (to) this.flyTo(to, undefined, undefined, true);
  }
  private boxOf(sels: Sel[]) { const b = new THREE.Box3(); for (const o of this.objects3D(sels)) b.expandByObject(o); return b; }
  frameBox(box: THREE.Box3, instant?: boolean) { if (box.isEmpty()) return; const { c, r } = sphere(box); this.flyTo(framePose(this.pose(), c, r, this.room().back), undefined, instant, true); }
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
    for (const o of p.objects) { const e = this.objCache.get(o.id); if (e && isShown(p, o) && o.type !== 'light') b.expandByObject(e.obj); }
    for (const a of p.agents) { const e = this.agentCache.get(a.id); if (e && a.visible) b.expandByObject(e.vis.group); }
    if (b.isEmpty()) b.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(6, 2, 6));
    this.frameBox(b, instant);
  }
  /** Stored without the follow shift, so a project saved during a run opens where you left the view. */
  saveCamera() { const { p, target } = this.pose(); this.store.project.editor.camera = { p: v3.sub(p, this.followOff), target: v3.sub(target, this.followOff) }; }

  // ---------------- sync ----------------

  sync() {
    const p = this.store.project, look = this.look, lookKey = JSON.stringify(look);
    this.ground.visible = p.settings.ground;
    if (this.sims.length && lookKey !== this.simLook) this.sims.forEach((s, i) => { this.simRoot.remove(s.vis.group); disposeTree(s.vis.group); s.vis = this.simVisual(s.sim, i); this.simRoot.add(s.vis.group); });
    // scene objects
    const seen = new Set<string>();
    for (const o of p.objects) {
      seen.add(o.id);
      const hash = JSON.stringify([o, o.parentId ? [worldTransform(p, o), isShown(p, o)] : 0, lookKey, this.overlays.collision]);
      const ex = this.objCache.get(o.id);
      if (ex && ex.hash === hash) continue;
      if (ex) { this.objRoot.remove(ex.obj); disposeTree(ex.obj); }
      const obj = this.buildObject(p, o);
      this.objRoot.add(obj);
      this.objCache.set(o.id, { hash, obj });
    }
    for (const [id, e] of this.objCache) if (!seen.has(id)) { this.objRoot.remove(e.obj); disposeTree(e.obj); this.objCache.delete(id); }
    this.sceneLights = p.objects.filter(o => o.type === 'light' && isShown(p, o)).map(o => this.objCache.get(o.id)!.obj.userData.light as THREE.Light).filter(Boolean);
    let spots = 0;
    for (const l of this.sceneLights) if (l instanceof THREE.SpotLight && l.userData.shadows) l.castShadow = spots++ < MAX_SPOT_SHADOWS;
    const built = builtInLight(p.objects.filter(o => isShown(p, o)));
    this.sun.intensity = built.sun; this.sun.visible = built.sun > 0; this.sky.intensity = built.sky;
    // agents
    const aseen = new Set<string>();
    for (const a of p.agents) {
      aseen.add(a.id);
      const hash = JSON.stringify([a.joints, a.parts, lookKey]);
      const ex = this.agentCache.get(a.id);
      if (!ex || ex.hash !== hash) {
        if (ex) { this.agentRoot.remove(ex.vis.group); disposeTree(ex.vis.group); }
        const vis = new AgentVisual(a, { pickable: true, look });
        this.agentRoot.add(vis.group);
        this.agentCache.set(a.id, { hash, vis });
      }
      const vis = this.agentCache.get(a.id)!.vis;
      (vis as { agent: typeof a }).agent = a;
      vis.group.visible = a.visible && !this.sims.length;
    }
    for (const [id, e] of this.agentCache) if (!aseen.has(id)) { this.agentRoot.remove(e.vis.group); disposeTree(e.vis.group); this.agentCache.delete(id); }
    this.particles.sync(p.objects.filter(o => o.type === 'emitter' && o.emitter));
    this.updatePhysics();
    this.updatePose();
    this.updateOverlays();
    this.updateSelection();
  }

  private material(o: SceneObject): THREE.Material {
    const { shading, edges } = this.look, m = o.material, how = { wireframe: this.shading === 'wire' || m.wireframe, transparent: m.opacity < 1, opacity: m.opacity, polygonOffset: edges, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
    if (shading === 'solid') return new THREE.MeshLambertMaterial({ color: solidGray(o.id), ...how });
    return new THREE.MeshStandardMaterial({ color: m.color, roughness: 0.7, metalness: 0.05, emissive: new THREE.Color(m.color), emissiveIntensity: m.emissive, ...how });
  }

  private buildObject(p: Project, o: SceneObject): THREE.Object3D {
    const tf = worldTransform(p, o), g = new THREE.Group();
    g.position.set(...tf.p); g.quaternion.set(tf.q[0], tf.q[1], tf.q[2], tf.q[3]); g.scale.set(...tf.s);
    g.visible = isShown(p, o);
    const sel: Sel = { kind: 'object', id: o.id };
    if (o.type === 'mesh' && o.mesh) {
      const mesh = new THREE.Mesh(meshGeometry(o.mesh), this.material(o));
      mesh.castShadow = mesh.receiveShadow = o.material.opacity >= 1;
      mesh.userData.sel = sel; g.add(mesh);
      if (this.shading !== 'wire' && !o.material.wireframe && o.mesh.F.length) {
        if (o.material.opacity >= 1 && isClosed(o.mesh)) mesh.add(shell(mesh.geometry, tf.s));
        if (this.look.edges) mesh.add(creases(mesh.geometry));
      }
      if (o.mesh.E.length || !o.mesh.F.length) { // loose edges / point structures stay visible
        const e = new THREE.LineSegments(edgeGeometry({ V: o.mesh.V, E: o.mesh.E, F: [] }), new THREE.LineBasicMaterial({ color: o.material.color }));
        e.userData.sel = sel; g.add(e);
        const pts = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(o.mesh.V.flat(), 3)), new THREE.PointsMaterial({ color: o.material.color, size: 6, sizeAttenuation: false }));
        pts.userData.sel = sel; g.add(pts);
      }
    } else if (o.type === 'zone' && o.zone) {
      const geo = zoneGeometry(o);
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: o.material.color, transparent: true, opacity: Math.min(0.45, o.material.opacity) * 0.5, depthWrite: false, side: THREE.DoubleSide }));
      if (o.zone.shape === 'box') m.position.y = 0; // unit box centred on the transform
      m.userData.sel = sel; m.renderOrder = 2; g.add(m);
      const edges = zoneBorder(geo, tf.s, o.zone.role, o.material.color);
      edges.userData.sel = sel; g.add(edges);
      if (o.zone.shape === 'polyline' && o.zone.points.length > 1) g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(o.zone.points.map(q => new THREE.Vector3(q[0], 0.03, q[2]))), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.2, gapSize: 0.15 })).computeLineDistances());
    } else if (o.type === 'emitter') {
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.12), new THREE.MeshBasicMaterial({ color: o.emitter?.color ?? '#ffcc55', wireframe: true }));
      m.userData.sel = sel; g.add(m);
    } else if (o.type === 'light' && o.light) {
      const { light, body } = lightFixture(o.light, sel);
      light.userData.shadows = light.castShadow; light.visible = g.visible;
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
      vis.showSkeleton(shows(this.overlays.skeleton, this.about(a.id)), this.store.mode === 'rig');
      if (!this.sims.length) vis.seeThrough(this.store.mode === 'rig' && sel.size > 0);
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
    if (!this.sims.length && this.overlays.collision) this.posePhysics();
  }

  // ---------------- overlays ----------------

  /** Something of this agent is selected, or the pointer is on one of its joints. */
  private about(agentId: string) { const { selection, hover } = this.store; return selection.some(s => s.agentId === agentId || s.id === agentId) || (hover?.kind === 'joint' && hover.agentId === agentId); }
  /** Selected, under the pointer, or its card is open: drawn at full strength. */
  private strong(id: string) { return this.store.hover?.id === id || this.store.openCards.has(id) || this.store.selection.some(s => s.id === id); }
  private marked = '';
  /** Redraw the marks when another joint, sensor or reward stands out. */
  updateMarks() {
    const h = this.store.hover, now = JSON.stringify([h && ['joint', 'sensor', 'reward'].includes(h.kind) ? h.id : '', ...this.store.openCards]);
    if (now === this.marked) return;
    this.marked = now; this.updatePose(); this.updateOverlays(); this.drawMarks();
  }

  updateOverlays() {
    this.request();
    disposeTree(this.overlayRoot); this.overlayRoot.clear();
    this.grid.visible = !!this.overlays.grid;
    const p = this.store.project;
    this.labels.set('zones', this.overlays.names ? p.objects.filter(o => o.zone && isShown(p, o)).map(o => this.zoneLabel(o)) : []);
    const limits: Label[] = [];
    // Rig mode: every mesh object shows its centre-of-mass node, the point a body built from it is jointed at
    if (this.store.mode === 'rig' && this.overlays.skeleton === true && !this.sims.length) for (const o of p.objects) {
      if (o.type !== 'mesh' || !isShown(p, o) || !o.mesh?.F.length) continue;
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.045), new THREE.MeshBasicMaterial({ color: 0x38d1c4, depthTest: false, transparent: true, opacity: 0.85, wireframe: true }));
      m.position.set(...objectCenter(p, o)); m.renderOrder = 20; this.overlayRoot.add(m);
    }
    for (const a of p.agents) {
      if (!a.visible || this.sims.length) continue;
      const fk = forwardKinematics(a);
      // where it starts, and which way it faces
      const seen = this.store.isSelected('agent', a.id) ? 0.9 : 0.35;
      const sp = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.3, 48), new THREE.MeshBasicMaterial({ color: 0xb18cff, side: THREE.DoubleSide, transparent: true, opacity: seen }));
      sp.rotation.x = -Math.PI / 2; sp.position.set(a.spawn.p[0], 0.01, a.spawn.p[2]); this.overlayRoot.add(sp);
      const arrow = new THREE.ArrowHelper(v3t(quat.rotate(quat.fromEulerDeg(a.spawn.r), [1, 0, 0])), new THREE.Vector3(a.spawn.p[0], 0.02, a.spawn.p[2]), 0.6, 0xb18cff, 0.12, 0.07);
      for (const part of [arrow.line, arrow.cone]) Object.assign(part.material, { transparent: true, opacity: seen });
      this.overlayRoot.add(arrow);
      if (this.overlays.limits || this.overlays.collision) {
        const selJ = this.store.selection.filter(s => s.kind === 'joint' && s.agentId === a.id).map(s => s.id);
        for (const j of a.joints) {
          if (!j.parentId || j.controlMode === 'stiff') continue;
          const strong = this.strong(j.id), keyed = this.store.mode === 'animate' && !!findTrack(p.animation, `joint:${a.id}:${j.id}:angle`)?.keys.length;
          if (!strong && !this.overlays.collision && (selJ.length > 0 || !shows(this.overlays.limits, keyed))) continue;
          const f = fk.get(j.id)!, par = fk.get(j.parentId)!, pj = jointById(a, j.parentId)!;
          const col = jointFault(a, j) ? ctlColor.invalid : ctlColor[j.controlMode];
          const line = (pts: THREE.Vector3[]) => { const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: strong ? 1 : 0.45 })); ln.renderOrder = 21; this.overlayRoot.add(ln); };
          if (j.kind === 'slider') { // travel range along the axis
            const ax = quat.rotate(par.q, v3.norm(j.axis)), zero = v3.sub(f.p, v3.mul(ax, j.restAngle));
            const ends = [j.minAngle, j.maxAngle].map(v => v3.add(zero, v3.mul(ax, v)));
            line(ends.map(v3t));
            if (selJ.includes(j.id)) limits.push({ at: ends[0], text: meters(j.minAngle), rank: 2 }, { at: ends[1], text: meters(j.maxAngle), rank: 2 });
            if (selJ.includes(j.id)) this.overlayRoot.add(new THREE.ArrowHelper(v3t(ax), v3t(f.p), 0.25, 0xffffff, 0.05, 0.03));
            continue;
          }
          // arcs of the allowed range around the pivot (one per axis; three for a ball joint)
          const pivot = v3t(v3.add(par.p, quat.rotate(par.q, v3.sub(j.pivot ?? j.position, pj.position)))), rest = j.kind === 'ball' ? 0 : j.restAngle;
          const kid = a.joints.find(c => c.parentId === j.id);
          if (selJ.includes(j.id)) { const now = trackValue(p.animation, `joint:${a.id}:${j.id}:angle`, this.store.frame); limits.push({ at: pivot.toArray() as Vec3, text: j.kind === 'ball' ? `${degrees(j.minAngle)} to ${degrees(j.maxAngle)}` : `at ${degrees(now?.[0] ?? j.restAngle)}`, rank: 1, shift: [0, -26] }); }
          for (const a0 of j.kind === 'ball' ? ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) : [v3.norm(j.axis)]) {
            const axis = v3t(quat.rotate(par.q, a0));
            let ref = v3t(f.p).sub(pivot);
            if (ref.lengthSq() < 1e-6) ref = kid ? v3t(quat.rotate(par.q, v3.sub(kid.position, j.position))) : new THREE.Vector3(0, -1, 0);
            ref = ref.sub(axis.clone().multiplyScalar(ref.dot(axis))); if (ref.lengthSq() < 1e-8) ref = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(1, 0, 0));
            ref.normalize().multiplyScalar(0.16);
            const pts: THREE.Vector3[] = [pivot.clone()];
            const lo = Math.max(-180, j.minAngle - rest), hi = Math.min(180, j.maxAngle - rest);
            for (let k = 0; k <= 24; k++) { const ang = (lo + ((hi - lo) * k) / 24) * DEG; pts.push(pivot.clone().add(ref.clone().applyAxisAngle(axis, ang))); }
            if (selJ.includes(j.id) && j.kind !== 'ball') { const out = (q: THREE.Vector3) => q.clone().sub(pivot).multiplyScalar(1.3).add(pivot).toArray() as Vec3; limits.push({ at: out(pts[1]), text: degrees(j.minAngle), rank: 2, shift: [0, 0] }, { at: out(pts[pts.length - 1]), text: degrees(j.maxAngle), rank: 2, shift: [0, 0] }); }
            pts.push(pivot.clone());
            line(pts);
            if (hi - lo > 0 && hi - lo < 355) { // the allowed swing as a filled wedge; a joint that spins freely has none
              const fan = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(pts.slice(1, -1).flatMap((q, k, arc) => (k ? [pivot, arc[k - 1], q] : []))), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: (strong ? 0.4 : 0.24) / (j.kind === 'ball' ? 2 : 1), depthTest: false, depthWrite: false }));
              fan.renderOrder = 18; this.overlayRoot.add(fan);
            }
            if (selJ.includes(j.id)) this.overlayRoot.add(new THREE.ArrowHelper(axis, pivot, 0.25, 0xffffff, 0.05, 0.03));
          }
        }
      }
      if (this.overlays.sensors) {
        for (const s of a.sensors) {
          const strong = this.strong(s.id);
          if (!s.enabled || !s.debug || s.type !== 'raycast' || !shows(this.overlays.sensors, strong)) continue;
          const f = fk.get(s.jointId ?? ordered(a)[0]?.id ?? '') ?? fk.values().next().value; if (!f) continue;
          const n = Math.max(1, s.resolution), pts: THREE.Vector3[] = [];
          for (let i = 0; i < n; i++) { const ang = n === 1 ? 0 : (-s.angle / 2 + (s.angle * i) / (n - 1)) * DEG; const d = quat.rotate(f.q, quat.rotate(quat.axisAngle([0, 1, 0], ang), s.direction)); pts.push(v3t(f.p), v3t(f.p).add(v3t(v3.norm(d)).multiplyScalar(s.range))); }
          this.overlayRoot.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x38d1c4, transparent: true, opacity: strong ? 1 : 0.35 })));
        }
      }
      if (this.overlays.rewards) {
        const root = fk.get(ordered(a)[0]?.id ?? '');
        for (const r of p.rewards) {
          if (!r.enabled || !['targetDistance', 'pathProgress', 'goalEnter'].includes(r.type) || !root) continue;
          const strong = this.strong(r.id); if (!shows(this.overlays.rewards, strong)) continue;
          const tgt = p.objects.find(o => o.id === r.targetId) ?? p.objects.find(o => o.zone?.role === 'goal' || o.zone?.role === 'finish');
          if (!tgt) continue;
          const tp = worldTransform(p, tgt).p;
          const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([v3t(root.p), v3t(tp)]), new THREE.LineDashedMaterial({ color: 0x3ecf6e, dashSize: 0.15, gapSize: 0.12, transparent: true, opacity: strong ? 1 : 0.4 }));
          ln.computeLineDistances(); this.overlayRoot.add(ln);
        }
      }
    }
    this.labels.set('limits', limits);
  }
  /** Its name, above the middle of its top. */
  private zoneLabel(o: SceneObject): Label {
    const node = this.objCache.get(o.id)?.obj, at = new THREE.Vector3(...worldTransform(this.store.project, o).p);
    if (node) { const b = new THREE.Box3().setFromObject(node); if (!b.isEmpty()) { b.getCenter(at); at.y = b.max.y; } }
    const from = (node?.position ?? at).clone(), up = at.sub(from); // it may move during a run or on the timeline
    return { at: () => (node?.position ?? from).clone().add(up).toArray() as Vec3, text: o.name, icon: zoneIcon[o.zone!.role], rank: 0 };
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
    if (s.kind === 'joint') return [...(shows(this.overlays.skeleton, this.about(id ?? '')) ? [vis.markers.get(s.id)] : []), ...vis.solids.filter(x => x.joint === s.id && !x.part).map(x => x.mesh)].filter(x => !!x);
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

  private simLook = '';
  private simVisual(sim: Sim, i: number) { this.simLook = JSON.stringify(this.look); return new AgentVisual(sim.agent, { ghost: i === 0 ? 1 : 0.2, look: this.look }); }
  setSims(sims: Sim[], now: Moment | null = null) {
    this.now = now;
    for (const s of this.sims) { this.simRoot.remove(s.vis.group, s.trail); for (const o of [s.vis.group, s.trail]) disposeTree(o); }
    this.sims = sims.map((sim, i) => {
      const vis = this.simVisual(sim, i);
      const trail = new GroundTrail(i === 0 ? 0xe9edf2 : 0x4c9aff, i === 0 ? 0.9 : 0.3);
      this.simRoot.add(vis.group, trail);
      return { sim, vis, trail };
    });
    this.updatePhysics();
    if (sims.length) this.followNew(sims[0].rootPos()); else this.followAgent(0); // undo the shift now: a project opened next sets its own camera
    this.envOverride.clear();
    for (const a of this.agentCache.values()) a.vis.group.visible = !sims.length && a.vis.agent.visible;
    this.updateOverlays();
    this.updateSims(now);
    this.updateOutline();
  }
  /** Draw the simulations as they are, or the first one at another moment of its run. */
  updateSims(now: Moment | null = this.now, extend = true) {
    this.envOverride.clear(); this.now = now;
    this.sims.forEach((s, i) => {
      s.vis.setPose((!i && now?.bodies) || s.sim.transforms());
      s.vis.showSkeleton(i === 0 && shows(this.overlays.skeleton, this.about(s.sim.agent.id)));
      if (this.overlays.paths && extend) { const r = s.sim.rootPos(); s.trail.extend(r[0], r[2]); }
      s.trail.visible = !!this.overlays.paths;
      if (i === 0) for (const [id, t] of now?.env ?? s.sim.envTransforms()) this.envOverride.set(id, t);
    });
    if (this.sims.length) this.updatePose();
    this.drawMarks();
  }
  /** What the first agent did at the moment on show. */
  private now: Moment | null = null;
  private runRoot() { return this.now?.root ?? this.sims[0].sim.rootPos(); }
  /** Whether anything needs the marks of a moment, which cost some time to work out. */
  get marking() { return !!(this.overlays.sensors || this.overlays.rewards || this.overlays.limits || this.overlays.collision); }

  private marks = new MarkLayer();
  /** What sensors and rules measure, and how far joints may still go. What stands out is drawn in full. */
  private drawMarks() {
    const m = this.sims.length ? this.now : null, a = this.sims[0]?.sim.agent, o = this.overlays, all: Drawn[] = [], rays: Drawn[] = [], labels: Label[] = [];
    if (m && a) {
      const sensors = new Set(a.sensors.map(s => s.id)), seen = new Map<string, [show: boolean, strong: boolean]>(), top = Math.max(m.root[1], ...[...m.bodies.values()].map(b => b.p[1])), casts = new Set(a.sensors.filter(s => s.type === 'raycast').map(s => s.id));
      let row = 0;
      for (const k of m.marks) {
        const sensor = sensors.has(k.of); let v = seen.get(k.of);
        if (!v) { const strong = this.strong(k.of); seen.set(k.of, v = [shows(sensor ? o.sensors : o.rewards, strong) || this.store.hover?.id === k.of, strong]); } // what is pointed at is always shown
        const [show, strong] = v; if (!show) continue;
        if (casts.has(k.of)) { rays.push({ mark: k, color: k.on ? 0xff5a4d : 0x40d9bf, strength: strong ? 1 : 0.5 }); continue; }
        const drawn = strong || !k.quiet;
        if (drawn && (k.to || !k.quiet || k.on)) all.push({ mark: k, color: sensor ? 0x38d1c4 : k.low ? 0xff5a4d : 0x3ecf6e, strength: (strong ? 1 : 0.6) * (k.on || k.to ? 1 : 0.4), dashed: !sensor && !!k.to && !k.arrow });
        if (!k.text) continue;
        if (sensor) { if (drawn) labels.push({ at: k.to ?? k.from, text: k.text, rank: strong ? 3 : 1 }); }
        else if (strong || (row < 6 && Math.abs(m.breakdown[this.sims[0].sim.names.get(k.of) ?? ''] ?? 0) > 0.005)) labels.push({ at: [m.root[0], top + 0.15, m.root[2]], text: k.text, rank: strong ? 4 : 2, shift: [0, -16 - 24 * row++] }); // a list above the agent
      }
      if (o.collision || o.limits) for (const k of limitMarks(a, m)) {
        const strong = this.strong(k.of); if (!o.collision && !shows(o.limits, strong)) continue;
        all.push({ mark: k, color: k.on ? 0xff5a4d : ctlColor[a.joints.find(j => j.id === k.of)!.controlMode], strength: strong ? 1 : 0.6 });
      }
    }
    this.marks.draw(all, rays); this.labels.set('marks', labels);
    this.posePhysics();
  }

  private physics = new PhysicsLayer();
  /** The physics view: read from the engine for a run, worked out the same way for a project at rest. */
  private updatePhysics() {
    let view: PhysicsView | null = null;
    if (this.overlays.collision) try { view = this.sims.length ? physicsView(this.sims[0].sim) : plannedView(this.store.project); } catch { /* the engine is not there (yet) */ }
    this.physics.set(view); this.posePhysics();
  }
  private posePhysics() {
    if (this.overlays.collision) {
      const m = this.now, run = this.sims.length > 0, frames = new Map(run ? [] : [...this.agentCache.values()].flatMap(a => [...a.vis.frames])), pose = (o?: THREE.Object3D) => (o ? { p: o.position.toArray() as Vec3, q: o.quaternion.toArray() as Quat } : undefined);
      const live = run && !m ? this.sims[0].sim.transforms() : m?.bodies;
      this.physics.pose(id => (run ? live?.get(id) ?? this.envOverride.get(id) ?? pose(this.objCache.get(id)?.obj) : pose(frames.get(id) ?? this.objCache.get(id)?.obj)));
    }
    this.labels.set('mass', this.overlays.collision ? this.physics.labels : []);
  }
  get simCount() { return this.sims.length; }

  // ---------------- picking ----------------

  ndc(ev: { clientX: number; clientY: number }) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }
  /** What is under the pointer. Locked things are looked through, unless asked for. */
  pick(ev: { clientX: number; clientY: number }, locked = false): Sel | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    this.raycaster.params.Line = { threshold: 0.05 }; this.raycaster.params.Points = { threshold: 0.08 };
    const p = this.store.project, cands: THREE.Object3D[] = [];
    this.objRoot.traverse(c => { if (c.userData.sel) { const o = p.objects.find(x => x.id === c.userData.sel.id); if (o && isShown(p, o) && (locked || !o.locked)) cands.push(c); } });
    for (const a of this.agentCache.values()) if (a.vis.agent.visible && (locked || !a.vis.agent.locked) && a.vis.group.visible) cands.push(...a.vis.pickables);
    const hits = this.raycaster.intersectObjects(cands, false).filter(h => (h.object as THREE.Mesh).visible !== false);
    // joint markers sit inside limbs: prefer them when hit
    const joint = hits.find(h => h.object.userData.sel?.kind === 'joint' && (h.object as THREE.Mesh).material instanceof THREE.MeshBasicMaterial);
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
    if (Math.abs(this.raycaster.ray.direction.dot(n)) < 1e-3) return null; // seen edge-on: the point would be anywhere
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
  private sharp = new WeakMap<THREE.BufferGeometry, Vec3[]>();
  /** The point the pointer catches: a corner or an edge of an object close to it, or else the surface under it. */
  catchPoint(ev: { clientX: number; clientY: number }): Caught | null {
    const r = this.renderer.domElement.getBoundingClientRect(), ray = this.raycaster.ray, shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const from = ray.origin.toArray() as Vec3, dir = ray.direction.toArray() as Vec3, lines: Vec3[] = [], solid: THREE.Mesh[] = [], c = new THREE.Vector3();
    for (const o of this.store.project.objects) {
      const mesh = o.type === 'mesh' && this.objCache.get(o.id)?.obj.children.find(x => (x as THREE.Mesh).isMesh) as THREE.Mesh | undefined; if (!mesh || !shown(mesh)) continue;
      solid.push(mesh); mesh.updateWorldMatrix(true, false);
      const g = mesh.geometry; if (!g.boundingSphere) g.computeBoundingSphere();
      c.copy(g.boundingSphere!.center).applyMatrix4(mesh.matrixWorld); if (ray.distanceToPoint(c) > g.boundingSphere!.radius * mesh.matrixWorld.getMaxScaleOnAxis() + 0.05 * ray.origin.distanceTo(c)) continue; // far from the pointer
      let ends = this.sharp.get(g);
      if (!ends) { const e = new THREE.EdgesGeometry(g, 31), at = e.getAttribute('position'); ends = Array.from({ length: at.count }, (_, i) => [at.getX(i), at.getY(i), at.getZ(i)] as Vec3); e.dispose(); this.sharp.set(g, ends); }
      for (const p of ends) lines.push(c.set(...p).applyMatrix4(mesh.matrixWorld).toArray() as Vec3);
    }
    const eye = new THREE.Raycaster();
    const hit = catchLine(lines, {
      from, dir,
      screen: p => { c.set(...p).project(this.camera); return Math.abs(c.z) > 1 ? null : [((c.x + 1) / 2) * r.width, ((1 - c.y) / 2) * r.height]; },
      sees: p => {
        c.set(...p).project(this.camera); eye.setFromCamera(new THREE.Vector2(c.x, c.y), this.camera);
        const far = eye.ray.origin.distanceTo(c.set(...p)), first = eye.intersectObjects(solid, false)[0]; return !first || first.distance > far - 1e-3 * (1 + far);
      },
    }, [ev.clientX - r.left, ev.clientY - r.top], isTouch() ? 22 : 12);
    if (hit) return hit;
    const p = this.surfacePoint(ev) ?? this.planePoint(ev, 'camera', this.controls.target.toArray() as Vec3); return p && { p, kind: 'surface' }; // in a front or side view: on a plane that faces the viewer
  }
  /** Meters per pixel at a point. */
  perPixel(p: Vec3) { const c = this.camera, h = this.renderer.domElement.clientHeight || 1; return c instanceof THREE.OrthographicCamera ? (c.top - c.bottom) / c.zoom / h : 2 * c.position.distanceTo(v3t(p)) * Math.tan((c as THREE.PerspectiveCamera).fov * DEG / 2) / (c as THREE.PerspectiveCamera).zoom / h; }
  toScreen(p: Vec3) {
    const v = v3t(p).project(this.camera), r = this.renderer.domElement.getBoundingClientRect();
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height, behind: v.z > 1 };
  }

  // ---------------- loop ----------------

  private waiting = false; private drawing = false; private again = false; private next = 0;
  /** Draw the next frame. Nothing is drawn unless it is asked for here, or something that moves goes on (see onFrame). */
  request() {
    if (this.drawing) { this.again = true; return; }
    if (this.waiting) return;
    this.last = Math.max(this.last, performance.now() - 17); // time spent idle is not time for a movement
    this.waiting = true; this.next = requestAnimationFrame(this.frame);
  }
  /** Nothing moves and nothing has been drawn for half a second. */
  get idle() { return !this.waiting && performance.now() - this.last > 500; }

  private frame = (now = performance.now()) => { // the browser passes the time of the picture, which is steadier than the clock
    this.waiting = false; this.drawing = true; this.again = this.store.prefs.alwaysDraw;
    const dt = Math.min(0.1, Math.max(0, now - this.last) / 1000);
    this.last = now;
    this.frames++; this.fpsT += dt;
    if (this.fpsT >= 1) { this.fps = this.frames / this.fpsT; this.frames = 0; this.fpsT = 0; }
    let moving = this.followAgent(dt) || !!this.fly;
    const fl = this.fly;
    if (!fl) this.controls.update();
    else if ((fl.t += dt / FLY_SECONDS) >= 1) fl.end();
    else { const u = fl.t * fl.t * (3 - 2 * fl.t); if (fl.shift[0] !== fl.shift[1]) this.setShift(fl.shift[0] + (fl.shift[1] - fl.shift[0]) * u); this.place(flyPose(fl.a, fl.b, u)); }
    for (const f of this.onFrame) if (f(dt)) moving = true;
    if (this.isOrtho) { const d = this.camera.position.distanceTo(this.controls.target) * 0.45, a = this.persp.aspect; if (Math.abs(this.ortho.top - d) > 1e-3) { Object.assign(this.ortho, { left: -d * a, right: d * a, top: d, bottom: -d }); this.ortho.updateProjectionMatrix(); } }
    if (!this.colorsRead) this.readColors();
    this.updateGrid();
    this.updateShadows();
    this.sizeMarkers();
    this.outline.prepare(this.renderer, this.camera);
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
    const more = moving || this.again;
    if (!more) this.stopDamping(); // too slow to see, but it would add up to a small jump at the next frame
    this.drawing = false;
    if (more) { this.waiting = true; this.next = requestAnimationFrame(this.frame); }
  };
}

const sphere = (b: THREE.Box3) => ({ c: b.getCenter(new THREE.Vector3()).toArray() as Vec3, r: b.getSize(new THREE.Vector3()).length() / 2 });
