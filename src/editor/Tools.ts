// Viewport tools: selection, gizmo transforms, measuring, drawing points/lines/polygons/freehand,
// objectives, joints, and mesh edit-mode picking.
import * as THREE from 'three';
import type { Viewport, DrawPlane } from './Viewport';
import { isDrag, isSecond, type Press, type Spot } from './Walk';
import { readTyped, typeKey, type TypedKind } from './typed';
import { store, type Sel } from '../app/Store';
import * as Ops from '../app/Ops';
import type { MeshData, SceneObject, Vec3, ZoneRole } from '../model/types';
import { h, guard, say, toast, choiceDialog } from '../ui/dom';
import { change, degrees as inDegrees, times } from './Labels';
import type { Caught } from './catch';
import { solid, stick, type Solid } from './stick';
import { simplifyStroke, centroid, edges as meshEdges, extrude, faceNormal, orient, triangulate } from '../geometry/MeshData';
import { forwardKinematics, jointById, toBodySpace } from '../skeleton/Skeleton';
import { jointPose } from '../agents/AgentIO';
import { DEG, evenScale, quat, v3 } from '../util/math';
import { follow, isShown, toParent, toWorld, worldTransform, type WorldTf } from '../scene/SceneUtil';

export type ToolId = 'select' | 'boxselect' | 'move' | 'rotate' | 'scale' | 'measure' | 'points' | 'lines' | 'polygon' | 'freehand' | 'objective' | 'joint';

const pressOf = (e: PointerEvent): Press => ({ x: e.clientX, y: e.clientY, t: e.timeStamp, touch: e.pointerType === 'touch' });

export class Tools {
  tool: ToolId = 'select';
  plane: DrawPlane = 'ground';
  planeLevel = 0;
  objectiveRole: ZoneRole = 'goal';
  draft: Vec3[] = [];
  private stroke: Vec3[] | null = null;
  private down: (Press & { world: Vec3 | null }) | null = null;
  private boxEl: HTMLElement | null = null;
  /** How high a drawn outline becomes; 0: a flat face. */
  height = 0;
  private measurePts: Vec3[] = [];
  /** While measuring: what a click would take. */
  private caught: Caught | null = null;
  private gizmoStart: Drag | null = null;
  private orbiting = false;
  private press: (Press & { button: number; rotates: boolean }) | null = null;
  /** The last press went too far for a click. The browser reports a double-click all the same. */
  private wentFar = false;
  /** The click before, as long as the next press can make it a double-click, and what was selected before it. */
  private first: (Press & { before: Sel[] }) | null = null;
  /** The second press of a double-click while it is held: dragged, it moves the camera through the scene. `at`: where the pointer holds the scene. */
  private second: (Press & { before: Sel[]; changed: boolean; at: Spot | null }) | null = null;
  onChange = () => {};
  /** A right-click: a right press that was not a pan. */
  onContext: (e: PointerEvent) => void = () => {};

  /** The fingers on the view. One works like the left mouse button, and held still like the right one. A second one takes back what the first began: two move the camera. */
  private fingers = new Set<number>(); private hold = 0;
  /** Fingers that came while another one holds a handle: they do nothing until they are lifted. */
  private idle = new Set<number>();
  private takeBack() { clearTimeout(this.hold); this.letGo(); this.press = this.down = this.stroke = null; this.boxEl?.remove(); this.boxEl = null; this.drawPreview(); }
  private finger(e: PointerEvent) {
    this.fingers.add(e.pointerId); if (this.fingers.size > 1) { this.takeBack(); return; }
    clearTimeout(this.hold); if (this.tool === 'freehand' || this.tool === 'objective') return; // there a finger may rest before it draws
    this.hold = window.setTimeout(() => { if (this.gizmoStart || this.boxEl) return; this.takeBack(); this.onContext(e); }, 500);
  }

  constructor(private vp: Viewport) {
    const el = vp.renderer.domElement;
    // Left-drag orbits unless dragging means something in the current tool; Alt+left-drag always does.
    // Runs before OrbitControls via capture.
    vp.host.addEventListener('pointerdown', e => {
      if (e.target !== el) return;
      if (e.pointerType === 'touch') {
        if (this.gizmoStart && this.fingers.size) { this.idle.add(e.pointerId); e.stopPropagation(); return; }
        this.finger(e); if (this.fingers.size > 1) return;
      }
      this.letGo(); this.wentFar = false; this.second = this.secondPress(e); this.first = null;
      if (this.second?.changed) Object.assign(vp.gizmo, { enabled: false, axis: null }); // the first click brought the handle under the pointer, nobody reached for it
      this.orbiting = !this.second && e.button === 0 && (e.altKey || this.dragOrbits());
      this.press = { ...pressOf(e), button: e.button, rotates: this.orbiting || e.button === 1 };
      vp.controls.mouseButtons.LEFT = (this.orbiting ? THREE.MOUSE.ROTATE : null) as unknown as THREE.MOUSE;
      vp.controls.touches.ONE = (this.orbiting ? THREE.TOUCH.ROTATE : null) as unknown as THREE.TOUCH;
      this.setSnap(e);
    }, true);
    for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) vp.host.addEventListener(type, e => { if (this.idle.has(e.pointerId)) { e.stopPropagation(); if (type !== 'pointermove') this.idle.delete(e.pointerId); } }, true);
    for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, e => { if (this.fingers.delete(e.pointerId)) clearTimeout(this.hold); this.letGo(); }, true);
    window.addEventListener('blur', () => this.letGo());
    el.addEventListener('pointercancel', () => this.takeBack());
    // also before the gizmo sees the move, so pressing or releasing Ctrl takes effect during the drag
    vp.host.addEventListener('pointermove', e => { if (this.gizmoStart) this.setSnap(e); }, true);
    el.addEventListener('pointermove', e => { const p = this.press; if (p?.rotates && Math.hypot(e.clientX - p.x, e.clientY - p.y) >= 3) { p.rotates = false; vp.leaveAxisView(); } });
    el.addEventListener('pointermove', e => { if (this.press && isDrag(this.press, e.clientX, e.clientY)) this.wentFar = true; this.dragScene(e); });
    el.addEventListener('pointerup', e => { const p = this.press; this.press = null; if (p?.button === 2 && e.button === 2 && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 5) this.onContext(e); });
    el.addEventListener('pointerdown', e => this.onDown(e));
    el.addEventListener('pointermove', e => this.onMove(e));
    el.addEventListener('pointerup', e => this.onUp(e));
    el.addEventListener('dblclick', e => {
      if (this.isDrawing) { if (this.draft.length) this.finishDraft(false); }
      else if (this.isPicking && !this.onGizmo && !this.wentFar) vp.focusAt(e);
    });
    // what a click would select is outlined; looked up once per drawn frame, and less often where that takes long
    el.addEventListener('pointermove', e => { this.over = e; });
    el.addEventListener('pointerdown', () => { this.over = null; store.setHover(null); });
    el.addEventListener('pointerleave', () => { this.over = null; store.setHover(null); if (this.caught) { this.caught = null; this.drawPreview(); } });
    vp.onFrame.push(() => this.findHover());
    store.on('prefs', () => { if (!this.gizmoStart) this.attachGizmo(); });
    vp.gizmo.addEventListener('mouseDown', () => this.gizmoBegin());
    // while a handle is held, keys write its value and reach nothing else
    window.addEventListener('keydown', e => { if (this.gizmoStart && this.typeValue(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
    window.addEventListener('keydown', e => { if (this.second?.at && e.key === 'Escape') { this.letGo(); e.preventDefault(); e.stopImmediatePropagation(); } }, true); // it ends the drag and nothing else
    vp.gizmo.addEventListener('objectChange', () => this.gizmoLive());
    vp.gizmo.addEventListener('mouseUp', () => this.gizmoEnd());
  }

  private over: PointerEvent | null = null; private notBefore = 0;
  private findHover() {
    const e = this.over, t0 = performance.now(); if (!e || t0 < this.notBefore) return !!e;
    this.over = null;
    const can = e.pointerType !== 'touch' && !e.buttons && !this.onGizmo && ((this.isPicking && !store.meshSel) || this.tool === 'joint');
    store.setHover(can ? this.vp.pick(e) : null);
    this.notBefore = t0 + (performance.now() - t0) * 10;
  }

  setTool(t: ToolId) {
    if (this.tool === t) return;
    if (this.isDrawing && this.draft.length) this.cancelDraft();
    this.tool = t; this.measurePts = []; this.caught = null; this.drawPreview();
    this.attachGizmo(); this.onChange(); store.emit('tool');
  }
  /** Tools whose click selects, so a double-click is free to focus. */
  private get isPicking() { return ['select', 'boxselect', 'move', 'rotate', 'scale'].includes(this.tool); }
  /** Whether the Move, Rotate or Scale handles are on the selection. */
  get hasHandle() { return ['move', 'rotate', 'scale'].includes(this.tool) && !!this.vp.gizmo.object; }
  private get onGizmo() { return !!(this.vp.gizmo as unknown as { axis: string | null }).axis; }
  /** Dragging draws a selection box: with the Box tool, and while editing a mesh. */
  private get dragSelects() { return this.tool === 'boxselect' || (!!store.meshSel && this.isPicking); }
  private dragOrbits() { return !this.dragSelects && this.tool !== 'freehand' && this.tool !== 'objective' && !this.onGizmo; }
  get isDrawing() { return this.tool === 'points' || this.tool === 'lines' || this.tool === 'polygon'; }

  private snap(v: Vec3): Vec3 {
    if (!store.prefs.snap) return v;
    const g = store.prefs.gridSize || 0.25;
    return v.map(c => Math.round(c / g) * g) as Vec3;
  }
  private planeHit(e: PointerEvent | MouseEvent): Vec3 | null {
    const through: Vec3 = this.plane === 'top' ? [0, this.planeLevel, 0] : this.plane === 'front' ? [0, 0, this.planeLevel] : this.plane === 'side' ? [this.planeLevel, 0, 0] : [this.vp.controls.target.x, this.vp.controls.target.y, this.vp.controls.target.z];
    const p = this.vp.planePoint(e, this.plane, through);
    return p ? this.snap(p) : null;
  }

  // ---------------- pointer ----------------

  private onDown(e: PointerEvent) {
    if (e.button !== 0 || e.altKey || this.fingers.size > 1) return;
    if (this.onGizmo) return; // gizmo handle grabbed
    const view = this.vp.renderer.domElement;
    // the ring around the view is for people who reach it with Tab; after a click it would look like the border of a run
    if (document.activeElement !== view) { view.classList.add('clicked'); view.addEventListener('blur', () => view.classList.remove('clicked'), { once: true }); view.focus(); }
    this.down = { ...pressOf(e), world: null };
    if (this.tool === 'freehand') { const p = this.vp.planePoint(e, 'ground'); if (p) { this.stroke = [p]; (e.target as Element).setPointerCapture(e.pointerId); } return; }
    if (this.tool === 'objective') { this.down.world = this.vp.planePoint(e, 'ground'); (e.target as Element).setPointerCapture(e.pointerId); return; }
  }

  private onMove(e: PointerEvent) {
    if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 8) clearTimeout(this.hold);
    if (this.stroke) { const p = this.vp.planePoint(e, 'ground'); if (p) { this.stroke.push(p); this.drawPreview(); } return; }
    if (this.isDrawing && this.draft.length) { const p = this.planeHit(e); if (p) this.drawPreview(p); }
    if (this.tool === 'measure' && !e.buttons && e.pointerType !== 'touch') { this.caught = this.vp.catchPoint(e); this.drawPreview(); }
    if (!this.down) return;
    const dx = e.clientX - this.down.x, dy = e.clientY - this.down.y;
    if (!this.orbiting && this.dragSelects && Math.hypot(dx, dy) > 5) {
      const r = this.vp.renderer.domElement.getBoundingClientRect();
      this.boxEl ??= this.vp.host.appendChild(h('div', { class: 'box-select' }));
      Object.assign(this.boxEl.style, { left: Math.min(e.clientX, this.down.x) - r.left + 'px', top: Math.min(e.clientY, this.down.y) - r.top + 'px', width: Math.abs(dx) + 'px', height: Math.abs(dy) + 'px' });
    }
    if (this.tool === 'objective' && this.down.world) { const p = this.vp.planePoint(e, 'ground'); if (p) this.drawRect(this.down.world, p); }
  }

  private onUp(e: PointerEvent) {
    const d = this.down; this.down = null;
    if (this.stroke) { const s = this.stroke; this.stroke = null; this.drawPreview(); this.finishFreehand(s); return; }
    if (!d) return;
    if (this.boxEl) { const r = this.boxEl.getBoundingClientRect(); this.boxEl.remove(); this.boxEl = null; this.boxSelect(r, e.shiftKey); return; }
    if (this.tool === 'objective' && d.world) {
      const p = this.vp.planePoint(e, 'ground'); this.drawPreview();
      if (!p) return;
      if (this.objectiveRole === 'path') { guard(() => { if (v3.dist(p, d.world!) < 0.5) throw new Error('Drag along the ground to draw the line of the path.'); Ops.addStrokeResult('path', [d.world!, p], false); }); return; }
      const sx = Math.abs(p[0] - d.world[0]), sz = Math.abs(p[2] - d.world[2]);
      const c: Vec3 = [(p[0] + d.world[0]) / 2, 0, (p[2] + d.world[2]) / 2];
      guard(() => Ops.addZone(this.objectiveRole, c, [Math.max(0.5, sx), 1, Math.max(0.5, sz)]));
      return;
    }
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const before = [...store.selection];
    this.click(e); this.first = { ...d, before };
  }

  // ---------------- moving through the scene ----------------

  /** The second press of a double-click, where dragging it moves the camera: with the tools that select, but not where a drag draws a box, nor on a handle. */
  private secondPress(e: PointerEvent): Tools['second'] {
    const a = this.first; if (!a || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !this.isPicking || this.dragSelects || !isSecond(a, pressOf(e))) return null;
    const changed = JSON.stringify(a.before) !== JSON.stringify(store.selection);
    return this.onGizmo && !changed ? null : { ...pressOf(e), before: a.before, changed, at: null };
  }
  private dragScene(e: PointerEvent) {
    const s = this.second, el = this.vp.renderer.domElement; if (!s || this.gizmoStart) return;
    if (!(e.buttons & 1)) { this.letGo(); return; }
    if (!s.at) {
      if (!isDrag(s, e.clientX, e.clientY)) return;
      this.down = null; clearTimeout(this.hold);
      this.vp.holdScene(); s.at = this.vp.spot({ clientX: s.x, clientY: s.y });
      el.setPointerCapture(e.pointerId); el.style.cursor = 'grabbing';
      if (s.changed) { store.selection = s.before; store.emit('selection'); this.attachGizmo(); } // the first click was part of the movement
    }
    const to = this.vp.spot(e); this.vp.dragScene(s.at, to); s.at = to;
  }
  private letGo() { if (!this.second) return; this.second = null; this.vp.renderer.domElement.style.cursor = ''; this.vp.gizmo.enabled = true; }

  private click(e: PointerEvent) {
    switch (this.tool) {
      case 'measure': {
        const p = this.vp.catchPoint(e)?.p; if (!p) return;
        if (this.measurePts.length >= 2) this.measurePts = [];
        this.measurePts.push(p); this.drawPreview(); if (this.measurePts.length === 2) say(this.measured()); return;
      }
      case 'points': case 'lines': case 'polygon': {
        const p = this.planeHit(e); if (!p) return;
        const r = this.vp.renderer.domElement.getBoundingClientRect(), off = (q: Vec3) => { const s = this.vp.toScreen(q); return Math.hypot(s.x - (e.clientX - r.left), s.y - (e.clientY - r.top)); };
        if (this.draft.length >= 3 && off(this.draft[0]) < 12) { this.finishDraft(true); return; }
        const last = this.draft.at(-1); if (last && (v3.dist(last, p) < 1e-6 || off(last) < 6)) return; // the second click of a double click
        this.draft.push(p); this.drawPreview(); this.onChange(); return;
      }
      case 'joint': {
        const hit = this.vp.pick(e, true), held = hit && (hit.kind === 'object' ? Ops.objectOf(hit.id) : Ops.agentOf(hit.agentId ?? hit.id));
        if (held?.locked) { toast(`“${held.name}” is locked. Unlock it in the Scene panel first.`, 'warn'); return; }
        if (hit?.kind === 'joint') { store.select(hit); this.attachGizmo(); return; } // pick the body to build from
        if (hit?.kind === 'object' && Ops.objectOf(hit.id)?.type === 'mesh') { guard(() => this.jointOnObject(hit.id)); return; }
        const s = this.jointPlanePoint(e); if (s) guard(() => Ops.addJointAt(s)); return;
      }
    }
    if (store.meshSel) { this.meshClick(e); return; }
    const hit = this.vp.pick(e);
    store.select(hit, e.shiftKey);
    if (hit?.kind === 'joint' || hit?.kind === 'part' || hit?.kind === 'agent') store.check('agent');
    if (hit?.kind === 'object' && Ops.objectOf(hit.id)?.type === 'zone') store.check('objective');
    this.attachGizmo();
  }

  /** Clicking an object with the Joint tool: connect it, centre to centre, to the selected body; or make it the first body. */
  private jointOnObject(id: string) {
    const s = store.active, name = Ops.objectOf(id)?.name;
    if (s?.kind === 'joint' && s.agentId) { Ops.connectObject(id, s.agentId, s.id); toast(`Connected “${name}” center to center. Set its joint type and pivot in the inspector.`, 'success'); }
    else { Ops.bodyFromObject(id); toast(`“${name}” is now a body with a node at its center of mass. Click another object to connect it.`, 'success'); }
    store.check('agent'); this.attachGizmo();
  }

  /** New joints go on the camera-facing plane through the parent joint. */
  private jointPlanePoint(e: PointerEvent): Vec3 | null {
    const a = Ops.currentAgent();
    if (!a?.joints.length) { // the first joint of all: half a meter above the ground, or level with the middle of the view when the click is not on the ground nearby
      const mid = this.vp.pose().target, low = this.vp.planePoint(e, 'top', [0, 0.5, 0]);
      return low && v3.dist(low, mid) < 15 ? low : this.vp.planePoint(e, 'camera', mid);
    }
    const s = store.active, fk = forwardKinematics(a);
    const par = s?.kind === 'joint' && fk.get(s.id) ? fk.get(s.id)! : fk.values().next().value;
    return this.vp.planePoint(e, 'camera', par?.p ?? a.spawn.p);
  }

  private boxSelect(r: DOMRect, add: boolean) {
    const cr = this.vp.renderer.domElement.getBoundingClientRect();
    const inside = (p: Vec3) => { const s = this.vp.toScreen(p); const x = s.x + cr.left, y = s.y + cr.top; return !s.behind && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
    if (store.meshSel) {
      const o = Ops.objectOf(store.meshSel.objectId)!, node = this.vp.objectNode(o.id)!;
      const hits = o.mesh!.V.map((v, i) => (inside(new THREE.Vector3(...v).applyMatrix4(node.matrixWorld).toArray() as Vec3) ? i : -1)).filter(i => i >= 0);
      if (!add) store.meshSel.verts.clear();
      hits.forEach(i => store.meshSel!.verts.add(i));
      store.emit('meshsel'); this.attachGizmo(); return;
    }
    const sel: Sel[] = add ? [...store.selection] : [];
    for (const o of store.project.objects) { if (!isShown(store.project, o) || o.locked) continue; const n = this.vp.objectNode(o.id); if (n && inside(n.position.toArray() as Vec3) && !sel.some(s => s.id === o.id)) sel.push({ kind: 'object', id: o.id }); }
    for (const a of store.project.agents) { if (!a.visible || a.locked) continue; const fk = forwardKinematics(a); for (const j of a.joints) { const f = fk.get(j.id); if (f && inside(f.p) && store.mode === 'rig') sel.push({ kind: 'joint', id: j.id, agentId: a.id }); } }
    store.selection = sel; store.emit('selection'); this.attachGizmo();
  }

  // ---------------- mesh edit picking ----------------

  private meshClick(e: PointerEvent) {
    const ms = store.meshSel!, o = Ops.objectOf(ms.objectId)!, node = this.vp.objectNode(o.id)!, m = o.mesh!;
    const r = this.vp.renderer.domElement.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    const scr = m.V.map(v => this.vp.toScreen(new THREE.Vector3(...v).applyMatrix4(node.matrixWorld).toArray() as Vec3));
    let hit: number[] = [];
    if (ms.mode === 'vertex') {
      let best = 14, bi = -1; scr.forEach((s, i) => { const d = Math.hypot(s.x - mx, s.y - my); if (!s.behind && d < best) { best = d; bi = i; } });
      if (bi >= 0) hit = [bi];
    } else if (ms.mode === 'edge') {
      let best = 9, be: number[] = [];
      for (const [a, b] of meshEdges(m)) {
        const A = scr[a], B = scr[b], dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((mx - A.x) * dx + (my - A.y) * dy) / L2)), d = Math.hypot(A.x + u * dx - mx, A.y + u * dy - my);
        if (d < best) { best = d; be = [a, b]; }
      }
      hit = be;
    } else { const f = this.vp.pickFace(e, o.id); if (f !== null && m.F[f]) hit = m.F[f]; }
    if (!e.shiftKey) ms.verts.clear();
    if (hit.length) { const allIn = hit.every(i => ms.verts.has(i)); for (const i of hit) { if (e.shiftKey && allIn) ms.verts.delete(i); else ms.verts.add(i); } }
    store.emit('meshsel'); this.attachGizmo();
  }

  // ---------------- drawing ----------------

  private previewObj: THREE.Object3D | null = null;
  drawPreview(cursor?: Vec3) {
    this.vp.request();
    if (this.previewObj) { this.vp.drawLayer.remove(this.previewObj); this.previewObj.traverse(c => (c as THREE.Mesh).geometry?.dispose()); this.previewObj = null; }
    const g = new THREE.Group();
    const pts = this.stroke ?? [...this.draft, ...(cursor && this.tool !== 'points' ? [cursor] : [])];
    if (pts.length) {
      const v = pts.map(p => new THREE.Vector3(...p));
      if (this.tool !== 'points' && v.length > 1) g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(this.tool === 'polygon' && !this.stroke ? [...v, v[0]] : v), new THREE.LineBasicMaterial({ color: 0x4c9aff, depthTest: false })));
      g.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(this.stroke ? [v[0]] : v), new THREE.PointsMaterial({ color: 0xffffff, size: 7, sizeAttenuation: false, depthTest: false })));
    }
    const at = this.caught, open = this.measurePts.length === 1 && at; // the second point follows the pointer
    if (at && at.kind !== 'surface') g.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...at.p)]), new THREE.PointsMaterial({ color: 0xffc53d, size: at.kind === 'corner' ? 13 : 9, sizeAttenuation: false, depthTest: false })));
    if (this.measurePts.length) {
      const v = [...this.measurePts, ...(open ? [open.p] : [])].map(p => new THREE.Vector3(...p));
      g.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(v), new THREE.PointsMaterial({ color: 0xe9edf2, size: 8, sizeAttenuation: false, depthTest: false })));
      if (v.length === 2) g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(v), new THREE.LineBasicMaterial({ color: 0xe9edf2, depthTest: false })));
    }
    const [a, b = open ? open.p : undefined] = this.measurePts;
    this.vp.labels.set('measure', b ? [{ at: v3.mul(v3.add(a, b), 0.5), text: this.measured(a, b), rank: 3 }] : []);
    g.renderOrder = 40;
    this.previewObj = g; this.vp.drawLayer.add(g);
  }
  private measured(a = this.measurePts[0], b = this.measurePts[1]) { const d = v3.sub(b, a); return `${Math.hypot(...d).toFixed(3)} m  (${change(d, '') || 'same place'})`; }
  private drawRect(a: Vec3, b: Vec3) {
    this.drawPreview();
    const pts = (this.objectiveRole === 'path' ? [[a[0], 0.02, a[2]], [b[0], 0.02, b[2]]] : [[a[0], 0.02, a[2]], [b[0], 0.02, a[2]], [b[0], 0.02, b[2]], [a[0], 0.02, b[2]], [a[0], 0.02, a[2]]]).map(p => new THREE.Vector3(...(p as Vec3)));
    this.previewObj!.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x3ecf6e, depthTest: false })));
  }

  addTypedPoint(p: Vec3) { if (!this.isDrawing) this.setTool('points'); this.draft.push(p); this.drawPreview(); this.onChange(); }

  /** Finish the point/line/polygon draft into a new mesh, or append it to the mesh in edit mode. */
  finishDraft(closed: boolean) {
    const pts = this.draft; if (!pts.length) return;
    const isPoly = this.tool === 'polygon' || closed;
    if (isPoly && pts.length < 3) { toast('A face requires at least three connected points.', 'error'); return; }
    const build = (m: MeshData, base: number, toLocal: (v: Vec3) => Vec3) => {
      pts.forEach(v => m.V.push(toLocal(v)));
      const ids = pts.map((_, i) => base + i);
      if (this.tool === 'lines') for (let i = 0; i + 1 < ids.length; i++) m.E.push([ids[i], ids[i + 1]]);
      // a face is seen from one side: turn it to whoever draws it, whichever way round it was drawn
      if (isPoly) m.F.push(v3.dot(faceNormal(m, ids), v3.sub(toLocal(this.vp.pose().p), centroid(m, ids))) < 0 ? [...ids].reverse() : ids);
      return ids;
    };
    const ms = store.meshSel;
    if (ms) {
      const o = Ops.objectOf(ms.objectId)!, inv = this.vp.objectNode(o.id)!.matrixWorld.clone().invert();
      guard(() => store.commit('Add geometry', () => { o.primitive = undefined; const ids = build(o.mesh!, o.mesh!.V.length, v => new THREE.Vector3(...v).applyMatrix4(inv).toArray() as Vec3); ms.verts = new Set(ids); }));
    } else {
      const c = this.snap(centroid({ V: pts, E: [], F: [] }, pts.map((_, i) => i)));
      const m: MeshData = { V: [], E: [], F: [] };
      const ids = build(m, 0, v => v3.sub(v, c)), up = isPoly && this.tool === 'polygon' && this.height > 0;
      if (up) { extrude(m, ids, this.height, this.plane === 'ground' || this.plane === 'top' ? [0, 1, 0] : faceNormal(m, m.F[0])); orient(m); }
      const o = guard(() => Ops.addMesh(this.tool === 'points' && !closed ? 'Points' : this.tool === 'lines' ? (closed ? 'Loop' : 'Line structure') : up ? 'Block' : 'Polygon', m, c));
      if (o) { o.material.color = '#c9d1dc'; o.physics.collider = m.F.length ? 'auto' : 'none'; store.emit('project'); }
    }
    this.draft = []; this.drawPreview(); this.onChange();
  }
  cancelDraft() { this.draft = []; this.stroke = null; this.drawPreview(); this.onChange(); }

  private async finishFreehand(raw: Vec3[]) {
    if (raw.length < 3) return;
    const pts = simplifyStroke(raw, 0.08);
    const closed = pts.length >= 3 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][2] - pts[pts.length - 1][2]) < 0.6;
    if (closed) pts.pop();
    const choices = closed
      ? [{ value: 'zone', label: 'Filled zone (goal)', desc: 'A goal region agents should reach.' }, { value: 'wall', label: 'Physical wall', desc: 'A solid wall along the outline.' }, { value: 'block', label: 'Solid block', desc: 'The outline filled, half a meter high.' }, { value: 'trigger', label: 'Trigger volume', desc: 'An invisible volume you can attach rules to.' }, { value: 'path', label: 'Navigation path', desc: 'A loop path with progress rewards.' }, { value: 'hazard', label: 'Hazard region', desc: 'Touching it penalizes or ends the episode.' }, { value: 'reward', label: 'Reward region', desc: 'Gives reward every second an agent is inside.' }, { value: 'boundary', label: 'Boundary', desc: 'Leaving it fails the episode.' }]
      : [{ value: 'wall', label: 'Physical wall', desc: 'A solid wall along the stroke.' }, { value: 'path', label: 'Navigation path', desc: 'Reward progress along this line.' }];
    const kind = await choiceDialog(closed ? 'Closed stroke' : 'Open stroke', closed ? 'What should this outline become?' : 'This stroke is open. Close it near its start for zones and boundaries.', choices);
    if (kind) guard(() => Ops.addStrokeResult(kind as Parameters<typeof Ops.addStrokeResult>[0], pts, closed));
  }

  // ---------------- gizmo ----------------

  attachGizmo() {
    this.vp.request();
    this.handle.setSpace(store.prefs.ownAxes ? 'local' : 'world');
    const g = this.vp.gizmo, proxy = this.vp.gizmoProxy;
    const mode = this.tool === 'rotate' ? 'rotate' : this.tool === 'scale' ? 'scale' : 'translate';
    const want = this.tool === 'move' || this.tool === 'rotate' || this.tool === 'scale';
    g.detach();
    const pv = store.active;
    // a picked pivot is its own handle, in the select and joint tools too; it only moves
    if (pv?.kind === 'joint' && pv.pivot && !store.meshSel && (want || this.tool === 'select' || this.tool === 'joint')) {
      const t = this.pivotFrame(pv); if (!t) return;
      g.setMode('translate'); proxy.position.set(...v3.add(t.par.p, quat.rotate(t.par.q, v3.sub(t.j.pivot ?? t.j.position, t.pj.position))));
      proxy.quaternion.set(...t.par.q); proxy.scale.set(1, 1, 1); g.attach(proxy); return;
    }
    if (!want) return;
    g.setMode(mode);
    const ms = store.meshSel;
    if (ms) {
      if (!ms.verts.size) return;
      const o = Ops.objectOf(ms.objectId)!, node = this.vp.objectNode(o.id)!;
      const c = centroid(o.mesh!, [...ms.verts]);
      proxy.position.copy(new THREE.Vector3(...c).applyMatrix4(node.matrixWorld)); proxy.quaternion.copy(node.quaternion); proxy.scale.set(1, 1, 1);
      g.attach(proxy); return;
    }
    const s = store.active; if (!s) return;
    if (s.kind === 'object') {
      const o = Ops.objectOf(s.id), n = this.vp.objectNode(s.id); if (!o || !n || o.locked) return;
      proxy.position.copy(n.position); proxy.quaternion.copy(n.quaternion); proxy.scale.copy(n.scale);
    } else if (s.kind === 'joint' || s.kind === 'part' || s.kind === 'agent') {
      const a = Ops.agentOf(s.kind === 'agent' ? s.id : s.agentId); if (!a || a.locked) return;
      if (s.kind === 'joint' && mode !== 'translate') { g.setMode('translate'); }
      if (s.kind === 'agent' && mode === 'scale') return;
      const fk = forwardKinematics(a);
      const id = s.kind === 'joint' ? s.id : s.kind === 'part' ? a.parts.find(x => x.id === s.id)?.jointId : a.joints.find(j => !j.parentId)?.id;
      const f = id ? fk.get(id) : null; if (!f) return;
      if (s.kind === 'part') { const pt = a.parts.find(x => x.id === s.id)!; proxy.position.set(...f.p).add(new THREE.Vector3(...quat.rotate(f.q, pt.offset))); }
      else proxy.position.set(...f.p);
      proxy.quaternion.set(...f.q); proxy.scale.set(1, 1, 1);
    } else return;
    if (store.prefs.pivotMiddle && store.selection.length > 1) { const at = this.draggedItems().filter(d => d.write).map(d => d.from.p); if (at.length) proxy.position.set(...at.reduce(v3.add, [0, 0, 0] as Vec3)).divideScalar(at.length); }
    g.attach(proxy);
  }

  /** The parent body's frame as drawn (timeline pose included): a pivot is fixed to the parent body. */
  private pivotFrame(s: Sel) {
    const a = Ops.agentOf(s.agentId), j = a && jointById(a, s.id), pj = a && j?.parentId ? jointById(a, j.parentId) : undefined;
    if (!a || a.locked || !j || !pj || j.kind === 'slider') return null;
    const pose = Object.fromEntries(a.joints.map(x => [x.id, jointPose(store.project, a, x, store.frame)]));
    return { j, pj, par: forwardKinematics(a, pose).get(pj.id)! };
  }

  /** Steps for the handles: the visible world grid for moving and sizing, 15° for turning. Ctrl (or Cmd) does the opposite of the Snap setting. */
  private setSnap(e: PointerEvent) {
    const g = store.prefs.snap !== (e.ctrlKey || e.metaKey) ? store.prefs.gridSize || 0.25 : null, z = this.vp.gizmo as typeof this.vp.gizmo & { axis: string | null };
    this.snapStep = g;
    z.setTranslationSnap(store.prefs.ownAxes || this.meets ? null : g); z.setRotationSnap(g && Math.PI / 12);
    z.setScaleSnap(z.axis === 'XYZ' ? null : g); // the centre handle keeps the proportions: see gizmoLive
  }
  private snapStep: number | null = null;

  /** What was typed while a handle is held. It counts instead of the pointer. */
  private typed = '';
  /** Where a typed length goes when the handle has no single axis: on along the drag. */
  private along = new THREE.Vector3();
  private get handle() { return this.vp.gizmo as unknown as { axis: string | null; mode: TypedKind; space: 'world' | 'local'; rotationAxis: THREE.Vector3; rotationAngle: number; pointerUp(p: null): void; setSpace(s: 'world' | 'local'): void }; }
  private typeValue(e: KeyboardEvent): boolean {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
    const z = this.handle, from = this.gizmoStart!.from, proxy = this.vp.gizmoProxy;
    if (e.key === 'Escape') { this.typed = ''; proxy.position.set(...from.p); proxy.quaternion.set(...from.q); proxy.scale.set(...from.s); this.gizmoLive(); z.pointerUp(null); return true; }
    if (e.key === 'Enter') { if (!this.typed || readTyped(this.typed, z.mode) !== null) z.pointerUp(null); else toast(`“${this.typed}” is no complete value.`, 'warn'); return true; }
    const next = typeKey(this.typed, e.key, z.mode); if (next === null) return !!this.typed;
    if (!this.typed) this.along.copy(proxy.position).sub(new THREE.Vector3(...from.p)).normalize();
    this.typed = next; this.placeTyped(from); this.gizmoLive(); return true;
  }
  /** Puts the handle where the typed value says; without a complete value, where the drag began. */
  private placeTyped(from: WorldTf) {
    const z = this.handle, proxy = this.vp.gizmoProxy, v = readTyped(this.typed, z.mode), one = z.axis?.length === 1 ? z.axis : '', q = new THREE.Quaternion(...from.q);
    proxy.position.set(...from.p); proxy.quaternion.copy(q); proxy.scale.set(...from.s); if (v === null) return;
    if (z.mode === 'translate') {
      const d = one ? new THREE.Vector3(+(one === 'X'), +(one === 'Y'), +(one === 'Z')) : this.along.clone(); if (one && z.space === 'local') d.applyQuaternion(q);
      proxy.position.addScaledVector(d, v);
    } else if (z.mode === 'rotate') { const by = new THREE.Quaternion().setFromAxisAngle(z.rotationAxis, v * DEG); if (one && z.space === 'local') proxy.quaternion.multiply(by); else proxy.quaternion.premultiply(by); }
    else proxy.scale.set(...from.s.map((s, i) => (z.axis?.includes('XYZ'[i]) ? s * v : s)) as Vec3);
  }

  private gizmoBegin() {
    this.typed = '';
    const from = tfOf(this.vp.gizmoProxy), ms = store.meshSel, s = store.active;
    if (ms) { this.gizmoStart = { kind: 'mesh', from, V: Ops.objectOf(ms.objectId)!.mesh!.V.map(v => [...v] as Vec3) }; return; }
    const t = s?.pivot ? this.pivotFrame(s) : null;
    this.gizmoStart = t ? { kind: 'pivot', from, pivot: t.j.pivot } : { kind: 'items', from, items: this.draggedItems() };
  }

  /** Everything a drag takes along: the selected items that no other selected item already carries, and what hangs on them. */
  private draggedItems(): Dragged[] {
    const p = store.project, out: Dragged[] = [], sel = (kind: Sel['kind'], id: string) => store.isSelected(kind, id);
    const mover = (o: SceneObject | undefined): SceneObject | undefined => o && (mover(p.objects.find(x => x.id === o.parentId)) ?? (sel('object', o.id) && !o.locked ? o : undefined));
    for (const o of p.objects) {
      const m = mover(o), node = this.vp.objectNode(o.id); if (!m || !node) continue;
      const parent = o.parentId ? this.vp.objectNode(o.parentId) : null;
      out.push({ label: `Transform ${o.name}`, from: tfOf(node), node, write: m !== o ? undefined : (w, turned, sized) => {
        const l = parent ? toParent(tfOf(parent), w) : w;
        Ops.placeObject(o, { p: l.p.map(r6) as Vec3, ...(turned ? { r: degrees(l.q) } : {}), ...(sized ? { s: l.s.map(r6) as Vec3 } : {}) });
      } });
    }
    for (const a of p.agents) {
      if (a.locked) continue;
      if (sel('agent', a.id)) { out.push({ label: 'Move spawn', from: { p: a.spawn.p, q: quat.fromEulerDeg(a.spawn.r), s: [1, 1, 1] }, write: (w, turned) => { a.spawn.p = w.p.map(r6) as Vec3; if (turned) a.spawn.r = degrees(w.q); } }); continue; }
      const fk = forwardKinematics(a), carried = (id: string | null | undefined): boolean => !!id && (sel('joint', id) || carried(jointById(a, id)?.parentId));
      for (const j of a.joints) {
        if (!sel('joint', j.id) || carried(j.parentId)) continue;
        out.push({ label: 'Move joint', from: { ...fk.get(j.id)!, s: [1, 1, 1] }, write: w => {
          if (!j.parentId) a.spawn.p = w.p.map(r6) as Vec3;
          else j.position = toBodySpace(jointById(a, j.parentId)!, fk.get(j.parentId)!, w.p).map(r6) as Vec3;
        } });
      }
      for (const pt of a.parts) {
        const f = fk.get(pt.jointId); if (!f || !sel('part', pt.id) || carried(pt.jointId)) continue;
        out.push({ label: 'Move body part', from: { p: v3.add(f.p, quat.rotate(f.q, pt.offset)), q: quat.mul(f.q, quat.fromEulerDeg(pt.rotation)), s: [1, 1, 1] }, write: (w, turned) => {
          const inv = quat.inv(f.q); pt.offset = quat.rotate(inv, v3.sub(w.p, f.p)).map(r6) as Vec3; if (turned) pt.rotation = degrees(quat.mul(inv, w.q));
        } });
      }
    }
    return out;
  }

  /** Whether what is dragged also catches on other objects: whole objects do, while Snap is on. */
  private get meets() { const gs = this.gizmoStart; return gs?.kind === 'items' && this.snapStep !== null && store.prefs.snapObjects && gs.items.length > 0 && gs.items.every(d => d.node); }
  /** Moving: to where the objects meet something close by, and every other way to the grid. */
  private meet(gs: Drag & { kind: 'items' }, axis: string) {
    const p = store.project, own = store.prefs.ownAxes, g = this.snapStep!, proxy = this.vp.gizmoProxy, q = own ? gs.from.q : quat.id(), inv = quat.inv(q), axes = ([0, 1, 2] as const).filter(i => axis.includes('XYZ'[i]));
    if (!gs.solids) {
      const mine = new Set(gs.items.map(d => d.node)), out: { moving: Solid[]; still: Solid[] } = { moving: [], still: [] };
      for (const o of p.objects) {
        const n = this.vp.objectNode(o.id); if (!n || o.type !== 'mesh' || !o.mesh?.V.length || !isShown(p, o)) continue;
        const own = mine.has(n), tf = own ? gs.items.find(d => d.node === n)!.from : tfOf(n);
        (own ? out.moving : out.still).push(solid(o.mesh.V.map(v => quat.rotate(inv, toWorld(tf, v))), triangulate(o.mesh)));
      }
      gs.solids = out;
    }
    const raw = quat.rotate(inv, v3.sub(proxy.position.toArray() as Vec3, gs.from.p)), upright = Math.abs(quat.rotate(q, [0, 1, 0])[1]) > 1 - 1e-9;
    const hit = stick(gs.solids.moving, gs.solids.still, raw, axes, Math.min(0.5, 10 * this.vp.perPixel(proxy.position.toArray() as Vec3)), upright ? 0 : null);
    for (const k of axes) if (!hit.on[k]) hit.d[k] = own ? Math.round(raw[k] / g) * g : Math.round((gs.from.p[k] + raw[k]) / g) * g - gs.from.p[k];
    proxy.position.set(...v3.add(gs.from.p, quat.rotate(q, hit.d)));
    this.caught = hit.at && { p: quat.rotate(q, hit.at), kind: 'corner' }; this.drawPreview();
  }

  private gizmoLive() {
    const gs = this.gizmoStart; if (!gs) return;
    const proxy = this.vp.gizmoProxy, s = store.active, z = this.vp.gizmo as unknown as { axis: string | null; mode: string };
    if (this.typed) { this.placeTyped(gs.from); if (this.caught) { this.caught = null; this.drawPreview(); } }
    else if (z.mode === 'translate' && gs.kind === 'items' && z.axis && this.meets) this.meet(gs, z.axis);
    else if (z.mode === 'translate' && store.prefs.ownAxes && this.snapStep) { // along its own axes the way moved lands on whole steps; the grid of the world lies askew
      const q = new THREE.Quaternion(...gs.from.q), from = new THREE.Vector3(...gs.from.p), d = proxy.position.clone().sub(from).applyQuaternion(q.clone().invert()), g = this.snapStep;
      proxy.position.copy(from.add(d.set(...d.toArray().map(v => Math.round(v / g) * g) as Vec3).applyQuaternion(q)));
    }
    else if (z.mode === 'scale' && z.axis === 'XYZ' && this.snapStep) {
      const from = gs.from.s, f = evenScale(Math.max(...from.map(Math.abs)), proxy.scale.x / from[0], this.snapStep);
      proxy.scale.set(...from).multiplyScalar(f);
    }
    this.vp.labels.set('drag', [{ at: () => (this.typed ? gs.from.p : proxy.position.toArray() as Vec3), text: this.typed ? `${z.axis?.length === 1 ? z.axis + ' ' : ''}${this.typed}▏` : this.dragged(gs.from), rank: 4, shift: [0, 34] }]);
    if (gs.kind === 'mesh') { this.applyMeshDelta(gs, false); return; }
    if (gs.kind === 'pivot') { const t = s && this.pivotFrame(s); if (t) { t.j.pivot = toBodySpace(t.pj, t.par, proxy.position.toArray() as Vec3); this.vp.sync(); } return; }
    const to = tfOf(proxy);
    for (const d of gs.items) if (d.node) { const w = follow(gs.from, to, d.from); d.node.position.set(...w.p); d.node.quaternion.set(...w.q); d.node.scale.set(...w.s); }
  }

  /** How far the drag has gone, in the units of the panel. */
  private dragged(from: WorldTf) {
    const to = tfOf(this.vp.gizmoProxy), z = this.vp.gizmo as unknown as { axis: string | null; mode: string; rotationAngle: number };
    if (z.mode === 'rotate') return `${z.axis?.length === 1 ? z.axis + ' ' : ''}${inDegrees(z.rotationAngle / DEG)}`;
    if (z.mode === 'translate') return change(v3.sub(to.p, from.p), ' m') || '0 m';
    const k = to.s.map((v, i) => +(v / from.s[i]).toFixed(3));
    return k[0] === k[1] && k[1] === k[2] ? times(k[0]) : k.map((v, i) => (v === 1 ? '' : `${'XYZ'[i]} ${times(v)}`)).filter(Boolean).join('  ');
  }

  private applyMeshDelta(gs: MeshDrag, commit: boolean) {
    const ms = store.meshSel!, o = Ops.objectOf(ms.objectId)!, node = this.vp.objectNode(o.id)!;
    const { V } = gs, start = { p: new THREE.Vector3(...gs.from.p), q: new THREE.Quaternion(...gs.from.q), s: new THREE.Vector3(...gs.from.s) };
    const proxy = this.vp.gizmoProxy, inv = node.matrixWorld.clone().invert();
    const dq = proxy.quaternion.clone().multiply(start.q.clone().invert()), ds = new THREE.Vector3(proxy.scale.x / start.s.x, proxy.scale.y / start.s.y, proxy.scale.z / start.s.z);
    const next = V.map((v, i) => {
      if (!ms.verts.has(i)) return v;
      const w = new THREE.Vector3(...v).applyMatrix4(node.matrixWorld).sub(start.p);
      w.applyQuaternion(start.q.clone().invert()).multiply(ds).applyQuaternion(start.q).applyQuaternion(dq).add(proxy.position);
      return w.applyMatrix4(inv).toArray() as Vec3;
    });
    if (commit) { o.mesh!.V = V; guard(() => store.commit('Transform geometry', () => { o.primitive = undefined; o.mesh!.V = next; })); }
    else { o.mesh!.V = next; this.vp.sync(); }
  }

  private gizmoEnd() {
    const gs = this.gizmoStart; this.gizmoStart = null; this.typed = ''; if (this.caught) { this.caught = null; this.drawPreview(); } this.vp.labels.set('drag', []); if (!gs) return;
    const s = store.active, to = tfOf(this.vp.gizmoProxy), moved = differ(gs.from.p, to.p), turned = differ(gs.from.q, to.q), sized = differ(gs.from.s, to.s), any = moved || turned || sized;
    if (gs.kind === 'mesh') { if (any) this.applyMeshDelta(gs, true); else { Ops.objectOf(store.meshSel!.objectId)!.mesh!.V = gs.V; this.vp.sync(); } }
    else if (gs.kind === 'pivot') {
      const t = s && this.pivotFrame(s);
      if (t) {
        t.j.pivot = gs.pivot; // as before the drag, so undo returns there
        if (any) guard(() => store.commit('Move pivot', () => { t.j.pivot = toBodySpace(t.pj, t.par, to.p).map(r6) as Vec3; }));
      }
    } else if (any) {
      const items = gs.items.filter(d => d.write);
      guard(() => store.commit(items.length === 1 ? items[0].label : `Transform ${items.length} items`, () => { for (const d of items) d.write!(follow(gs.from, to, d.from), turned, sized); }));
      if (items.some(d => d.node)) store.check('changeObject');
    }
    this.attachGizmo();
  }
}

/** Something a handle drag moves. `node` follows the mouse; `write` stores the result, and is missing for what a parent carries. */
interface Dragged { label: string; from: WorldTf; node?: THREE.Object3D; write?: (to: WorldTf, turned: boolean, sized: boolean) => void }
interface MeshDrag { kind: 'mesh'; from: WorldTf; V: Vec3[] }
type Drag = MeshDrag | { kind: 'pivot'; from: WorldTf; pivot: Vec3 | null } | { kind: 'items'; from: WorldTf; items: Dragged[]; /** The shapes that can meet, in the frame of the handles; made when first needed. */ solids?: { moving: Solid[]; still: Solid[] } };

const tfOf = (o: THREE.Object3D): WorldTf => ({ p: o.position.toArray() as Vec3, q: o.quaternion.toArray() as WorldTf['q'], s: o.scale.toArray() as Vec3 });
const differ = (a: number[], b: number[]) => a.some((c, i) => Math.abs(c - b[i]) > 1e-9);
const degrees = (q: WorldTf['q']) => quat.toEulerDeg(q).map(r6) as Vec3;
const r6 = (x: number) => Math.round(x * 1e5) / 1e5;
export { worldTransform };
