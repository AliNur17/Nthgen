# Nthgen data model

Source of truth: `src/model/types.ts`. Defaults: `src/model/defaults.ts`. Load/migrate: `src/persistence/Serializer.ts`.

Every project is **one plain JSON document** (no classes, no cycles). The editor, the simulator, the training workers and the file format all use that same object, so a project file is just `JSON.stringify(project)`.

## Versioning and migration

- `schemaVersion` (currently `2`, constant `SCHEMA_VERSION`).
- `migrate(raw)` runs every step in `MIGRATIONS` from the file's version up to the current one. Version 0 → 1 moved reward rules from `training.rewards` to the top-level `rewards`. Version 1 → 2 added joint `kind` and `pivot` and action `dof`; version 1 joints load as hinges pivoting at their node, and actions as axis 0.
- After migrating, `normalize` fills every missing field from defaults (`fill(defaults, value)`), so files written by older builds, or edited by hand, load with sensible values instead of crashing.
- Files from a **newer** version are rejected with "unsupported project version" rather than half-loaded.
- Invalid JSON gives "This file is not valid JSON." Corrupt meshes give an error naming the object.

To add a version: bump `SCHEMA_VERSION`, add `MIGRATIONS[oldVersion] = raw => { ...mutate raw... }`, then add a round-trip test in `tests/core.test.ts`.

## Project

| field | meaning |
|---|---|
| `id`, `meta` | id; name, description, created/modified timestamps, template id |
| `settings` | seed, gravity, physicsHz, solverIterations, groundFriction, ground on/off |
| `objects: SceneObject[]` | environment: meshes, zones, emitters, light fixtures, cameras, groups. The scene is always lit by a built-in sun and sky; fixtures (`light.kind`: ground, spot, point, directional, ambient) are optional |
| `agents: AgentDef[]` | skeletons with body parts, sensors, actions, brain settings |
| `rewards: RewardRule[]` | fitness function (sum of rules plus zone values) |
| `animation` | fps, start/end frame, loop, `tracks`, `ranges`, `markers` |
| `training: TrainingConfig` | algorithm and hyper-parameters, the agent being trained |
| `runs: SavedRun[]` | saved training runs (stats per generation and champion genome) |
| `editor` | camera, last mode, guided-checklist state |

Undo/redo snapshots the whole project. Saved runs are large and never edited in place, so a snapshot only lists them.

## Scene objects

`SceneObject { id, name, type, parentId, collection, visible, locked, transform, primitive?, mesh?, material, physics, zone?, emitter?, light?, rangeId, meta }`

- `transform`: position `p`, Euler rotation `r` in degrees (XYZ order), scale `s`. Local to `parentId` (world = parent chain).
- `primitive` is present while a shape is still parametric (cube, sphere…). Editing points in edit mode drops it and keeps the `mesh`.
- `mesh: MeshData { V, E, F }`: points, loose edges (lines not part of a face) and faces (loops of point indices, any number of sides; triangulated by ear clipping for rendering and physics).
- `physics.body`: `static | dynamic | kinematic | none`. `collider`: `auto | box | sphere | convex | mesh | none`. `layer` 0–14 (15 is reserved for agents) and `mask` is a bitmask of layers to collide with.
- `zone` (type `zone`): `role` (goal, hazard, reward, penalty, spawn, boundary, path, finish), `shape` (box/sphere use the transform; polygon is a prism of `height` over `points` in local XZ; polyline is a path of `pathWidth`), `value`, `endEpisode`, `timeLimit`. `checkpoints` is stored but not used yet.
- `emitter` (type `emitter`): preset, trigger (always, timeline, spawn, collision, goal, failure, rewardThreshold, jointActive, generation), `attach` (none/object/joint/vertex/face/zone and an index), and the emission, motion and appearance settings.
- `rangeId`: the object exists (collides, triggers, emits) only inside that time range.

## Agents

`AgentDef { spawn{p,r,jitter}, rootFixed, joints, parts, sensors, actions, brain{hidden, activation}, savedBrain, failure }`

Body model: **each joint is one rigid body** whose reference point is the joint's `position` (its *node*). A body built from a scene object has its node at the object's centre of mass. The root joint (no `parentId`) is the main body and sits at `spawn.p`. Every other joint connects its body to its parent's body:

- `kind`: `hinge` (one rotation about `axis`), `ball` (three rotations about the parent's X, Y and Z axes) or `slider` (one translation along `axis`). `controlMode: 'stiff'` welds any kind.
- `pivot`: where the joint rotates, in agent space; `null` means at the node. Ignored by sliders. Bodies connected from objects start with the pivot in the middle of where the two bodies' bounds meet.
- `axis`: hinge axis or slide direction in agent space. `minAngle`/`maxAngle`/`restAngle` are degrees, or **metres for sliders**. For a hinge, a range of 360° or more means no limit (wheels). For a ball joint the limits apply to each axis and are enforced by clamping motor targets (Rapier's JS API has no per-axis spherical limits), and it rests at its built pose (`restAngle` is ignored).
- Ball-joint coordinates follow Rapier's motor convention: axis *i*'s angle θ sets the relative rotation quaternion's imaginary part *i* to sin(θ/2) (`ballQuat`/`ballAngles` in `src/skeleton/Skeleton.ts`).
- Agent-space offsets describe the zero pose. `childTransform` (shared by the editor and the simulator) places a child from its parent's transform and its joint coordinates.
- `controlMode`: `stiff` (welded at `restAngle`), `free` (passive), `ai` (driven by brain actions), `timeline` (follows `joint:<agent>:<joint>:angle` keyframes inside `rangeId`, otherwise AI/rest), `hybrid` (keyframes plus an AI offset).
- `motorStrength`/`damping`: position-motor gains. They are scaled internally by the inertia of everything the joint swings about the pivot (by its mass for sliders), measured at the built pose, so the same number behaves similarly on long and short limbs. Each axis of a ball joint gets at least the average of its three axes, so a limb's twist motor is not near zero.
- `mass`/`friction`: used only when no `BodyPart` is attached. A default capsule then runs toward the single child (or a sphere is used).

`BodyPart` adds geometry to a joint's body: box/sphere/capsule/cylinder/convex mesh, `offset`/`rotation` relative to the joint, `density` relative to water, `friction`, and `aero` (flat-plate air force along the part's local Y, which is what lets wings produce lift).

Sensors produce brain inputs (`sensorChannels` in `src/agents/AgentIO.ts` lists the exact channel names). Actions consume brain outputs in `[-1, 1]`, mapped to `[min, max] × scale` with optional smoothing and inversion. `dof` picks which axis of a ball joint a joint action drives (0 x, 1 y, 2 z). Joint-angle and joint-velocity sensors give one channel per axis. `savedBrain` is a `SerializedGenome` used by previews and as the seed of the next training run. It is cleared automatically when sensors, actions, hidden layers or activation change, because the old brain would no longer fit.

## Rewards

`RewardRule { type, value, axis, targetId, jointId, formula, rangeId, enabled }`. Per-step rules (velocity, upright, stability, groundContact, survival, energy, formula, targetDistance progress, pathProgress) accumulate `value × quantity × dt` (or per metre gained). Event rules (goalEnter, hazardTouch, boundaryLeave, collisionCount, completionTime) add `value` per event. Zones also apply their own `value` by role. `formula` uses a whitelisted expression parser (`src/rewards/Expr.ts`, no `eval`); its variables are listed in the UI.

## Animation

- `Track { target, locked, keys: Keyframe{frame, value[], interp: linear|step}[] }`.
- Targets that are **evaluated**: `obj:<id>:position`, `obj:<id>:rotation` (viewport and, for kinematic bodies, the simulation), `obj:<id>:scale` (viewport only), `obj:<id>:active`, `joint:<agentId>:<jointId>:angle` (one value per axis: `[angle]`, `[x, y, z]` for ball joints, `[metres]` for sliders), `emitter:<id>:active`, `reward:<id>:active`.
- The UI inserts keys for object position/rotation and joint angles. The `…:active` targets are supported by the engine, but they are only created through the data model today. Time ranges are the UI way to switch things on and off.
- `TimeRange { name, start, end, color, active }`: referenced by `rangeId` on objects, joints, emitters and reward rules. `Marker { name, frame }`.

## Training and runs

`TrainingConfig { agentId, algorithm: ga|es|neat|rl, populationSize, generations (0 = until stopped), episodeSeconds, mutationRate, mutationAmount, crossover, elitism, selection, seed, workers (0 = auto), preserveChampion, randomizeSpawn, learner? }`. `rl` is reserved and refused at start (not implemented).

`learner` is the version of the rules that breed the next generation. It is written into the settings of a training when it starts; in the settings of a project it has no effect. Missing means 1, the first rules: always equally strong changes. A run is trained again, and goes on, by the version it was made with. Since version 2, `mutationAmount` is where the size of the changes begins; it then moves between 0.05 and 3 times that value. `mutationRate` stays as it is (NEAT uses at least 0.2; for the evolution strategy it is the learning rate, and 0.1 moves the mean brain all the way to the weighted middle of the best samples). `preserveChampion` also keeps the champion in every generation, whatever `elitism` says; only an evolution strategy with a population below 4 has no room for it and just remembers it.

`SerializedGenome { nodes{id, kind in|hidden|out|bias, label, layer}, conns{from, to, w, on, innov}, activation }`. One graph format serves all three algorithms: a fixed-topology MLP is a layered graph, and NEAT grows it.

`GenerationStats` per generation: best/avg/median/worst, survival and completion rates, average duration, diversity, species, the mutation rate and the size of the changes that made it (`mutationAmount`; missing in runs recorded before learner 2, where it was the setting all along), mean reward per rule, the best individual's breakdown, outcome counts, a 10-bin fitness histogram, mean action and sensor activity, wall time. `SavedRun` stores the config, all stats and the champion genome.

## Storage

- Projects: IndexedDB database `nthgen`, store `projects` (key = project id, value = JSON text), with a localStorage fallback (`nthgen.project.<id>`).
- Recovery copy of unsaved work: localStorage `nthgen.recovery`. It is offered on next start if newer than the stored project.
- Preferences: localStorage `nthgen.prefs`. Last opened project: `nthgen.last`.
- Export/import: the same JSON as a `.nthgen.json` file. An import always gets a new id, so it never overwrites a stored project.
