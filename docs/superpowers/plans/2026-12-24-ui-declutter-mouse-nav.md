# Decluttered Interface and Mouse Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show only the controls the mode and selection need, over a full-size 3D view that can be navigated with the mouse alone.

**Architecture:** Camera maths lives in a pure module (`nav.ts`) that `Viewport` applies. What the dock shows per mode is plain data (`dock.ts`) that the toolbar renders. All menus share one fixed-position popover (`menu.ts`), so no container clips them.

**Tech Stack:** TypeScript, three.js, vanilla DOM, vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-ui-declutter-mouse-nav-design.md`

## Global Constraints

- No new dependencies.
- Every existing command id and shortcut keeps working.
- At most 7 dock entries per mode.
- Camera flights: 350 ms, instant when `prefs.reducedMotion`.
- `npm run build` (type-check included) and `npm test` pass after each task.

## Review Focus

- Wheel over the sky or the far horizon: a bounded step, never a jump of hundreds of metres (Task 1).
- Wheel in repeatedly against a wall: keeps moving, never NaN or stuck (Task 1).
- Double-click on a huge floor: goes to the spot instead of backing out to show the whole floor (Task 1).
- Right-click Delete while editing a mesh: must not delete the whole object (Task 3).
- Saving after a camera move: the view stays put (Task 2).

---

### Task 1: Camera maths

**Files:** Create `src/editor/nav.ts`; Test `tests/nav.test.ts`

**Interfaces — Produces:**
- `interface Pose { p: Vec3; target: Vec3 }`
- `zoomPose(pose: Pose, ray: Vec3, notches: number, depth: number | null): Pose`; positive notches zoom in; `ray` is a unit vector; `depth` is the distance to what is under the cursor
- `zoomOrtho(pose: Pose, anchor: Vec3, notches: number): Pose`
- `flyPose(a: Pose, b: Pose, t: number): Pose`; `t` in 0..1, already eased
- `focusPose(pose: Pose, hit: Vec3 | null, box: { c: Vec3; r: number } | null): Pose | null`
- `wheelNotches(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number`, clamped to ±3

- [x] Write tests: in then out at the same point returns to the start; 200 notches against a wall stay finite and keep moving; no depth steps by the pivot distance; `zoomOrtho` keeps the anchor fixed on screen; `flyPose` hits both ends and keeps its distance on the way; focusing a small box centres it; a box bigger than the view goes to the hit point; hits beyond 200 m return null.
- [x] Run `npx vitest run tests/nav.test.ts`; expect failure (module missing).
- [x] Implement, run again, expect pass.

### Task 2: Viewport and pointer handling

**Files:** Modify `src/editor/Viewport.ts`, `src/editor/Tools.ts`; Create `src/editor/AxisBall.ts`

**Interfaces — Produces on `Viewport`:** `flyTo(pose: Pose, done?: () => void)`, `focusAt(ev)`, `focusSel(s: Sel)`, `restoreCamera()`, `leaveAxisView()`, `orbitBy(dx: number, dy: number)`; `Tools.onContext: (e: PointerEvent) => void`; `class AxisBall { el; constructor(vp) }`

- [x] Wheel: handle in the host's capture phase, so OrbitControls keeps only touch pinch.
- [x] Left-drag orbits in every tool except `boxselect`, `freehand`, `objective` and mesh edit; a drag of 3 px or more leaves a snapped axis view.
- [x] Double-click calls `focusAt` in `select`, `boxselect`, `move`, `rotate`, `scale`. A right press that moves 5 px or less calls `onContext`.
- [x] Store the camera after every wheel, flight and ball drag. `fitAll` skips lights.

### Task 3: Menus, dock and shell

**Files:** Create `src/ui/menu.ts`, `src/ui/dock.ts`; Modify `src/ui/Toolbar.ts`, `src/app/App.ts`, `src/styles/*.css`, `src/ui/TimelinePanel.ts`; Test `tests/dock.test.ts`

**Interfaces — Produces:** `popover(at: HTMLElement | { x: number; y: number }, body: Node[], opts?: { up?: boolean; right?: boolean; label?: string }): () => void`; `menuItem(label, run, opts?)`; `TOOLS: Record<string, ToolInfo>`; `dockFor(mode: AppMode, active: string | null): DockEntry[]`

- [x] Write tests: every command of the old toolbar is reachable from some mode's dock or the View and inspector list `ELSEWHERE`; no mode exceeds 7 entries; an active tool the mode does not list is appended.
- [x] Implement the data, the popover and the shell. The right-click menu offers object commands only outside mesh edit.
- [x] Run `npm test` and `npm run build`.

### Task 4: Panels

**Files:** Modify `src/ui/Hierarchy.ts`, `Inspector.ts`, `ExperimentPanel.ts`, `TrainPanel.ts`, `Home.ts`, `Onboarding.ts`, `dom.ts`

- [x] Scene panel, inspector, experiment and training changes from the spec. Tour steps point at elements that exist in their mode.

### Task 5: Check in the running app and document

**Files:** Modify `README.md`

- [x] In a real browser: every gesture in the table, every mode's screenshot, no console errors, and the control count and view share against the 101 and 39% baseline.
- [x] Update the README's Using it, Mouse and Architecture sections.
