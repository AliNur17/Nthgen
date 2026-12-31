# What the new templates need, and what the engine offers

A template is only project data. Everything in this table is a general feature that any project can use from the normal UI.

Challenges: **1** robotic arm that stands letters up (which replaced pick and lift and added the letter shape, colliders in several pieces, starts turned any way up, `relativeRotation` and `targetUpright`), **2** rough terrain climb, **3** strategy board, **4** drone in city wind, **5** drone in a sandstorm, **6** roadster ramp roll (which replaced the ramp flip and added the curved ramp, suction, propellant and damage).
"Before" is the state found by the audit of commit `a59d8c1`; file references are to that commit unless a file is new.

| Capability | 1 | 2 | 3 | 4 | 5 | 6 | Before | Where, and what was found | Now |
|---|---|---|---|---|---|---|---|---|---|
| Gripping and holding by friction | ● | | | | | | exists | Slider jaws + friction hold 0.1–2 kg (measured). `Sim.ts:206` sliders, `:280` part friction, `:140` object friction | exists |
| Loose bodies | ● | ● | ● | | | ○ | exists | `physics.body: 'dynamic'`, `Sim.ts:132` | exists |
| Friction per surface | ● | ● | ● | | | ● | exists | `PhysicsProps.friction`, `BodyPart.friction`, `settings.groundFriction` | exists |
| Ramps and ledges | | ● | | | | ● | exists | `ramp`, `stairs`, `MeshData.ts:29` | exists |
| Uneven ground, rocks, many loose stones | | ● | | | | | partial | Any mesh can be static ground; no shape or tool makes one | exists: shapes `terrain` and `rock` (`MeshData.ts`), "Scatter copies…" (`scene/Arrange.ts`) |
| Tracked or skid-steer drive | | | ● | | | | exists | One `jointSpeed` action drives several wheels, `Sim.ts:590`. Nothing draws the belt | exists; "Draw a belt" on joint speed actions (`editor/Belt.ts`) |
| Thruster on any body | | | | ● | ● | ● | partial | `thrust`, `Sim.ts:606`: axis and mount. No own force, no reaction torque | exists: "Thruster" with mount, `maxForce`, `reaction` (`Sim.ts`, `ui/Cards.ts`) |
| Wind: steady, gusting, turbulent; everywhere or in a zone | | | | ● | ● | | missing | | exists: `physics/Air.ts`, "Wind and dust" in the project settings, wind zones (`ui/AirFields.ts`) |
| Dust: visibility, sensor noise, drag | | | | | ● | | missing | Emitters are only a picture | exists: `sight`, `dustNoise`, `pushAir` in `Air.ts`; haze and grains in `editor/AirView.ts` |
| Several agents in one run | | | ● | | | | missing | One agent per `Sim`, `Sim.ts:89`; others are hidden | exists: "Joins runs of other agents" (`AgentDef.joins`, `Sim.others`) |
| Opponents with a script or a trained brain | | | ● | | | | missing | `savedBrain` and keyframes exist, but only for the one agent | exists: saved brain, or a script per action (`ActionDef.formula`) |
| Taking pieces: contact events with values | | | ● | | | | partial | `collisionCount` knows no object and no value, `Sim.ts:560` | exists: rule `contact` with worth, team, `take`, `ends` (`rewards/Judge.ts`) |
| Objectives: height, holding | ● | | | | | | missing | `formula` knows only the root body, `Sim.ts:726` | exists: formula names `lift`, `held`, `touch`, `gap`, `targetHeight`; rule `condition` with `hold` |
| Objectives: total rotation, landing upright | | | | | | ● | missing | | exists: `turnX…Z`, `airTurnX…Z`, `air`, `spin`; ready-made rules "Full turn in the air", "Landed upright" (`rewards/Ready.ts`) |
| Objectives: ordered stages, success by a rule | ● | ○ | ● | ○ | ○ | ● | missing | Only goal and path zones can succeed, `Sim.ts:671, 697` | exists: `after`, `ends`, `change` on rules |
| Sensor: orientation | ● | ● | ● | ● | ● | ● | exists | `rotation`, `Sim.ts:431` | exists |
| Sensor: angular velocity | | ● | | ● | ● | ● | missing | | exists: `angularVelocity`; `velocity` also along the body's own axes |
| Sensor: contact with a chosen thing | ● | | ● | | | ● | partial | `groundContact` cannot say with what, `Sim.ts:447` | exists: `touch` |
| Sensor: relative position of any object | ● | ● | ● | ● | ● | ● | partial | `targetDistance` has no height and turns with the root only, `Sim.ts:441` | exists: `relativePosition`, also of agents and the nearest of a team |
| Sensor: local airflow | | | | ● | ● | | missing | | exists: `airflow` |
| New conditions in every attempt | ● | ● | ● | ● | ● | ● | partial | Only the start of the agent, `Sim.ts:103` | exists: "Differs each attempt" on objects and zones (`SceneObject.vary`), gusts by seed, "New conditions each generation", "Attempts per brain" |

● needed, ○ useful. No new physics engine is needed, and old projects keep loading and scoring as before.
