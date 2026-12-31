# Nthgen Lab

A browser-based visual laboratory for building agents in 3D environments, simulating them with real rigid-body physics, and evolving their neural-network brains.

Build a world → rig a body → (optionally) animate → choose sensors, actions and rewards → train → analyze. All of it happens in one project, in one tab, saved locally in your browser.

## Run it

Requires Node 20+ and a recent Chromium, Firefox or Safari with WebGL2 and WebAssembly.

```bash
npm install
npm run dev          # http://localhost:5173
npm run build        # type-check + production build into dist/ (serve it with any static server)
npm run preview      # serve dist/ locally
npm run build:single # dist-single/index.html: one self-contained file you can open from disk
npm test             # unit + simulation tests (vitest)
```

`dist-single/index.html` opens straight from the file system. Browsers block module workers on `file://`, so training there runs on the main thread in small time slices: it works, but more slowly than the served build, which evaluates in parallel workers. (The build also writes an unused `evalWorker-*.js` next to it; you can ignore it.)

### Publish it on GitHub Pages

The workflow in `.github/workflows/pages.yml` tests, builds and publishes `dist/` on every push to `main`. The build uses relative paths, so it works at `https://<user>.github.io/<repo>/` with no config change. The workflow in `.github/workflows/check.yml` runs the tests and the build on every pull request, without publishing anything.

1. On GitHub, open the repository → **Settings → Pages**. Under **Build and deployment**, set **Source** to **GitHub Actions**. Pages on a free plan needs a public repository.
2. Commit and push to `main`:
   ```bash
   git add -A
   git commit -m "Publish Nthgen"
   git push -u origin main
   ```
   `inspire_only/`, `node_modules/` and the build folders are git-ignored, so they are not pushed.
3. Watch **Actions → Deploy to GitHub Pages**. When it finishes, the site is at `https://<user>.github.io/<repo>/` (the link also shows on the run and under Settings → Pages). If the first run failed because Pages was not enabled yet, enable it (step 1) and press **Re-run all jobs**.
4. Each later push to `main` republishes. A failing test stops the publish, and the last good build stays live. You can also publish by hand from **Actions → Deploy to GitHub Pages → Run workflow**.

Visitors' projects stay in their own browser (IndexedDB); nothing is sent to GitHub.

## Using it

The 3D view fills the window and everything else floats over it: the **Scene** panel (left), the tools for the current mode (bottom), and the settings of whatever is selected (right). File actions are under the project name; preferences, help and the command palette are under **⋯**; snap, shading, overlays and statistics are under **View**.

1. **Home** (the logo, top left): pick a template (first Robotic arm: stand the letters up, Rough terrain climb, Strategy board, Drone in city wind, Drone in a sandstorm and Roadster ramp roll; then Blank, Quadruped, Biped, Flapper, Car, Reacher, Balancer, Obstacle avoidance and Custom goal) or open a saved project. Each template card shows its agent, its difficulty and its goal; pressing it also tells what the agent controls and what to try changing first. The tab **Unsaved work** lists what earlier visits left without saving, also after a crash: *Recover* opens it, still unsaved, and *Discard* throws it away. Nothing you start, open or import replaces it.
2. **Build**: add primitives or import a model from **Add** (.obj, .glb, .gltf; each part becomes its own object). From **Draw**, draw points/lines/polygons on a chosen drawing plane (with exact coordinate entry), sketch walls, paths and regions freehand, and drag out objectives (goal, hazard, reward, penalty, boundary, finish, spawn, path). Select a mesh and press **Tab** to edit points, edges and faces (extrude, inset, fill, connect, subdivide, merge, dissolve, mirror, spin, flip/recalculate normals).
3. **Rig**: build any body you like from your own objects. In Rig mode every object shows its **centre-of-mass node**. With the Joint tool, click an object to make it the first body. With a body selected, click another object to connect them **centre to centre**: it becomes a new body with its node at its centre of mass and its pivot where the two meet. The object's **Use as…** menu offers the same actions: **New body** and **Body joined to another…**. Each joint is a **hinge** (1 axis), **ball** (3 axes) or **slider** (linear), with its own pivot, limits (the filled wedge at the joint shows how far it can swing), motor and control mode, shown as a coloured badge with its letter in the Scene panel, in the inspector and on the joint itself in Rig mode (**S** gray stiff, **A** blue AI, **T** yellow timeline, **H** green hybrid, **P** white passive; orange = selected). Marker shapes tell the types apart: sphere hinge, octahedron ball, cube slider. A pivot away from the node shows as a small white dot: click it (Select or Joint tool) to get a move handle and drag it, or use **Drag in viewport** in the inspector. With **Snap** on, the dragged axis lands on the grid lines you see (world grid, the grid size in the View menu). You can also place bare joints, weld objects onto a body, mirror limbs, or convert a line structure into a skeleton.
4. **Animate**: keyframe objects (position/rotation) and joint angles, define **time ranges** (drag to move, drag the edges to resize, double-click to rename) and markers. Ranges switch objects, joints, emitters and reward rules on and off during an episode.
5. **Experiment**: sensors (20 types), actions (13 types, including **suction**: a fan that pulls a body onto walls and ceilings, and **thrust**: a brain-controlled push on any single body, stiff joints included, that moves the whole model; its flame starts at a **mount** point, by default on the surface opposite the push, and a mount off the push axis also twists the body), reward rules (16 types including a safe formula), failure conditions, spawn randomisation, physics settings. **Run preview** simulates the agent live, with sensor, action, joint-angle and per-rule reward readouts. The view draws what each sensor and rule measures (lines to targets and nearest points, contacts, speeds, rays) and lists what each rule pays; point at a sensor or rule in the panel to see it alone, for a joint angle or a clock too. The **plot** in the preview's panel is a slider: click a spike in it and the view, the values and the marks show that moment, step by step with the arrow keys; Play goes on from there, and the button beside it shows the plot large. **View → Physics shapes** shows what the engine works with, at rest and during a run: the real collision shapes, the middle of each body's mass, the weight, and how far each joint may turn. **Manual test** is the motion test: drive every action with sliders, and pose **any joint axis directly**, even ones no action controls (double-click a slider to release it). It needs no sensors, actions or rewards, so you can check what a body can physically do before setting up training.
6. **Train**: genetic algorithm, evolution strategy or NEAT-style evolution. Chance proposes the changes, the scores decide what is built on: only the best quarter of a generation has children (with NEAT, the best quarter of each species), and the evolution strategy moves its one brain in the middle toward the best quarter of the changes it tried. With **Keep champion** on, the best brain stays in the next generation, where it is tested again. **Mutation amount** (**Noise** for the evolution strategy) is the size of the changes at the start; from then on it follows the results, larger when more than one change in five helps and smaller when fewer do. As long as all brains score the same there is nobody to build on, so new ones are tried. Start, pause, resume, stop, restart, skip a generation, start again from the champion. A training that was stopped, has finished or was cut off with its tab can **go on** from its last checkpoint, with the same results as if it had never stopped. **Watch** the *Best* agent of the last generation, a *Typical* one (with the middle score), *All* (up to 24, from the best to the worst, with the best in front) or the *Champion* of all generations, each replayed with the exact seed it was scored with. When the typical one gets better too, the whole population learns, not only the best. The best one starts playing by itself after the first generation; turn that off with **Watch the best** if training or the picture is slow on your computer. While training runs, a clearly better brain takes over once the replay has been on screen for 4 seconds; a smaller gain waits until the replay has ended. A replay that you paused is left alone. After training, the newest one plays once, to its end. While one agent plays, **Reward breakdown** lists every active rule with its weight and what it has paid; point at one to see in the view what it measures. Joint markers and limits are hidden in this mode (bring them back under **View**). Before **Start**, goals that the body cannot reach (or not in time) and rules that can never pay are named, with a button that repairs them. So is a goal that pays only on arrival while no rule pays for getting nearer: until an agent gets there by luck, the scores cannot tell a good brain from a bad one. You are also told when waiting or giving up pays more than trying. Afterwards the results say in plain words how the episodes ended, whether the whole population learns, only the best does or learning has stalled, which rules never paid and which one takes away more than the others give. Save runs and push the champion brain into the agent; **Export brain** and **Import brain…** in the agent’s Brain section move a brain between projects as a file, and say what is different when it does not fit the body.
7. **Analyze**: fitness, success rates, fitness distribution, reward breakdown, outcomes, action and sensor usage, diversity, timing. Pick any generation, compare saved runs (each line has its own colour, dash pattern and name; a table lists the settings, rules, joints and objects that were different), export CSV/JSON. Every training is kept here when it ends: the last 20 without a name, and every run that has one. A run can be **trained again** with its project, settings and seed as they were, which gives the same curves in the same browser, or it can go on for more generations. Runs from before the present way of breeding do both by the old rules; a comparison names it as *Way of breeding*. The **brain viewer** shows the real network: click a connection to re-weight or disable it, watch live activations during a simulation, and save the edited brain into the agent.

The app opens on Home. The tour (**Take the tour** there, or **⋯**) and one-line hints at the bottom left walk you through this loop on a sample walker. The **?** beside a setting explains it. **⋯ → Preferences** has a larger interface size, high contrast and reduced motion.

### Mouse

Everything about the view can be done with the mouse alone:

| | |
|---|---|
| Click | Select (Shift adds) |
| Drag | Orbit, in every tool where dragging has no other use, even when the drag starts on an object |
| Dragging an arrow, ring or box of the selection | Move, rotate, scale. Type a value meanwhile, such as `1.5`, `25 cm`, `90` or `50%`: Enter takes it, Esc cancels the drag |
| Right-drag | Pan |
| Wheel | Zoom toward the cursor |
| Double-click | Fly to an object, or to a spot on the ground |
| Double-click, but hold the second click and drag | Move through the scene along the ground; in a straight view, slide the picture. With Select, Move, Rotate and Scale |
| Right-click | Menu: focus, fit all, standard views, duplicate, hide, delete |
| Axis ball (top right) | Drag to orbit; click an axis to look along it, click again for the other side |

While an agent runs, the camera follows it, also upward when it climbs; you can still orbit, move, pan and zoom, and the view returns when the run stops. Of several agents it follows the one in front, and with each new replay it goes back to the start. Turn it off with **Follow the running agent** in the View menu (it starts off when **Reduce motion** is on).

Dragging draws a selection box with the Box select tool and in mesh edit mode, and draws with Freehand and Objective. Middle-drag and Alt+left-drag orbit there too. Holding the second click changes nothing about these drags; with the other drawing tools, Measure and Joint it orbits. In the timeline, Ctrl+wheel zooms time and Shift+wheel scrolls it.

### Exact building

- **Typing during a drag** gives an exact move, turn or scale (see above). It wins over the grid.
- **Several objects at once**: with more than one selected, the panel shows what they have in common. A field that differs reads “mixed”; a new value goes to all of them in one undo step.
- **Snap** (status bar) lands on the grid and, close to another object, on its corners, edges and faces, so two walls meet with no gap; a yellow mark shows where. Hold **Ctrl** for the opposite. *Snap to objects too* and the grid size are in the View menu.
- **Axes** (above the tools, with Move and Rotate): *World* follows the grid, *Own* the object itself, so a turned wall slides along its length. **Around** says whether several things turn and grow around the last selected one or around their middle.

- **Measure** catches corners and edges near the pointer (a yellow mark shows which); the length is shown while the second point is still open. The status bar reads the **size** of what is selected.
- **Right-click an object** for *Drop to ground* (it rests on whatever is below), *Row of copies…* (how many, which way, the free gap between them), *Scatter copies…* (how many over which area; each gets its own place, turn and size and comes down onto what is there) and, with several selected, *Align and space…* (sides or middles in line with the last selected; equal or typed gaps).
- **Course pieces** in *Add*: *Ramp*, *Curved ramp* (bends up as far as upside down), *Stairs* and *Gap*; *Letter n* is a solid with a true hollow, for gripping and stacking. Length, height, number of steps and the gap are fields in Properties. They go up along +X, the way the template agents walk. *Rough ground* and *Rock* come in thousands of variations, by number; turn rough ground for a rough slope, and make rocks dynamic for loose ones.
- **Wind and dust**: for the whole scene in the project settings, or in a zone. Dust shortens rays and blurs distance sensors.
- **Several agents in one run**: an agent can join the runs of another with its saved brain, with a script for each action, or standing still. Agents and objects have a team and a worth, and a *contact* rule can take what is touched. Rules can wait for each other, so a task can have stages.
- **Differs each attempt** (objects, zones): place, turn, mass and friction change within limits you set, so that a brain does not learn one layout by heart.
- **A block from an outline**: choose *Draw → Polygon*, set a *Height* above the tools, click the corners and then the first one again. Height 0 draws a flat face.
- **Library**: right-click an object or an agent and choose *Save to library…*; *Add → From library…* puts a copy into any project in this browser, a trained agent with its brain. Keys on the timeline and reward rules stay behind.
- **Ctrl+K** also finds objects, agents and joints by name. **Right-click Undo** (or *Undo history…* in the search) lists every step to jump to.

### Touch

| | |
|---|---|
| Tap | Select |
| One finger | Orbit; with Box select, Freehand and Objective it draws |
| Two fingers | Zoom and pan; whatever the first finger had begun is taken back |
| Hold still | The right-click menu |
| Tap twice | Fly to an object, or to a spot on the ground |
| Tap twice, but hold the second tap and drag | Move through the scene along the ground |
| Timeline | Drag a key, range or marker with one finger; two zoom and scroll the time |

### On a phone

The panels sit in one sheet at the bottom with the tabs **Scene**, **Properties** and **Run**; drag it up or down, or tap a tab. Starting a preview lowers it, so the view stays free. Work that needs precision is left out there and says so: editing a mesh, drawing points, lines and polygons, placing objectives and joints, editing keys, and changing single weights. A tablet has all of it.

### Keyboard shortcuts

| | |
|---|---|
| Q / B / G / R / S | Select, Box select, Move, Rotate, Scale |
| Shift+M | Measure |
| P / Shift+L / Shift+P / D | Points, Lines, Polygon, Freehand |
| O / J | Objective tool, Joint tool (click objects to make and connect bodies) |
| Enter / Shift+Enter / Esc | Finish drawing, close shape, cancel (Esc also stops a simulation, then deselects) |
| Tab | Toggle mesh edit mode |
| 1 / 2 / 3 | Point / edge / face selection (edit mode) |
| A, L, Ctrl+I | Select all, select linked (edit mode), invert |
| E, I, F, J, M | Extrude, inset, fill, connect, merge (edit mode) |
| X / Delete | Delete |
| Shift+D | Duplicate |
| H / Alt+H | Hide selected / show everything |
| Ctrl+G | Group selected objects |
| F / Home | Frame selected / fit all |
| Numpad 1 / 3 / 7 (Ctrl = opposite), 0, 5 | Front / right / top views, perspective, orthographic toggle |
| K or I | Insert keyframe for the selection |
| ← / → (Shift = start/end) | Step frame |
| Space | Play/pause (simulation, or timeline playback) |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+S / Ctrl+Shift+S / Ctrl+O | Save / save as / open |
| Ctrl+K or F3 | Command palette (every command is searchable) |
| F1 | Help |
| Alt+1 … Alt+7 | Switch mode |
| Timeline (focused) | Delete deletes keys, Ctrl+C / Ctrl+V / Ctrl+D copy, paste, duplicate at playhead, Ctrl+A selects all keys, Ctrl+←/→ selects the key before or after, ↑/↓ goes to another track, Alt+←/→ nudges keys |

## Architecture

```
src/
  model/        types.ts (schema), defaults.ts
  geometry/     MeshData.ts: polygon mesh ops (extrude, inset, fill, subdivide, ...), centre of mass, validation
  scene/        SceneUtil.ts: world transforms, zones; Tree.ts: parents, children, whole copies, free places
  skeleton/     Skeleton.ts: hierarchy ops, forward kinematics (shared with physics), bodies from objects, mesh→skeleton
  animation/    Timeline.ts: tracks, interpolation, key editing, ranges
  physics/      Sim.ts: Rapier world per episode: agent bodies, hinge motors, sensors, actions, zones, rewards, failure;
                Moment.ts: what a run shows at one moment, marks of what is measured, shapes and masses for the physics view
  agents/       AgentIO.ts: sensor/action channel layout, brain shape; Setup.ts: the one check of whether an agent is ready, with repairs
  rewards/      Expr.ts: safe formula parser
  training/     NeuralNetwork.ts (graph genome), Evolution.ts (GA / ES / NEAT, each by the present rules and by the first ones, for older runs), Episode.ts,
                Checkpoint.ts (state between two generations), TrainingSession.ts (optimiser on main thread, evaluation in a Web Worker pool), evalWorker.ts, diagnosis.ts
  particles/    ParticleSystem.ts: GPU point particles with presets and event triggers
  persistence/  Serializer.ts (migrations), ProjectStorage.ts (IndexedDB + recovery), RunStorage.ts, Checkpoints.ts,
                BrainFile.ts, ModelImport.ts (OBJ/glTF), csv.ts
  templates/    the starter projects, one file each; templates.ts lists them
  editor/       Viewport.ts (three.js), nav.ts (camera maths), Tools.ts (pointer tools, gizmos), Walk.ts (moving through the scene by hand),
                AxisBall.ts, MeshEditOps.ts, AgentVisual.ts, Marks.ts (marks and physics shapes)
  app/          Store (state, undo/redo, events), Commands (registry, shortcuts, palette), Ops, SimController, Tape.ts (looking back at a run),
                watch.ts (which agents are replayed, and when a newer replay takes over), ProjectManager, App (shell)
  ui/           dock.ts (which tools each mode shows), Toolbar, menu.ts (popovers), EdgePanel (side panels),
                Sheet and phone.ts (the panels on a phone), Hierarchy, Inspector, Cards, TimelinePanel, ExperimentPanel, EpisodePlot, TrainPanel, AnalyzePanel, Charts, Home, Onboarding
```

- **Stack**: TypeScript, Vite, three.js for rendering, Rapier (WASM) for physics, vanilla DOM for UI (no framework).
- **One source of truth**: the `Project` JSON in `Store`. Every edit goes through `store.commit(label, fn)`, which takes a snapshot for undo, rolls back if `fn` throws, and notifies listeners.
- **The engine is one file**: Rapier's package carries its WebAssembly as text inside the script. `vite.config.ts` lets the served build load the same bytes as a separate file, once for the page and all training workers; the single-file build and the tests keep the text.
- **Physics is real**: every preview, replay and training episode builds a Rapier world from the project and steps it at `physicsHz`. Training workers run the very same `Sim` code headlessly, so what you watch is what was scored.
- **Data model**: see [docs/DATA_MODEL.md](docs/DATA_MODEL.md).

## Known limitations

- Reinforcement learning is **not implemented**: it is not offered, and an older project that uses it is refused at start.
- Particle collision is against the ground plane only.
- Ball-joint limits are enforced through motor targets (Rapier's JS API has no per-axis spherical limits), so a hard push can briefly exceed them.
- Motor gains use the inertia of the built pose, so poses that swing a lot of mass outward respond more slowly.
- The pivot handle sits on the pose shown at the current frame; it moves the pivot only (no rotate or scale). Imported models keep their units: rescale them if a model arrives the wrong size. glTF materials, skins and animations are not imported.
- Episode cost is roughly 0.4–1 s of CPU for an 8 s quadruped episode. Very large populations or many rays slow training on laptops, and the UI warns when generations get slow.
- Projects live in this browser's storage. Use Export to back them up or move them to another machine.
