// Nthgen project data model. Every persisted entity is plain JSON (no classes) so it
// serializes, diffs and migrates trivially. See docs/DATA_MODEL.md.

export const SCHEMA_VERSION = 3;

export type Vec3 = [number, number, number];
export type ID = string;
/** Names something a rule or sensor looks at: the id of an object, a zone or an agent, or `team:` and the name of a team, which means every
 *  object and agent of it. Where a body is asked for, also the id of a joint of the agent the rule or sensor belongs to. */
export type Ref = string;

export interface Transform { p: Vec3; r: Vec3; s: Vec3 } // r = euler XYZ in degrees

/** Polygon mesh: V points, E loose edges (not part of a face), F faces (loops of point indices). */
export interface MeshData { V: Vec3[]; E: [number, number][]; F: number[][] }

export type PrimitiveKind = 'cube' | 'sphere' | 'cylinder' | 'cone' | 'capsule' | 'plane' | 'roundedBox' | 'ramp' | 'stairs' | 'gap' | 'terrain' | 'rock' | 'curve' | 'letterN';
export interface PrimitiveParams {
  kind: PrimitiveKind;
  size: Vec3;        // width (x), height (y), depth (z); radius = size.x/2 for round shapes
  segments: number;  // stairs: the number of steps; terrain: squares along each side
  /** gap: the free way between its two platforms. */
  gap?: number;
  /** terrain, rock: which of the many shapes of this kind. Missing: 1. */
  seed?: number;
  /** curve: how far it bends, in degrees: 90 ends upright, 180 upside down. Missing: 180. */
  arc?: number;
}

export type BodyType = 'static' | 'dynamic' | 'kinematic' | 'none';
export type ColliderType = 'auto' | 'box' | 'sphere' | 'convex' | 'mesh' | 'none';

export interface PhysicsProps {
  body: BodyType;
  collider: ColliderType;
  mass: number;
  friction: number;
  restitution: number;
  damping: number;
  layer: number;   // 0..15 collision layer this object is on
  mask: number;    // bitmask of layers it collides with
}

export interface MaterialProps { color: string; opacity: number; emissive: number; wireframe: boolean }

/** The air. In the project's settings: everywhere; in a zone: inside it, instead of the air around. */
export interface AirProps {
  wind: Vec3;         // m/s, the steady part
  gust: number;       // m/s, how much the wind swells and drops along its direction
  period: number;     // seconds from one gust to the next
  turbulence: number; // m/s, irregular and in every direction
  scale: number;      // meters between places that have different gusts
  dust: number;       // 0 clear … 1 dense: rays end early, sensors get noisier, bodies are slowed more, the view is hazy
  color: string;      // of the dust
}

export type ZoneRole = 'goal' | 'hazard' | 'reward' | 'penalty' | 'spawn' | 'boundary' | 'path' | 'finish' | 'air';
export type ZoneShape = 'box' | 'sphere' | 'polygon' | 'polyline';

export interface ZoneProps {
  role: ZoneRole;
  shape: ZoneShape;
  /** polygon/polyline points in the object's local XZ plane (y ignored) */
  points: Vec3[];
  height: number;
  value: number;             // reward (+) or penalty (-) applied by the zone's default rule
  endEpisode: boolean;       // goal: success ends episode; hazard: failure ends episode
  pathWidth: number;         // path: tolerance from centerline
  checkpoints: number;       // path: number of checkpoints along the line
  timeLimit: number;         // path/finish: seconds; 0 = none
  /** goal, finish, reward, penalty: which body has to be inside: a joint's id, or 'any'. Missing: the root body. */
  body?: string | null;
  /** air: what the air is like inside. */
  air?: AirProps;
}

export type EmitterTrigger = 'always' | 'timeline' | 'spawn' | 'collision' | 'goal' | 'failure' | 'rewardThreshold' | 'jointActive' | 'generation';
export type ParticlePreset = 'sparks' | 'smoke' | 'fire' | 'dust' | 'bubbles' | 'confetti' | 'energy' | 'trail' | 'debris';

export interface EmitterProps {
  preset: ParticlePreset;
  trigger: EmitterTrigger;
  threshold: number;         // for rewardThreshold
  attach: { kind: 'none' | 'object' | 'joint' | 'vertex' | 'face' | 'zone'; id: ID; agentId?: ID; index?: number };
  rate: number; burst: number; maxParticles: number;
  speed: number; spread: number; direction: Vec3;
  gravity: number; drag: number; lifespan: number;
  size: number; sizeVar: number; sizeEnd: number;
  color: string; colorEnd: string; colorVar: number; opacity: number;
  blend: 'normal' | 'additive';
  collide: boolean;
}

export type LightKind = 'ground' | 'spot' | 'point' | 'directional' | 'ambient';
/** A light fixture. Fields left out use LIGHT_DEFAULTS; fields a kind has no use for are ignored. */
export interface LightProps {
  kind: LightKind; intensity: number; color: string;
  angle?: number;    // spot: full beam angle, degrees
  softness?: number; // spot: 0 = hard edge, 1 = fades from the centre
  range?: number;    // spot, point, ground: metres until the light has faded out
  radius?: number;   // ground: disc radius, metres
  shadows?: boolean; // spot
}
export type ObjectType = 'mesh' | 'zone' | 'emitter' | 'light' | 'camera' | 'group';

export interface SceneObject {
  id: ID;
  name: string;
  type: ObjectType;
  parentId: ID | null;
  collection: string;
  visible: boolean;
  locked: boolean;
  transform: Transform;
  primitive?: PrimitiveParams;   // present while the mesh is still parametric
  mesh?: MeshData;
  material: MaterialProps;
  physics: PhysicsProps;
  zone?: ZoneProps;
  emitter?: EmitterProps;
  light?: LightProps;
  rangeId: ID | null;            // active only during this time range (null = always)
  /** How much it differs from attempt to attempt, each time by a random amount up to this much either way: meters, degrees about the vertical, shares of mass and friction. */
  vary?: { move?: Vec3; turn?: number; tumble?: boolean; mass?: number; friction?: number };
  team?: string;                 // a name shared by objects and agents that belong together
  worth?: number;                // what a contact rule counts it as; missing: 1
  meta: Record<string, unknown>;
}

// ---------- Agents ----------

export type ControlMode = 'stiff' | 'free' | 'ai' | 'timeline' | 'hybrid';
/** hinge: 1 rotation about axis · ball: 3 rotations about the parent's X/Y/Z · slider: 1 translation along axis. */
export type JointKind = 'hinge' | 'ball' | 'slider';

export interface JointDef {
  id: ID;
  name: string;
  parentId: ID | null;
  kind: JointKind;
  position: Vec3;     // body node in agent space (an object's centre of mass when built from one)
  pivot: Vec3 | null; // where the joint rotates, agent space; null = at the node
  rotation: Vec3;     // display/bind rotation (deg), informational
  axis: Vec3;         // hinge axis in agent space
  minAngle: number;   // degrees (slider: metres; ball: applies to each of its three axes)
  maxAngle: number;
  motorStrength: number;
  damping: number;
  mass: number;       // mass of the body this joint carries when it has no geometry
  friction: number;
  controlMode: ControlMode;
  rangeId: ID | null; // timeline/hybrid control only during this range
  restAngle: number;  // degrees (slider: metres); the pose the stiff/timeline fallback holds. Ball joints rest at their built pose.
  meta: Record<string, unknown>;
}

export type PartShape = 'box' | 'sphere' | 'capsule' | 'cylinder' | 'mesh';
export interface BodyPart {
  id: ID;
  name: string;
  jointId: ID;        // rigidly attached to this joint's body
  shape: PartShape;
  size: Vec3;         // box: full extents; sphere: x=diameter; capsule/cylinder: x=diameter, y=length
  offset: Vec3;       // relative to joint position (agent space, rest pose)
  rotation: Vec3;     // degrees
  mesh?: MeshData;    // shape 'mesh' → convex hull collider
  color: string;
  density: number;
  friction: number;
  aero: number;       // flat-plate lift/drag coefficient (0 = none), lets flapping produce thrust
}

export type SensorType = 'angularVelocity' | 'relativePosition' | 'relativeRotation' | 'touch' | 'airflow' | 'position' | 'velocity' | 'rotation' | 'jointAngle' | 'jointVelocity' | 'raycast' |
  'targetDistance' | 'groundContact' | 'collision' | 'boundaryProximity' | 'timeRemaining' | 'objectProximity' | 'clock' | 'propellant' | 'damage';

export interface SensorDef {
  id: ID; name: string; type: SensorType;
  jointId: ID | null;       // origin body (null = root)
  targetId: Ref | null;     // what distance, proximity, relative position and touch are about
  direction: Vec3;          // raycast direction, agent space
  range: number;
  angle: number;            // raycast fan angle (deg)
  resolution: number;       // number of rays / samples
  frequency: number;        // updates per second (0 = every step)
  noise: number;            // std dev added after normalization
  normalize: boolean;
  enabled: boolean;
  debug: boolean;
  /** Target distance, object proximity: up and down count too. Missing: only the distance over the ground, as in older projects. */
  height?: boolean;
  /** Velocity: along the axes of the body itself, divided by Range. Missing: along the world's axes, divided by 5 m/s. */
  local?: boolean;
}

export type ActionType = 'jointTarget' | 'jointTorque' | 'jointSpeed' | 'moveForward' | 'turn' | 'jump' |
  'flap' | 'extend' | 'retract' | 'particleEvent' | 'thrust' | 'suction' | 'custom';

export interface ActionDef {
  id: ID; name: string; type: ActionType;
  jointIds: ID[];           // target joints (flap uses several)
  dof: number;              // which axis of a ball joint (0 x, 1 y, 2 z); 0 for hinges and sliders; for thrust, the body's push axis
  mount?: Vec3;             // thrust, suction: where the thruster or fan sits, in the body's own coordinates from its node; unset = on its surface, on the push axis
  maxForce?: number;        // thrust, suction: newtons at output 1; missing: the weight of the whole agent
  reaction?: number;        // thrust: how much the thruster turns its body against its own spin, N·m for each newton; the sign says which way; missing: 0
  propellant?: number;      // thrust: what its tank holds, in newton seconds; empty, it pushes no more; missing: endless
  reach?: number;           // suction: meters from the fan to a surface at which nothing is left of the pull; missing: 0.4
  track?: boolean;          // jointSpeed: draw a belt around the wheels it drives
  /** What the action puts out, −1 to 1, when formulas drive the agent. Variables: the values of its sensors, and t. */
  formula?: string;
  targetId: ID | null;      // emitter for particleEvent
  min: number; max: number; defaultValue: number;
  scale: number;
  smoothing: number;        // 0..0.95 exponential smoothing
  deadZone?: number;        // 0..0.9: an output this near to 0 counts as 0, and the rest is spread over the full range; missing: 0
  invert: boolean;
  enabled: boolean;
}

export interface FailureRules {
  fallHeight: number;       // root below this height (m) → fell over. 0 = off
  maxTilt: number;          // root tilt beyond this (deg) → fell over. 0 = off
  tiltJointId: ID | null;   // body whose tilt is checked (null = root)
  hazardEnds: boolean;
  boundaryEnds: boolean;
  goalEnds: boolean;
  /** m/s: a sudden stop from this speed wrecks the agent. Lesser hits add up, and what is damaged drives, pushes and pulls less. Missing: nothing breaks. */
  toughness?: number;
}

export interface AgentDef {
  id: ID; name: string;
  visible: boolean; locked: boolean;
  spawn: { p: Vec3; r: Vec3; jitter: number };
  rootFixed: boolean;       // anchor root to the world (reaching arms)
  joints: JointDef[];
  parts: BodyPart[];
  sensors: SensorDef[];
  actions: ActionDef[];
  brain: { hidden: number[]; activation: 'tanh' | 'relu' | 'sigmoid' };
  savedBrain: SerializedGenome | null;  // user-edited or champion brain used by preview
  failure: FailureRules;
  /** Joins the runs of other agents, driven by its saved brain, by the formulas of its actions, or with its actions at their defaults. Missing: it stays out. */
  joins?: 'brain' | 'formulas' | 'still';
  team?: string;            // see SceneObject
  worth?: number;           // see SceneObject
  meta: Record<string, unknown>;
}

// ---------- Rewards ----------

export type RewardType = 'goalEnter' | 'boundaryLeave' | 'hazardTouch' | 'targetDistance' | 'velocity' | 'stability' |
  'upright' | 'groundContact' | 'energy' | 'survival' | 'pathProgress' | 'collisionCount' | 'completionTime' | 'formula' |
  'condition' | 'contact';

export interface RewardRule {
  id: ID; name: string; type: RewardType;
  value: number;            // weight
  axis: 'x' | 'y' | 'z' | 'forward';
  targetId: Ref | null;     // zone/object; contact: what is touched
  jointId: Ref | null;      // body measured (null = root); contact: what touches it (null = any body of the agent)
  formula: string;          // for 'formula' and 'condition'
  rangeId: ID | null;
  enabled: boolean;
  /** Target distance: up and down count too. Missing: only the distance over the ground, as in older projects. */
  height?: boolean;
  /** Counts only once this other condition or contact has been met: the way to put stages in order. */
  after?: ID | null;
  /** Formula: pays for every change of the result, not for the result each second. */
  change?: boolean;
  /** Condition: for how many seconds in a row the formula has to be above 0. Missing: 0. */
  hold?: number;
  /** Condition, contact: being met ends the attempt. */
  ends?: 'success' | 'failure' | null;
  /** Contact: what was touched is taken out of the scene until the attempt ends. */
  take?: boolean;
}

// ---------- Animation ----------

export interface Keyframe { frame: number; value: number[]; interp: 'linear' | 'step' }
export interface Track {
  id: ID;
  target: string;   // 'obj:<id>:position|rotation|scale|active', 'joint:<agentId>:<jointId>:angle', 'emitter:<id>:active', 'reward:<id>:active', 'sensor:<agentId>:<id>:active', 'event:<name>'
  locked: boolean;
  keys: Keyframe[];
}
export interface TimeRange { id: ID; name: string; start: number; end: number; color: string; active: boolean }
export interface Marker { id: ID; name: string; frame: number }
export interface AnimationData { fps: number; start: number; end: number; loop: boolean; tracks: Track[]; ranges: TimeRange[]; markers: Marker[] }

// ---------- Training ----------

export type Algorithm = 'ga' | 'es' | 'neat' | 'rl';
export interface TrainingConfig {
  agentId: ID | null;
  algorithm: Algorithm;
  populationSize: number;
  generations: number;      // 0 = until stopped
  episodeSeconds: number;
  mutationRate: number;
  mutationAmount: number;
  crossover: number;
  elitism: number;
  selection: 'tournament' | 'roulette' | 'rank';
  seed: number;
  workers: number;          // 0 = auto
  preserveChampion: boolean;
  randomizeSpawn: boolean;  // new random conditions each generation
  /** How many attempts each brain gets in a generation, each under other random conditions; its score is their mean. Missing: 1. */
  attempts?: number;
  /** Version of the rules that breed the next generation (LEARNER in training/Evolution.ts). Written into the settings of a training when it starts, so
   *  that a run is repeated the way it was made; what a project says here has no effect. Missing in a run: 1. */
  learner?: number;
}

export interface SerializedGenome {
  nodes: { id: number; kind: 'in' | 'hidden' | 'out' | 'bias'; label: string; layer: number }[];
  conns: { from: number; to: number; w: number; on: boolean; innov: number }[];
  activation: 'tanh' | 'relu' | 'sigmoid';
  /** For a brain saved into an agent: the version of the simulation it learned in; missing: 1. */
  simulation?: number;
  /** For a brain saved into an agent: where it comes from. */
  name?: string;
}

export interface GenerationStats {
  gen: number; best: number; avg: number; worst: number; median: number;
  survival: number; completion: number; avgDuration: number; diversity: number; species: number;
  mutationRate: number;
  /** Size of the weight changes that made this generation. Since learner 2 it follows the results; missing in older runs, where it was the setting all along. */
  mutationAmount?: number;
  breakdown: Record<string, number>;     // mean reward per rule name
  bestBreakdown: Record<string, number>;
  failures: Record<string, number>;      // how many attempts ended like this
  /** How many of those were a success; missing in runs from before rules could end an attempt. */
  won?: Record<string, number>;
  histogram: number[];                   // fitness distribution (10 bins best..worst)
  actionActivity: number[];
  sensorActivity: number[];
  ms: number;
}

export interface SavedRun {
  id: ID; name: string; created: number; algorithm: Algorithm;
  config: TrainingConfig;
  stats: GenerationStats[];
  champion: SerializedGenome | null;
  championFitness: number;
  /** Random seed of the champion's episode, to replay it exactly. */
  championSeed?: number;
  /** Version of the simulation that gave the scores (SIMULATION in physics/Sim.ts); missing: 1, and no project copy. */
  simulation?: number;
  /** The project as it was when training started, without its runs. For runs in the database it lies there; see RunStorage. */
  project?: Project;
  /** When it was last changed after it was saved, to tell two copies apart. */
  changed?: number;
  /** Kept by itself when its training ended, and not named since. Only the last of these are kept. */
  auto?: boolean;
  /** The run this one repeats. */
  of?: ID;
  /** A generation was cut short, so another training with the same settings can go differently from there on. */
  skipped?: boolean;
  /** What the champion scores in later versions of the simulation. */
  again?: { simulation: number; fitness: number; at: number }[];
}

// ---------- Project ----------

export interface Project {
  schemaVersion: number;
  id: ID;
  meta: { name: string; description: string; created: number; modified: number; template: string };
  settings: { seed: number; gravity: number; physicsHz: number; solverIterations: number; groundFriction: number; ground: boolean; air?: AirProps };
  objects: SceneObject[];
  agents: AgentDef[];
  rewards: RewardRule[];
  animation: AnimationData;
  training: TrainingConfig;
  runs: SavedRun[];
  editor: { camera: { p: Vec3; target: Vec3 }; mode: AppMode; checklist: Record<string, boolean> };
}

export type AppMode = 'project' | 'build' | 'rig' | 'animate' | 'experiment' | 'train' | 'analyze';
