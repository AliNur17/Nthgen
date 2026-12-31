// One episode of one agent in its own Rapier world: physics, sensors, brain, actions, zones,
// rewards and failure rules. Used identically by preview, training workers and replays, so what
// you watch is exactly what was scored.
import RAPIER from '@dimforge/rapier3d-compat';
import type { ActionDef, AgentDef, BodyPart, JointDef, Project, Ref, RewardRule, SceneObject, SensorDef, Vec3 } from '../model/types';
import { DEG, clamp, quat, rng, v3, type Quat, type Rng } from '../util/math';
import { ordered, jointById, childrenOf, descendants, childTransform, ballAngles } from '../skeleton/Skeleton';
import { edgeDistance, findObject, isShown, polylineInfo, toWorld, worldTransform, zoneCenter, zoneContains, type WorldTf } from '../scene/SceneUtil';
import { branch } from '../scene/Tree';
import { activeAt, frameAt, rangeActive, trackValue } from '../animation/Timeline';
import { Judge } from '../rewards/Judge';
import { Network, misfit, type Genome } from '../training/NeuralNetwork';
import { AGENT_LAYER, actionLabels, leafJoints, scriptOf, spareLayers, takingPart, sensorLabels, controllable, dofCount, jointDofs } from '../agents/AgentIO';
import { convexPieces, triangulate } from '../geometry/MeshData';
import { airField, airflow, dustNoise, pushAir, sight, type AirField } from './Air';

let ready: Promise<void> | null = null;
/** Goes up whenever a change makes the same brain score differently, so that saved runs say which scores can be compared. */
export const SIMULATION = 2;
export const initPhysics = () => (ready ??= RAPIER.init());

const groups = (layer: number, mask: number) => (((1 << layer) & 0xffff) << 16) | (mask & 0xffff);
const BALL_AXES = [RAPIER.JointAxis.AngX, RAPIER.JointAxis.AngY, RAPIER.JointAxis.AngZ];
const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const SAME = { move: [0, 0, 0] as Vec3, turn: quat.id(), mass: 1, friction: 1 };
/** Joint axis (agent space, parent frame) that coordinate dof of j moves along or about. */
const dofAxis = (j: JointDef, dof: number): Vec3 => (j.kind === 'ball' ? AXES[dof] : v3.norm(j.axis));
const KEYED = RAPIER.ActiveCollisionTypes.DEFAULT | RAPIER.ActiveCollisionTypes.KINEMATIC_KINEMATIC | RAPIER.ActiveCollisionTypes.KINEMATIC_FIXED;
const restOf = (j: JointDef) => (j.kind === 'ball' ? 0 : j.restAngle);

export interface SimEvent { kind: 'spawn' | 'collision' | 'goal' | 'failure' | 'jointActive' | 'particleAction' | 'reward'; p: Vec3; targetId?: string; jointId?: string; value?: number }
export interface SimOptions {
  seed?: number; episodeSeconds?: number; jitter?: number; record?: boolean;
  /** For another agent that takes part: the simulation of the scored agent, whose world it shares, and its collision layer. */
  host?: Sim; layer?: number;
}
/** What a rule or a sensor can point at. */
type Thing = SceneObject | AgentDef;
/** Seconds something has to be left alone before touching or entering it counts again, so that a contact that flickers counts once. */
const AGAIN = 0.25;
export interface ZoneRt { o: SceneObject; tf: WorldTf; inside: boolean; touched: boolean; done: boolean }

export class Sim {
  readonly world: RAPIER.World;
  /** The simulation of the scored agent: this one, or the one that this agent takes part in. */
  readonly host: Sim;
  readonly dt: number;
  readonly agent: AgentDef;
  readonly T: number;
  t = 0; steps = 0; done = false; outcome = ''; success = false; survived = false;
  reward = 0;
  /** What each rule and zone paid so far, by its name in `payNames`. */
  breakdown: Record<string, number> = {};
  readonly names: Map<string, string>;
  sensorLabels: string[] = []; sensorValues: number[] = [];
  actionLabels: string[] = []; actionValues: number[] = [];
  energy = 0; collisions = 0;
  /** 0 whole, 1 wrecked. */
  damage = 0;
  private unhit: Vec3 = [0, 0, 0];
  private spent = new Map<string, number>(); // propellant used so far by each thruster that has a limit, N·s
  private stood = { step: -1, n: 0 }; // how many bodies touched something, and in which step that was counted
  events: SimEvent[] = [];
  /** This step's thrust actions: body, world push direction (unit) and level, for the exhaust visual. */
  thrusts: { actionId: string; jointId: string; axis: number; dir: Vec3; u: number; at: Vec3 | null }[] = [];
  rays: { sensor: string; from: Vec3; to: Vec3; hit: boolean }[] = [];
  readonly bodies = new Map<string, RAPIER.RigidBody>();
  readonly envBodies = new Map<string, RAPIER.RigidBody>();
  readonly brain: Network | null;
  private joints = new Map<string, RAPIER.ImpulseJoint>();
  private restRel = new Map<string, Quat>();
  readonly agentColliders = new Set<number>();
  /** What each collider belongs to: an object, the ground, or a joint (id) of an agent. */
  readonly colliderOwner: Map<number, { kind: 'agent' | 'env' | 'ground'; id: string; agent?: string }> = new Map();
  readonly envColliders: { o: SceneObject; c: RAPIER.Collider }[] = [];
  private switched: { o: SceneObject; c: RAPIER.Collider }[] = []; // those that a time range or a key turns off
  private kinematic: { o: SceneObject; b: RAPIER.RigidBody }[] = [];
  readonly zones: ZoneRt[] = [];
  /** The other agents that take part. They act and sense in this world, but nothing they do is scored here. */
  readonly others: Sim[] = [];
  private acting: Sim[] = []; // those of them that are still there
  /** Every agent of the run, this one too, by id. */
  private readonly sims: Map<string, Sim> = new Map();
  /** Why an agent that should follow its saved brain stands still. */
  idle: string | null = null;
  /** Ids of objects and agents that were taken out of the scene. */
  readonly gone: Set<string> = new Set();
  /** Ids of the conditions and contacts that have been met. */
  readonly met = new Set<string>();
  private justMet = new Set<string>(); // in this step: what comes after them counts from the next one on
  private readonly judge: Judge | null = null;
  readonly air: AirField | null;
  private boxFloor: RAPIER.Collider | null = null; // the finite floor, until extendFloor replaces its shape
  private eq!: RAPIER.EventQueue;
  private r: Rng;
  private readonly seed: number;
  readonly spawnP: Vec3;
  private totalMass = 0;
  private smoothed: number[] = [];
  private held: { last: number; vals: number[] }[] = [];
  private prevDist = new Map<string, number>();
  readonly prevArc = new Map<string, number>();
  private script: ReturnType<typeof scriptOf> = null;
  private lastJump = -1;
  private wasActive = new Map<string, boolean>();
  private prevAction = new Map<string, number>();
  /** Pairs of colliders in contact: per body and object, and per object. */
  private bodyPairs = new Map<string, number>(); readonly objectPairs = new Map<string, number>();
  private spans = new Map<string, { on: boolean; end: number }>();
  /** Scene objects that something points at: where they stand, and the middle of their shape. */
  private places = new Map<string, { tf: WorldTf; mid: Vec3 }>();
  /** What each reference means as long as nothing is taken out, and the colliders of it. */
  private refs = new Map<Ref, Thing[] | null>(); private parts = new Map<Ref | null, RAPIER.Collider[]>();
  /** How much each object with `vary` differs in this attempt; and where that puts what physics does not move. */
  private drawn = new Map<string, { move: Vec3; turn: Quat; mass: number; friction: number }>(); private shifted = new Map<string, WorldTf>();
  private posed = new Map<string, { p: Vec3; q: Quat }>();
  private thresholdsHit = new Set<number>();
  private torqueJoints = new Set<string>();
  private inertia = new Map<string, number>();
  private speedJoints = new Set<string>();
  /** Test mode: raw action outputs (-1..1) set by the user instead of the brain. */
  manualActions: number[] | null = null;
  /** Motion test: joint id → target per axis (degrees, metres for sliders), overriding brain and timeline for that joint. */
  manualJoints: Record<string, number[]> | null = null;

  constructor(readonly project: Project, agentId: string | null, genome: Genome | null, opts: SimOptions = {}) {
    const a = agentId ? project.agents.find(x => x.id === agentId) : project.agents[0];
    if (!a) throw new Error('No agent exists in this project.');
    const h = this.host = opts.host ?? this, seed = this.seed = opts.seed ?? project.settings.seed;
    this.agent = a; this.names = h === this ? payNames(project) : h.names;
    this.r = rng(seed);
    this.dt = 1 / project.settings.physicsHz;
    this.T = opts.episodeSeconds ?? project.training.episodeSeconds;
    if (h === this) {
      this.world = new RAPIER.World({ x: 0, y: -project.settings.gravity, z: 0 });
      this.world.timestep = this.dt;
      this.world.integrationParameters.numSolverIterations = Math.max(1, project.settings.solverIterations);
      // Passes within each solver iteration. With 1, legs under load went 40 degrees and more past their limits; with 24 the
      // walking and flying templates stay within about 6. Training takes about half as long again; more iterations or
      // smaller steps cost more for the same hold.
      this.world.integrationParameters.numInternalPgsIterations = 24;
      this.eq = new RAPIER.EventQueue(true);
      this.buildEnvironment();
      this.air = airField(project, this.zones, seed);
    } else {
      this.world = h.world; this.air = h.air; this.zones = h.zones; this.gone = h.gone; this.sims = h.sims;
      this.colliderOwner = h.colliderOwner; this.envColliders = h.envColliders;
    }
    this.sims.set(a.id, this);
    const j = opts.jitter ?? a.spawn.jitter;
    this.spawnP = [a.spawn.p[0] + (j ? this.r.range(-j, j) : 0), a.spawn.p[1], a.spawn.p[2] + (j ? this.r.range(-j, j) : 0)];
    this.buildAgent(j ? this.r.range(-j, j) * 20 : 0, opts.layer ?? AGENT_LAYER);
    this.sensorLabels = sensorLabels(a);
    this.actionLabels = actionLabels(a);
    this.brain = genome ? new Network(genome) : null;
    if (this.brain && (this.brain.inputCount !== this.sensorLabels.length || this.brain.outputCount !== this.actionLabels.length))
      throw new Error(`The brain has ${this.brain.inputCount} inputs/${this.brain.outputCount} outputs but the agent now has ${this.sensorLabels.length} sensor values/${this.actionLabels.length} actions. Retrain or reset the brain.`);
    if (!genome && (h === this || a.joins === 'formulas')) this.script = scriptOf(a);
    if (h !== this) return; // its host does the rest
    this.addOthers();
    this.judge = new Judge(this);
    this.world.timestep = 0; this.world.step(); this.world.timestep = this.dt; // builds the broad phase so first-frame raycasts work
    this.events.push({ kind: 'spawn', p: this.rootPos() });
    for (const s of this.sims.values()) s.readSensors();
  }

  // ---------------- construction ----------------

  /** Brings in the other agents. Those of one body share a layer and still meet each other; one with several bodies gets its own, because these pass through each other. */
  private addOthers() {
    const spare = spareLayers(this.project); let used = 0;
    for (const x of takingPart(this.project, this.agent)) {
      const b = x.joins === 'brain' ? x.savedBrain : null, bad = b && misfit(b, sensorLabels(x), actionLabels(x));
      // shortcut: when the layers run out (after 13 agents with several bodies, or fewer if objects are on many layers) the rest share one and pass through each other
      const layer = (x.joints.length > 1 ? spare[++used] ?? spare.at(-1) : spare[0]) ?? AGENT_LAYER - 1;
      const g = new Sim(this.project, x.id, bad?.fatal ? null : b, { seed: this.seed + 7717 * (this.project.agents.indexOf(x) + 1), episodeSeconds: this.T, host: this, layer });
      if (x.joins === 'brain' && !g.brain) g.idle = bad?.text ?? 'it has no saved brain.';
      this.others.push(g);
    }
    this.acting = [...this.others];
  }

  private buildEnvironment() {
    const p = this.project, spare = (takingPart(p, this.agent).length ? spareLayers(p) : []).reduce((m, l) => m | (1 << l), 0);
    const maskOf = (m: number) => (m & (1 << AGENT_LAYER) ? m | spare : m & ~spare); // what meets agents meets the others too
    const isMeasured = p.rewards.some(r => r.enabled && r.jointId && (r.jointId.startsWith('team:') || findObject(p, r.jointId)));
    if (p.settings.ground) {
      const g = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
      const c = this.world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setFriction(p.settings.groundFriction).setCollisionGroups(groups(0, 0xffff)), g);
      this.colliderOwner.set(c.handle, { kind: 'ground', id: 'ground' }); this.boxFloor = c;
    }
    for (const o of p.objects) {
      if (o.type === 'zone' && o.zone) { this.zones.push({ o, tf: this.tfOf(o), inside: false, touched: false, done: false }); continue; }
      if (o.type !== 'mesh' || !o.mesh || o.physics.body === 'none' || o.physics.collider === 'none' || !isShown(p, o)) continue;
      const tf = this.tfOf(o), ph = o.physics, d = this.differs(o);
      const desc = ph.body === 'dynamic' ? RAPIER.RigidBodyDesc.dynamic() : ph.body === 'kinematic' ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.fixed();
      desc.setTranslation(...tf.p).setRotation({ x: tf.q[0], y: tf.q[1], z: tf.q[2], w: tf.q[3] }).setLinearDamping(ph.damping).setAngularDamping(ph.damping);
      const b = this.world.createRigidBody(desc);
      let cds: RAPIER.ColliderDesc[];
      const unusable = () => new Error(`“${o.name}” has no shape that physics can use. Give it a size and scale above 0, or set its collider to none.`);
      if (!tf.s.every(k => k && Number.isFinite(k)) || !o.mesh.V.every(v => v.every(Number.isFinite))) throw unusable();
      try { cds = Sim.envColliders(o, tf.s); } catch { throw unusable(); }
      if (cds.some(cd => !cd)) throw unusable();
      const made: RAPIER.Collider[] = [];
      for (const cd of cds) {
      cd.setFriction(ph.friction * d.friction).setRestitution(ph.restitution).setCollisionGroups(groups(ph.layer, maskOf(ph.mask)));
      if (ph.body === 'dynamic' && cds.length === 1) cd.setMass(Math.max(0.01, ph.mass * d.mass));
      if (ph.body === 'kinematic' && isMeasured) cd.setActiveCollisionTypes(KEYED); // otherwise two things that no force moves never touch
      let c: RAPIER.Collider; try { c = this.world.createCollider(cd, b); } catch { throw unusable(); }
      this.colliderOwner.set(c.handle, { kind: 'env', id: o.id });
      this.envColliders.push({ o, c }); made.push(c);
      }
      if (ph.body === 'dynamic' && made.length > 1) { const all = made.reduce((m, c) => m + c.volume(), 0); for (const c of made) c.setMass((Math.max(0.01, ph.mass * d.mass) * c.volume()) / all); }
      if (ph.body !== 'static') this.envBodies.set(o.id, b);
      if (ph.body === 'kinematic') this.kinematic.push({ o, b });
    }
    this.switched = this.envColliders.filter(({ o }) => o.rangeId || p.animation.tracks.some(t => t.target === `obj:${o.id}:active`));
    for (const top of p.objects) if (top.vary) for (const o of branch(p, top)) if (!this.envBodies.has(o.id)) this.shifted.set(o.id, this.tfOf(o));
  }

  /** What `vary` makes of an object in this attempt. It depends only on the seed and on the object's name (and which one of that name it is). */
  private differs(o: SceneObject) {
    const v = o.vary; if (!v) return SAME;
    let d = this.drawn.get(o.id); if (d) return d;
    const name = o.name + this.project.objects.filter(x => x.name === o.name).indexOf(o);
    const r = rng([...name].reduce((h, c) => Math.imul(h ^ c.codePointAt(0)!, 16777619), this.seed ^ 0x811c9dc5)), by = (k = 0) => r.range(-k, k);
    d = { move: [by(v.move?.[0]), by(v.move?.[1]), by(v.move?.[2])], turn: v.tumble ? anyWay(r) : quat.axisAngle([0, 1, 0], by(v.turn) * DEG), mass: 1 + by(v.mass), friction: Math.max(0, 1 + by(v.friction)) };
    this.drawn.set(o.id, d); return d;
  }

  /** What an object collides with: one collider, or one for every piece of a shape with a hollow. */
  static envColliders(o: SceneObject, s: Vec3): RAPIER.ColliderDesc[] {
    const pieces = o.physics.collider === 'auto' ? convexPieces(o) : null, one = pieces ? null : Sim.envCollider(o, s);
    return pieces ? pieces.map(P => RAPIER.ColliderDesc.convexHull(new Float32Array(P.flatMap(v => v.map((x, i) => x * s[i]))))!) : one ? [one] : [];
  }
  static envCollider(o: SceneObject, s: Vec3): RAPIER.ColliderDesc | null {
    const m = o.mesh!, pr = o.primitive, col = o.physics.collider;
    const uniform = Math.abs(s[0] - s[1]) < 1e-6 && Math.abs(s[1] - s[2]) < 1e-6;
    const pts = new Float32Array(m.V.flatMap(v => [v[0] * s[0], v[1] * s[1], v[2] * s[2]]));
    if (!m.V.length) return null;
    const bb = boundsOf(m.V.map(v => [v[0] * s[0], v[1] * s[1], v[2] * s[2]] as Vec3));
    if (col === 'box') return RAPIER.ColliderDesc.cuboid(...(v3.mul(bb.size, 0.5).map(x => Math.max(x, 0.005)) as Vec3)).setTranslation(...bb.center);
    if (col === 'sphere') return RAPIER.ColliderDesc.ball(Math.max(...bb.size) / 2).setTranslation(...bb.center);
    if (col === 'auto' && pr) {
      const [w, h, d] = pr.size;
      if (pr.kind === 'cube' || pr.kind === 'roundedBox') return RAPIER.ColliderDesc.cuboid((w * s[0]) / 2, (h * s[1]) / 2, (d * s[2]) / 2);
      if (pr.kind === 'plane') return RAPIER.ColliderDesc.cuboid((w * s[0]) / 2, 0.01, (d * s[2]) / 2);
      if (uniform && pr.kind === 'sphere' && Math.abs(h - w) < 1e-6) return RAPIER.ColliderDesc.ball((w * s[0]) / 2);
      if (Math.abs(s[0] - s[2]) < 1e-6) {
        const r = (w * s[0]) / 2, hh = (h * s[1]) / 2;
        if (pr.kind === 'cylinder') return RAPIER.ColliderDesc.cylinder(hh, r);
        if (pr.kind === 'cone') return RAPIER.ColliderDesc.cone(hh, r);
        if (pr.kind === 'capsule') return RAPIER.ColliderDesc.capsule(Math.max(0.001, hh - r), r);
      }
    }
    if (col === 'mesh' || (col === 'auto' && o.physics.body === 'static' && m.F.length)) {
      const tris = triangulate(m);
      if (tris.length) return RAPIER.ColliderDesc.trimesh(pts, new Uint32Array(tris.flatMap(t => [t[0], t[1], t[2]])));
    }
    return RAPIER.ColliderDesc.convexHull(pts) ?? RAPIER.ColliderDesc.cuboid(...(v3.mul(bb.size, 0.5).map(x => Math.max(x, 0.005)) as Vec3));
  }

  private buildAgent(yawDeg: number, layer: number) {
    const a = this.agent, own = groups(layer, layer !== AGENT_LAYER && a.joints.length === 1 ? 0xffff : 0xffff & ~(1 << layer));
    const r0 = quat.mul(quat.axisAngle([0, 1, 0], yawDeg * DEG), quat.fromEulerDeg(a.spawn.r));
    const fk = new Map<string, { p: Vec3; q: Quat }>();
    for (const j of ordered(a)) {
      const { p, q } = j.parentId ? childTransform(j, jointById(a, j.parentId)!, fk.get(j.parentId)!) : { p: this.spawnP, q: r0 };
      fk.set(j.id, { p, q });
      const desc = (!j.parentId && a.rootFixed ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
        .setTranslation(...p).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }).setLinearDamping(0.05).setAngularDamping(0.2).setCanSleep(false); // sleeping freezes joints short of their motor targets
      const b = this.world.createRigidBody(desc);
      this.bodies.set(j.id, b);
      const parts = a.parts.filter(pt => pt.jointId === j.id);
      const descs = parts.length ? parts.map(Sim.partCollider) : [Sim.defaultCollider(a, j)];
      for (const cd of descs) {
        cd.setCollisionGroups(own).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
        const c = this.world.createCollider(cd, b);
        this.agentColliders.add(c.handle);
        this.colliderOwner.set(c.handle, { kind: 'agent', id: j.id, agent: a.id });
      }
      this.totalMass += b.mass();
      if (!j.parentId) continue;
      const pb = this.bodies.get(j.parentId)!, par = fk.get(j.parentId)!, pj = jointById(a, j.parentId)!;
      const rel = quat.mul(quat.inv(par.q), q);
      this.restRel.set(j.id, rel);
      // anchors in each body's local frame: the pivot for hinge/ball, the child node for slider and fixed joints
      const c = j.kind === 'slider' ? j.position : (j.pivot ?? j.position), a1 = vec(v3.sub(c, pj.position)), a2 = vec(v3.sub(c, j.position));
      let jd: RAPIER.JointData;
      if (j.controlMode === 'stiff') jd = RAPIER.JointData.fixed(vec(quat.rotate(quat.inv(par.q), v3.sub(p, par.p))), qrot(rel), vec([0, 0, 0]), qrot(quat.id()));
      else if (j.kind === 'ball') jd = RAPIER.JointData.spherical(a1, a2);
      else if (j.kind === 'slider') jd = RAPIER.JointData.prismatic(a1, a2, vec(v3.norm(j.axis)));
      else jd = RAPIER.JointData.revolute(a1, a2, vec(v3.norm(j.axis)));
      const ij = this.world.createImpulseJoint(jd, pb, b, true);
      // Rapier 0.21 returns spherical joints as its generic class, which lacks the per-axis motor methods; the spherical class's only use the handle
      if (j.kind === 'ball' && j.controlMode !== 'stiff') Object.setPrototypeOf(ij, RAPIER.SphericalImpulseJoint.prototype);
      ij.setContactsEnabled(false);
      if (j.controlMode !== 'stiff') {
        if (j.kind === 'ball') for (const ax of BALL_AXES) {
          (ij as RAPIER.SphericalImpulseJoint).configureMotorModel(ax, RAPIER.MotorModel.ForceBased);
          // the library limits each axis of a ball joint, but only offers it for joints with one axis
          if (j.minAngle > -180 || j.maxAngle < 180) (ij as unknown as { rawSet: { jointSetLimits: (handle: number, axis: number, min: number, max: number) => void } }).rawSet.jointSetLimits(ij.handle, ax, Math.max(-180, j.minAngle) * DEG, Math.min(180, j.maxAngle) * DEG);
        }
        else {
          const uj = ij as RAPIER.UnitImpulseJoint;
          if (j.kind === 'slider') uj.setLimits(j.minAngle, j.maxAngle);
          else if (j.minAngle > -180 || j.maxAngle < 180) uj.setLimits(j.minAngle * DEG, j.maxAngle * DEG); // ±180 or wider = free spinning (wheels)
          uj.configureMotorModel(RAPIER.MotorModel.ForceBased);
        }
      }
      this.joints.set(j.id, ij);
    }
    // Rapier's acceleration-based motors use the child's inertia about its own centre of mass, which makes
    // long limbs far too weak. Scale force-based gains by the subtree's inertia about the hinge instead, so
    // motorStrength means "acceleration per radian of error" whatever the limb size.
    // Sliders use the subtree's mass instead, so motorStrength is "acceleration per metre of error".
    // shortcut: gains use the inertia of the built pose, so poses that swing a lot of mass out respond slower; recompute per step if that matters
    for (const j of a.joints) {
      if (!j.parentId || j.controlMode === 'stiff') continue;
      const sub = [j.id, ...descendants(a, j.id)].map(id => this.bodies.get(id)!), pq = this.bodyQuat(j.parentId);
      const anchor = j.kind === 'slider' ? this.bodyPos(j.id) : v3.add(this.bodyPos(j.id), quat.rotate(this.bodyQuat(j.id), v3.sub(j.pivot ?? j.position, j.position)));
      const Is = Array.from({ length: dofCount(j) }, (_, d) => {
        const axis = quat.rotate(pq, dofAxis(j, d));
        let I = 0;
        for (const b of sub) {
          if (j.kind === 'slider') { I += b.mass(); continue; }
          const pf = b.principalInertiaLocalFrame(), pi = b.principalInertia(), r0 = b.rotation(), fq = quat.mul([r0.x, r0.y, r0.z, r0.w], [pf.x, pf.y, pf.z, pf.w]);
          I += pi.x * v3.dot(quat.rotate(fq, [1, 0, 0]), axis) ** 2 + pi.y * v3.dot(quat.rotate(fq, [0, 1, 0]), axis) ** 2 + pi.z * v3.dot(quat.rotate(fq, [0, 0, 1]), axis) ** 2;
          const c = b.worldCom(), r = v3.sub([c.x, c.y, c.z], anchor), along = v3.dot(r, axis);
          I += b.mass() * Math.max(0, v3.dot(r, r) - along * along);
        }
        return Math.max(1e-4, I);
      });
      // A limb has almost no inertia about its own length, so a ball joint's twist gain would be too weak to hold once
      // anything below it bends: give each of its axes at least the average.
      if (j.kind === 'ball') { const avg = (Is[0] + Is[1] + Is[2]) / 3; for (let d = 0; d < 3; d++) Is[d] = Math.max(Is[d], avg); }
      Is.forEach((I, d) => {
        this.inertia.set(j.id + ':' + d, I);
        if (j.controlMode === 'free') this.motorVelocity(j, d, 0, j.damping * 0.02 * I);
        else this.drive(j, d, restOf(j));
      });
    }
  }

  /** Position-servo one axis of a joint to target (degrees, metres for sliders). */
  private drive(j: JointDef, dof: number, target: number) {
    const ij = this.joints.get(j.id), I = this.inertia.get(j.id + ':' + dof) ?? 1, x = j.kind === 'slider' ? target : target * DEG;
    if (j.kind === 'ball') (ij as RAPIER.SphericalImpulseJoint).configureMotorPosition(BALL_AXES[dof], x, j.motorStrength * I, j.damping * I);
    else (ij as RAPIER.UnitImpulseJoint).configureMotorPosition(x, j.motorStrength * I, j.damping * I);
  }
  private motorVelocity(j: JointDef, dof: number, vel: number, gain: number) {
    const ij = this.joints.get(j.id), factor = Math.max(gain, 1e-6); // the library takes a motor with no gain at all for a rigid lock
    if (j.kind === 'ball') (ij as RAPIER.SphericalImpulseJoint).configureMotorVelocity(BALL_AXES[dof], vel, factor);
    else (ij as RAPIER.UnitImpulseJoint).configureMotorVelocity(vel, factor);
  }

  static partCollider(pt: BodyPart): RAPIER.ColliderDesc {
    const [x, y, z] = pt.size;
    let cd: RAPIER.ColliderDesc;
    if (pt.shape === 'box') cd = RAPIER.ColliderDesc.cuboid(x / 2, y / 2, z / 2);
    else if (pt.shape === 'sphere') cd = RAPIER.ColliderDesc.ball(x / 2);
    else if (pt.shape === 'capsule') cd = RAPIER.ColliderDesc.capsule(Math.max(0.001, y / 2 - x / 2), x / 2);
    else if (pt.shape === 'cylinder') cd = RAPIER.ColliderDesc.cylinder(y / 2, x / 2);
    else cd = (pt.mesh && RAPIER.ColliderDesc.convexHull(new Float32Array(pt.mesh.V.flat()))) || RAPIER.ColliderDesc.ball(0.05);
    const q = quat.fromEulerDeg(pt.rotation);
    return cd.setTranslation(...pt.offset).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }).setDensity(Math.max(0.01, pt.density) * 1000).setFriction(pt.friction);
  }

  static defaultCollider(a: AgentDef, j: JointDef): RAPIER.ColliderDesc {
    const kids = childrenOf(a, j.id);
    if (kids.length === 1) {
      const d = v3.sub(kids[0].position, j.position), L = v3.len(d);
      if (L > 1e-4) {
        const r = Math.min(0.07, L * 0.18), dir = v3.norm(d), ax = v3.cross([0, 1, 0], dir), ang = Math.acos(clamp(dir[1], -1, 1));
        const q = v3.len(ax) < 1e-6 ? (dir[1] > 0 ? quat.id() : quat.axisAngle([1, 0, 0], Math.PI)) : quat.axisAngle(ax, ang);
        const cd = RAPIER.ColliderDesc.capsule(Math.max(0.001, L * 0.45 - r), r).setTranslation(...v3.mul(d, 0.5)).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] });
        return cd.setMass(Math.max(0.05, j.mass)).setFriction(j.friction);
      }
    }
    return RAPIER.ColliderDesc.ball(j.parentId ? 0.06 : 0.1).setMass(Math.max(0.05, j.mass)).setFriction(j.friction);
  }

  // ---------------- queries ----------------

  private root?: string; // asked for many times in every step
  rootId() { return (this.root ??= ordered(this.agent)[0].id); }
  rootBody() { return this.bodies.get(this.rootId())!; }
  rootPos(): Vec3 { const t = this.rootBody().translation(); return [t.x, t.y, t.z]; }
  /** The body that is meant by a joint of this agent, by an object, or by an agent (its root). */
  bodyOf(id: Ref | null): RAPIER.RigidBody | null {
    const own = this.bodies.get(id ?? this.rootId()); if (own) return own;
    const x = this.nearest(id, this.rootPos()), s = x && this.sims.get(x.id);
    return s ? s.rootBody() : (x && this.collidersOf(x.id)[0]?.parent()) ?? null;
  }
  bodyPos(id: Ref | null): Vec3 { const t = (this.bodyOf(id) ?? this.rootBody()).translation(); return [t.x, t.y, t.z]; }
  bodyQuat(id: Ref | null): Quat { const r = (this.bodyOf(id) ?? this.rootBody()).rotation(); return [r.x, r.y, r.z, r.w]; }
  bodyVel(id: Ref | null): Vec3 { const v = (this.bodyOf(id) ?? this.rootBody()).linvel(); return [v.x, v.y, v.z]; }
  bodySpin(id: Ref | null): Vec3 { const w = (this.bodyOf(id) ?? this.rootBody()).angvel(); return [w.x, w.y, w.z]; }
  frame(t = this.t) { return frameAt(this.project.animation, t); }
  /** Current coordinate of one axis of a joint (degrees, metres for sliders), from body transforms. */
  jointAngle(id: string, dof = 0): number {
    const j = jointById(this.agent, id); if (!j || !j.parentId) return 0;
    const pq = this.bodyQuat(j.parentId), rel = quat.mul(quat.inv(pq), this.bodyQuat(id));
    if (j.kind === 'ball') return ballAngles(rel)[dof] ?? 0;
    if (j.kind === 'slider') {
      const pj = jointById(this.agent, j.parentId)!;
      return v3.dot(v3.sub(quat.rotate(quat.inv(pq), v3.sub(this.bodyPos(id), this.bodyPos(j.parentId))), v3.sub(j.position, pj.position)), v3.norm(j.axis));
    }
    const rest = this.restRel.get(id)!;
    return j.restAngle + quat.twist(quat.mul(quat.inv(rest), rel), v3.norm(j.axis)) / DEG;
  }
  /** Rate of one joint axis (rad/s, m/s for sliders). */
  jointVelocity(id: string, dof = 0): number {
    const j = jointById(this.agent, id); if (!j || !j.parentId) return 0;
    const pb = this.bodies.get(j.parentId)!, w1 = pb.angvel(), ax = quat.rotate(this.bodyQuat(j.parentId), dofAxis(j, dof));
    if (j.kind === 'slider') {
      const v1 = pb.linvel(), r = v3.sub(this.bodyPos(id), this.bodyPos(j.parentId)), vp = v3.add([v1.x, v1.y, v1.z], v3.cross([w1.x, w1.y, w1.z], r));
      return v3.dot(v3.sub(this.bodyVel(id), vp), ax);
    }
    const w2 = this.bodies.get(id)!.angvel();
    return v3.dot([w2.x - w1.x, w2.y - w1.y, w2.z - w1.z], ax);
  }
  transforms(): Map<string, { p: Vec3; q: Quat }> {
    const out = new Map<string, { p: Vec3; q: Quat }>();
    for (const [id, b] of this.bodies) { const t = b.translation(), r = b.rotation(); out.set(id, { p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w] }); }
    return out;
  }
  /** Where the objects are that do not simply stand where the project says. One that has not moved keeps its pose object, which saves a long recording most of its memory. */
  envTransforms(): Map<string, { p: Vec3; q: Quat }> {
    const out = new Map<string, { p: Vec3; q: Quat }>(), frame = this.frame();
    for (const [id, tf] of this.shifted) out.set(id, this.keyed(findObject(this.project, id)!, frame) ?? tf);
    for (const [id, b] of this.envBodies) {
      const t = b.translation(), r = b.rotation(); let at = this.posed.get(id);
      if (!at || at.p[0] !== t.x || at.p[1] !== t.y || at.p[2] !== t.z || at.q[0] !== r.x || at.q[1] !== r.y || at.q[2] !== r.z || at.q[3] !== r.w) this.posed.set(id, (at = { p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w] }));
      out.set(id, at);
    }
    return out;
  }

  /** What a reference means: an object, a zone, an agent, or every member of a team, without what was taken out. null: nothing in the project has that id. */
  named(ref: Ref | null): Thing[] | null {
    if (!ref) return null;
    let l = this.refs.get(ref);
    if (l === undefined) {
      const p = this.project, team = ref.startsWith('team:') ? ref.slice(5) : null, there = [...p.objects.filter(o => team === null || isShown(p, o)), ...p.agents.filter(a => this.sims.has(a.id))];
      l = there.filter(x => (team === null ? x.id === ref : x.team === team) && !this.gone.has(x.id));
      if (!l.length && team === null && !this.gone.has(ref) && !p.agents.some(a => a.id === ref)) l = null;
      this.refs.set(ref, l);
    }
    return l;
  }
  /** Which of the things a reference means is nearest to a point. An agent does not count itself to its team here. */
  private nearest(ref: Ref | null, from: Vec3): Thing | null {
    const l = this.named(ref)?.filter(x => x !== this.agent || x.id === ref) ?? []; if (l.length < 2) return l[0] ?? null;
    return l.map(x => ({ x, d: v3.dist(this.placeOf(x), from) })).reduce((a, b) => (b.d < a.d ? b : a)).x;
  }
  /** The colliders of what a reference means, or of a joint of this agent; null: of this agent. */
  private collidersOf(ref: Ref | null): RAPIER.Collider[] {
    let l = this.parts.get(ref);
    if (!l) {
      const of = (b: RAPIER.RigidBody) => Array.from({ length: b.numColliders() }, (_, i) => b.collider(i)), all = (s: Sim) => [...s.bodies.values()].flatMap(of), b = ref === null ? null : this.bodies.get(ref);
      l = ref === null ? all(this) : b ? of(b) : (this.named(ref) ?? []).flatMap(x => { const s = this.sims.get(x.id); return s ? all(s) : this.envColliders.filter(e => e.o === x).map(e => e.c); });
      this.parts.set(ref, l);
    }
    return l;
  }
  /** Calls back for every collider that touches one of `who` (null: this agent) and belongs to `what` (null: anything, the ground too). */
  private eachTouch(who: Ref | null, what: Ref | null, f: (c: RAPIER.Collider, c2: RAPIER.Collider, on: string) => void) {
    for (const c of this.collidersOf(who)) this.world.contactPairsWith(c, c2 => {
      const o = this.colliderOwner.get(c2.handle); if (!o) return;
      const on = o.agent ?? o.id;
      if (what === null || what === o.id || this.named(what)?.some(x => x.id === on)) f(c, c2, on);
    });
  }
  /** Calls back for every point where two colliders press on each other. */
  private eachPoint(c: RAPIER.Collider, c2: RAPIER.Collider, f: (p: Vec3) => void) {
    // the library keeps the solver's contacts to itself when one side is a triangle mesh: then what is as good as touching counts
    const mesh = [c, c2].some(x => x.shapeType() === RAPIER.ShapeType.TriMesh);
    this.world.contactPair(c, c2, (m, flipped) => {
      if (!mesh) { for (let k = 0; k < m.numSolverContacts(); k++) { const q = m.solverContactPoint(k); if (q) f([q.x, q.y, q.z]); } return; }
      for (let k = 0; k < m.numContacts(); k++) {
        const l = m.contactDist(k) < 0.005 ? (flipped ? m.localContactPoint2(k) : m.localContactPoint1(k)) : null, t = c.translation(), r = c.rotation();
        if (l) f(v3.add([t.x, t.y, t.z], quat.rotate([r.x, r.y, r.z, r.w], [l.x, l.y, l.z])));
      }
    });
  }
  /** Whether `who` touches `what`; for null see eachTouch. */
  touches(who: Ref | null, what: Ref | null): boolean {
    let hit = false;
    this.eachTouch(who, what, (c, c2) => { if (!hit) this.eachPoint(c, c2, () => { hit = true; }); });
    return hit;
  }
  /** The points where `who` touches `what`; `on`: the object or agent that is touched there, or 'ground'; `by`: the joint or object that touches it. */
  touching(who: Ref | null, what: Ref | null): { p: Vec3; on: string; by: string }[] {
    const out: { p: Vec3; on: string; by: string }[] = [];
    this.eachTouch(who, what, (c, c2, on) => this.eachPoint(c, c2, p => out.push({ p, on, by: this.colliderOwner.get(c.handle)!.id })));
    return out;
  }
  /** The points where a body touches the scene, and what is there. */
  contacts(id: string) { return this.touching(id, null); }
  touchingEnv(id: string): boolean {
    const b = this.bodies.get(id) ?? (this.named(id) ? this.bodyOf(id) : null); if (!b) return false;
    let hit = false;
    for (let i = 0; i < b.numColliders() && !hit; i++) {
      const c = b.collider(i);
      this.world.contactPairsWith(c, c2 => {
        if (hit || this.agentColliders.has(c2.handle)) return;
        this.world.contactPair(c, c2, man => { if (man.numContacts() > 0) hit = true; });
      });
    }
    return hit;
  }

  /** Takes an object with everything inside it, or another agent, out of the scene until the attempt ends. */
  remove(id: string) {
    const s = this.sims.get(id), o = findObject(this.project, id), ids = new Set(o ? branch(this.project, o).map(x => x.id) : [id]);
    if (s === this || (!s && !o) || this.gone.has(id)) return;
    for (const rr of this.project.rewards) if (this.named(rr.targetId)?.some(x => ids.has(x.id))) { this.prevDist.delete(rr.id); this.judge!.skip(rr.id); } // the way to another target is no loss
    for (const b of s ? s.bodies.values() : this.envColliders.filter(e => ids.has(e.o.id)).map(e => e.c.parent()!)) b.setEnabled(false);
    for (const x of ids) this.gone.add(x);
    const stays = (e: { o: SceneObject }) => !ids.has(e.o.id), keep = <T extends { o: SceneObject }>(l: T[]) => { l.splice(0, l.length, ...l.filter(stays)); };
    keep(this.envColliders); keep(this.switched); keep(this.zones);
    this.acting = this.acting.filter(g => g !== s);
    for (const a of this.sims.values()) {
      a.refs.clear(); a.parts.clear();
      for (const x of ids) { a.objectPairs.delete(x); for (const k of a.bodyPairs.keys()) if (k.endsWith('|' + x)) a.bodyPairs.delete(k); }
    }
  }
  /** Where an object starts in this attempt, or would stand with another transform of its own. */
  private tfOf(o: SceneObject, own?: { p: Vec3; r: Vec3 }): WorldTf {
    return worldTransform(this.project, o, own, (x, w) => { if (!x.vary) return w; const d = this.differs(x); return { p: v3.add(w.p, d.move), q: quat.mul(d.turn, w.q), s: w.s }; });
  }
  /** Where the keys on the timeline put an object; null without any. */
  private keyed(o: SceneObject, frame: number): WorldTf | null {
    const p = trackValue(this.project.animation, `obj:${o.id}:position`, frame), r = trackValue(this.project.animation, `obj:${o.id}:rotation`, frame);
    return p || r ? this.tfOf(o, { p: (p as Vec3) ?? o.transform.p, r: (r as Vec3) ?? o.transform.r }) : null;
  }
  private zoneActive(o: SceneObject) { return activeAt(this.project, o, this.frame()); }
  /** Where an object starts, and the middle of its shape in its own coordinates. */
  placed(o: SceneObject) {
    let at = this.places.get(o.id);
    if (!at) this.places.set(o.id, (at = { tf: this.tfOf(o), mid: o.type === 'mesh' && o.mesh?.V.length ? boundsOf(o.mesh.V).center : [0, 0, 0] }));
    return at;
  }
  /** The middle of a scene object as it is now, a moving one where physics has it; for an agent, its root. */
  placeOf(x: Thing): Vec3 {
    const s = this.sims.get(x.id), o = x as SceneObject; if (s) return s.rootPos();
    const at = this.host.placed(o); if (o.zone) return zoneCenter(o.zone, at.tf);
    const b = this.host.envBodies.get(o.id); if (!b) return toWorld(at.tf, at.mid);
    const t = b.translation(), r = b.rotation();
    return toWorld({ p: [t.x, t.y, t.z], q: [r.x, r.y, r.z, r.w], s: at.tf.s }, at.mid);
  }
  /** How something in the scene is turned now. */
  private turnOf(id: string): Quat {
    const s = this.sims.get(id), b = s ? s.rootBody() : this.host.envBodies.get(id), o = findObject(this.project, id);
    if (b) { const r = b.rotation(); return [r.x, r.y, r.z, r.w]; }
    return o ? this.host.placed(o).tf.q : quat.id();
  }
  /** How upright the least upright of what a reference means stands; NaN when it is not there. */
  leastUpright(ref: Ref | null) {
    const l = this.named(ref)?.map(x => x.id) ?? [this.target(ref)?.id].filter(x => x !== undefined);
    return l.length ? Math.min(...l.map(id => quat.rotate(this.turnOf(id), [0, 1, 0])[1])) : NaN;
  }
  /** The point on the surface of the chosen object or agent, or else of the nearest object, that is closest to p. */
  nearestPoint(ref: Ref | null, p: Vec3): Vec3 | null {
    const l = this.named(ref); let best: Vec3 | null = null, dist = Infinity;
    for (const c of l ? this.collidersOf(ref) : this.envColliders.map(e => e.c)) {
      if (!c.isEnabled() || this.agentColliders.has(c.handle)) continue;
      const q = c.projectPoint(vec(p), true)?.point, d = q ? Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2]) : Infinity;
      if (q && d < dist) { dist = d; best = [q.x, q.y, q.z]; }
    }
    const x = best ? null : this.nearest(ref, p); return best ?? (x && this.placeOf(x));
  }
  /** True when `on` begins, unless it was on a moment ago. */
  begins(key: string, on: boolean): boolean {
    let s = this.spans.get(key); if (!s) this.spans.set(key, (s = { on: false, end: -Infinity }));
    const starts = on && !s.on && this.t - s.end > AGAIN;
    if (s.on && !on) s.end = this.t;
    s.on = on; return starts;
  }
  targetPoint(ref: Ref | null, from?: Vec3): Vec3 | null { return this.target(ref, from)?.p ?? null; }
  /** What a reference means, and where that is now; of a team, the member nearest to `from` (the root of this agent). Without one: the nearest goal. */
  target(ref: Ref | null, from: Vec3 = this.rootPos()): { id: string; name: string; p: Vec3 } | null {
    if (this.named(ref)) { const x = this.nearest(ref, from); return x && { id: x.id, name: x.name, p: this.placeOf(x) }; }
    const goals = this.zones.filter(z => z.o.zone!.role === 'goal' || z.o.zone!.role === 'finish');
    if (!goals.length) return null;
    const p = this.rootPos();
    return goals.map(z => ({ id: z.o.id, name: z.o.name, p: zoneCenter(z.o.zone!, z.tf) })).sort((a, b) => v3.dist(a.p, p) - v3.dist(b.p, p))[0];
  }

  // ---------------- sensors ----------------

  private readSensors() {
    const a = this.agent, out: number[] = [];
    this.rays = [];
    a.sensors.filter(s => s.enabled).forEach((s, si) => {
      const hold = (this.held[si] ??= { last: -1e9, vals: [] });
      if (s.frequency > 0 && this.t - hold.last < 1 / s.frequency && hold.vals.length) { out.push(...hold.vals); if (s.type === 'raycast') this.castRays(s); return; }
      let v = this.sense(s);
      const n = this.air ? Math.hypot(s.noise, dustNoise(this.air, s.type, this.bodyPos(s.jointId), this.t)) : s.noise;
      if (n > 0) v = v.map(x => x + this.r.gauss() * n);
      hold.last = this.t; hold.vals = v;
      out.push(...v);
    });
    this.sensorValues = out;
  }

  private sense(s: SensorDef): number[] {
    const a = this.agent, nrm = s.normalize;
    const q = this.bodyQuat(s.jointId), p = this.bodyPos(s.jointId);
    const toAgent = (w: Vec3) => quat.rotate(quat.inv(this.bodyQuat(null)), w), own = (w: Vec3) => quat.rotate(quat.inv(q), w), scaled = (v: Vec3) => (nrm ? v.map(x => clamp(x / s.range, -1, 1)) : v);
    switch (s.type) {
      case 'position': { const d = v3.sub(p, this.spawnP); return nrm ? d.map(x => clamp(x / s.range, -1, 1)) : d; }
      case 'velocity': { const v = this.bodyVel(s.jointId); if (s.local) return scaled(own(v)); return nrm ? v.map(x => clamp(x / 5, -1, 1)) : v; }
      case 'rotation': return [...quat.rotate(q, [0, 1, 0]), ...quat.rotate(q, [1, 0, 0])];
      case 'angularVelocity': return scaled(own(this.bodySpin(s.jointId)));
      case 'airflow': return scaled(airflow(this, s.jointId));
      case 'relativeRotation': {
        const x = this.target(s.targetId, p); if (!x) return [0, 0, 0, 0, 0, 0];
        const q = this.turnOf(x.id), back = quat.inv(this.bodyQuat(s.jointId)); return [[0, 1, 0], [1, 0, 0]].flatMap(a => quat.rotate(back, quat.rotate(q, a as Vec3)));
      }
      case 'relativePosition': {
        const tp = this.targetPoint(s.targetId, p); if (!tp) return [0, 0, 0];
        const d = own(v3.sub(tp, p)); return nrm ? v3.mul(d, 1 / Math.max(s.range, v3.len(d))) : d;
      }
      case 'touch': return [this.touches(s.jointId, s.targetId) ? 1 : 0];
      case 'jointAngle': {
        const js = s.jointId ? a.joints.filter(j => j.id === s.jointId) : controllable(a);
        return jointDofs(js).map(({ j, dof }) => { const ang = this.jointAngle(j.id, dof); return nrm ? clamp(((ang - j.minAngle) / Math.max(1e-6, j.maxAngle - j.minAngle)) * 2 - 1, -1, 1) : ang; });
      }
      case 'jointVelocity': {
        const js = s.jointId ? a.joints.filter(j => j.id === s.jointId) : controllable(a);
        return jointDofs(js).map(({ j, dof }) => { const w = this.jointVelocity(j.id, dof); return nrm ? clamp(w / 10, -1, 1) : w; });
      }
      case 'raycast': return this.castRays(s);
      case 'targetDistance': case 'objectProximity': {
        const tp = s.type === 'targetDistance' ? this.targetPoint(s.targetId, p) : this.nearestPoint(s.targetId, p);
        if (!tp) return [nrm ? 1 : s.range, 0, 0];
        const d = v3.sub(tp, p), dist = s.height ? v3.len(d) : Math.hypot(d[0], d[2]), dl = toAgent(v3.norm([d[0], 0, d[2]]));
        return [nrm ? clamp(dist / s.range, 0, 1) : dist, dl[0], dl[2]];
      }
      case 'groundContact': {
        const js = s.jointId ? a.joints.filter(j => j.id === s.jointId) : leafJoints(a);
        return js.length ? js.map(j => (this.touchingEnv(j.id) ? 1 : 0)) : [this.touchingEnv(this.rootId()) ? 1 : 0];
      }
      case 'collision': return [[...this.objectPairs.values()].some(n => n > 0) ? 1 : 0];
      case 'boundaryProximity': {
        let best = Infinity;
        for (const z of this.zones) if (z.o.zone!.role === 'boundary') best = Math.min(best, edgeDistance(z.o.zone!, z.tf, p));
        return [Number.isFinite(best) ? (nrm ? 1 - clamp(best / s.range, 0, 1) : best) : 0];
      }
      case 'propellant': return [this.propellantLeft()];
      case 'damage': return [this.damage];
      case 'timeRemaining': return [nrm ? 1 - this.t / this.T : this.T - this.t];
      case 'clock': { const ph = (2 * Math.PI * this.t) / Math.max(0.05, s.range); return [Math.sin(ph), Math.cos(ph)]; }
    }
    return [0];
  }

  private castRays(s: SensorDef): number[] {
    const q = this.bodyQuat(s.jointId), o = this.bodyPos(s.jointId), n = Math.max(1, s.resolution), out: number[] = [];
    for (let i = 0; i < n; i++) {
      const ang = n === 1 ? 0 : (-s.angle / 2 + (s.angle * i) / (n - 1)) * DEG;
      const d = v3.norm(quat.rotate(q, quat.rotate(quat.axisAngle([0, 1, 0], ang), s.direction)));
      const hit = this.world.castRay(new RAPIER.Ray(vec(o), vec(d)), s.range, true, undefined, undefined, undefined, undefined, c => !this.agentColliders.has(c.handle));
      const solid = hit ? hit.timeOfImpact : s.range, toi = this.air ? sight(this.air, o, solid, this.t, this.r) : solid;
      if (s.debug) this.rays.push({ sensor: s.id, from: o, to: v3.add(o, v3.mul(d, toi)), hit: !!hit || toi < solid });
      out.push(s.normalize ? 1 - toi / s.range : toi);
    }
    return out;
  }

  // ---------------- step ----------------

  /** Makes the floor infinite once the agent nears its edge. Not from the start: contacts on a half-space
   *  differ slightly from those on a box, which would change the scores of brains trained so far. */
  private extendFloor() {
    if (!this.boxFloor) return;
    const [x, , z] = this.rootPos();
    if (Math.max(Math.abs(x), Math.abs(z)) < 450) return;
    this.boxFloor.setShape(new RAPIER.HalfSpace(new RAPIER.Vector3(0, 1, 0)));
    this.boxFloor.setTranslationWrtParent({ x: 0, y: 0.5, z: 0 }); // the plane goes through the collider's centre: raise it to y = 0
    this.boxFloor = null;
  }

  step() {
    if (this.done) return;
    const frame = this.frame();
    this.justMet.clear();
    if (!this.act(frame)) return this.finish('Invalid action', false);
    for (const g of this.acting) g.act(frame);
    for (const { o, b } of this.kinematic) { const tf = this.keyed(o, frame); if (tf) { b.setNextKinematicTranslation(vec(tf.p)); b.setNextKinematicRotation(qrot(tf.q)); } } // follow their keys
    for (const { o, c } of this.switched) c.setEnabled(this.zoneActive(o));
    for (const s of [this, ...this.acting]) s.applyAero();
    if (this.air) pushAir(this, this.air);
    this.extendFloor();
    for (const s of [this, ...this.acting]) s.expect();
    this.world.step(this.eq);
    this.eq.drainCollisionEvents((h1, h2, started) => {
      const A = this.colliderOwner.get(h1), B = this.colliderOwner.get(h2);
      if (!A || !B) return;
      for (const [x, y] of [[A, B], [B, A]]) if (x.agent && y.kind !== 'ground') this.sims.get(x.agent)!.bump(x.id, y.agent ?? y.id, started);
    });
    // one bump per object, however many bodies touch it
    for (const [id, n] of this.objectPairs) if (this.begins('bump ' + id, n > 0)) { this.collisions++; this.addReward('collisionCount', 1); }
    this.t += this.dt; this.steps++;
    this.readSensors();
    this.evaluateZonesAndRewards(frame);
    for (const s of [this, ...this.acting]) s.takeHits();
    if (this.unstable()) return this.finish('Physics instability', false);
    for (const g of this.acting) { g.t = this.t; g.steps = this.steps; if (g.unstable()) this.remove(g.agent.id); else g.readSensors(); }
    if (!this.done) this.checkFailure();
    if (!this.done && this.t >= this.T - 1e-9) this.finish('Timed out', false, true);
  }

  private unstable() { return [...this.bodies.keys()].some(id => this.bodyPos(id).some(x => !Number.isFinite(x)) || v3.len(this.bodyVel(id)) > 200); }
  /** Two colliders, of a joint of this agent and of something else, began or ceased to touch. */
  private bump(jointId: string, on: string, started: boolean) {
    const count = (m: Map<string, number>, k: string) => { const n = Math.max(0, (m.get(k) ?? 0) + (started ? 1 : -1)); m.set(k, n); return n; };
    count(this.objectPairs, on);
    if (count(this.bodyPairs, jointId + '|' + on) === 1 && started) this.events.push({ kind: 'collision', p: this.bodyPos(jointId), targetId: on, jointId });
  }

  /** Lets the brain, or what stands in for it, move the bodies of this agent. False when its answer is no number. */
  private act(frame: number): boolean {
    const a = this.agent;
    this.events = []; this.thrusts = [];
    const raw: (number | undefined)[] = this.manualActions ?? this.brain?.forward(this.sensorValues) ?? this.script?.(this.sensorValues, this.t) ?? [];
    if (raw.some(x => x !== undefined && !Number.isFinite(x))) return false;
    // actions → joint targets
    const aiTarget = new Map<string, number>(), aiOffset = new Map<string, number>();
    this.actionValues = [];
    let stepEnergy = 0;
    for (const b of this.bodies.values()) b.resetForces(false), b.resetTorques(false); // these persist in Rapier; thrust adds them afresh each step
    a.actions.filter(x => x.enabled).forEach((act, k) => {
      let u = raw[k] ?? act.defaultValue; const dead = act.deadZone;
      if (dead) u = Math.sign(u) * Math.max(0, (Math.abs(u) - dead) / (1 - dead));
      if (act.invert) u = -u;
      u = act.min + ((u + 1) / 2) * (act.max - act.min);
      u *= act.scale;
      const sm = clamp(act.smoothing, 0, 0.95);
      u = this.smoothed[k] = (this.smoothed[k] ?? u) * sm + u * (1 - sm);
      this.actionValues.push(u);
      stepEnergy += u * u * this.dt;
      this.applyAction(act, u, aiTarget, aiOffset);
    });
    this.energy = stepEnergy;
    for (const j of a.joints) {
      const manual = this.manualJoints?.[j.id];
      if (!j.parentId || j.controlMode === 'stiff' || (j.controlMode === 'free' && !manual)) continue;
      const inRange = rangeActive(this.project, j.rangeId, frame);
      const anim = trackValue(this.project.animation, `joint:${a.id}:${j.id}:angle`, frame);
      const timelineOn = (j.controlMode === 'timeline' || j.controlMode === 'hybrid') && inRange;
      const was = this.wasActive.get(j.id);
      if (timelineOn && was === false) this.events.push({ kind: 'jointActive', p: this.bodyPos(j.id), jointId: j.id });
      this.wasActive.set(j.id, timelineOn);
      for (let d = 0; d < dofCount(j); d++) {
        const key = j.id + ':' + d, rest = restOf(j);
        if (this.torqueJoints.has(key) || this.speedJoints.has(key)) continue; // driven by torque/speed this step
        // Outside its time range a timeline/hybrid joint falls back to the AI (or its rest pose).
        let target: number;
        if (manual) target = manual[d] ?? rest;
        else if (!timelineOn) target = aiTarget.get(key) ?? rest;
        else if (j.controlMode === 'timeline') target = anim?.[d] ?? rest;
        else target = (anim?.[d] ?? rest) + (aiOffset.get(key) ?? 0);
        this.drive(j, d, clamp(target, j.minAngle, j.maxAngle));
      }
    }
    this.torqueJoints.clear(); this.speedJoints.clear();
    return true;
  }

  private applyAction(act: ActionDef, u: number, aiTarget: Map<string, number>, aiOffset: Map<string, number>) {
    const a = this.agent, root = this.rootBody(), dt = this.dt;
    const js = act.jointIds.map(id => jointById(a, id)).filter((j): j is JointDef => !!j && !!j.parentId);
    const toTarget = (j: JointDef, x: number) => j.minAngle + ((clamp(x, -1, 1) + 1) / 2) * (j.maxAngle - j.minAngle);
    const dof = (j: JointDef) => (j.kind === 'ball' ? clamp(Math.round(act.dof), 0, 2) : 0), key = (j: JointDef) => j.id + ':' + dof(j);
    if (this.damage && ['jointTorque', 'jointSpeed', 'moveForward', 'turn', 'thrust', 'suction'].includes(act.type)) u *= 1 - this.damage;
    switch (act.type) {
      case 'jointTarget': case 'flap':
        for (const j of js) { aiTarget.set(key(j), toTarget(j, u)); aiOffset.set(key(j), clamp(u, -1, 1) * (j.maxAngle - j.minAngle) / 4); }
        break;
      case 'extend': for (const j of js) aiTarget.set(key(j), restOf(j) + Math.max(0, u) * (j.maxAngle - restOf(j))); break;
      case 'retract': for (const j of js) aiTarget.set(key(j), restOf(j) + Math.max(0, u) * (j.minAngle - restOf(j))); break;
      case 'jointTorque':
        for (const j of js) {
          if (!this.joints.has(j.id) || j.controlMode === 'stiff') continue;
          this.motorVelocity(j, dof(j), 0, j.damping * 0.02 * (this.inertia.get(key(j)) ?? 1)); this.torqueJoints.add(key(j)); // only the joint's damping, as on a passive joint
          const ax = quat.rotate(this.bodyQuat(j.parentId), dofAxis(j, dof(j))), imp = v3.mul(ax, u * j.motorStrength * 0.5 * (this.inertia.get(key(j)) ?? 1) * dt);
          const child = this.bodies.get(j.id)!, parent = this.bodies.get(j.parentId!)!;
          if (j.kind === 'slider') { child.applyImpulse(vec(imp), true); parent.applyImpulse(vec(v3.mul(imp, -1)), true); } // force along the slide
          else { child.applyTorqueImpulse(vec(imp), true); parent.applyTorqueImpulse(vec(v3.mul(imp, -1)), true); }
        }
        break;
      case 'jointSpeed':
        for (const j of js) {
          if (!this.joints.has(j.id) || j.controlMode === 'stiff') continue;
          this.motorVelocity(j, dof(j), u * (j.kind === 'slider' ? 1 : 6), j.motorStrength * 0.25 * (this.inertia.get(key(j)) ?? 1)); this.speedJoints.add(key(j));
        }
        break;
      case 'moveForward': { const f = quat.rotate(this.bodyQuat(null), [1, 0, 0]); root.applyImpulse(vec(v3.mul([f[0], 0, f[2]], u * 10 * this.totalMass * dt)), true); break; }
      case 'turn': root.applyTorqueImpulse({ x: 0, y: u * 1.5 * this.totalMass * dt, z: 0 }, true); break;
      case 'jump':
        if (u > 0.5 && this.t - this.lastJump > 0.5 && [...this.bodies.keys()].some(id => this.touchingEnv(id))) { root.applyImpulse({ x: 0, y: this.totalMass * 4, z: 0 }, true); this.lastJump = this.t; }
        break;
      case 'particleEvent': {
        const prev = this.prevAction.get(act.id) ?? 0;
        if (u > 0.5 && prev <= 0.5) this.events.push({ kind: 'particleAction', p: this.rootPos(), targetId: act.targetId ?? undefined });
        break;
      }
      case 'thrust': {
        // a push on one body along its own axis, at its mount or else its centre of mass. Any body, stiff (welded) joints included:
        // the joints carry it to the rest of the model. Unless it has a force of its own, 1 = the whole agent's weight in standard gravity, so one thruster can lift it.
        const id = act.jointIds.find(k => this.bodies.has(k)) ?? this.rootId(), axis = clamp(Math.round(act.dof), 0, 2), q = this.bodyQuat(id);
        const dir = quat.rotate(q, AXES[axis]), top = act.maxForce ?? this.totalMass * 9.81, N = this.draw(act, u * top), f = vec(v3.mul(dir, N)), b = this.bodies.get(id)!;
        // mounted off the push axis it also twists the body, like a real thruster
        const at = act.mount ? v3.add(this.bodyPos(id), quat.rotate(q, act.mount)) : null;
        // a force, not an impulse: it is integrated with gravity, so a thrust of exactly 1 hovers instead of creeping upward
        if (at) b.addForceAtPoint(f, vec(at), true); else b.addForce(f, true);
        if (act.reaction) b.addTorque(vec(v3.mul(dir, N * act.reaction)), true);
        this.thrusts.push({ actionId: act.id, jointId: id, axis, dir, u: top ? N / top : 0, at });
        break;
      }
      case 'suction': {
        // a fan under a body: it pulls the body and the surface below it together, fully up to half its reach and then less and less
        const id = act.jointIds.find(k => this.bodies.has(k)) ?? this.rootId(), q = this.bodyQuat(id), b = this.bodies.get(id)!, reach = act.reach ?? 0.4;
        const at = act.mount ? v3.add(this.bodyPos(id), quat.rotate(q, act.mount)) : this.bodyPos(id), down = quat.rotate(q, [0, -1, 0]);
        const hit = u > 0 ? this.world.castRay(new RAPIER.Ray(vec(at), vec(down)), reach, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, c => !this.agentColliders.has(c.handle)) : null;
        if (!hit) break;
        const N = clamp(u, 0, 1) * (act.maxForce ?? this.totalMass * 9.81) * clamp(2 - (2 * hit.timeOfImpact) / reach, 0, 1), f = v3.mul(down, N), other = hit.collider.parent();
        b.addForceAtPoint(vec(f), vec(at), true);
        if (other?.isDynamic()) other.applyImpulseAtPoint(vec(v3.mul(f, -dt)), vec(v3.add(at, v3.mul(down, hit.timeOfImpact))), true);
        break;
      }
      case 'custom': break;
    }
    this.prevAction.set(act.id, u);
  }

  /** The force a thruster still can give, out of its tank if it has one. */
  private draw(act: ActionDef, N: number) {
    if (act.propellant === undefined) return N;
    const used = this.spent.get(act.id) ?? 0, J = Math.min(Math.abs(N) * this.dt, act.propellant - used);
    this.spent.set(act.id, used + J); return (Math.sign(N) * J) / this.dt;
  }
  propellantLeft() {
    const l = this.agent.actions.filter(x => x.enabled && x.type === 'thrust' && x.propellant !== undefined), full = l.reduce((s, x) => s + x.propellant!, 0);
    return full ? 1 - l.reduce((s, x) => s + (this.spent.get(x.id) ?? 0), 0) / full : 1;
  }
  private momentum() { let P: Vec3 = [0, 0, 0]; for (const b of this.bodies.values()) { const v = b.linvel(); P = v3.add(P, v3.mul([v.x, v.y, v.z], b.mass())); } return P; }
  /** Before the world moves on: the momentum the agent will have after it if nothing hits it. Only an agent that can break needs it. */
  private expect() {
    if (!this.agent.failure.toughness || this.agent.rootFixed) return; // what holds a fixed base in place would count as hits
    this.unhit = v3.add(this.momentum(), [0, -this.project.settings.gravity * this.totalMass * this.dt, 0]);
    for (const b of this.bodies.values()) { const f = b.userForce(); this.unhit = v3.add(this.unhit, v3.mul([f.x, f.y, f.z], this.dt)); }
  }
  /** Damage from hard hits: how much speed this step took from the whole agent, against what it can stand. A fifth of that does no harm. */
  private takeHits() {
    const most = this.agent.failure.toughness; if (!most || this.agent.rootFixed || this.damage >= 1) return;
    this.damage = Math.min(1, this.damage + Math.max(0, v3.dist(this.momentum(), this.unhit) / this.totalMass / most - 0.2) / 0.8);
  }

  private applyAero() {
    for (const pt of this.agent.parts) {
      if (!pt.aero) continue;
      const b = this.bodies.get(pt.jointId); if (!b) continue;
      const q = this.bodyQuat(pt.jointId), pq = quat.mul(q, quat.fromEulerDeg(pt.rotation));
      const c = v3.add(this.bodyPos(pt.jointId), quat.rotate(q, pt.offset));
      const lv = b.linvel(), av = b.angvel(), r = v3.sub(c, this.bodyPos(pt.jointId));
      let vel = v3.add([lv.x, lv.y, lv.z], v3.cross([av.x, av.y, av.z], r)); if (this.air) vel = v3.sub(vel, this.air(c, this.t).wind);
      const n = quat.rotate(pq, [0, 1, 0]), vn = v3.dot(vel, n), area = pt.size[0] * (pt.shape === 'box' ? pt.size[2] : pt.size[1]);
      const F = v3.mul(n, -1.2 * pt.aero * area * vn * Math.abs(vn));
      b.applyImpulseAtPoint(vec(v3.mul(F, this.dt)), vec(c), true);
    }
  }

  // ---------------- zones, rewards, failure ----------------

  private add(from: { id: string; name: string }, v: number) {
    if (!v || !Number.isFinite(v)) return;
    const name = this.names.get(from.id) ?? from.name;
    this.reward += v; this.breakdown[name] = (this.breakdown[name] ?? 0) + v;
    if (Math.abs(v) > 0) for (const th of [1, 5, 10, 25, 50, 100]) if (this.reward >= th && !this.thresholdsHit.has(th)) { this.thresholdsHit.add(th); this.events.push({ kind: 'reward', p: this.rootPos(), value: th }); }
  }
  private ruleOn(rr: RewardRule, frame: number) {
    if (!rr.enabled || (rr.after && (!this.met.has(rr.after) || this.justMet.has(rr.after))) || !rangeActive(this.project, rr.rangeId, frame)) return false;
    const tv = trackValue(this.project.animation, `reward:${rr.id}:active`, frame);
    return !tv || tv[0] > 0.5;
  }
  private addReward(type: RewardRule['type'], mult: number) {
    const f = this.frame();
    for (const rr of this.project.rewards) if (rr.type === type && this.ruleOn(rr, f)) this.add(rr, rr.value * mult);
  }

  /** For how many seconds in a row the formula of a condition has been above 0. */
  lasting(ruleId: string) { return this.judge?.lasting(ruleId) ?? 0; }
  /** A condition or contact has been met. True when that ends the attempt. */
  private meet(rr: RewardRule): boolean {
    if (!this.met.has(rr.id)) { this.met.add(rr.id); this.justMet.add(rr.id); }
    if (!rr.ends) return false;
    const won = rr.ends === 'success';
    if (won) { this.addReward('completionTime', 1 - this.t / this.T); this.events.push({ kind: 'goal', p: this.rootPos(), targetId: rr.targetId ?? undefined }); }
    this.finish(this.names.get(rr.id) ?? rr.name, won, won); return true;
  }

  private evaluateZonesAndRewards(frame: number) {
    const p = this.rootPos(), dt = this.dt, F = this.agent.failure;
    for (const z of this.zones) {
      const zp = z.o.zone!, active = this.zoneActive(z.o);
      const has = (id: string | null) => active && zoneContains(zp, z.tf, this.bodyPos(id)), wins = zp.role === 'goal' || zp.role === 'finish';
      const who = zp.role === 'hazard' ? 'any' : wins || zp.role === 'reward' || zp.role === 'penalty' ? zp.body ?? null : null;
      const anyInside = who === 'any' ? [...this.bodies.keys()].some(has) : has(who);
      if (wins) for (const rr of this.project.rewards) if (rr.type === 'goalEnter' && this.begins(`enter ${rr.id} ${z.o.id}`, rr.jointId ? has(rr.jointId) : anyInside) && this.ruleOn(rr, frame)) this.add(rr, rr.value);
      if (!active) { z.inside = false; continue; }
      const entered = anyInside && !z.inside;
      z.inside = anyInside;
      switch (zp.role) {
        case 'goal': case 'finish':
          if (entered && !z.done) {
            z.done = true; this.add(z.o, zp.value);
            this.events.push({ kind: 'goal', p, targetId: z.o.id });
            if (zp.endEpisode && F.goalEnds) { this.addReward('completionTime', 1 - this.t / this.T); this.finish('Reached goal', true, true); return; }
          }
          break;
        case 'hazard':
          if (entered) { this.add(z.o, zp.value); this.addReward('hazardTouch', 1); if (zp.endEpisode && F.hazardEnds) { this.finish('Hit hazard', false); return; } }
          break;
        case 'reward': case 'penalty': if (anyInside) this.add(z.o, zp.value * dt); break;
        case 'boundary':
          if (zp.shape === 'polygon' || zp.shape === 'box' || zp.shape === 'sphere') {
            if (!anyInside && !z.touched) { z.touched = true; this.add(z.o, zp.value); this.addReward('boundaryLeave', 1); if (F.boundaryEnds) { this.finish('Left boundary', false); return; } }
          }
          break;
        case 'path': {
          if (zp.points.length < 2) break;
          const l = quat.rotate(quat.inv(z.tf.q), v3.sub(p, z.tf.p)), info = polylineInfo(zp.points, l[0] / z.tf.s[0], l[2] / z.tf.s[2]);
          const prev = this.prevArc.get(z.o.id) ?? info.arc, on = info.dist <= zp.pathWidth / 2; // the width is drawn half to each side
          if (on) {
            const d = info.arc - prev;
            for (const rr of this.project.rewards) if (rr.type === 'pathProgress' && this.ruleOn(rr, frame) && (!rr.targetId || rr.targetId === z.o.id)) this.add(rr, rr.value * d);
            if (zp.value) this.add(z.o, zp.value * d);
            this.prevArc.set(z.o.id, info.arc);
          }
          if (info.arc >= info.total * 0.98 && on && !z.done) {
            z.done = true; const inTime = !zp.timeLimit || this.t <= zp.timeLimit;
            if (inTime) this.addReward('completionTime', 1 - this.t / this.T);
            this.events.push({ kind: 'goal', p, targetId: z.o.id });
            if (zp.endEpisode && F.goalEnds) { this.finish('Reached goal', true, true); return; }
          }
          break;
        }
      }
    }
    // continuous rules
    const judge = this.judge!; judge.follow();
    const fwd = quat.rotate(this.bodyQuat(null), [1, 0, 0]);
    for (const rr of this.project.rewards) {
      if (!this.ruleOn(rr, frame)) { judge.rest(rr.id); continue; }
      const bp = this.bodyPos(rr.jointId), bv = this.bodyVel(rr.jointId), bq = this.bodyQuat(rr.jointId);
      switch (rr.type) {
        case 'targetDistance': {
          const tp = this.targetPoint(rr.targetId, bp); if (!tp) break;
          const d = rr.height ? v3.dist(tp, bp) : Math.hypot(tp[0] - bp[0], tp[2] - bp[2]), prev = this.prevDist.get(rr.id) ?? d;
          this.prevDist.set(rr.id, d); this.add(rr, rr.value * (prev - d));
          break;
        }
        case 'velocity': { const s = rr.axis === 'forward' ? v3.dot(bv, fwd) : bv['xyz'.indexOf(rr.axis)]; this.add(rr, rr.value * s * dt); break; }
        case 'stability': this.add(rr, rr.value * (1 - clamp(v3.len(this.bodySpin(rr.jointId)) / 5, 0, 1)) * dt); break;
        case 'upright': this.add(rr, rr.value * Math.max(0, quat.rotate(bq, [0, 1, 0])[1]) * dt); break;
        case 'groundContact': this.add(rr, rr.value * (rr.jointId ? (this.touchingEnv(rr.jointId) ? 1 : 0) : this.standing() / Math.max(1, this.bodies.size)) * dt); break;
        case 'energy': this.add(rr, rr.value * this.energy); break;
        case 'survival': this.add(rr, rr.value * dt); break;
        case 'formula': this.add(rr, rr.change ? rr.value * judge.change(rr) : rr.value * judge.value(rr) * dt); break;
        case 'condition': if (!this.met.has(rr.id) && judge.fulfilled(rr)) { this.add(rr, rr.value); if (this.meet(rr)) return; } break;
        case 'contact': {
          const hit = judge.touched(rr);
          for (const id of hit) { this.add(rr, rr.value * (this.named(id)?.[0]?.worth ?? 1)); if (rr.take) this.remove(id); }
          if (hit.length && this.meet(rr)) return;
          break;
        }
      }
    }
  }
  /** How many bodies of this agent touch something. */
  standing() {
    if (this.stood.step !== this.steps) this.stood = { step: this.steps, n: [...this.bodies.keys()].filter(id => this.touchingEnv(id)).length };
    return this.stood.n;
  }

  private checkFailure() {
    const F = this.agent.failure, p = this.rootPos();
    if (this.damage >= 1) return this.finish('Wrecked', false);
    if (F.fallHeight > 0 && p[1] < F.fallHeight) return this.finish('Fell over', false);
    if (F.maxTilt > 0) {
      const up = quat.rotate(this.bodyQuat(F.tiltJointId), [0, 1, 0]);
      if (Math.acos(clamp(up[1], -1, 1)) / DEG > F.maxTilt) return this.finish('Fell over', false);
    }
  }

  private finish(outcome: string, success: boolean, survived = false) {
    this.done = true; this.outcome = outcome; this.success = success; this.survived = survived;
    if (!survived) this.events.push({ kind: 'failure', p: this.rootPos() });
  }

  run(maxSteps = 1e6) { let n = 0; while (!this.done && n++ < maxSteps) this.step(); return this; }

  dispose() { if (this.host === this) { this.eq.free(); this.world.free(); } }
}

/** What every rule and zone is called in a breakdown: its own name, and a number when others have the same one. */
export function payNames(p: Project): Map<string, string> {
  const names = new Map<string, string>(), used = new Set<string>();
  for (const x of [...p.rewards, ...p.objects.filter(o => o.zone)]) {
    let name = x.name; for (let k = 2; used.has(name); k++) name = `${x.name} (${k})`;
    used.add(name); names.set(x.id, name);
  }
  return names;
}
/** A turn drawn evenly from all there are. */
const anyWay = (r: Rng): Quat => { const u = r.range(0, 1), a = r.range(0, 2 * Math.PI), b = r.range(0, 2 * Math.PI), p = Math.sqrt(1 - u), q = Math.sqrt(u); return [p * Math.sin(a), p * Math.cos(a), q * Math.sin(b), q * Math.cos(b)]; };
const vec = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
const qrot = (q: Quat) => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
function boundsOf(V: Vec3[]) {
  const mn: Vec3 = [Infinity, Infinity, Infinity], mx: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of V) for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], v[i]); mx[i] = Math.max(mx[i], v[i]); }
  return { size: v3.sub(mx, mn), center: v3.mul(v3.add(mn, mx), 0.5) };
}
