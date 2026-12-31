// Experiment mode side panel (sensors, actions, rewards, failure, physics) and the live test overlay.
import { h, clear, section, btn, note, guard, selectField, numField, checkField, icon, listen, patch, say } from './dom';
import { store } from '../app/Store';
import * as Ops from '../app/Ops';
import { sensorCard, actionCard, rewardCard, issueNotes, conditionsField, SENSOR_HELP, ACTION_HELP, REWARD_HELP } from './Cards';
import { channelName } from './chartMath';
import { EpisodePlot } from './EpisodePlot';
import { setupIssues } from '../agents/Setup';
import { READY } from '../rewards/Ready';
import type { Sim } from '../physics/Sim';
import { brainShape, dofCount, dofLabel, jointDofs, undrivenDofs } from '../agents/AgentIO';
import { LIMITS } from '../model/defaults';
import type { SimController, BrainSource } from '../app/SimController';
import type { Inspector } from './Inspector';
import type { ActionDef, RewardRule, SensorDef } from '../model/types';

export class ExperimentPanel {
  readonly el = h('div', {});
  private open = store.openCards;
  private pending = false;
  constructor(private sim: SimController, private insp: Inspector) {
    for (const t of ['project', 'selection'] as const) store.on(t, () => this.queue());
    store.on('sim', () => { if (sim.kind !== this.shownKind) this.queue(); }); // “Run preview” or “Restart preview”
  }
  private shownKind = '';
  private queue() { if (this.pending || !this.el.isConnected) return; this.pending = true; requestAnimationFrame(() => { this.pending = false; this.render(); }); }
  private toggle(id: string) { this.open.has(id) ? this.open.delete(id) : this.open.add(id); this.render(); store.emit('hover'); }

  render() {
    this.shownKind = this.sim.kind;
    const p = store.project, a = Ops.currentAgent();
    if (!a) { patch(this.el, h('div', { class: 'empty' }, 'There is no agent yet. Create one in Rig mode (Joint tool) or start from a template.', h('br'), btn('Go to Rig mode', () => store.setMode('rig'), { cls: 'small' }))); return; }
    const shape = brainShape(a), issues = setupIssues(p, a);
    const addMenu = <T extends string>(label: string, help: Record<T, string>, add: (t: T) => void, more: Node[] = []) => {
      const sel = h('select', { 'aria-label': label, style: 'width:auto;flex:1' }, h('option', { value: '' }, label), Object.keys(help).map(k => h('option', { value: k, title: help[k as T] }, Ops.prettyType(k))), more);
      listen(sel, 'change', e => { const s = e.currentTarget as HTMLSelectElement, t = s.value as T; s.value = ''; if (t) guard(() => add(t)); });
      return sel;
    };
    patch(this.el,
      h('div', { class: 'pad' },
        p.agents.length > 1 ? selectField('Train agent', p.training.agentId ?? p.agents[0].id, p.agents.map(x => [x.id, x.name] as [string, string]), v => guard(() => store.commit('Training agent', () => { p.training.agentId = v; }))) : null,
        ...issueNotes(issues),
        h('div', { class: 'btn-row' },
          btn(this.sim.kind === 'preview' ? 'Restart preview' : 'Run preview', () => this.sim.preview('auto'), { key: 'preview', icon: 'play', cls: 'primary', title: 'Simulate the agent with its current brain (or a random one) and watch sensors, actions and rewards live.' }),
          btn('Manual test', () => this.sim.preview('manual'), { icon: 'joint', title: 'Drive each action yourself with sliders to check the agent can physically do what you ask.' })),
        h('div', { style: 'color:var(--text-2)', title: 'The size of the agent’s brain' }, `${shape.inputs.length} inputs → ${a.brain.hidden.join('×') || 'direct'} → ${shape.outputs.length} outputs`)),
      section(`Sensors (${a.sensors.length})`, [
        ...a.sensors.map(s => sensorCard(a, s, this.open.has(s.id), () => this.toggle(s.id))),
        h('div', { class: 'btn-row' }, addMenu<SensorDef['type']>('+ Add sensor…', SENSOR_HELP, t => { const s = Ops.addSensor(t); if (s) this.open.add(s.id); })),
      ], { id: 'sensors', open: false, help: 'What the agent can perceive. Each sensor becomes one or more neural network inputs.' }),
      section(`Actions (${a.actions.length})`, [
        ...a.actions.map(x => actionCard(a, x, this.open.has(x.id), () => this.toggle(x.id))),
        h('div', { class: 'btn-row' }, addMenu<ActionDef['type']>('+ Add action…', ACTION_HELP, t => { const x = Ops.addAction(t); if (x) this.open.add(x.id); }),
          undrivenDofs(a).length ? btn('Auto-create', () => guard(Ops.autoActions), { cls: 'small', title: 'Create one target-angle action for every AI joint that has none.' }) : null),
      ], { id: 'actions', open: false, help: 'What the agent can do. Each enabled action is one neural network output.' }),
      section(`Rewards (${p.rewards.length})`, [
        ...p.rewards.map(r => rewardCard(r, this.open.has(r.id), () => this.toggle(r.id))),
        !p.rewards.length && !p.objects.some(o => o.zone && ['goal', 'finish', 'reward', 'path'].includes(o.zone.role)) ? note('No reward rules and no goal zones: every agent will score 0 and nothing can be learned.', 'warn') : null,
        h('div', { class: 'btn-row' }, addMenu<RewardRule['type']>('+ Add reward rule…', REWARD_HELP, t => {
          const ready = READY.find(x => x.name === t as string); if (!ready) { const r = Ops.addReward(t); if (r) this.open.add(r.id); return; }
          const rules = ready.make(p, a), last = rules.at(-1)!; this.open.add(last.id);
          store.commit('Add reward rule', pr => { pr.rewards.push(...rules); }); store.select({ kind: 'reward', id: last.id }); store.check('reward');
        }, [h('optgroup', { label: 'Ready-made' }, READY.map(x => h('option', { value: x.name, title: x.help }, x.name)))])),
      ], { id: 'rewards', help: 'Fitness = the sum of these rules (plus the values of zones the agent triggers). Training maximizes it.' }),
      section('Failure conditions', [
        numField('Fall height', a.failure.fallHeight, v => guard(() => store.commit('Fall height', () => { a.failure.fallHeight = v; })), { min: 0, step: 0.05, unit: 'm', help: 'Ends the episode (“Fell over”) when the root body drops below this height. 0 = off.' }),
        numField('Max tilt', a.failure.maxTilt, v => guard(() => store.commit('Max tilt', () => { a.failure.maxTilt = v; })), { min: 0, max: 180, step: 5, unit: '°', help: 'Ends the episode when the body tilts more than this. 0 = off.' }),
        numField('Toughness', a.failure.toughness ?? 0, v => guard(() => store.commit('Toughness', () => { if (v) a.failure.toughness = v; else delete a.failure.toughness; })), { min: 0, step: 1, unit: 'm/s', help: 'A sudden stop from this speed wrecks the agent and ends the episode (“Wrecked”). Lesser hits add up, and a damaged agent drives, pushes and pulls less. 0 = nothing breaks. An agent with a fixed root never does.' }),
        checkField('Hazards end episode', a.failure.hazardEnds, v => guard(() => store.commit('Hazard ends', () => { a.failure.hazardEnds = v; }))),
        checkField('Leaving boundary ends', a.failure.boundaryEnds, v => guard(() => store.commit('Boundary ends', () => { a.failure.boundaryEnds = v; }))),
        checkField('Reaching goal ends', a.failure.goalEnds, v => guard(() => store.commit('Goal ends', () => { a.failure.goalEnds = v; }))),
        numField('Episode length', p.training.episodeSeconds, v => guard(() => store.commit('Episode length', () => { p.training.episodeSeconds = v; })), { min: LIMITS.episode[0], max: LIMITS.episode[1], step: 0.5, unit: 's', help: 'Maximum simulated time per episode (“Timed out” when reached).' }),
      ], { open: false }),
      section('Spawn', [
        numField('Random offset', a.spawn.jitter, v => guard(() => store.commit('Spawn jitter', () => { a.spawn.jitter = v; })), { min: 0, step: 0.05, unit: 'm', help: 'Random start position per episode for robustness.' }),
        conditionsField(),
        h('p', { class: 'sec-help', style: 'padding:0' }, 'Move the spawn point by selecting the agent and using the Move tool.'),
      ], { open: false }),
      section('World physics', this.insp.physicsFields(), { open: false }),
    );
  }
}

/** Floating panel over the viewport while a simulation preview / watch is active. */
export class TestPanel {
  readonly el = h('div', { class: 'test-panel', style: 'display:none', role: 'region', 'aria-label': 'Simulation test panel' });
  /** Large title over the scene: which brain is running and how it is doing. */
  readonly caption = h('div', { class: 'caption', hidden: true }, h('b'), h('span'));
  private built = ''; private shownPaused = false;
  private said = '';
  private live = { sensors: h('div', { class: 'bars' }), actions: h('div', { class: 'bars' }), joints: h('div', { class: 'bars' }), breakdown: h('div', { class: 'breakdown' }) };
  private last = 0;
  readonly plot: EpisodePlot;
  /** Where the plot is unless it is shown large. */
  readonly slot = h('div', {});
  constructor(private sim: SimController) {
    this.plot = new EpisodePlot(sim); this.slot.append(this.plot.el);
    store.on('sim', () => this.update());
  }

  /** The panel is built anew when what it lists changes: another project can have as many actions with other names. */
  private key() { const s = this.sim, x = s.primary!; return JSON.stringify([s.kind, s.brainLabel, s.sims.length, x.actionLabels, x.agent.joints.map(j => [j.name, j.kind, j.controlMode, j.minAngle, j.maxAngle])]); }

  private build() {
    const s = this.sim;
    this.shownPaused = s.paused;
    this.built = this.key();
    const speed = h('select', { 'aria-label': 'Simulation speed', style: 'width:auto' }, [0.1, 0.25, 0.5, 1, 2, 4, 8].map(v => h('option', { value: String(v), selected: v === s.speed }, `${v}×`)));
    listen(speed, 'change', e => { s.speed = +(e.currentTarget as HTMLSelectElement).value; });
    const brainSel = h('select', { 'aria-label': 'Brain', style: 'width:auto' }, ([['auto', 'Best available'], ['random', 'Random brain'], ['saved', 'Saved brain'], ['champion', 'Training champion'], ['default', s.primary!.agent.actions.some(x => x.enabled && x.formula) ? 'Script' : 'Default outputs'], ['manual', 'Manual control']] as [BrainSource, string][]).map(([v, l]) => h('option', { value: v }, l)));
    listen(brainSel, 'change', e => s.preview((e.currentTarget as HTMLSelectElement).value as BrainSource));
    const manual = s.brainLabel === 'Manual control';
    brainSel.value = manual ? 'manual' : s.brainLabel === 'Saved brain' ? 'saved' : s.brainLabel === 'Training champion' ? 'champion' : s.brainLabel === 'Default outputs' || s.brainLabel === 'Script' ? 'default' : s.brainLabel === 'Timeline only' ? 'auto' : 'random';
    patch(this.el,
      h('div', { class: 'panel-head' }, icon(s.paused ? 'pause' : 'play', 13), `${s.kind === 'watch' ? 'Watching' : 'Preview'}${s.paused ? ' (paused)' : ''}`, h('span', { class: 'spacer' }),
        h('button', { class: 'node-btn on', title: 'Close (Esc)', 'aria-label': 'Close simulation', onclick: () => s.stop() }, icon('x', 13))),
      h('div', { style: 'padding:6px 10px;display:grid;gap:6px' },
        h('div', { class: 'btn-row' },
          btn('', () => s.togglePause(), { icon: s.paused ? 'play' : 'pause', iconOnly: true, title: 'Play / pause (Space)', cls: 'small' }),
          s.single ? btn('', () => s.stepBack(), { icon: 'stepb', iconOnly: true, title: 'Step back', cls: 'small' }) : null,
          btn('', () => s.stepOnce(), { icon: 'stepf', iconOnly: true, title: 'Step one physics tick', cls: 'small' }),
          btn('', () => s.restart(), { icon: 'sync', iconOnly: true, title: s.kind === 'preview' ? 'Start again. What differs from attempt to attempt is drawn anew' : 'Restart episode', cls: 'small' }),
          btn('', () => s.stop(), { icon: 'stop', iconOnly: true, title: 'Stop', cls: 'small' }),
          speed, s.kind === 'preview' ? brainSel : null),
        s.sims.length === 1 ? h('div', {}, this.slot,
          h('div', { class: 'field-label', style: 'margin:4px 0 2px' }, 'Reward breakdown'), this.live.breakdown,
          h('div', { class: 'field-label', style: 'margin:8px 0 2px' }, manual ? 'Actions (drag to control)' : 'Actions (brain outputs)'), manual ? this.manualSliders() : this.live.actions,
          manual ? h('div', { class: 'field-label', style: 'margin:8px 0 2px', title: 'Drives any joint axis directly, even ones no action controls. Double-click a slider to hand the joint back to its actions/timeline.' }, 'Joints (drag to pose directly)') : null,
          manual ? this.jointSliders() : null,
          section('Sensors', [this.live.sensors], { id: 'live.sensors', open: false, help: 'What the brain receives right now.' }),
          section('Joint angles', [this.live.joints], { id: 'live.joints', open: false })) : h('p', { class: 'sec-help', style: 'padding:0' }, 'Showing several agents at once. Watch a single agent to see its live sensors and rewards.'),
      ));
  }

  private paid = '';
  /** What each rule has paid, also those that have not paid yet, and zones once they have. The rows stay while their numbers change, so that pointing at one keeps its rule marked in the view. */
  private showBreakdown(paid: Record<string, number>, total: number, { names, project }: Sim) {
    const el = this.live.breakdown, rules = project.rewards.filter(r => r.enabled).map(r => ({ id: r.id, name: names.get(r.id) ?? r.name, weight: r.value })), known = new Set(rules.map(r => r.name));
    const rows: { id?: string; name: string; weight?: number }[] = [...rules, ...Object.keys(paid).filter(n => !known.has(n)).map(name => ({ id: [...names].find(n => n[1] === name)?.[0], name }))], which = JSON.stringify(rows);
    if (which !== this.paid) {
      this.paid = which; if (el.matches(':hover')) store.setHover(null);
      clear(el);
      if (!rows.length) el.append(h('div', { style: 'color:var(--text-2)' }, 'No reward yet'));
      for (const { id, name, weight } of rows) {
        const zone = weight === undefined;
        el.append(h('div', id ? { class: 'rule', title: zone ? 'Point here to find this zone in the view' : 'Point here to see in the view what this rule measures', onmouseenter: () => store.setHover({ kind: zone ? 'object' : 'reward', id }), onmouseleave: () => store.setHover(null) } : {}, h('span', {}, name, zone ? null : ' ', zone ? null : h('small', { title: 'Weight of this rule' }, `× ${+weight.toFixed(3)}`.replace('-', '−'))), h('span', {})));
      }
      el.append(h('div', { class: 'total' }, h('span', {}, 'Total'), h('span', {})));
    }
    rows.forEach(({ name }, i) => { const v = paid[name] ?? 0, n = el.children[i].children[1]; n.className = !v ? 'zero' : v > 0 ? 'pos' : 'neg'; n.textContent = (v > 0 ? '+' : '') + v.toFixed(2); });
    el.lastElementChild!.children[1].textContent = total.toFixed(2);
  }

  private manualSliders() {
    const s = this.sim, sim = s.primary!;
    return h('div', { style: 'display:grid;gap:2px' }, sim.actionLabels.map((l, i) => {
      const r = h('input', { type: 'range', min: '-1', max: '1', step: '0.01', value: String(s.manual[i] ?? 0), 'aria-label': l });
      listen(r, 'input', e => { s.manual[i] = +(e.currentTarget as HTMLInputElement).value; });
      const start = sim.agent.actions.filter(x => x.enabled)[i]?.defaultValue ?? 0;
      listen(r, 'dblclick', e => { s.manual[i] = start; (e.currentTarget as HTMLInputElement).value = String(start); });
      return h('label', { class: 'field', style: 'grid-template-columns:110px 1fr' }, h('span', { class: 'field-label', title: l }, channelName(l, 'out')), r);
    }));
  }

  /** Motion test: one slider per joint axis, overriding brain and timeline for that joint until released. */
  private jointSliders() {
    const s = this.sim, a = s.primary!.agent, dofs = jointDofs(a.joints.filter(j => j.parentId && j.controlMode !== 'stiff'));
    if (!dofs.length) return h('p', { class: 'sec-help', style: 'padding:0' }, 'No movable joints: every joint is Stiff. Change a joint’s control mode in Rig mode.');
    const shows: (() => void)[] = [];
    return h('div', { style: 'display:grid;gap:2px' }, dofs.map(({ j, dof }) => {
      const l = dofLabel(j, dof), slider = j.kind === 'slider', rest = j.kind === 'ball' ? 0 : j.restAngle;
      const val = h('span', { class: 'bv', style: 'width:44px;text-align:right' });
      const r = h('input', { type: 'range', min: String(j.minAngle), max: String(j.maxAngle), step: slider ? '0.005' : '1', value: String(s.manualJoints[j.id]?.[dof] ?? rest), 'aria-label': `${l} target` });
      const show = () => { const v = s.manualJoints[j.id]?.[dof]; r.value = String(v ?? rest); val.textContent = v === undefined ? 'free' : slider ? `${v.toFixed(2)} m` : `${v.toFixed(0)}°`; };
      // touching one axis takes over the whole joint; its other axes hold at the values their sliders show (rest)
      listen(r, 'input', e => { (s.manualJoints[j.id] ??= Array.from({ length: dofCount(j) }, () => rest))[dof] = +(e.currentTarget as HTMLInputElement).value; shows.forEach(f => f()); });
      listen(r, 'dblclick', e => { delete s.manualJoints[j.id]; (e.currentTarget as HTMLInputElement).value = String(rest); shows.forEach(f => f()); });
      shows.push(show); show();
      return h('label', { class: 'field', style: 'grid-template-columns:110px 1fr auto' }, h('span', { class: 'field-label', title: l }, l), r, val);
    }));
  }

  private bars(el: HTMLElement, labels: string[], values: number[], signed = true, fmt = (v: number, _i: number) => v.toFixed(2), max = 1, name = (raw: string) => channelName(raw, 'out')) {
    const of = labels.join('\n');
    if (el.dataset.of !== of || el.childElementCount !== labels.length * 3) {
      clear(el); el.dataset.of = of;
      labels.forEach(raw => { const l = name(raw); el.append(h('span', { class: 'bl', title: l }, l), h('span', { class: 'bar' + (signed ? ' signed' : '') }, h('i')), h('span', { class: 'bv' })); });
    }
    for (let i = 0; i < labels.length; i++) {
      const v = values[i] ?? 0, bar = el.children[i * 3 + 1] as HTMLElement, fill = bar.firstChild as HTMLElement, val = el.children[i * 3 + 2] as HTMLElement;
      const f = Math.max(-1, Math.min(1, v / max));
      if (signed) { fill.style.left = f < 0 ? `${50 + f * 50}%` : '50%'; fill.style.width = `${Math.abs(f) * 50}%`; fill.className = f < 0 ? 'neg' : ''; }
      else { fill.style.left = '0'; fill.style.width = `${Math.abs(f) * 100}%`; }
      val.textContent = fmt(v, i);
    }
  }

  update() {
    const s = this.sim;
    if (!s.active || !s.primary) { if (this.built) say('Preview closed'); this.el.style.display = 'none'; this.caption.hidden = true; this.built = this.said = ''; return; }
    this.el.style.display = ''; this.caption.hidden = false;
    const sim = s.primary;
    if (this.key() !== this.built) { this.build(); if (!s.early) this.said = ''; } else if (s.paused !== this.shownPaused) this.build();
    // the title changes many times a second; screen readers hear the start, a pause and the first result
    const state = s.paused ? 'paused' : 'running', news = !this.said.includes(state) || (this.said.includes('paused') !== s.paused) ? state : sim.done && s.sims.length === 1 && !this.said.includes('ended') ? `ended: ${sim.outcome}, reward ${sim.reward.toFixed(2)}` : '';
    if (news) { say(`${s.brainLabel} ${news}`); this.said = (this.said.includes('ended') || news.startsWith('ended') ? 'ended ' : '') + state; }
    this.plot.update();
    const now = performance.now();
    if (now - this.last < 80 && !s.paused) return; // ~12 Hz panel refresh keeps the viewport smooth
    this.last = now;
    const done = s.sims.filter(x => x.done).length, m = s.tape.shown ?? sim;
    this.caption.children[0].textContent = s.brainLabel;
    this.caption.children[1].textContent = s.sims.length > 1
      ? `${sim.t.toFixed(1)} s · ${done} of ${s.sims.length} finished · best so far ${Math.max(...s.sims.map(x => x.reward)).toFixed(2)}`
      : `${m.t.toFixed(1)} of ${sim.T} s · reward ${m.reward.toFixed(2)}${s.watchScore === null ? '' : ` (${s.watchScore.toFixed(2)} in training${s.tries > 1 ? `, mean of ${s.tries} attempts` : ''})`}${s.lookingBack ? ' · looking back' : sim.done ? ` · ${sim.outcome}` : s.paused ? ' · paused' : ''}`;
    if (s.sims.length !== 1) return;
    this.showBreakdown(m.breakdown, m.reward, sim);
    const at = s.tape.shown; if (!at) return;
    if (s.brainLabel !== 'Manual control') this.bars(this.live.actions, sim.actionLabels, at.actions);
    this.bars(this.live.sensors, sim.sensorLabels, at.sensors, true, undefined, 1, channelName);
    const ds = jointDofs(sim.agent.joints.filter(j => j.parentId));
    // bars scale to ±180° (or ±1 m for sliders); the value text carries the unit
    this.bars(this.live.joints, ds.map(({ j, dof }) => dofLabel(j, dof)), ds.map(({ j }, i) => at.joints[i] * (j.kind === 'slider' ? 180 : 1)), true, (v, i) => (ds[i].j.kind === 'slider' ? `${(v / 180).toFixed(2)}m` : `${v.toFixed(0)}°`), 180);
  }
}
