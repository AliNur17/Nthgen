# What the new templates need, and what the engine offers

A template is only project data. Everything in this table is a general feature that any project can use from the normal UI.

Challenges: **1** pick and lift, **2** rough terrain climb, **3** strategy board, **4** drone in city wind, **5** drone in a sandstorm, **6** roadster ramp flip.
"Before" is the state found by the audit of commit `a59d8c1`; file references are to that commit unless a file is new.

| Capability | 1 | 2 | 3 | 4 | 5 | 6 | Before | Where, and what was found | Now |
|---|---|---|---|---|---|---|---|---|---|
| Gripping and holding by friction | ● | | | | | | exists | Slider jaws + friction hold 0.1–2 kg (measured). `Sim.ts:206` sliders, `:280` part friction, `:140` object friction | exists |
| Loose bodies | ● | ● | ● | | | ○ | exists | `physics.body: 'dynamic'`, `Sim.ts:132` | exists |
| Friction per surface | ● | ● | ● | | | ● | exists | `PhysicsProps.friction`, `BodyPart.friction`, `settings.groundFriction` | exists |
| Ramps and ledges | | ● | | | | ● | exists | `ramp`, `stairs`, `MeshData.ts:29` | exists |
| Uneven ground, rocks, many loose stones | | ● | | | | | partial | Any mesh can be static ground; no shape or tool makes one | |
| Tracked or skid-steer drive | | | ● | | | | exists | One `jointSpeed` action drives several wheels, `Sim.ts:590`. Nothing draws the belt | |
| Thruster on any body | | | | ● | ● | ● | partial | `thrust`, `Sim.ts:606`: axis and mount. No own force, no reaction torque | |
| Wind: steady, gusting, turbulent; everywhere or in a zone | | | | ● | ● | | missing | | |
| Dust: visibility, sensor noise, drag | | | | | ● | | missing | Emitters are only a picture | |
| Several agents in one run | | | ● | | | | missing | One agent per `Sim`, `Sim.ts:89`; others are hidden | |
| Opponents with a script or a trained brain | | | ● | | | | missing | `savedBrain` and keyframes exist, but only for the one agent | |
| Taking pieces: contact events with values | | | ● | | | | partial | `collisionCount` knows no object and no value, `Sim.ts:560` | |
| Objectives: height, holding | ● | | | | | | missing | `formula` knows only the root body, `Sim.ts:726` | |
| Objectives: total rotation, landing upright | | | | | | ● | missing | | |
| Objectives: ordered stages, success by a rule | ● | ○ | ● | ○ | ○ | ● | missing | Only goal and path zones can succeed, `Sim.ts:671, 697` | |
| Sensor: orientation | ● | ● | ● | ● | ● | ● | exists | `rotation`, `Sim.ts:431` | exists |
| Sensor: angular velocity | | ● | | ● | ● | ● | missing | | |
| Sensor: contact with a chosen thing | ● | | ● | | | ● | partial | `groundContact` cannot say with what, `Sim.ts:447` | |
| Sensor: relative position of any object | ● | ● | ● | ● | ● | ● | partial | `targetDistance` has no height and turns with the root only, `Sim.ts:441` | |
| Sensor: local airflow | | | | ● | ● | | missing | | |
| New conditions in every attempt | ● | ● | ● | ● | ● | ● | partial | Only the start of the agent, `Sim.ts:103` | |

● needed, ○ useful. No new physics engine is needed, and old projects keep loading and scoring as before.
