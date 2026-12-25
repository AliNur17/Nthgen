# Decluttered interface and mouse-only navigation

Approved 2026-12-24.

## Intent

Every mode shows every tool. At 1440×860, Build has 101 controls on screen and the 3D view gets 39% of the window. Show only what the current mode and selection need, give the space back to the scene, and make every camera move possible with the mouse alone.

**Goals:** far fewer controls on screen; a much larger 3D view; orbit, pan, zoom, focus and view changes without the keyboard.
**Non-goals:** new modelling features, a light theme, touch gestures.
**Anti-goals:** losing a feature or a shortcut; hiding a warning.

## Approaches

1. **Contextual tools and floating panels (chosen).** Tools and panels appear with the mode and selection; the 3D view fills the window behind them.
2. **Restyle only.** Cheaper, but all 101 controls stay.
3. **Everything in the command palette.** Cleanest look, but it forces the keyboard, which works against mouse-only use.

## Interface

```
┌ ◆ My first walker ▾ Save ↶ ↷  Build Rig Animate Experiment Train Analyze  ▶ ⋯ ┐
│ ┌ Scene ┐                                                     (axis ball)     │
│ └───────┘                      3D view                    ┌ Inspector ──┐     │
│                       1/6 · hint                          │ if selected │     │
│          [Select Move Rotate Scale | Add ▾ Draw ▾]        └─────────────┘     │
│                                                                      View ▾   │
└───────────────────────────────────────────────────────────────────────────────┘
```

- **Dock** (bottom centre): at most 7 entries per mode. A tool picked by shortcut that the mode does not list is shown while it is active. Tool options (plane, role, coordinates, finish) sit above the dock only while they apply. The plane choice shows only for Points, Lines and Polygon, the only tools that use it.
- **Top bar:** the mark opens the home screen. File actions and project settings are under the project name. Save shows only with unsaved changes. Training status shows only while training. Palette, preferences, help and tour are under ⋯.
- **View menu** (bottom right): snap, grid size, shading, overlays, orthographic, frame, fit, statistics. Agent issues and low frame rate show as a chip beside it.
- **Scene panel:** search opens from an icon. Limbs start collapsed and open when something inside them is selected.
- **Inspector:** hidden when nothing is selected. World physics is in project settings and in Experiment.
- **Timeline:** Animate only. Frame rate, start, end and key scaling move into its ⋯ menu.
- **Hint:** one line with progress such as `1/6`, dismissible.
- **Experiment and Train:** explanations become hover help. Buttons that cannot work yet are hidden. Rare training settings move under Advanced.
- **Play** in Build and Rig runs the timeline when there are keyframes, otherwise a preview, because the timeline is no longer visible there.

## Mouse navigation

| Gesture | Result |
|---|---|
| Left-drag (except on a gizmo, in Box select, Freehand, Objective, or mesh edit) | Orbit |
| Middle-drag / right-drag | Orbit / pan |
| Wheel | Zoom toward the cursor; the step follows the distance to what is under it, and never stalls |
| Double-click an object | Fly to it. If that would mean backing away, go to the clicked spot |
| Double-click the ground | Fly to that spot |
| Right-click | Menu: focus, fit all, views; duplicate, hide, delete for an object |
| Axis ball | Drag to orbit; click an axis to snap to that view, again for the opposite one |

Orbiting out of a snapped view returns to perspective. Camera flights take 0.35 s, stop on any press or wheel, and are instant with Reduce motion. Every camera change is stored, so saving no longer moves the view. Fit all ignores lights.

## Left to the builder

Colours, spacing, icons, exact wording, file layout.
