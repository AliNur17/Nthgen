# Nthgen data model

Source of truth: `src/model/types.ts`. Defaults: `src/model/defaults.ts`. Load/migrate: `src/persistence/Serializer.ts`.

Every project is **one plain JSON document** (no classes, no cycles). The editor, the simulator, the training workers and the file format all use that same object, so a project file is just `JSON.stringify(project)`.

## Versioning and migration

- `schemaVersion` (currently `3`, constant `SCHEMA_VERSION`).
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

`GenerationStats` per generation: best/avg/median/worst, survival and completion rates, average duration, diversity, species, the mutation rate and the size of the changes that made it (`mutationAmount`; missing in runs recorded before learner 2, where it was the setting all along), mean reward per rule, the best individual's breakdown, outcome counts, how many of each were a success (`won`; missing in older runs, where only the goal was one), a 10-bin fitness histogram, mean action and sensor activity, wall time. `SavedRun` stores the config, all stats and the champion genome.

## Storage

- Projects: IndexedDB database `nthgen`, store `projects` (key = project id, value = JSON text), with a localStorage fallback (`nthgen.project.<id>`).
- Unsaved work: localStorage, one key `nthgen.recovery.<random>` per page load: `{at, base, noRuns, project}`. `at` is the time of the last change, `base` the save it started from (missing: never saved), `noRuns` says that the saved runs did not fit. A page holds a Web Lock with the name of its key; a copy without one was left behind and is listed on Home under *Unsaved work*, one entry per copy. Older versions wrote the bare project under `nthgen.recovery`; it is still read. Runs and checkpoints of a project that was never saved are deleted with its last copy.
- Preferences: localStorage `nthgen.prefs`. Last opened project: `nthgen.last`.
- Export/import: the same JSON as a `.nthgen.json` file. An import always gets a new id, so it never overwrites a stored project.

## Version 3: optional fields

All of these may be missing, and then everything works as it did before they existed. The simulation must not draw a random number, add a body or take another path for a project that has none of them.

**References.** `Ref` = id of an object, zone or agent, or `team:Name` (every object and agent with that `team`). Where a body is asked for, also a joint id of the agent the rule or sensor belongs to. A target that was taken out of the scene counts as missing. For a team, the target is its nearest member still there, seen from the body that measures; an agent does not count itself. An id that nothing in the project has means the nearest goal, as in older versions.

**Agents in one run.** The run has one scored agent (`training.agentId`, else the first). Every other visible agent with `joins` takes part in its world: `'brain'` uses its `savedBrain` (if that is missing or does not fit: still), `'formulas'` the `formula` of its actions, `'still'` the default of its actions. Keyframed joints move in all three. Agents push each other; the bodies of one agent still pass through each other. The others are never scored and never fail or end the attempt. They count for raycasts, ground contact, `collision` and `collisionCount` as objects do. An object whose mask leaves out layer 15 (the agents) lets all of them through. Agents of one body share a collision layer; each one with several bodies needs a layer that no object is on (13 of them when all objects are on layer 0), and beyond that they pass through each other. One that the physics cannot follow any more is taken out.

**Formulas of actions.** `ActionDef.formula` gives the raw output (−1…1, clamped), before `invert`, `min`, `max`, `scale` and `smoothing`. Names: the labels of the agent's own enabled sensor values with `_` for everything that is no letter or digit (`sensorVars` in `AgentIO.ts`; "Front eye[2]" → `Front_eye_2`), and `t`. A run of the scored agent without a brain uses them too, so that a script can be tried on its own.

**`contact` rule.** `jointId` = who touches (Ref; null = any body of the scored agent), `targetId` = what is touched (Ref; null = any object or agent, not the floor). Pays `value` × `worth` of the touched thing (missing: 1) each time a touch begins (with the same quarter second of rest as `collisionCount`). `take` then removes what was touched: its bodies are disabled, it goes into `Sim.gone`, it is no longer drawn, sensed or a target. The scored agent itself is never removed. An object goes with everything inside it. `jointId` can also be an object or another agent; two static objects never touch, any other pair does.

**`condition` rule.** Pays `value` once, as soon as `formula` has been above 0 for `hold` seconds in a row.

**`after`.** The rule (of any type) counts only once the named `condition` or `contact` rule has been met. A condition starts to measure its `hold` only then. Rules are worked out in the order of the list, and a rule counts from the step after the one it waits for was met: a chain of stages can be met one per step, whatever its order in the list.

**`ends`.** Being met ends the attempt, with the name of the rule as its outcome: `'success'` like a goal zone (also pays `completionTime`), `'failure'` like a hazard.

**`change`.** A formula rule pays `value` × (result now − result one step before). Its first step, and the first one after `after` is met, pays nothing.

**Formula names of rules**, besides the old ones: `RULE_VARS` in `Expr.ts`. `targetUpright` of a team is that of its least upright member. They are about the rule's `jointId` (null = root body; for `touch`: any body) and `targetId`. A rule can name an object as `jointId`; the UI offers that for contact rules only, because in other rules an object that was taken counts as the root body. Worked out only for formulas that name them. When the target is missing, they and (in a condition) `dist` have no value: no comparison with them is true, and arithmetic with them gives 0.

**`vary.tumble`** turns an object at random about all three axes. **`vary`.** At the start of an attempt an object or zone gets a random shift (± `move` per axis), a turn about the vertical (± `turn` degrees), mass and friction × (1 ± share). Children go with their parent. The numbers come from their own generator, made from the seed of the attempt, so nothing else changes. Same seed, same conditions. What an object gets depends only on the seed and its name (and which one of that name it is), so adding, deleting or sorting others changes nothing.

**New conditions in training.** `training.randomizeSpawn` = every generation gets a new seed, for everything random: start, `vary`, gusts, noise. `training.attempts` = n: every brain is tried n times, with the seeds `seed + k·104729`; its score is the mean, it succeeds if more than half of its attempts do, and all brains of a generation meet the same n conditions.

**Air.** `settings.air` everywhere, `zone.air` (role `air`) inside a zone, instead, fading out over the 30 cm around it; where such zones overlap, the last in the list. `wind` steady, `gust` along the wind with `period`, `turbulence` in every direction, both different at places `scale` meters apart; a pure function of place, time and the seed of the attempt. The air pushes every moving body by its size, and parts with `aero` by their plate. `dust` 0…1 ends rays early, adds noise to sensors that look at a distance, slows bodies a little more, and hazes the view. A zone does not know about walls: shelter is made with a zone of still air.

**Thruster** = the action type `thrust`. `maxForce` N at output 1 (missing: the agent's weight), `reaction` N·m per newton about the push axis. `propellant` N·s in its tank, used up by |force| × time (missing: endless); its mass is not modelled.

**`deadZone`** (any action): outputs this near to 0 count as 0; the rest is spread over the full range.

**Suction** = the action type `suction`. A fan at `mount` that pulls its body and the first surface along the body's own −Y together, with `maxForce` N at output 1 (missing: the agent's weight): fully up to half of `reach` m (missing: 0.4), then less and less.

**Damage.** `failure.toughness` m/s (missing: nothing breaks). In every step the agent's change of speed that neither gravity nor its own pushes explain is a hit; what goes beyond a fifth of `toughness` adds to the damage, 1 at a stop from `toughness`. Damage weakens drive, thrust and suction in proportion, and at 1 the attempt ends as “Wrecked”. Sensors and formula names `damage` and `propellant`.

**Sensors.** `relativeRotation`: the target’s up (Y) and front (X) axes in the body’s own axes, six numbers. `angularVelocity`: own axes, rad/s ÷ `range`. `relativePosition`: vector from the body to the target in the body's own axes ÷ `range`; when it is longer than 1 it is shortened to 1, keeping its direction; zeros without a target. `touch`: 1 while the body (null = any) touches `targetId` (null = anything). `airflow`: air velocity minus the body's own, in its own axes, ÷ `range`. With `normalize` off all of them give plain units. `velocity` with `local`: own axes, ÷ `range`.

**Shapes.** `letterN`: a small n on two feet; unless its collider is set otherwise it collides as several convex pieces, so its arch stays open. `curve`: a plate that starts level at its lowest point and bends up toward +X through `arc` degrees (missing: 180), `segments` = flat pieces. `terrain`: rough ground, `size` = extent and greatest height, `segments` = squares along each side, `seed` = which one. `rock`: an irregular stone inside `size`, few enough corners for a convex collider, `seed` = which one.
