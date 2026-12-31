// Context inspector: sections change with the selection. Advanced fields carry help text.
import { exportBrain, importBrain } from '../app/Brains';
import { menuItem, popover } from './menu';
import { h, section, numField, vecField, textField, selectField, checkField, colorField, rangeField, btn, note, guard, icon, toast, modal, patch, field, type FieldOpts, type NumOpts } from './dom';
import { store } from '../app/Store';
import * as Ops from '../app/Ops';
import type { AgentDef, BodyPart, JointDef, LightProps, PrimitiveKind, SceneObject, Vec3, TimeRange, ControlMode } from '../model/types';
import { primitiveMesh, validate, isConnected } from '../geometry/MeshData';
import { forwardKinematics, jointById, meshToSkeleton, objectToPart, setJointKind } from '../skeleton/Skeleton';
import { LIMITS, segmentsOf, setRole, aimRotation, LIGHT_KINDS, lightProps, MAX_SPOT_SHADOWS, newPart, uid, SHAPE_NAMES, hasSeed, MAX_SEED, roleName } from '../model/defaults';
import { placeAt, setKey, rangeMembers } from '../animation/Timeline';
import { isPhone, largerScreen } from './phone';
import { ops as meshOps, MAX_SPIN, meshParams, setSelectMode, toggleEditMode } from '../editor/MeshEditOps';
import { sensorCard, actionCard, rewardCard, issueNotes } from './Cards';
import { setupIssues } from '../agents/Setup';
import { brainShape, dofCount, dofUnit, jointPose, renameIn, undrivenDofs } from '../agents/AgentIO';
import { airFields, worldAirFields } from './AirFields';
import { agentPlayFields, objectPlayFields } from './PlayFields';
import { PARTICLE_PRESETS } from '../particles/ParticleSystem';
import { quat } from '../util/math';
import { ctlDot } from './Hierarchy';
import { zoneIcon } from '../editor/Labels';
import type { SimController } from '../app/SimController';
import type { Viewport } from '../editor/Viewport';

const upd = (label: string, fn: () => void) => guard(() => store.commit(label, fn));
/** The value several objects have in common, and whether some of them differ. */
const shared = <T>(os: SceneObject[], get: (o: SceneObject) => T): [T, boolean] => { const v = get(os[0]), as = JSON.stringify(v); return [v, os.some(o => JSON.stringify(get(o)) !== as)]; };
const axes = (os: SceneObject[], get: (o: SceneObject) => Vec3) => [0, 1, 2].map(i => shared(os, o => +get(o)[i].toFixed(3))[1]);
const each = (os: SceneObject[], label: string, fn: (o: SceneObject) => void) => upd(os.length > 1 ? `${label} (${os.length} objects)` : label, () => os.forEach(fn));
const rangeOptions = (): [string, string][] => [['', 'Always'], ...store.project.animation.ranges.map(r => [r.id, `${r.name} (${r.start}–${r.end})`] as [string, string])];

export const CONTROL_HELP: Record<ControlMode, string> = {
  stiff: 'Stiff joints are welded at their rest angle and never move.',
  free: 'Passive joints swing freely within their limits (e.g. a pendulum). Nothing drives them.',
  ai: 'AI-controlled joints receive output from the neural network.',
  timeline: 'Timeline-controlled joints follow keyframes and do not respond to the neural network (outside their time range the AI drives them).',
  hybrid: 'Hybrid joints combine animation and AI input: the AI adds an offset to the keyframed angle.',
};

export class Inspector {
  readonly el = h('div', { class: 'inspector' });
  private pending = false;
  constructor(private sim: SimController, private vp: Viewport) {
    for (const t of ['selection', 'project', 'meshsel', 'frame'] as const) store.on(t, () => this.queue(t));
  }
  private lastFrameRender = 0;
  private queue(t: string) {
    if (this.pending || (t === 'frame' && store.mode !== 'animate')) return;
    this.pending = true;
    // while frames pass by, a few updates a second are enough, but the last frame is always shown
    setTimeout(() => requestAnimationFrame(() => { this.pending = false; this.lastFrameRender = performance.now(); this.render(); }), t === 'frame' ? Math.max(0, 120 - (performance.now() - this.lastFrameRender)) : 0);
  }

  render() {
    const sel = store.selection, out: Node[] = [];
    if (store.meshSel) out.push(this.meshEdit());
    if (sel.length > 1) { out.push(h('div', { class: 'insp-head' }, `${sel.length} items selected`), h('div', { class: 'pad btn-row' }, btn('Duplicate', () => guard(Ops.duplicateSelection), { icon: 'copy', shortcut: 'Shift+D' }), btn('Delete', () => guard(Ops.deleteSelection), { icon: 'trash', cls: 'danger', shortcut: 'X' }))); const os = sel.map(s => s.kind === 'object' ? Ops.objectOf(s.id) : undefined); if (os.every(o => !!o)) out.push(...this.objects(os)); }
    else {
      const s = sel[0];
      if (!s) { /* the panel is hidden */ }
      else if (s.kind === 'object') { const o = Ops.objectOf(s.id); if (o) out.push(...this.object(o)); }
      else if (s.kind === 'agent') { const a = Ops.agentOf(s.id); if (a) out.push(...this.agent(a)); }
      else if (s.kind === 'joint') { const a = Ops.agentOf(s.agentId); const j = a && jointById(a, s.id); if (a && j) out.push(...this.joint(a, j)); }
      else if (s.kind === 'part') { const a = Ops.agentOf(s.agentId); const pt = a?.parts.find(x => x.id === s.id); if (a && pt) out.push(...this.part(a, pt)); }
      else if (s.kind === 'sensor') { const a = Ops.agentOf(s.agentId)!; const x = a.sensors.find(y => y.id === s.id); if (x) out.push(h('div', { class: 'insp-head' }, 'Sensor'), h('div', { class: 'pad' }, sensorCard(a, x, true, () => {}))); }
      else if (s.kind === 'action') { const a = Ops.agentOf(s.agentId)!; const x = a.actions.find(y => y.id === s.id); if (x) out.push(h('div', { class: 'insp-head' }, 'Action'), h('div', { class: 'pad' }, actionCard(a, x, true, () => {}))); }
      else if (s.kind === 'reward') { const r = store.project.rewards.find(y => y.id === s.id); if (r) out.push(h('div', { class: 'insp-head' }, 'Reward rule'), h('div', { class: 'pad' }, rewardCard(r, true, () => {}))); }
      else if (s.kind === 'range') { const r = store.project.animation.ranges.find(y => y.id === s.id); if (r) out.push(...this.range(r)); }
      else if (s.kind === 'marker') { const m = store.project.animation.markers.find(y => y.id === s.id); if (m) out.push(this.head('flag', 'marker', m.name, v => upd('Rename marker', () => { m.name = v; })), h('div', { class: 'pad' }, numField('Frame', m.frame, v => upd('Move marker', () => { m.frame = Math.round(v); }), { step: 1 }))); }
    }
    patch(this.el, ...out);
  }

  /** Panel title: the name, editable in place, and what kind of thing it is. */
  private head(ic: string, kind: string, name: string, rename: (v: string) => void) {
    const inp = h('input', { type: 'text', value: name, 'aria-label': 'Name', title: 'Rename' });
    field(inp, f => f.value.trim() || null, v => v, rename);
    return h('div', { class: 'insp-head' }, icon(ic, 15), inp, h('span', { class: 'kind' }, kind));
  }

  /** Project-wide settings, for the project settings dialog. */
  projectFields() {
    const p = store.project;
    return [
      textField('Name', p.meta.name, v => upd('Rename project', () => { p.meta.name = v; }), { required: true }),
      textField('Description', p.meta.description, v => upd('Project description', () => { p.meta.description = v; })),
      h('h3', { class: 'form-title', title: 'These settings affect every simulation and training run.' }, 'World physics'),
      ...this.physicsFields(),
    ];
  }

  physicsFields() {
    const s = store.project.settings;
    return [
      numField('Gravity', s.gravity, v => upd('Gravity', () => { s.gravity = v; }), { step: 0.1, unit: 'm/s²', help: 'Downward acceleration. Earth is 9.81. Set 0 for space.' }),
      numField('Physics rate', s.physicsHz, v => upd('Physics rate', () => { s.physicsHz = v; }), { min: LIMITS.physicsHz[0], max: LIMITS.physicsHz[1], int: true, step: 10, unit: 'Hz', help: 'Simulation steps per second. Higher is more accurate but slower to train.' }),
      numField('Solver iterations', s.solverIterations, v => upd('Solver iterations', () => { s.solverIterations = v; }), { min: LIMITS.solver[0], max: LIMITS.solver[1], int: true, help: 'More iterations make joints stiffer and contacts more stable, at a cost.' }),
      checkField('Ground plane', s.ground, v => upd('Ground', () => { s.ground = v; })),
      numField('Ground friction', s.groundFriction, v => upd('Ground friction', () => { s.groundFriction = v; }), { min: 0, step: 0.05 }),
      ...worldAirFields(),
    ];
  }

  // ---------------- objects ----------------

  // Each section below serves one object, or several at once: then a field that differs says "mixed", and a change goes to all in one undo step.

  private identity(os: SceneObject[]) {
    const [collection, m1] = shared(os, o => o.collection), [visible, m2] = shared(os, o => o.visible), [locked, m3] = shared(os, o => o.locked), one = os.length === 1 ? os[0] : null;
    return section('Object', [
      one && selectField('Parent', one.parentId ?? '', [['', '— none —'], ...store.project.objects.filter(x => x.id !== one.id).map(x => [x.id, x.name] as [string, string])], v => guard(() => Ops.setParent({ kind: 'object', id: one.id }, v ? { kind: 'object', id: v } : null))),
      textField('Collection', collection, v => each(os, 'Collection', o => { o.collection = v || 'Scene'; }), { mixed: m1, help: 'Objects are grouped by collection in the scene panel.' }),
      checkField('Visible', visible, v => each(os, v ? 'Show' : 'Hide', o => { o.visible = v; }), { mixed: m2, help: 'Hidden objects are excluded from simulation.' }),
      checkField('Locked', locked, v => each(os, v ? 'Lock' : 'Unlock', o => { o.locked = v; }), { mixed: m3, help: 'Locked objects cannot be picked in the viewport or edited.' }),
    ], { open: false });
  }
  private transform(os: SceneObject[]) {
    const now = (o: SceneObject) => placeAt(store.project.animation, o, store.frame), disabled = os.every(o => o.locked);
    const vec = (name: string, label: string, k: 'p' | 'r' | 's', opts: { step?: number; help?: string } = {}) => vecField(name, now(os[0])[k], (v, i) => { each(os, label, o => Ops.placeObject(o, { [k]: now(o)[k].map((x, j) => (j === i ? v[i] : x)) as Vec3 })); store.check('changeObject'); }, { ...opts, disabled, mixed: axes(os, o => now(o)[k]) });
    return section('Transform', [vec('Position', 'Move', 'p'), vec('Rotation', 'Rotate', 'r', { step: 5, help: 'Euler angles in degrees (X, Y, Z order).' }), vec('Scale', 'Scale', 's')]);
  }
  private appearance(os: SceneObject[]) {
    const [color, m1] = shared(os, o => o.material.color), [wire, m2] = shared(os, o => o.material.wireframe);
    const num = (label: string, k: 'opacity' | 'emissive', o: NumOpts) => { const [v, mixed] = shared(os, x => x.material[k]); return numField(label, v, n => each(os, label, x => { x.material[k] = n; }), { ...o, mixed }); };
    return section('Appearance', [
      colorField('Color', color, v => each(os, 'Color', o => { o.material.color = v; }), { mixed: m1 }),
      num('Opacity', 'opacity', { min: 0, max: 1, step: 0.05 }),
      num('Glow', 'emissive', { min: 0, max: 2, step: 0.1 }),
      checkField('Wireframe', wire, v => each(os, 'Wireframe', o => { o.material.wireframe = v; }), { mixed: m2 }),
    ], { open: false });
  }
  private physics(os: SceneObject[]) {
    const [body, m1] = shared(os, o => o.physics.body), [collider, m2] = shared(os, o => o.physics.collider), [mask, m3] = shared(os, o => maskToText(o.physics.mask));
    const num = (label: string, k: 'mass' | 'friction' | 'restitution' | 'damping' | 'layer', o: NumOpts & FieldOpts, undo = label) => { const [v, mixed] = shared(os, x => x.physics[k]); return numField(label, v, n => each(os, undo, x => { x.physics[k] = n; }), { ...o, mixed }); };
    return section('Physics', [
      selectField('Body', body, [['static', 'Static (never moves)'], ['dynamic', 'Dynamic (falls, can be pushed)'], ['kinematic', 'Kinematic (follows keyframes)'], ['none', 'None (visual only)']], v => each(os, 'Body type', o => { o.physics.body = v; }), { mixed: m1 }),
      selectField('Collider', collider, [['auto', 'Automatic'], ['box', 'Bounding box'], ['sphere', 'Bounding sphere'], ['convex', 'Convex hull'], ['mesh', 'Exact mesh'], ['none', 'None']], v => each(os, 'Collider', o => { o.physics.collider = v; }), { mixed: m2, help: 'Automatic uses the exact primitive shape, or the mesh for static objects and a convex hull for moving ones.' }),
      num('Mass', 'mass', { min: 0.01, step: 0.1, unit: 'kg', disabled: os.every(o => o.physics.body !== 'dynamic') }),
      num('Friction', 'friction', { min: 0, step: 0.05 }),
      num('Bounciness', 'restitution', { min: 0, max: 1, step: 0.05 }),
      num('Damping', 'damping', { min: 0, step: 0.05, help: 'Slows moving bodies over time (air resistance).' }),
      num('Layer', 'layer', { min: 0, max: 14, int: true, help: 'Collision layer 0–14 (layer 15 is reserved for agents).' }, 'Collision layer'),
      textField('Collides with', mask, v => each(os, 'Collision mask', o => { o.physics.mask = textToMask(v); }), { mixed: m3, required: true, help: 'Comma-separated layers this object collides with, e.g. "0,1,15". 15 = agents. "all" = everything.' }),
    ], { open: false });
  }
  private animation(os: SceneObject[]) {
    const keyed = (o: SceneObject, k: string) => store.project.animation.tracks.some(t => t.target === `obj:${o.id}:${k}`), [range, mixed] = shared(os, o => o.rangeId ?? '');
    const key = (k: 'position' | 'rotation' | 'scale') => each(os, `Key ${k}`, o => { const now = placeAt(store.project.animation, o, store.frame); setKey(store.project.animation, `obj:${o.id}:${k}`, store.frame, k === 'position' ? now.p : k === 'rotation' ? now.r : now.s); });
    return section('Animation', [
      isPhone() ? h('p', { class: 'help-text' }, largerScreen('Setting keys')) : h('div', { class: 'btn-row' }, (['position', 'rotation', 'scale'] as const).map(k => btn(`Key ${k}`, () => key(k), { icon: 'key', cls: os.every(o => keyed(o, k)) ? 'on small' : 'small', title: `Insert a ${k} keyframe at frame ${store.frame}` }))),
      os.some(o => o.physics.body !== 'kinematic' && (keyed(o, 'position') || keyed(o, 'rotation')) && o.type === 'mesh') ? note('Set Body to Kinematic so the physics follows these keyframes during simulation.', 'warn') : null,
      selectField('Active during', range, rangeOptions(), v => each(os, 'Activation range', o => { o.rangeId = v || null; }), { mixed, help: 'Outside this time range the object is disabled (no collision, zone or emitter).' }),
    ], { open: false });
  }
  private dimensions(os: SceneObject[], help?: string) {
    return vecField('Dimensions', os[0].primitive!.size, (v, i) => each(os, 'Edit primitive', o => {
      const pr = o.primitive!; if (!(v[i] > 0) && !(pr.kind === 'plane' && i === 1)) throw new Error('Every dimension must be greater than 0.');
      pr.size = pr.size.map((x, j) => (j === i ? v[i] : x)) as Vec3; if (pr.gap && pr.gap > pr.size[0] * 0.9) throw new Error('The gap needs more width than that: make the gap smaller first.'); o.mesh = primitiveMesh(pr);
    }), { help, mixed: axes(os, o => o.primitive!.size) });
  }
  /** Several objects: what they all have. */
  private objects(os: SceneObject[]): Node[] {
    const all = (...types: SceneObject['type'][]) => os.every(o => types.includes(o.type)), out = [this.transform(os)];
    if (os.every(o => o.type === 'mesh' && o.primitive)) out.push(section('Geometry', [this.dimensions(os)]));
    if (all('light')) {
      const [color, m1] = shared(os, o => o.light!.color), [power, m2] = shared(os, o => o.light!.intensity);
      out.push(section('Light fixture', [colorField('Color', color, v => each(os, 'Light color', o => { o.light!.color = v; }), { mixed: m1 }), numField('Brightness', power, v => each(os, 'Light brightness', o => { o.light!.intensity = v; }), { min: 0, step: 0.1, mixed: m2 })]));
    }
    if (all('mesh', 'zone')) out.push(this.appearance(os));
    if (all('mesh')) out.push(this.physics(os));
    return [...out, this.animation(os), this.identity(os)];
  }

  private light(o: SceneObject) {
    const L = o.light!, v = lightProps(L), k = L.kind, beam = k === 'spot' || k === 'point' || k === 'ground';
    const set = <K extends keyof LightProps>(key: K, label: string) => (x: LightProps[K]) => upd(label, () => { L[key] = x; });
    const agent = store.project.agents[0];
    return section('Light fixture', [
      selectField('Kind', k, LIGHT_KINDS, set('kind', 'Light kind')),
      colorField('Color', L.color, set('color', 'Light color')),
      numField('Brightness', L.intensity, set('intensity', 'Light brightness'), { min: 0, step: 0.1 }),
      k === 'ground' ? numField('Radius', v.radius, set('radius', 'Light radius'), { min: 0.1, max: 50, step: 0.1, unit: 'm' }) : null,
      k === 'spot' ? numField('Beam angle', v.angle, set('angle', 'Beam angle'), { min: 2, max: 170, step: 1, unit: '°' }) : null,
      k === 'spot' ? numField('Edge softness', v.softness, set('softness', 'Edge softness'), { min: 0, max: 1, step: 0.05, help: '0 gives a hard edge, 1 fades from the center of the beam.' }) : null,
      beam ? numField('Range', v.range, set('range', 'Light range'), { min: 0.5, step: 0.5, unit: 'm', help: 'The light has faded out completely at this distance.' }) : null,
      k === 'spot' ? checkField('Casts shadows', v.shadows, set('shadows', 'Light shadows'), { help: `Only the first ${MAX_SPOT_SHADOWS} spotlights that cast shadows do so, to stay within what graphics cards support.` }) : null,
      k === 'spot' && agent && !o.parentId ? btn('Aim at the agent', () => upd('Aim light', () => { o.transform.r = aimRotation(o.transform.p, agent.spawn.p); }), { icon: 'light' }) : null,
      k === 'directional' || k === 'ambient' ? note('Replaces the built-in light of the same kind, up to its brightness. The scene stays lit either way.') : null,
    ]);
  }
  private object(o: SceneObject): Node[] {
    const out: Node[] = [this.head(o.zone ? zoneIcon[o.zone.role] : o.type === 'emitter' ? 'particles' : o.type === 'light' ? 'light' : o.type === 'camera' ? 'camera' : 'cube', o.type === 'zone' ? `${roleName(o.zone!.role)} zone` : o.type, o.name, v => upd('Rename', () => { o.name = v; }))];
    if (o.type === 'zone') out.push(this.zone(o));
    out.push(this.transform([o]));
    if (o.type === 'mesh') out.push(this.geometry(o), this.appearance([o]), this.physics([o]));
    if (o.type === 'zone') out.push(this.appearance([o]));
    if (o.type === 'emitter') out.push(this.emitter(o));
    if (o.type === 'light' && o.light) out.push(this.light(o));
    if (o.type === 'camera') out.push(section('Camera', [btn('Look through this camera', () => { const n = this.vp.objectNode(o.id); if (n) { this.vp.setOrtho(false); this.vp.camera.position.copy(n.position); const d = new (n.quaternion.constructor as any)(); void d; const fwd = n.getWorldDirection(n.position.clone()).negate(); this.vp.controls.target.copy(n.position.clone().add(fwd.multiplyScalar(5))); this.vp.controls.update(); } }, { icon: 'camera' })]));
    out.push(...objectPlayFields(o), this.animation([o]), this.identity([o]));
    return out;
  }

  private geometry(o: SceneObject) {
    const pr = o.primitive, m = o.mesh!;
    const issues = validate(m);
    const regen = (fn: () => void) => upd('Edit primitive', () => { fn(); o.mesh = primitiveMesh(o.primitive!); });
    const useAs: HTMLButtonElement = btn('Use as…', () => popover(useAs, [
      m.F.length ? menuItem('New body', () => guard(() => { Ops.bodyFromObject(o.id); store.check('agent'); }), { icon: 'joint', title: 'Start a new agent with this object as its first body. Its node sits at the object’s center of mass.' }) : null,
      m.F.length && store.project.agents.length ? menuItem('Body joined to another…', () => guard(() => this.connectToBody(o)), { icon: 'joint', title: 'Joint this object to an existing body, center to center. It becomes a new body you can move with a hinge, ball or slider joint.' }) : null,
      menuItem('Part of a body…', () => guard(() => this.attachToJoint(o)), { icon: 'joint', title: 'Weld this object rigidly onto an existing body (no new joint).' }),
      menuItem('Hazard', () => guard(() => { const z = Ops.hazardFromObject(o.id); toast(`Added “${z.name}”: touching it costs ${z.zone!.value} and ends the episode. It sticks out 0.2 m because zones check each body’s center.`, 'success'); }), { icon: 'flag', title: 'Add a hazard zone over this object, slightly larger so bodies touching it trigger it.' }),
      !m.F.length && m.E.length ? menuItem('Skeleton', () => guard(() => this.convertToSkeleton(o)), { icon: 'skeleton', title: 'Turn this line structure into an agent skeleton (each point becomes a joint).' }) : null,
    ], { label: 'Use this object as' }), { title: 'Make a body, a hazard or part of an agent from this object' });
    return section('Geometry', [
      pr ? selectField('Shape', pr.kind, Object.entries(SHAPE_NAMES) as [PrimitiveKind, string][], v => regen(() => { if (segmentsOf(pr.kind) !== segmentsOf(v)) pr.segments = segmentsOf(v); pr.kind = v; if (v === 'gap') pr.gap ??= 0.5; else delete pr.gap; if (v === 'curve') pr.arc ??= 180; else delete pr.arc; if (hasSeed(v)) pr.seed ??= 1; else delete pr.seed; pr.size = pr.size.map(x => x || 1) as Vec3; })) : h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Shape'), h('span', {}, 'Custom mesh')),
      pr ? this.dimensions([o], 'Width, height, depth (radius = width / 2 for round shapes).') : null,
      pr?.kind === 'stairs' ? numField('Steps', pr.segments, v => regen(() => { pr.segments = v; }), { min: 1, max: LIMITS.segments[1], int: true, help: `Each is ${+(pr.size[1] * o.transform.s[1] / pr.segments).toFixed(3)} m high.` }) : null,
      pr?.kind === 'gap' ? numField('Gap', pr.gap ?? 0.5, v => regen(() => { if (v > pr.size[0] * 0.9) throw new Error('The gap has to leave room for both platforms: make the width bigger first.'); pr.gap = v; }), { min: 0, step: 0.1, unit: 'm', help: 'The free way between the two platforms. It is part of the width.' }) : null,
      pr?.kind === 'curve' ? numField('Bend', pr.arc ?? 180, v => regen(() => { pr.arc = v; }), { min: LIMITS.arc[0], max: LIMITS.arc[1], step: 5, unit: '°', help: 'How far it bends up from level: 90° ends upright, 180° upside down. For a round bend of 180°, make it twice as high as wide.' }) : null,
      pr?.kind === 'curve' ? numField('Pieces', pr.segments, v => regen(() => { pr.segments = v; }), { min: LIMITS.segments[0], max: LIMITS.segments[1], int: true, help: 'More flat pieces make the bend smoother to drive on.' }) : null,
      pr?.kind === 'terrain' ? numField('Squares per side', pr.segments, v => regen(() => { pr.segments = v; }), { min: LIMITS.segments[0], max: LIMITS.segments[1], int: true, help: 'More squares give finer ground, but every run with it takes longer.' }) : null,
      pr && hasSeed(pr.kind) ? numField('Variation', pr.seed ?? 1, v => regen(() => { pr.seed = v; }), { min: 1, max: MAX_SEED, int: true, help: 'Which of the many shapes of this kind. The same number always gives the same one.' }) : null,
      pr && hasSeed(pr.kind) ? btn('Another one', () => regen(() => { pr.seed = ((pr.seed ?? 1) % MAX_SEED) + 1; }), { icon: 'rotate', cls: 'small', title: 'Another shape of this kind, of the same size' }) : null,
      pr && segmentsOf(pr.kind) === 16 ? numField('Segments', pr.segments, v => regen(() => { pr.segments = v; }), { min: LIMITS.segments[0], max: LIMITS.segments[1], int: true }) : null,
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Topology'), h('span', { style: 'color:var(--text-2)' }, `${m.V.length} points · ${m.F.length} faces · ${m.E.length} loose edges`)),
      ...issues.map(i => note(i, 'warn')),
      h('div', { class: 'btn-row' },
        isPhone() ? null : btn(store.meshSel ? 'Exit edit mode' : 'Edit mesh', () => guard(toggleEditMode), { icon: 'edit', shortcut: 'Tab', cls: store.meshSel ? 'on' : '', title: pr ? 'Edit points, edges and faces. This turns the shape into a custom mesh.' : undefined }),
        useAs),
      isPhone() ? h('p', { class: 'help-text' }, largerScreen('Editing its points')) : null,
    ]);
  }

  private convertToSkeleton(o: SceneObject) {
    const m = o.mesh!;
    if (!isConnected(m)) throw new Error('This object cannot be converted into a skeleton because it contains disconnected geometry.');
    const a = Ops.addAgent(o.transform.p);
    store.commit('Convert to skeleton', p => { meshToSkeleton(a, m); for (const j of a.joints) j.position = [j.position[0] * o.transform.s[0], j.position[1] * o.transform.s[1], j.position[2] * o.transform.s[2]]; a.spawn.p = [...o.transform.p]; o.visible = false; void p; });
    toast(`Created skeleton with ${a.joints.length} joints. The original lines are hidden.`, 'success');
    store.select({ kind: 'agent', id: a.id });
  }

  private connectToBody(o: SceneObject) {
    const opts = store.project.agents.flatMap(a => a.joints.map(j => ({ a, j })));
    if (!opts.length) throw new Error('There is no body to connect to. Use another object as a new body first.');
    const sel = h('select', { 'aria-label': 'Body to connect to' }, opts.map((x, i) => h('option', { value: String(i), selected: store.active?.kind === 'joint' && store.active.id === x.j.id }, `${x.a.name} / ${x.j.name}`)));
    modal('Connect to body', [h('p', {}, `“${o.name}” becomes a new body. Its node sits at its center of mass, jointed to the chosen body; the pivot starts where the two meet. Pick the joint type (hinge, ball or slider) afterwards.`), sel], [{ label: 'Cancel' }, { label: 'Connect', cls: 'primary', onClick: () => {
      const { a, j } = opts[+sel.value];
      guard(() => { Ops.connectObject(o.id, a.id, j.id); store.check('agent'); });
    } }]);
  }

  private attachToJoint(o: SceneObject) {
    const p = store.project;
    if (!p.agents.length) throw new Error('There is no agent to attach to. Choose “New body” first.');
    const opts = p.agents.flatMap(a => a.joints.map(j => ({ a, j })));
    const sel = h('select', { 'aria-label': 'Joint' }, opts.map((x, i) => h('option', { value: String(i) }, `${x.a.name} / ${x.j.name}`)));
    modal('Attach to joint', [h('p', {}, `“${o.name}” will become a rigid body part of the chosen joint and move with it. Its shape becomes a convex collision hull.`), sel], [{ label: 'Cancel' }, { label: 'Attach', cls: 'primary', onClick: () => {
      const { a, j } = opts[+sel.value];
      guard(() => { let part!: BodyPart; store.commit('Attach body part', pr => { part = objectToPart(pr, a, o, j.id); }); store.select({ kind: 'part', id: part.id, agentId: a.id }); });
    } }]);
  }

  private zone(o: SceneObject) {
    const z = o.zone!;
    const roleHelp: Record<string, string> = { goal: 'Agents earn the value once on entering. Can end the episode with success.', hazard: 'Touching it with any body applies the (negative) value. Can end the episode with failure.', reward: 'Applies the value every second an agent is inside.', penalty: 'Applies the (negative) value every second an agent is inside.', spawn: 'Marks a spawn area (informational).', boundary: 'Leaving it applies the value once and can end the episode.', path: 'Rewards progress along the line while within its width.', air: 'Inside it, this air takes the place of the air around. It pays nothing. Where such zones overlap, the last one in the scene list counts.', finish: 'Like a goal: crossing it completes the task.' };
    const agent = store.project.agents.find(a => a.id === store.project.training.agentId) ?? store.project.agents[0];
    const emitters = store.project.objects.filter(e => e.emitter?.attach.kind === 'zone' && e.emitter.attach.id === o.id);
    return section(z.role === 'air' ? 'Wind' : 'Objective', [
      h('div', { class: 'sec-help', style: 'padding:0 0 6px' }, roleHelp[z.role]),
      selectField('Role', z.role, ['goal', 'hazard', 'reward', 'penalty', 'spawn', 'boundary', 'path', 'finish', ['air', 'wind']], v => upd('Zone role', () => setRole(o, v))),
      selectField('Shape', z.shape, [['box', 'Box'], ['sphere', 'Sphere'], ['polygon', 'Drawn polygon'], ['polyline', 'Drawn path']], v => upd('Zone shape', () => { z.shape = v; }), { disabled: (z.shape === 'polygon' || z.shape === 'polyline') && !z.points.length }),
      ...(z.air && z.role === 'air' ? airFields(z.air) : []),
      z.role === 'air' ? null : numField('Value', z.value, v => upd('Zone value', () => { z.value = v; }), { step: 0.5, help: 'Reward (+) or penalty (−) applied automatically when an agent triggers this zone.' }),
      ['goal', 'hazard', 'finish', 'path'].includes(z.role) ? checkField('Ends episode', z.endEpisode, v => upd('Ends episode', () => { z.endEpisode = v; })) : null,
      agent && ['goal', 'finish', 'reward', 'penalty'].includes(z.role) ? selectField('Body that counts', z.body ?? '', [['', 'Root body'], ['any', 'Any body'], ...agent.joints.filter(j => j.parentId).map(j => [j.id, j.name] as [string, string])], v => upd('Body that counts', () => { z.body = v || null; }), { help: 'The zone is reached when the center of this body is inside it.' }) : null,
      z.shape === 'polygon' ? numField('Height', z.height, v => upd('Zone height', () => { z.height = v; }), { min: 0, step: 0.1, unit: 'm' }) : null,
      z.role === 'path' ? numField('Path width', z.pathWidth, v => upd('Path width', () => { z.pathWidth = v; }), { min: 0.05, step: 0.1, unit: 'm' }) : null,
      ['path', 'finish'].includes(z.role) ? numField('Time limit', z.timeLimit, v => upd('Time limit', () => { z.timeLimit = v; }), { min: 0, step: 0.5, unit: 's', help: 'Completion bonuses only count within this time (0 = no limit).' }) : null,
      outsidePlayable(o) ? note('This objective is outside the playable area (beyond any boundary zone).', 'warn') : null,
      z.role === 'air' && !emitters.length ? null : h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Particles'), h('span', {}, emitters.length ? emitters.map(e => e.name).join(', ') : 'none')),
      z.role === 'air' ? null : btn('Add particle response', () => Ops.addParticleResponse(o), { icon: 'particles', cls: 'small' }),
    ]);
  }

  private emitter(o: SceneObject) {
    const e = o.emitter!, p = store.project;
    const attachTargets: [string, string][] = e.attach.kind === 'joint' ? p.agents.flatMap(a => a.joints.map(j => [`${a.id}|${j.id}`, `${a.name} / ${j.name}`] as [string, string]))
      : e.attach.kind === 'none' ? [] : p.objects.filter(x => x.id !== o.id && (e.attach.kind === 'zone' ? x.type === 'zone' : x.type === 'mesh' || e.attach.kind === 'object')).map(x => [x.id, x.name] as [string, string]);
    const curTarget = e.attach.kind === 'joint' ? `${e.attach.agentId}|${e.attach.id}` : e.attach.id;
    const heavy = e.maxParticles > 5000 || e.rate > 1000;
    return section('Particles', [
      h('div', { class: 'btn-row' }, btn('Preview burst', () => this.sim.previewBurst(o), { icon: 'play', cls: 'small' }), btn(this.sim.particlePreview ? 'Stop live preview' : 'Live preview', () => { this.sim.particlePreview = !this.sim.particlePreview; this.vp.request(); this.render(); }, { icon: 'eye', cls: 'small' + (this.sim.particlePreview ? ' on' : '') })),
      heavy ? note('Performance warning: very high emission or particle counts can slow down ordinary laptops.', 'warn') : null,
      selectField('Preset', e.preset, Object.keys(PARTICLE_PRESETS) as (keyof typeof PARTICLE_PRESETS)[], v => Ops.applyPreset(o, v), { help: 'Applies a look; you can then tweak each value.' }),
      selectField('Trigger', e.trigger, [['always', 'Always'], ['timeline', 'Timeline range'], ['spawn', 'On spawn'], ['collision', 'On collision'], ['goal', 'On goal reached'], ['failure', 'On failure'], ['rewardThreshold', 'On reward threshold'], ['jointActive', 'On joint activation'], ['generation', 'On generation completed']], v => upd('Emitter trigger', () => { e.trigger = v; })),
      e.trigger === 'timeline' ? selectField('Time range', o.rangeId ?? '', rangeOptions(), v => upd('Emitter range', () => { o.rangeId = v || null; })) : null,
      e.trigger === 'rewardThreshold' ? numField('Threshold', e.threshold, v => upd('Reward threshold', () => { e.threshold = v; }), { step: 1, help: 'Burst once when the episode score first reaches this value.' }) : null,
      selectField('Attach to', e.attach.kind, [['none', 'Nothing (own position / event point)'], ['object', 'Object'], ['vertex', 'Mesh point'], ['face', 'Mesh face'], ['joint', 'Agent joint'], ['zone', 'Boundary / objective']], v => upd('Emitter attach', () => { e.attach = { kind: v, id: '' }; })),
      e.attach.kind !== 'none' ? selectField('Target', curTarget, [['', '— choose —'], ...attachTargets], v => upd('Emitter target', () => { if (e.attach.kind === 'joint') { const [aid, jid] = v.split('|'); e.attach = { kind: 'joint', id: jid, agentId: aid }; } else e.attach = { ...e.attach, id: v }; })) : null,
      e.attach.kind === 'vertex' || e.attach.kind === 'face' ? numField(e.attach.kind === 'vertex' ? 'Point index' : 'Face index', e.attach.index ?? 0, v => upd('Emitter index', () => { e.attach.index = Math.max(0, Math.round(v)); }), { step: 1 }) : null,
      numField('Emission rate', e.rate, v => upd('Emission rate', () => { e.rate = v; }), { min: 0, step: 5, unit: '/s' }),
      numField('Burst count', e.burst, v => upd('Burst count', () => { e.burst = v; }), { min: 0, int: true, step: 5 }),
      numField('Max particles', e.maxParticles, v => upd('Max particles', () => { e.maxParticles = v; }), { min: LIMITS.particles[0], max: LIMITS.particles[1], int: true, step: 50 }),
      numField('Speed', e.speed, v => upd('Speed', () => { e.speed = v; }), { step: 0.1, unit: 'm/s' }),
      numField('Spread', e.spread, v => upd('Spread', () => { e.spread = v; }), { min: 0, max: 180, step: 5, unit: '°' }),
      vecField('Direction', e.direction, v => upd('Direction', () => { e.direction = v; })),
      numField('Gravity', e.gravity, v => upd('Particle gravity', () => { e.gravity = v; }), { step: 0.5 }),
      numField('Drag', e.drag, v => upd('Drag', () => { e.drag = v; }), { min: 0, step: 0.1 }),
      numField('Lifespan', e.lifespan, v => upd('Lifespan', () => { e.lifespan = v; }), { min: 0.05, step: 0.1, unit: 's' }),
      numField('Size', e.size, v => upd('Size', () => { e.size = v; }), { min: 0.001, step: 0.01, unit: 'm' }),
      numField('Size variation', e.sizeVar, v => upd('Size variation', () => { e.sizeVar = v; }), { min: 0, max: 1, step: 0.05 }),
      numField('End size', e.sizeEnd, v => upd('End size', () => { e.sizeEnd = v; }), { min: 0, step: 0.01, unit: 'm', help: 'Size at the end of each particle’s life.' }),
      colorField('Start color', e.color, v => upd('Start color', () => { e.color = v; })),
      colorField('End color', e.colorEnd, v => upd('End color', () => { e.colorEnd = v; })),
      numField('Color variation', e.colorVar, v => upd('Color variation', () => { e.colorVar = v; }), { min: 0, max: 1, step: 0.05 }),
      numField('Opacity', e.opacity, v => upd('Opacity', () => { e.opacity = v; }), { min: 0, max: 1, step: 0.05 }),
      selectField('Blend', e.blend, [['normal', 'Normal'], ['additive', 'Additive (glow)']], v => upd('Blend', () => { e.blend = v; })),
      checkField('Bounce on ground', e.collide, v => upd('Particle collision', () => { e.collide = v; }), { help: 'Particles bounce off the ground plane (not other objects).' }),
    ]);
  }

  // ---------------- agents ----------------

  private agent(a: AgentDef): Node[] {
    const issues = setupIssues(store.project, a, store.mode === 'train' ? 'train' : 'preview');
    const shape = brainShape(a);
    const trained = store.project.training.agentId === a.id;
    return [this.head('skeleton', 'agent', a.name, v => upd('Rename agent', () => { a.name = v; })),
      h('div', { class: 'pad' },
        h('div', { style: 'color:var(--text-2)' }, `${a.joints.length} joints · ${a.parts.length} parts · ${shape.inputs.length} inputs · ${shape.outputs.length} outputs`),
        ...issueNotes(issues),
        h('div', { class: 'btn-row' }, trained ? h('span', { class: 'tag' }, 'Used for training') : btn('Use for training', () => upd('Training agent', () => { store.project.training.agentId = a.id; }), { cls: 'small' }), btn('Sensors & actions', () => store.setMode('experiment'), { cls: 'small', icon: 'sensor' })),
      ),
      section('Spawn', [
        vecField('Position', a.spawn.p, v => upd('Spawn position', () => { a.spawn.p = v; })),
        vecField('Rotation', a.spawn.r, v => upd('Spawn rotation', () => { a.spawn.r = v; }), { step: 5 }),
        numField('Random offset', a.spawn.jitter, v => upd('Spawn jitter', () => { a.spawn.jitter = v; }), { min: 0, step: 0.05, unit: 'm', help: 'Randomizes spawn position (and heading) per episode so the agent cannot memorize one start.' }),
        checkField('Anchor root', a.rootFixed, v => upd('Anchor root', () => { a.rootFixed = v; }), { help: 'Fix the root body to the world (robot arms, reachers).' }),
      ]),
      section('Brain', [
        textField('Hidden layers', a.brain.hidden.join(', '), v => upd('Hidden layers', () => { const n = v.split(/[,\s]+/).filter(Boolean).map(x => parseInt(x, 10)); if (n.some(x => !(x > 0 && x <= 256))) throw new Error('Hidden layers must be positive numbers up to 256, e.g. "16, 8". Use "" for none.'); a.brain.hidden = n; a.savedBrain = null; }), { help: 'Neurons per hidden layer for the genetic algorithm and evolution strategy. Empty: none. NEAT grows its own.' }),
        selectField('Activation', a.brain.activation, ['tanh', 'relu', 'sigmoid'], v => upd('Activation', () => { a.brain.activation = v; a.savedBrain = null; })),
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Saved brain'), h('span', {}, a.savedBrain ? `${a.savedBrain.name ? a.savedBrain.name + ': ' : ''}${a.savedBrain.nodes.length} nodes, ${a.savedBrain.conns.length} connections` : 'none')),
        h('div', { class: 'btn-row' },
          btn('Import brain…', () => importBrain(a.id), { cls: 'small', icon: 'upload', title: 'Load a trained brain from a file into this agent' }),
          a.savedBrain ? btn('Export brain', () => exportBrain(a.savedBrain!, { name: a.savedBrain!.name ?? `${a.name} brain`, agent: a.name, simulation: a.savedBrain!.simulation }), { cls: 'small', icon: 'download', title: 'Save this brain as a file, for the same body in another project' }) : null,
          a.savedBrain ? btn('Discard saved brain', () => upd('Discard brain', () => { a.savedBrain = null; }), { cls: 'small danger' }) : null),
      ], { open: false }),
      ...agentPlayFields(a),
      section('Failure conditions', [
        numField('Fall height', a.failure.fallHeight, v => upd('Fall height', () => { a.failure.fallHeight = v; }), { min: 0, step: 0.05, unit: 'm', help: 'The episode fails (“Fell over”) if the root body drops below this height. 0 = off.' }),
        numField('Max tilt', a.failure.maxTilt, v => upd('Max tilt', () => { a.failure.maxTilt = v; }), { min: 0, max: 180, step: 5, unit: '°', help: 'Fails if the measured body tilts further than this from upright. 0 = off.' }),
        numField('Toughness', a.failure.toughness ?? 0, v => upd('Toughness', () => { if (v) a.failure.toughness = v; else delete a.failure.toughness; }), { min: 0, step: 1, unit: 'm/s', help: 'A sudden stop from this speed wrecks the agent and ends the episode (“Wrecked”). Lesser hits add up, and a damaged agent drives, pushes and pulls less. 0: nothing breaks. An agent with a fixed root never does.' }),
        selectField('Tilt measured on', a.failure.tiltJointId ?? '', [['', 'Root body'], ...a.joints.map(j => [j.id, j.name] as [string, string])], v => upd('Tilt body', () => { a.failure.tiltJointId = v || null; })),
        checkField('Hazards end episode', a.failure.hazardEnds, v => upd('Hazard ends', () => { a.failure.hazardEnds = v; })),
        checkField('Boundaries end episode', a.failure.boundaryEnds, v => upd('Boundary ends', () => { a.failure.boundaryEnds = v; })),
        checkField('Goals end episode', a.failure.goalEnds, v => upd('Goal ends', () => { a.failure.goalEnds = v; })),
      ], { open: false }),
    ];
  }

  private joint(a: AgentDef, j: JointDef): Node[] {
    return this.jointSections(a, j).filter((x): x is Node => !!x);
  }
  private jointSections(a: AgentDef, j: JointDef): (Node | null)[] {
    const isRoot = !j.parentId;
    const parts = a.parts.filter(p => p.jointId === j.id);
    const pose = jointPose(store.project, a, j, store.frame), unit = dofUnit(j), lin = j.kind === 'slider';
    // selecting the pivot (not the node) puts the move handle on it
    const editPivot = () => store.select({ kind: 'joint', id: j.id, agentId: a.id, pivot: true });
    const reset = () => { a.savedBrain = null; };
    const modeBtn = (m: ControlMode, label: string) => h('button', { class: 'btn small' + (j.controlMode === m ? ' on' : ''), 'aria-pressed': String(j.controlMode === m), onclick: () => upd('Control mode', () => { j.controlMode = m; reset(); }), title: CONTROL_HELP[m] }, ctlDot(m), label);
    const hasAction = !undrivenDofs(a).some(d => d.j.id === j.id);
    const KIND_HELP: Record<JointDef['kind'], string> = { hinge: 'Rotates about one axis, like a knee or a wheel.', ball: 'Rotates about all three axes (the parent’s X, Y and Z), like a hip or shoulder. The brain gets one action per axis.', slider: 'Moves along one axis without rotating, like a piston. Limits are in meters.' };
    const setKind = (k: JointDef['kind']) => {
      let lost = 0; upd('Joint type', () => { lost = setJointKind(store.project, a, j, k); reset(); });
      if (lost) toast(`${lost} ${lost > 1 ? 'keys' : 'key'} of “${j.name}” removed: ${lost > 1 ? 'they were' : 'it was'} in ${k === 'slider' ? 'degrees, and a slider moves in meters' : 'meters, and this joint turns in degrees'}. Undo brings ${lost > 1 ? 'them' : 'it'} back.`, 'warn');
    };
    return [this.head('joint', isRoot ? 'root joint' : 'joint', j.name, v => upd('Rename joint', () => renameIn(a, () => { j.name = v; }))),
      section('Joint', [
        isRoot ? h('div', { class: 'sec-help', style: 'padding:0' }, 'The root joint carries the main body. Moving it moves the spawn point.') :
          selectField('Parent', j.parentId ?? '', a.joints.filter(x => x.id !== j.id).map(x => [x.id, x.name] as [string, string]), v => guard(() => Ops.setParent({ kind: 'joint', id: j.id, agentId: a.id }, { kind: 'joint', id: v, agentId: a.id }))),
        !isRoot ? vecField('Position', j.position, v => upd('Joint position', () => { j.position = v; }), { help: 'The body’s node (agent space). For a body made from an object this is its center of mass.' }) : null,
        !isRoot ? selectField('Joint type', j.kind, [['hinge', 'Hinge (1 axis)'], ['ball', 'Ball (3 axes)'], ['slider', 'Slider (linear)']], v => setKind(v as JointDef['kind']), { help: KIND_HELP[j.kind] }) : null,
        !isRoot && !lin ? (j.pivot
          ? h('div', {}, vecField('Pivot', j.pivot, v => upd('Joint pivot', () => { j.pivot = v; }), { help: 'Where the joint rotates (agent space). Click the white dot in the viewport to drag it. Bodies connected from objects start with the pivot where the two objects meet.' }),
              h('div', { class: 'btn-row' }, btn('Drag in viewport', editPivot, { cls: 'small', title: 'Show a move handle on the pivot.' }), btn('Pivot at node', () => upd('Joint pivot', () => { j.pivot = null; }), { cls: 'small', title: 'Rotate about the body’s own node (its center), e.g. for wheels.' })))
          : h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Pivot'), h('div', { class: 'btn-row' }, h('span', { style: 'color:var(--text-2)' }, 'At the node'), btn('Move pivot…', () => { upd('Joint pivot', () => { j.pivot = [...j.position]; }); editPivot(); }, { cls: 'small', title: 'Rotate about another point, e.g. an elbow between two parts.' })))) : null,
      ]),
      !isRoot ? section('Control', [
        h('div', { class: 'btn-row' }, modeBtn('ai', 'AI'), modeBtn('timeline', 'Timeline'), modeBtn('hybrid', 'Hybrid'), modeBtn('free', 'Passive'), modeBtn('stiff', 'Stiff')),
        h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, CONTROL_HELP[j.controlMode]),
        (j.controlMode === 'ai' || j.controlMode === 'hybrid') && !hasAction ? h('div', {}, note(j.kind === 'ball' ? 'Some axes of this joint have no action, so the brain cannot move them.' : 'No action drives this joint yet, so the brain cannot move it.', 'warn'), btn(j.kind === 'ball' ? 'Create actions' : 'Create action', () => guard(() => Ops.autoActions(j.id)), { cls: 'small', icon: 'plus' })) : null,
        j.controlMode === 'timeline' || j.controlMode === 'hybrid' ? selectField('Time range', j.rangeId ?? '', rangeOptions(), v => upd('Joint range', () => { j.rangeId = v || null; }), { help: 'Keyframes drive the joint only inside this range.' }) : null,
      ]) : null,
      !isRoot && j.controlMode !== 'stiff' ? section('Axis & limits', [
        j.kind !== 'ball' ? h('div', { class: 'btn-row' }, ([['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]] as [string, Vec3][]).map(([l, v]) => btn(l, () => upd('Joint axis', () => { j.axis = v; reset(); }), { cls: 'small' + (j.axis.join() === v.join() ? ' on' : ''), title: `${lin ? 'Slide along' : 'Rotate around'} the ${l} axis` }))) : null,
        j.kind !== 'ball' ? vecField('Axis', j.axis, v => upd('Joint axis', () => { if (v.every(x => x === 0)) throw new Error('The joint axis cannot be zero.'); j.axis = v; }), { help: lin ? 'The body slides along this direction (agent space).' : 'The hinge rotates around this direction (agent space).' })
          : h('p', { class: 'sec-help', style: 'padding:0' }, 'A ball joint rotates about the parent’s X, Y and Z axes. The limits below apply to each axis.'),
        numField(lin ? 'Min travel' : 'Min angle', j.minAngle, v => upd('Joint limit', () => { j.minAngle = v; }), { step: lin ? 0.01 : 5, unit }),
        numField(lin ? 'Max travel' : 'Max angle', j.maxAngle, v => upd('Joint limit', () => { j.maxAngle = v; }), { step: lin ? 0.01 : 5, unit, help: lin ? 'How far the body may slide from its node, in meters.' : j.kind === 'ball' ? 'The limits hold for each of the three axes, also when no action drives the joint.' : 'Joint limits prevent unrealistic rotation. ±180° or wider spins freely (wheels).' }),
        j.minAngle > j.maxAngle ? note('The minimum is above the maximum: this joint is invalid.', 'error') : null,
        j.kind !== 'ball' ? numField(lin ? 'Rest position' : 'Rest angle', j.restAngle, v => upd('Rest angle', () => { j.restAngle = v; }), { step: lin ? 0.01 : 5, unit, help: 'Starting pose, and where stiff / un-driven joints hold.' }) : null,
      ]) : null,
      !isRoot && j.controlMode !== 'stiff' && j.controlMode !== 'free' ? section('Motor', [
        numField('Strength', j.motorStrength, v => upd('Motor strength', () => { j.motorStrength = v; }), { min: 0, step: 10, help: 'How hard the motor pulls toward its target (acceleration per radian of error). Weight-bearing joints need more.' }),
        numField('Damping', j.damping, v => upd('Motor damping', () => { j.damping = v; }), { min: 0, step: 1, help: 'Resists fast motion; prevents overshoot and jitter.' }),
      ], { open: false }) : null,
      store.mode === 'animate' && !isRoot && isPhone() ? section('Pose', [h('p', { class: 'help-text' }, largerScreen('Setting keys'))]) : store.mode === 'animate' && !isRoot ? section('Pose', [
        ...Array.from({ length: dofCount(j) }, (_, d) => rangeField(j.kind === 'ball' ? `Angle ${'XYZ'[d]}` : lin ? 'Position' : 'Angle', lin ? pose[d] : Math.round(pose[d]), lin ? j.minAngle : Math.max(-180, j.minAngle), lin ? j.maxAngle : Math.min(180, j.maxAngle), () => {},
          v => upd('Key joint pose', () => { const nv = [...jointPose(store.project, a, j, store.frame)]; nv[d] = v; setKey(store.project.animation, `joint:${a.id}:${j.id}:angle`, store.frame, nv); }), lin ? { step: 0.005 } : undefined)),
        h('div', { class: 'btn-row' }, btn('Key current pose', () => upd('Key joint', () => { setKey(store.project.animation, `joint:${a.id}:${j.id}:angle`, store.frame, jointPose(store.project, a, j, store.frame)); }), { icon: 'key', cls: 'small', shortcut: 'K' })),
        h('p', { class: 'sec-help', style: 'padding:0' }, `Dragging the slider inserts a keyframe at frame ${store.frame}. Set the control mode to Timeline or Hybrid for keyframes to drive it in simulation.`),
      ]) : null,
      section('Body', [
        parts.length ? h('div', {}, parts.map(pt => h('div', { class: 'node', onclick: () => store.select({ kind: 'part', id: pt.id, agentId: a.id }) }, icon('cube', 14), h('span', { class: 'node-name' }, `${pt.name} (${pt.shape})`)))) : h('p', { class: 'sec-help', style: 'padding:0' }, 'No geometry attached: an automatic capsule is used.'),
        !parts.length ? numField('Mass', j.mass, v => upd('Joint mass', () => { j.mass = v; }), { min: 0.01, step: 0.1, unit: 'kg' }) : null,
        !parts.length ? numField('Friction', j.friction, v => upd('Joint friction', () => { j.friction = v; }), { min: 0, step: 0.05 }) : null,
        h('div', { class: 'btn-row' }, (['box', 'capsule', 'sphere', 'cylinder'] as BodyPart['shape'][]).map(s => btn('+ ' + s, () => this.addPart(a, j, s), { cls: 'small' }))),
      ]),
      section('Skeleton', [h('div', { class: 'btn-row' },
        btn('Add child joint', () => { const kid = a.joints.find(x => x.parentId === j.id); const f = forwardKinematics(a).get(j.id)!; guard(() => Ops.addJointAt([f.p[0] + (kid ? 0.2 : 0.3), f.p[1] - (kid ? 0 : 0.3), f.p[2]])); }, { icon: 'plus', cls: 'small' }),
        !isRoot ? btn('Mirror limb', () => guard(Ops.mirrorJointBranch), { cls: 'small', title: 'Copy this joint and its children to the other side (Z → −Z), swapping Left/Right in names.' }) : null,
        !isRoot ? btn('Duplicate branch', () => guard(Ops.duplicateSelection), { cls: 'small', icon: 'copy' }) : null,
        btn('Delete', () => guard(Ops.deleteSelection), { cls: 'small danger', icon: 'trash' }),
      )]),
    ];
  }

  private addPart(a: AgentDef, j: JointDef, shape: BodyPart['shape']) {
    const kid = a.joints.find(x => x.parentId === j.id);
    const len = kid ? Math.hypot(...(kid.position.map((v, i) => v - j.position[i]) as Vec3)) : 0.3;
    const dir = kid ? kid.position.map((v, i) => (v - j.position[i]) / (len || 1)) as Vec3 : [0, -1, 0] as Vec3;
    const size: Vec3 = shape === 'box' ? [0.12, Math.max(0.1, len), 0.12] : shape === 'sphere' ? [0.15, 0.15, 0.15] : [0.09, Math.max(0.12, len), 0.09];
    const pt = newPart(j.id, shape, size, shape === 'sphere' ? [0, 0, 0] : dir.map(d => d * len / 2) as Vec3, '#c9d1dc');
    // orient along the bone
    const ax: Vec3 = [dir[2], 0, -dir[0]], s = Math.hypot(...ax);
    if (s > 1e-4 && shape !== 'sphere') { const ang = Math.acos(Math.max(-1, Math.min(1, dir[1]))) * 180 / Math.PI; pt.rotation = ax[0] && !ax[2] ? [ang * Math.sign(ax[0]), 0, 0] : !ax[0] ? [0, 0, -ang * Math.sign(ax[2] || 1) * -1] : [0, 0, 0]; }
    pt.name = `${j.name} ${shape}`;
    upd('Add body part', () => { a.parts.push(pt); });
    store.select({ kind: 'part', id: pt.id, agentId: a.id });
  }

  private part(a: AgentDef, pt: BodyPart): Node[] {
    return [this.head('cube', 'body part', pt.name, v => upd('Rename part', () => { pt.name = v; })),
      h('div', { class: 'pad' },
        selectField('Joint', pt.jointId, a.joints.map(j => [j.id, j.name] as [string, string]), v => upd('Part joint', () => { pt.jointId = v; })),
        selectField('Shape', pt.shape, pt.mesh ? ['box', 'sphere', 'capsule', 'cylinder', 'mesh'] : ['box', 'sphere', 'capsule', 'cylinder'], v => upd('Part shape', () => { pt.shape = v; })),
        pt.shape !== 'mesh' ? vecField('Size', pt.size, v => upd('Part size', () => { pt.size = v.map(x => Math.max(0.005, x)) as Vec3; }), { help: 'Box: full width/height/depth. Sphere: X = diameter. Capsule/cylinder: X = diameter, Y = length.' }) : null,
        vecField('Offset', pt.offset, v => upd('Part offset', () => { pt.offset = v; }), { help: 'Position relative to the joint.' }),
        vecField('Rotation', pt.rotation, v => upd('Part rotation', () => { pt.rotation = v; }), { step: 5 }),
        colorField('Color', pt.color, v => upd('Part color', () => { pt.color = v; })),
        numField('Density', pt.density, v => upd('Part density', () => { pt.density = v; }), { min: 0.01, step: 0.05, help: 'Relative to water (1 = 1000 kg/m³). Lighter limbs are easier to move.' }),
        numField('Friction', pt.friction, v => upd('Part friction', () => { pt.friction = v; }), { min: 0, step: 0.05 }),
        numField('Aerodynamics', pt.aero, v => upd('Part aero', () => { pt.aero = v; }), { min: 0, step: 0.5, help: 'Flat-plate air resistance along the part’s local Y axis. Wings need this to generate lift.' }),
        h('div', { class: 'btn-row' }, btn('Detach to scene', () => this.detach(a, pt), { cls: 'small', title: 'Turn this part back into a scene object.' }), btn('Delete', () => guard(Ops.deleteSelection), { cls: 'small danger', icon: 'trash' })),
      )];
  }

  private detach(a: AgentDef, pt: BodyPart) {
    const f = forwardKinematics(a).get(pt.jointId)!;
    const kind: Record<string, PrimitiveKind> = { box: 'cube', sphere: 'sphere', capsule: 'capsule', cylinder: 'cylinder' };
    const mesh = pt.mesh ? structuredClone(pt.mesh) : primitiveMesh({ kind: kind[pt.shape], size: pt.shape === 'sphere' ? [pt.size[0], pt.size[0], pt.size[0]] : pt.size, segments: 16 });
    const pq = quat.mul(f.q, quat.fromEulerDeg(pt.rotation));
    const V = mesh.V.map(v => quat.rotate(pq, v)); mesh.V = V;
    const w = quat.rotate(f.q, pt.offset);
    upd('Detach body part', () => {
      a.parts = a.parts.filter(x => x !== pt);
      store.project.objects.push({ ...structuredClone(Ops.objectOf('') ?? {}), id: uid(), name: pt.name, type: 'mesh', parentId: null, collection: 'Scene', visible: true, locked: false, transform: { p: [f.p[0] + w[0], f.p[1] + w[1], f.p[2] + w[2]], r: [0, 0, 0], s: [1, 1, 1] }, mesh, material: { color: pt.color, opacity: 1, emissive: 0, wireframe: false }, physics: { body: 'static', collider: 'auto', mass: 1, friction: pt.friction, restitution: 0.1, damping: 0.05, layer: 0, mask: 0xffff }, rangeId: null, meta: {} } as SceneObject);
    });
  }

  private range(r: TimeRange): Node[] {
    const members = rangeMembers(store.project, r.id);
    return [this.head('loop', 'time range', r.name, v => upd('Rename range', () => { r.name = v; })),
      h('div', { class: 'pad' },
        numField('Start frame', r.start, v => upd('Range start', () => { r.start = v; }), { max: r.end, int: true }),
        numField('End frame', r.end, v => upd('Range end', () => { r.end = v; }), { min: r.start, int: true }),
        colorField('Color', r.color, v => upd('Range color', () => { r.color = v; })),
        checkField('Active', r.active, v => upd('Range active', () => { r.active = v; }), { help: 'Inactive ranges never activate their items.' }),
        h('div', { class: 'field col' }, h('span', { class: 'field-label' }, `Associated items (${members.length})`), members.length ? h('ul', { style: 'margin:0;padding-left:16px;color:var(--text-1)' }, members.map(m => h('li', {}, m))) : h('span', { style: 'color:var(--text-2)' }, 'Nothing uses this range yet. Choose it under “Active during” on an object, joint, emitter or reward rule.')),
      )];
  }

  // ---------------- mesh edit ----------------

  private meshEdit() {
    const ms = store.meshSel!, o = Ops.objectOf(ms.objectId);
    const opBtn = (k: keyof typeof meshOps) => btn(meshOps[k].label, () => guard(meshOps[k].run), { cls: 'small', title: meshOps[k].help, shortcut: meshOps[k].keys });
    return h('div', {}, h('div', { class: 'panel-head', style: 'color:var(--select)' }, icon('edit', 14), 'Edit mode', h('span', { class: 'spacer' }), btn('Done', () => guard(toggleEditMode), { cls: 'small', shortcut: 'Tab' })),
      section('Mesh editing', [
        h('p', { class: 'sec-help', style: 'padding:0' }, `${o?.name ?? ''}: ${ms.verts.size} ${ms.verts.size === 1 ? 'vertex' : 'vertices'} selected. Click to select, Shift+click to add, drag for box select. Use the Move/Rotate/Scale tools to transform the selection.`),
        h('div', { class: 'btn-row' }, (['vertex', 'edge', 'face'] as const).map((m, i) => btn(m[0].toUpperCase() + m.slice(1), () => setSelectMode(m), { cls: 'small' + (ms.mode === m ? ' on' : ''), shortcut: String(i + 1) }))),
        h('div', { class: 'btn-row' }, opBtn('selectAll'), opBtn('selectLinked'), opBtn('invert')),
        h('div', { class: 'btn-row' }, opBtn('extrude'), opBtn('inset'), opBtn('fill'), opBtn('connect')),
        numField('Extrude distance', meshParams.extrude, v => { meshParams.extrude = v; }, { step: 0.1, unit: 'm' }),
        numField('Inset amount', meshParams.inset, v => { meshParams.inset = v; }, { min: 0.01, max: 0.99, step: 0.05 }),
        h('div', { class: 'btn-row' }, opBtn('subdivide'), opBtn('merge'), opBtn('mergeDist'), opBtn('dissolve')),
        h('div', { class: 'btn-row' }, opBtn('delete'), opBtn('deleteFaces')),
        h('div', { class: 'btn-row' }, opBtn('mirrorX'), opBtn('mirrorY'), opBtn('mirrorZ')),
        h('div', { class: 'btn-row' }, opBtn('spin'), opBtn('flip'), opBtn('recalc')),
        selectField('Spin axis', String(meshParams.spinAxis) as '0' | '1' | '2', [['0', 'X'], ['1', 'Y'], ['2', 'Z']], v => { meshParams.spinAxis = +v as 0 | 1 | 2; }),
        numField('Spin steps', meshParams.spinSteps, v => { meshParams.spinSteps = v; }, { min: 3, max: MAX_SPIN, int: true }),
        numField('Spin angle', meshParams.spinAngle, v => { meshParams.spinAngle = v; }, { step: 15, unit: '°' }),
        h('p', { class: 'sec-help', style: 'padding:0' }, 'Add points with the Draw tools while in edit mode to extend this mesh.'),
      ]));
  }
}

function maskToText(m: number) { if ((m & 0xffff) === 0xffff) return 'all'; if (!(m & 0xffff)) return 'none'; const out: number[] = []; for (let i = 0; i < 16; i++) if (m & (1 << i)) out.push(i); return out.join(','); }
function textToMask(t: string) {
  const w = t.trim().toLowerCase(); if (w === 'all') return 0xffff; if (w === 'none') return 0;
  return w.split(/[,\s]+/).filter(Boolean).reduce((m, x) => { if (!/^\d+$/.test(x) || +x > 15) throw new Error(`“${x}” is not a layer. Use layer numbers from 0 to 15 with commas between them, or “all” or “none”.`); return m | (1 << +x); }, 0);
}

function outsidePlayable(o: SceneObject) {
  const p = store.project;
  const b = p.objects.filter(x => x.zone?.role === 'boundary' && x.zone.shape === 'polygon' && x.zone.points.length >= 3);
  if (!b.length || o.zone?.role === 'boundary') return false;
  return !b.some(z => { const l = [o.transform.p[0] - z.transform.p[0], o.transform.p[2] - z.transform.p[2]]; let inside = false; const pts = z.zone!.points; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { if ((pts[i][2] > l[1]) !== (pts[j][2] > l[1]) && l[0] < ((pts[j][0] - pts[i][0]) * (l[1] - pts[i][2])) / (pts[j][2] - pts[i][2]) + pts[i][0]) inside = !inside; } return inside; });
}
