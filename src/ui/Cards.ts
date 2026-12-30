// Editors for sensors, actions and reward rules. Each field change is one undo step.
import { h, numField, selectField, textField, checkField, vecField, icon, guard, note, btn } from './dom';
import { store, type SelKind } from '../app/Store';
import { LIMITS } from '../model/defaults';
import type { ActionDef, AgentDef, RewardRule, SensorDef } from '../model/types';
import { renameIn, sensorChannels } from '../agents/AgentIO';
import type { Issue } from '../agents/Setup';
import { compileExpr, FORMULA_VARS } from '../rewards/Expr';
import { prettyType } from '../app/Ops';
import { thrustSurface } from '../skeleton/Skeleton';

const upd = (label: string, fn: () => void, resetsBrain?: AgentDef) => guard(() => store.commit(label, () => { fn(); if (resetsBrain) resetsBrain.savedBrain = null; }));

/** What the setup check found, each with its repair. */
export const issueNotes = (issues: Issue[]) => issues.map(i => { const n = note(i.text, i.level); if (i.fix) n.append(fixButton(i)); return n; });
export const fixButton = (i: Issue) => btn(i.fix!.label, () => guard(() => store.commit(i.fix!.label, i.fix!.run)), { cls: 'small' });

export const SENSOR_HELP: Record<SensorDef['type'], string> = {
  position: 'Where the body is relative to its spawn point (x, y, z), divided by Range.',
  velocity: 'How fast the body moves along x, y and z.',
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
  thrust: 'Pushes one body along one of its own axes, like a thruster; the brain sets how hard (1 = the whole agent’s weight). Works on any body, even with stiff joints: the push moves the rest of the model through its joints. Output below zero pushes the other way (set Min to 0 for one-way).',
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
  formula: 'Value × your formula, per second. Variables: ' + FORMULA_VARS.join(', ') + '.',
};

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
const targetOptions = (): [string, string][] => [['', 'Nearest goal'], ...store.project.objects.filter(o => o.type !== 'light' && o.type !== 'camera').map(o => [o.id, o.name + (o.zone ? ` (${o.zone.role})` : '')] as [string, string])];

export function sensorCard(a: AgentDef, s: SensorDef, open: boolean, onOpen: () => void) {
  const ch = sensorChannels(a, s).length;
  const card = h('div', { ...pointedAt('sensor', s.id, a.id), 'data-key': s.id, class: 'card' + (store.isSelected('sensor', s.id) ? ' sel' : '') + (s.enabled ? '' : ' disabled-card') },
    head(s.name, `${prettyType(s.type)} · ${ch} input${ch === 1 ? '' : 's'}`, s.enabled, v => upd('Toggle sensor', () => { s.enabled = v; }, a), () => upd('Delete sensor', () => { a.sensors = a.sensors.filter(x => x !== s); }, a), open, onOpen));
  if (!open) return card;
  const body = h('div', { class: 'card-body' }, h('div', { class: 'explain' }, SENSOR_HELP[s.type]),
    textField('Name', s.name, v => upd('Rename sensor', () => renameIn(a, () => { s.name = v; })), { required: true }),
    selectField('Type', s.type, Object.keys(SENSOR_HELP).map(k => [k, prettyType(k)] as [SensorDef['type'], string]), v => upd('Change sensor type', () => { s.type = v; if (v === 'raycast') { s.range = 6; s.angle = 90; s.resolution = 5; } if (v === 'clock') s.range = 1; if (v === 'targetDistance' || v === 'objectProximity') s.height = true; }, a)),
    selectField('Origin', s.jointId ?? '', jointOptions(a, ['jointAngle', 'jointVelocity'].includes(s.type) ? 'All controllable joints' : s.type === 'groundContact' ? 'All feet (leaf joints)' : 'Root body'), v => upd('Sensor origin', () => { s.jointId = v || null; }, a), { help: 'The body this sensor is mounted on.' }),
    ['targetDistance', 'objectProximity'].includes(s.type) ? selectField('Target', s.targetId ?? '', targetOptions(), v => upd('Sensor target', () => { s.targetId = v || null; })) : null,
    ['targetDistance', 'objectProximity'].includes(s.type) ? heightField(s) : null,
    s.type === 'raycast' ? vecField('Direction', s.direction, v => upd('Ray direction', () => { if (!v.some(Boolean)) throw new Error('The ray direction cannot be zero.'); s.direction = v; }), { help: 'Center ray direction in the body’s frame (+X is forward).' }) : null,
    numField(s.type === 'clock' ? 'Period' : 'Range', s.range, v => upd('Sensor range', () => { s.range = v; }), { min: 0.01, step: 0.1, unit: s.type === 'clock' ? 's' : 'm', help: s.type === 'clock' ? 'Seconds per rhythm cycle.' : 'Distance that maps to a full reading.' }),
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
  const card = h('div', { 'data-key': x.id, class: 'card' + (store.isSelected('action', x.id) ? ' sel' : '') + (x.enabled ? '' : ' disabled-card') },
    head(x.name, needsJoints ? (jointNames === x.name ? '' : jointNames || 'no joint!') : x.type === 'thrust' ? `thrust · ${(a.joints.find(j => j.id === x.jointIds[0]) ?? a.joints.find(j => !j.parentId))?.name ?? 'root'}` : prettyType(x.type), x.enabled, v => upd('Toggle action', () => { x.enabled = v; }, a), () => upd('Delete action', () => { a.actions = a.actions.filter(y => y !== x); }, a), open, onOpen));
  if (!open) return card;
  const jointPicker = h('div', { class: 'btn-row', style: 'margin:4px 0' }, a.joints.filter(j => j.parentId && j.controlMode !== 'stiff').map(j => h('button', { class: 'btn small' + (x.jointIds.includes(j.id) ? ' on' : ''), 'aria-pressed': String(x.jointIds.includes(j.id)), onclick: () => upd('Action joints', () => { x.jointIds = x.jointIds.includes(j.id) ? x.jointIds.filter(k => k !== j.id) : [...x.jointIds, j.id]; }) }, j.name)));
  card.append(h('div', { class: 'card-body' }, h('div', { class: 'explain' }, ACTION_HELP[x.type]),
    textField('Name', x.name, v => upd('Rename action', () => renameIn(a, () => { x.name = v; })), { required: true }),
    selectField('Type', x.type, Object.keys(ACTION_HELP).map(k => [k, prettyType(k)] as [ActionDef['type'], string]), v => upd('Change action type', () => { x.type = v; })),
    needsJoints ? h('div', {}, h('span', { class: 'field-label' }, 'Target joints'), jointPicker, !x.jointIds.length ? note('Pick at least one joint for this action to move anything.', 'warn') : null) : null,
    needsJoints && x.jointIds.some(id => a.joints.find(j => j.id === id)?.kind === 'ball') ? selectField('Ball axis', String(x.dof), [['0', 'X'], ['1', 'Y'], ['2', 'Z']], v => upd('Action axis', () => { x.dof = +v; }, a), { help: 'Which of the ball joint’s three axes this action moves. Hinges and sliders ignore it.' }) : null,
    x.type === 'thrust' ? selectField('Body', x.jointIds[0] ?? a.joints.find(j => !j.parentId)?.id ?? '', a.joints.map(j => [j.id, j.name + (j.parentId ? (j.controlMode === 'stiff' ? ' (stiff)' : '') : ' (root)')] as [string, string]), v => upd('Thrust body', () => { x.jointIds = [v]; delete x.mount; }, a), { help: 'The body the thruster is fixed to.' }) : null,
    x.type === 'thrust' ? selectField('Direction', String(x.dof), [['0', 'Body’s X (forward)'], ['1', 'Body’s Y (up)'], ['2', 'Body’s Z (side)']], v => upd('Thrust direction', () => { x.dof = +v; }, a), { help: 'Fixed to the body, so the push turns with it.' }) : null,
    x.type === 'thrust' ? thrustMount(a, x) : null,
    x.type === 'thrust' ? numField('Max force', x.maxForce ?? 0, v => upd('Thruster force', () => { if (v) x.maxForce = v; else delete x.maxForce; }), { min: 0, step: 1, unit: 'N', help: 'The push at an output of 1. 0: the weight of the whole agent.' }) : null,
    x.type === 'thrust' ? numField('Reaction', x.reaction ?? 0, v => upd('Thruster reaction', () => { if (v) x.reaction = v; else delete x.reaction; }), { step: 0.01, unit: 'N·m/N', help: 'A spinning rotor turns its body the other way. This is that twist for each newton of push; the sign says which way. 0: none.' }) : null,
    x.type === 'particleEvent' ? selectField('Emitter', x.targetId ?? '', [['', '— choose —'], ...store.project.objects.filter(o => o.type === 'emitter').map(o => [o.id, o.name] as [string, string])], v => upd('Action emitter', () => { x.targetId = v || null; })) : null,
    numField('Min', x.min, v => upd('Action range', () => { x.min = v; }), { step: 0.1, help: 'Output −1 maps to this value.' }),
    numField('Max', x.max, v => upd('Action range', () => { x.max = v; }), { step: 0.1, help: 'Output +1 maps to this value.' }),
    x.min > x.max ? note('The minimum is above the maximum, so this action works backwards.', 'warn') : null,
    numField('Default', x.defaultValue, v => upd('Action default', () => { x.defaultValue = v; }), { min: -1, max: 1, step: 0.1, help: 'The output in a preview without a brain, and where its slider starts in a manual test: −1 gives Min, +1 gives Max. While every default is 0, a preview without a trained brain uses a random one.' }),
    numField('Scale', x.scale, v => upd('Action scale', () => { x.scale = v; }), { step: 0.1, help: 'Multiplies the mapped value.' }),
    numField('Smoothing', x.smoothing, v => upd('Action smoothing', () => { x.smoothing = v; }), { min: 0, max: 0.95, step: 0.05, help: '0 = instant. Higher values filter jittery outputs.' }),
    checkField('Invert', x.invert, v => upd('Action invert', () => { x.invert = v; })),
  ));
  return card;
}

export function rewardCard(r: RewardRule, open: boolean, onOpen: () => void) {
  const p = store.project;
  const sign = r.value >= 0 ? '+' : '';
  const card = h('div', { ...pointedAt('reward', r.id), 'data-key': r.id, class: 'card' + (store.isSelected('reward', r.id) ? ' sel' : '') + (r.enabled ? '' : ' disabled-card') },
    head(r.name, `${prettyType(r.type)} · ${sign}${r.value}`, r.enabled, v => upd('Toggle rule', () => { r.enabled = v; }), () => upd('Delete rule', () => { p.rewards = p.rewards.filter(y => y !== r); }), open, () => { onOpen(); store.check('reward'); }));
  if (!open) return card;
  const agent = p.agents.find(a => a.id === p.training.agentId) ?? p.agents[0];
  let formulaErr: HTMLElement | null = null;
  if (r.type === 'formula' || r.type === 'condition') { try { compileExpr(r.formula, new Set(FORMULA_VARS)); } catch (e) { formulaErr = note((e as Error).message, 'error'); } }
  card.append(h('div', { class: 'card-body' }, h('div', { class: 'explain' }, REWARD_HELP[r.type]),
    textField('Name', r.name, v => upd('Rename rule', () => { r.name = v; }), { required: true }),
    selectField('Type', r.type, Object.keys(REWARD_HELP).map(k => [k, prettyType(k)] as [RewardRule['type'], string]), v => upd('Change rule type', () => { r.type = v; if (v === 'targetDistance') r.height = true; })),
    numField('Value', r.value, v => { upd('Rule value', () => { r.value = v; }); store.check('reward'); }, { step: 0.1, help: 'Weight of this rule. Negative values are penalties.' }),
    r.type === 'velocity' ? selectField('Axis', r.axis, [['x', 'X (world)'], ['y', 'Y (up)'], ['z', 'Z (world)'], ['forward', 'Agent forward']], v => upd('Rule axis', () => { r.axis = v; })) : null,
    ['targetDistance', 'pathProgress', 'formula'].includes(r.type) ? selectField('Target', r.targetId ?? '', targetOptions(), v => upd('Rule target', () => { r.targetId = v || null; })) : null,
    r.type === 'targetDistance' ? heightField(r) : null,
    agent && r.type === 'goalEnter' ? selectField('Measured body', r.jointId ?? '', jointOptions(agent, 'The one the zone counts'), v => upd('Rule body', () => { r.jointId = v || null; }), { help: 'Each goal or finish zone says which body it counts.' }) : null,
    agent && ['targetDistance', 'velocity', 'upright', 'stability', 'groundContact'].includes(r.type) ? selectField('Measured body', r.jointId ?? '', jointOptions(agent), v => upd('Rule body', () => { r.jointId = v || null; })) : null,
    r.type === 'formula' ? textField('Formula', r.formula, v => upd('Rule formula', () => { compileExpr(v, new Set(FORMULA_VARS)); r.formula = v; }), { placeholder: 'e.g. vx - 0.1 * abs(vz)' }) : null,
    formulaErr,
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
