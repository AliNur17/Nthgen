// Editors for sensors, actions and reward rules. Each field change is one undo step.
import { h, numField, selectField, textField, checkField, vecField, icon, guard, note, btn, section } from './dom';
import { store, type SelKind } from '../app/Store';
import { LIMITS, newReward, newSensor } from '../model/defaults';
import type { ActionDef, AgentDef, RewardRule, SensorDef } from '../model/types';
import { renameIn, sensorChannels, sensorLabels, sensorVars } from '../agents/AgentIO';
import { RULE_NAMES, SCRIPT_NAMES, stageOptions, teamsOf, type Issue } from '../agents/Setup';
import { compileExpr, RULE_VARS } from '../rewards/Expr';
import { prettyType } from '../app/Ops';
import { deleteRule } from '../scene/Tree';
import { thrustSurface } from '../skeleton/Skeleton';

const upd = (label: string, fn: () => void, resetsBrain?: AgentDef) => guard(() => store.commit(label, () => { fn(); if (resetsBrain) resetsBrain.savedBrain = null; }));

/** What the setup check found, each with its repair. */
export const issueNotes = (issues: Issue[]) => issues.map(i => { const n = note(i.text, i.level); if (i.fix) n.append(fixButton(i)); return n; });
export const fixButton = (i: Issue) => btn(i.fix!.label, () => guard(() => store.commit(i.fix!.label, i.fix!.run)), { cls: 'small' });

export const SENSOR_HELP: Record<SensorDef['type'], string> = {
  position: 'Where the body is relative to its spawn point (x, y, z), divided by Range.',
  velocity: 'How fast the body moves along x, y and z: of the world, or of the body itself.',
  rotation: 'Which way the body points: its up and forward directions. Essential for balance.',
  jointAngle: 'Current angle of one joint (or every controllable joint), scaled to −1…1 across its limits.',
  jointVelocity: 'How fast joints are rotating.',
  raycast: 'Casts a fan of rays and reports how close obstacles are (1 = touching, 0 = nothing in range).',
  targetDistance: 'Distance and direction to a target object or the nearest goal.',
  groundContact: 'Whether feet (leaf joints, or one chosen body) touch the ground or any object.',
  collision: 'Whether the agent is currently touching a scene object other than the ground.',
  boundaryProximity: 'How close the agent is to the edge of a boundary zone (1 = at the edge).',
  timeRemaining: 'Fraction of the episode left. Lets the brain plan for the end.',
  objectProximity: 'Distance and direction to the nearest scene object (or a chosen one).',
  clock: 'A sine/cosine rhythm with period = Range seconds. Gives walkers a beat to time their steps.',
  angularVelocity: 'How fast the body turns about its own x, y and z axes, divided by Range (rad/s).',
  relativePosition: 'Where the target is, seen from the body: along its own x, y and z axes, divided by Range. All 0 when there is no target.',
  touch: 'Whether the body touches the target (1) or not (0). Without a target, anything counts.',
  relativeRotation: 'How the target is turned, seen from the body: which way the target’s up (Y) and its front (X) point along the body’s own axes.',
  propellant: 'How much propellant is left in all thrusters that have a limit: 1 full, 0 empty.',
  damage: 'How badly the agent is damaged: 0 whole, 1 wrecked. Toughness is set under Failure conditions.',
  airflow: 'The air that streams past the body, wind and its own motion together, along its own x, y and z axes, divided by Range (m/s).',
};
export const ACTION_HELP: Record<ActionDef['type'], string> = {
  jointTarget: 'The brain chooses a target angle for the joint(s); the joint motor drives toward it.',
  jointTorque: 'The brain applies a twisting force directly at the joint(s).',
  jointSpeed: 'The brain sets the joint motor speed (good for wheels).',
  moveForward: 'Pushes the whole agent along its forward (+X) direction.',
  turn: 'Twists the whole agent around the vertical axis.',
  jump: 'Launches the agent upward when the output exceeds 0.5 and it touches the ground.',
  flap: 'One output drives several joints to the same target angle (wings).',
  extend: 'Positive output moves the joint(s) toward their maximum angle.',
  retract: 'Positive output moves the joint(s) toward their minimum angle.',
  thrust: 'Pushes one body along one of its own axes: a rocket, a rotor or a fan. The brain sets how hard, up to Max force. Works on any body, even with stiff joints: the push moves the rest of the model through its joints. Output below zero pushes the other way (set Min to 0 for one-way).',
  suction: 'A fan under a body that pulls it toward the surface below (its own −Y side), so that wheels grip walls and ceilings. The brain sets how hard, up to Max force. Farther than Reach from a surface it does nothing.',
  particleEvent: 'Fires a particle burst on the chosen emitter when the output rises above 0.5.',
  custom: 'A spare brain output that is recorded but does not move anything.',
};
export const REWARD_HELP: Record<RewardRule['type'], string> = {
  goalEnter: 'Bonus each time the measured body enters a goal or finish zone (on top of the zone’s own value).',
  boundaryLeave: 'Added once when the agent leaves a boundary zone (use a negative value).',
  hazardTouch: 'Added each time any body touches a hazard zone (use a negative value).',
  targetDistance: 'Rewards getting closer to the target: value × meters gained each step.',
  velocity: 'Value × speed along the chosen axis, per second. The classic “walk forward” reward.',
  stability: 'Rewards not spinning: value × (1 − angular speed / 5), per second.',
  upright: 'Rewards keeping the measured body upright, per second.',
  groundContact: 'Value × fraction of bodies touching something, per second (negative to discourage dragging).',
  energy: 'Value × effort spent by the actions (use a negative value to encourage efficiency).',
  survival: 'Value per second the episode continues.',
  pathProgress: 'Value × meters advanced along a path zone while within its width.',
  collisionCount: 'Added each time the agent bumps into a scene object (use a negative value).',
  completionTime: 'Bonus when the goal is reached: value × fraction of time remaining.',
  condition: 'Added once, as soon as the formula has been above 0 for the time you set. Can end the attempt, and later rules can wait for it.',
  contact: 'Added each time something touches the target, times the worth of what was touched. Can take it out of the scene or end the attempt.',
  formula: 'Value × your formula, per second, or for each change of its result.',
};
/** What the first names of a formula mean; RULE_VARS says it for the others. */
export const FORMULA_HELP: Record<string, string> = {
  x: 'meters the root body has moved along X since the start', y: 'height of the root body in meters', z: 'meters it has moved along Z since the start',
  vx: 'its speed along X in m/s', vy: 'its speed up in m/s', vz: 'its speed along Z in m/s', speed: 'its speed in any direction in m/s', height: 'the same as y',
  upright: '1 while the root body stands upright, 0 when it lies on its side, −1 upside down', energy: 'effort of all actions in this step', t: 'seconds since the start', dt: 'length of one step in seconds',
  dist: 'meters from the root body to the middle of the target', progress: 'meters advanced along the path', contacts: 'how many bodies touch something', collisions: 'how often the agent has bumped into something so far',
};
/** The names a formula can use, each on its own line with what it means. */
const names = (of: Record<string, string>, id: string) => section('Names you can use', [h('dl', { style: 'display:grid;grid-template-columns:auto minmax(0,1fr);gap:3px 10px;margin:0;font-size:var(--fs-s);line-height:1.4' },
  Object.entries(of).flatMap(([k, v]) => [h('dt', { style: 'font-family:var(--mono);overflow-wrap:anywhere' }, k), h('dd', { style: 'margin:0;color:var(--text-2)' }, v)]))], { id, open: false });
const formulaError = (src: string, allowed: Set<string>) => { try { compileExpr(src, allowed); return null; } catch (e) { return note((e as Error).message, 'error'); } };

/** What Range means where a sensor uses it; the others have a scale of their own. */
const RANGE: Partial<Record<SensorDef['type'], [unit: string, help: string]>> = {
  position: ['m', 'This far from the start reads 1.'], raycast: ['m', 'The rays end here. Whatever is farther away is not noticed.'], targetDistance: ['m', 'This distance and everything beyond it reads 1.'], objectProximity: ['m', 'This distance and everything beyond it reads 1.'],
  boundaryProximity: ['m', 'This far from the edge, the reading begins to rise.'], clock: ['s', 'Seconds per rhythm cycle.'], velocity: ['m/s', 'This speed and everything above it reads 1.'], angularVelocity: ['rad/s', 'Turning this fast reads 1. One full turn per second is 6.3 rad/s.'],
  relativePosition: ['m', 'A target this far away or farther gives the full reading.'], airflow: ['m/s', 'Air this fast reads 1.'],
};

export const conditionsField = () => { const t = store.project.training; return checkField('New conditions each generation', t.randomizeSpawn, v => upd('New conditions each generation', () => { t.randomizeSpawn = v; }), { help: 'Whatever is left to chance is drawn anew for every generation: the start (by 25 cm where no Random offset is set), what differs each attempt, gusts of wind and the noise of sensors. All brains of one generation meet the same conditions. Off: every generation meets the same ones.' }); };
const heightField = (x: SensorDef | RewardRule) => checkField('Count height', !!x.height, v => upd('Count height', () => { x.height = v; }), { help: 'Measure straight to the target. Off: only the distance over the ground counts, so climbing toward something overhead changes nothing.' });

/** While the pointer is on a card, the 3D view shows its mark at full strength. */
const pointedAt = (kind: SelKind, id: string, agentId?: string) => ({ onmouseenter: () => store.setHover({ kind, id, agentId }), onmouseleave: () => store.setHover(null) });

function head(name: string, meta: string, enabled: boolean, onToggle: (v: boolean) => void, onDelete: () => void, open: boolean, onOpen: () => void) {
  const cb = h('input', { type: 'checkbox', checked: enabled, title: 'Enabled', 'aria-label': `${name} enabled`, 'data-key': 'on', onchange: (e: Event) => onToggle((e.target as HTMLInputElement).checked) });
  return h('div', { class: 'card-head' }, cb,
    h('button', { class: 'card-title', 'data-key': 'open', 'aria-expanded': String(open), onclick: onOpen }, icon(open ? 'down' : 'chevron', 12), h('span', { class: 'name', title: name }, name), h('span', { class: 'meta', title: meta }, meta)),
    h('button', { class: 'node-btn', title: 'Delete', 'aria-label': 'Delete ' + name, onclick: onDelete }, icon('trash', 13)));
}

const jointOptions = (a: AgentDef, rootLabel = 'Root body'): [string, string][] => [['', rootLabel], ...a.joints.map(j => [j.id, j.name] as [string, string])];
/** Objects and zones, and where `self` is given also the other agents (null: every agent) and the teams. What is chosen but no longer there is said. */
function targetOptions(value: string | null, none = 'Nearest goal', self?: AgentDef | null): [string, string][] {
  const p = store.project, out: [string, string][] = [['', none], ...p.objects.filter(o => o.type !== 'light' && o.type !== 'camera').map(o => [o.id, o.name + (o.zone ? ` (${o.zone.role})` : '')] as [string, string])];
  if (self !== undefined) out.push(...p.agents.filter(a => a !== self).map(a => [a.id, `${a.name} (agent)`] as [string, string]), ...teamsOf(p).map(t => [`team:${t}`, `Team ${t}`] as [string, string]));
  return known(out, value);
}
const known = (options: [string, string][], value: string | null | undefined): [string, string][] => (!value || options.some(([v]) => v === value) ? options : [...options, [value, 'Something that is gone']]);

export function sensorCard(a: AgentDef, s: SensorDef, open: boolean, onOpen: () => void) {
  const ch = sensorChannels(a, s).length;
  const card = h('div', { ...pointedAt('sensor', s.id, a.id), 'data-key': s.id, class: 'card' + (store.isSelected('sensor', s.id) ? ' sel' : '') + (s.enabled ? '' : ' disabled-card') },
    head(s.name, `${prettyType(s.type)} · ${ch} input${ch === 1 ? '' : 's'}`, s.enabled, v => upd('Toggle sensor', () => { s.enabled = v; }, a), () => upd('Delete sensor', () => { a.sensors = a.sensors.filter(x => x !== s); }, a), open, onOpen));
  if (!open) return card;
  const range = s.type === 'velocity' && !s.local ? undefined : RANGE[s.type];
  const body = h('div', { class: 'card-body' }, h('div', { class: 'explain' }, SENSOR_HELP[s.type]),
    textField('Name', s.name, v => upd('Rename sensor', () => renameIn(a, () => { s.name = v; })), { required: true }),
    selectField('Type', s.type, Object.keys(SENSOR_HELP).map(k => [k, prettyType(k)] as [SensorDef['type'], string]), v => upd('Change sensor type', () => { s.type = v; if (v === 'raycast') { s.range = 6; s.angle = 90; s.resolution = 5; } if (v === 'clock') s.range = 1; if (['angularVelocity', 'relativePosition', 'airflow'].includes(v)) s.range = newSensor(v).range; if (v === 'targetDistance' || v === 'objectProximity') s.height = true; }, a)),
    selectField('Origin', s.jointId ?? '', jointOptions(a, ['jointAngle', 'jointVelocity'].includes(s.type) ? 'All controllable joints' : s.type === 'groundContact' ? 'All feet (leaf joints)' : s.type === 'touch' ? 'Any body' : 'Root body'), v => upd('Sensor origin', () => { s.jointId = v || null; }, a), { help: 'The body this sensor is mounted on.' }),
    ['targetDistance', 'objectProximity', 'relativePosition', 'relativeRotation', 'touch'].includes(s.type) ? selectField('Target', s.targetId ?? '', targetOptions(s.targetId, s.type === 'touch' ? 'Anything' : s.type === 'objectProximity' ? 'Nearest object' : 'Nearest goal', a), v => upd('Sensor target', () => { s.targetId = v || null; })) : null,
    ['targetDistance', 'objectProximity'].includes(s.type) ? heightField(s) : null,
    s.type === 'velocity' ? checkField('Body’s own axes', !!s.local, v => upd('Sensor axes', () => { if (v) s.local = true; else delete s.local; }), { help: 'Measure forward, up and sideways as the body sees it, so that the reading does not depend on where it faces. Range then says which speed reads 1. Off: along the axes of the world, where 5 m/s reads 1.' }) : null,
    s.type === 'raycast' ? vecField('Direction', s.direction, v => upd('Ray direction', () => { if (!v.some(Boolean)) throw new Error('The ray direction cannot be zero.'); s.direction = v; }), { help: 'Center ray direction in the body’s frame (+X is forward).' }) : null,
    range ? numField(s.type === 'clock' ? 'Period' : 'Range', s.range, v => upd('Sensor range', () => { s.range = v; }), { min: 0.01, step: 0.1, unit: range[0], help: range[1] }) : null,
    s.type === 'raycast' ? numField('Fan angle', s.angle, v => upd('Ray fan angle', () => { s.angle = v; }), { min: 0, max: 360, step: 5, unit: '°' }) : null,
    s.type === 'raycast' ? numField('Rays', s.resolution, v => upd('Ray count', () => { s.resolution = v; }, a), { min: LIMITS.rays[0], max: LIMITS.rays[1], int: true, help: 'Number of rays; each is one brain input.' }) : null,
    numField('Update rate', s.frequency, v => upd('Sensor rate', () => { s.frequency = v; }), { min: 0, step: 1, unit: 'Hz', help: '0 = every physics step. Lower rates hold the last reading.' }),
    numField('Noise', s.noise, v => upd('Sensor noise', () => { s.noise = v; }), { min: 0, step: 0.01, help: 'Random noise added to each reading; makes learned behavior more robust.' }),
    checkField('Normalize', s.normalize, v => upd('Sensor normalization', () => { s.normalize = v; }), { help: 'Scale readings to roughly −1…1. Strongly recommended.' }),
    checkField('Show in viewport', s.debug, v => upd('Sensor debug', () => { s.debug = v; }), { help: 'Draw rays in the viewport.' }),
  );
  card.append(body);
  return card;
}

export function actionCard(a: AgentDef, x: ActionDef, open: boolean, onOpen: () => void) {
  const jointNames = x.jointIds.map(id => a.joints.find(j => j.id === id)?.name).filter(Boolean).join(', ');
  const needsJoints = ['jointTarget', 'jointTorque', 'jointSpeed', 'flap', 'extend', 'retract'].includes(x.type);
  const fixed = x.type === 'thrust' || x.type === 'suction'; // sits on one body
  const card = h('div', { 'data-key': x.id, class: 'card' + (store.isSelected('action', x.id) ? ' sel' : '') + (x.enabled ? '' : ' disabled-card') },
    head(x.name, needsJoints ? (jointNames === x.name ? '' : jointNames || 'no joint!') : fixed ? `${prettyType(x.type)} · ${(a.joints.find(j => j.id === x.jointIds[0]) ?? a.joints.find(j => !j.parentId))?.name ?? 'root'}` : prettyType(x.type), x.enabled, v => upd('Toggle action', () => { x.enabled = v; }, a), () => upd('Delete action', () => { a.actions = a.actions.filter(y => y !== x); }, a), open, onOpen));
  if (!open) return card;
  const jointPicker = h('div', { class: 'btn-row', style: 'margin:4px 0' }, a.joints.filter(j => j.parentId && j.controlMode !== 'stiff').map(j => h('button', { class: 'btn small' + (x.jointIds.includes(j.id) ? ' on' : ''), 'aria-pressed': String(x.jointIds.includes(j.id)), onclick: () => upd('Action joints', () => { x.jointIds = x.jointIds.includes(j.id) ? x.jointIds.filter(k => k !== j.id) : [...x.jointIds, j.id]; }) }, j.name)));
  card.append(h('div', { class: 'card-body' }, h('div', { class: 'explain' }, ACTION_HELP[x.type]),
    textField('Name', x.name, v => upd('Rename action', () => renameIn(a, () => { x.name = v; })), { required: true }),
    selectField('Type', x.type, Object.keys(ACTION_HELP).map(k => [k, prettyType(k)] as [ActionDef['type'], string]), v => upd('Change action type', () => { if (v === 'suction' && x.min === -1) x.min = 0; x.type = v; })),
    needsJoints ? h('div', {}, h('span', { class: 'field-label' }, 'Target joints'), jointPicker, !x.jointIds.length ? note('Pick at least one joint for this action to move anything.', 'warn') : null) : null,
    needsJoints && x.jointIds.some(id => a.joints.find(j => j.id === id)?.kind === 'ball') ? selectField('Ball axis', String(x.dof), [['0', 'X'], ['1', 'Y'], ['2', 'Z']], v => upd('Action axis', () => { x.dof = +v; }, a), { help: 'Which of the ball joint’s three axes this action moves. Hinges and sliders ignore it.' }) : null,
    x.type === 'jointSpeed' ? checkField('Draw a belt', !!x.track, v => upd('Draw a belt', () => { if (v) x.track = true; else delete x.track; }), { help: 'Shows a belt around the wheels this action drives, like the track of a tank. It changes nothing in the simulation.' }) : null,
    fixed ? selectField('Body', x.jointIds[0] ?? a.joints.find(j => !j.parentId)?.id ?? '', a.joints.map(j => [j.id, j.name + (j.parentId ? (j.controlMode === 'stiff' ? ' (stiff)' : '') : ' (root)')] as [string, string]), v => upd('Action body', () => { x.jointIds = [v]; delete x.mount; }, a), { help: 'The body it is fixed to.' }) : null,
    x.type === 'thrust' ? selectField('Direction', String(x.dof), [['0', 'Body’s X (forward)'], ['1', 'Body’s Y (up)'], ['2', 'Body’s Z (side)']], v => upd('Thrust direction', () => { x.dof = +v; }, a), { help: 'Fixed to the body, so the push turns with it.' }) : null,
    x.type === 'thrust' ? thrustMount(a, x) : null,
    x.type === 'suction' ? vecField('Mount', x.mount ?? [0, 0, 0], v => upd('Fan mount', () => { if (v.some(Boolean)) x.mount = v; else delete x.mount; }), { step: 0.05, help: 'Where the fan sits, in the body’s own coordinates (meters from its joint node).' }) : null,
    x.type === 'suction' ? numField('Reach', x.reach ?? 0.4, v => upd('Fan reach', () => { x.reach = v; }), { min: 0.01, step: 0.05, unit: 'm', help: 'Up to half this distance from the surface the pull is full; then it fades and ends here.' }) : null,
    fixed ? numField('Max force', x.maxForce ?? 0, v => upd('Maximum force', () => { if (v) x.maxForce = v; else delete x.maxForce; }), { min: 0, step: 1, unit: 'N', help: 'The push at an output of 1. 0: the weight of the whole agent.' }) : null,
    x.type === 'thrust' ? numField('Propellant', x.propellant ?? 0, v => upd('Propellant', () => { if (v) x.propellant = v; else delete x.propellant; }), { min: 0, step: 10, unit: 'N·s', help: 'What its tank holds: 100 N·s push with 100 N for one second, or with 50 N for two. Then it is empty. 0: endless.' }) : null,
    x.type === 'thrust' ? numField('Reaction', x.reaction ?? 0, v => upd('Thruster reaction', () => { if (v) x.reaction = v; else delete x.reaction; }), { step: 0.01, unit: 'N·m/N', help: 'A spinning rotor turns its body the other way. This is that twist for each newton of push; the sign says which way. 0: none.' }) : null,
    x.type === 'particleEvent' ? selectField('Emitter', x.targetId ?? '', [['', '— choose —'], ...store.project.objects.filter(o => o.type === 'emitter').map(o => [o.id, o.name] as [string, string])], v => upd('Action emitter', () => { x.targetId = v || null; })) : null,
    numField('Min', x.min, v => upd('Action range', () => { x.min = v; }), { step: 0.1, help: 'Output −1 maps to this value.' }),
    numField('Max', x.max, v => upd('Action range', () => { x.max = v; }), { step: 0.1, help: 'Output +1 maps to this value.' }),
    x.min > x.max ? note('The minimum is above the maximum, so this action works backwards.', 'warn') : null,
    numField('Default', x.defaultValue, v => upd('Action default', () => { x.defaultValue = v; }), { min: -1, max: 1, step: 0.1, help: 'The output in a preview without a brain, and where its slider starts in a manual test: −1 gives Min, +1 gives Max. While every default is 0, a preview without a trained brain uses a random one.' }),
    numField('Scale', x.scale, v => upd('Action scale', () => { x.scale = v; }), { step: 0.1, help: 'Multiplies the mapped value.' }),
    numField('Dead zone', x.deadZone ?? 0, v => upd('Dead zone', () => { if (v) x.deadZone = v; else delete x.deadZone; }), { min: 0, max: 0.9, step: 0.05, help: 'An output of the brain this near to 0 counts as 0, like a valve that needs a clear command to open. 0: every little output acts.' }),
    numField('Smoothing', x.smoothing, v => upd('Action smoothing', () => { x.smoothing = v; }), { min: 0, max: 0.95, step: 0.05, help: '0 = instant. Higher values filter jittery outputs.' }),
    checkField('Invert', x.invert, v => upd('Action invert', () => { x.invert = v; })),
    textField('Script', x.formula ?? '', v => upd('Action script', () => { if (v.trim()) { compileExpr(v, SCRIPT_NAMES(a)); x.formula = v; } else delete x.formula; }), { placeholder: 'e.g. sin(6 * t)', help: 'A formula that gives the output, −1 to 1, when no brain drives the agent: in a preview without a brain, or when it joins the runs of others with its script.' }),
    x.formula ? formulaError(x.formula, SCRIPT_NAMES(a)) : null,
    names({ t: 'seconds since the start', ...Object.fromEntries(sensorVars(a).map((n, i) => [n, sensorLabels(a)[i]])) }, 'script.names'),
  ));
  return card;
}

export function rewardCard(r: RewardRule, open: boolean, onOpen: () => void) {
  const p = store.project;
  const sign = r.value >= 0 ? '+' : '';
  const card = h('div', { ...pointedAt('reward', r.id), 'data-key': r.id, class: 'card' + (store.isSelected('reward', r.id) ? ' sel' : '') + (r.enabled ? '' : ' disabled-card') },
    head(r.name, `${prettyType(r.type)} · ${sign}${r.value}`, r.enabled, v => upd('Toggle rule', () => { r.enabled = v; }), () => upd('Delete rule', () => { deleteRule(p, r.id); }), open, () => { onOpen(); store.check('reward'); }));
  if (!open) return card;
  const agent = p.agents.find(a => a.id === p.training.agentId) ?? p.agents[0];
  const written = r.type === 'formula' || r.type === 'condition', stage = r.type === 'condition' || r.type === 'contact', stages = stageOptions(p, r);
  card.append(h('div', { class: 'card-body' }, h('div', { class: 'explain' }, REWARD_HELP[r.type]),
    textField('Name', r.name, v => upd('Rename rule', () => { r.name = v; }), { required: true }),
    selectField('Type', r.type, Object.keys(REWARD_HELP).map(k => [k, prettyType(k)] as [RewardRule['type'], string]), v => upd('Change rule type', () => {
      if (r.formula === newReward(r.type, 0).formula) r.formula = newReward(v, 0).formula;
      if (v !== 'contact' && r.type === 'contact' && !agent?.joints.some(j => j.id === r.jointId)) r.jointId = null; // only a contact can be about another thing than a body of the agent
      r.type = v; if (v === 'targetDistance') r.height = true;
    })),
    numField('Value', r.value, v => { upd('Rule value', () => { r.value = v; }); store.check('reward'); }, { step: 0.1, help: r.type === 'contact' ? 'Paid for each touch, times the Worth of what was touched. Negative values are penalties.' : 'Weight of this rule. Negative values are penalties.' }),
    r.type === 'velocity' ? selectField('Axis', r.axis, [['x', 'X (world)'], ['y', 'Y (up)'], ['z', 'Z (world)'], ['forward', 'Agent forward']], v => upd('Rule axis', () => { r.axis = v; })) : null,
    r.type === 'contact' ? selectField('Who touches', r.jointId ?? '', known([...(agent ? jointOptions(agent, 'Any body') : [['', 'Any body'] as [string, string]]), ...targetOptions(null, '', agent).slice(1)], r.jointId), v => upd('Who touches', () => { r.jointId = v || null; }), { help: 'A body of the agent, or another thing: a ball that has to hit a goal post, for example.' }) : null,
    r.type === 'contact' ? selectField('What is touched', r.targetId ?? '', targetOptions(r.targetId, 'Any object or agent', null), v => upd('Rule target', () => { r.targetId = v || null; }), { help: 'The floor does not count. When several contacts happen in the same step, the first rule in the list goes first.' }) : null,
    r.type === 'pathProgress' ? selectField('Target', r.targetId ?? '', targetOptions(r.targetId), v => upd('Rule target', () => { r.targetId = v || null; })) : null,
    ['targetDistance', 'formula', 'condition'].includes(r.type) ? selectField('Target', r.targetId ?? '', targetOptions(r.targetId, undefined, agent), v => upd('Rule target', () => { r.targetId = v || null; })) : null,
    r.type === 'targetDistance' ? heightField(r) : null,
    agent && r.type === 'goalEnter' ? selectField('Measured body', r.jointId ?? '', jointOptions(agent, 'The one the zone counts'), v => upd('Rule body', () => { r.jointId = v || null; }), { help: 'Each goal or finish zone says which body it counts.' }) : null,
    agent && ['targetDistance', 'velocity', 'upright', 'stability', 'groundContact', 'formula', 'condition'].includes(r.type) ? selectField('Measured body', r.jointId ?? '', known(jointOptions(agent), r.jointId), v => upd('Rule body', () => { r.jointId = v || null; }), { help: written ? 'The body that gap, touch, spin, turnX and airTurnX are about.' : undefined }) : null,
    written ? textField('Formula', r.formula, v => upd('Rule formula', () => { compileExpr(v, RULE_NAMES); r.formula = v; }), { placeholder: r.type === 'condition' ? 'e.g. height > 1' : 'e.g. vx - 0.1 * abs(vz)', help: r.type === 'condition' ? 'The condition is met while this is above 0. Comparisons give 1 or 0; multiply them to ask for all of them at once.' : undefined }) : null,
    written ? formulaError(r.formula, RULE_NAMES) : null,
    written ? names({ ...FORMULA_HELP, ...RULE_VARS, 'abs min max sqrt exp log sin cos clamp step sign': 'functions, such as abs(x), max(a, b) or clamp(x, low, high)' }, 'formula.names') : null,
    r.type === 'formula' ? checkField('Pay for changes', !!r.change, v => upd('Pay for changes', () => { if (v) r.change = true; else delete r.change; }), { help: 'Pays value × how much the result has changed since the last step, so what is gained and lost again adds up to nothing. Off: the result counts every second.' }) : null,
    r.type === 'condition' ? numField('Hold for', r.hold ?? 0, v => upd('Hold time', () => { if (v) r.hold = v; else delete r.hold; }), { min: 0, step: 0.1, unit: 's', help: 'How long the formula has to stay above 0 without a break. 0: once is enough.' }) : null,
    r.type === 'contact' ? checkField('Take it out', !!r.take, v => upd('Take what is touched', () => { if (v) r.take = true; else delete r.take; }), { help: 'What was touched leaves the scene until the attempt ends.' }) : null,
    stage ? selectField('Ends the attempt', r.ends ?? '', [['', 'No'], ['success', 'As a success'], ['failure', 'As a failure']], v => upd('Rule ends the attempt', () => { if (v) r.ends = v; else delete r.ends; })) : null,
    stages.length || r.after ? selectField('Only after', r.after ?? '', known([['', 'From the start'], ...stages], r.after), v => upd('Rule order', () => { if (v) r.after = v; else delete r.after; }), { help: 'Counts only once this other condition or contact has been met. That puts stages in order.' }) : null,
    selectField('Active during', r.rangeId ?? '', [['', 'Whole episode'], ...p.animation.ranges.map(x => [x.id, `${x.name} (${x.start}–${x.end})`] as [string, string])], v => upd('Rule time range', () => { r.rangeId = v || null; }), { help: 'Only count this rule inside a timeline range.' }),
  ));
  return card;
}

/** Where a thruster sits on its body. Unset, it sits on the surface opposite the push and follows the Direction choice. */
function thrustMount(a: AgentDef, x: ActionDef) {
  const jid = x.jointIds[0] ?? a.joints.find(j => !j.parentId)?.id ?? '';
  return h('div', {},
    vecField('Mount', x.mount ?? thrustSurface(a, jid, x.dof), v => upd('Thrust mount', () => { x.mount = v; }, a),
      { step: 0.05, help: 'Where the thruster sits, in the body’s own coordinates (meters from its joint node); the flame starts here. Off the push axis it also twists the body.' }),
    x.mount ? btn('Back on the surface', () => upd('Thrust mount', () => { delete x.mount; }, a), { cls: 'small', title: 'Sit on the surface opposite the push again, and follow the Direction setting.' }) : null);
}
