// Runs simulations on the main thread for preview/testing and for watching trained genomes.
import { store } from './Store';
import { Sim, initPhysics, SIMULATION, type SimEvent } from '../physics/Sim';
import { momentOf } from '../physics/Moment';
import { Tape } from './Tape';
import { whatNext } from './watch';
import type { Viewport } from '../editor/Viewport';
import type { Genome } from '../training/NeuralNetwork';
import { createMLP, compatible, misfit } from '../training/NeuralNetwork';
import { brainShape } from '../agents/AgentIO';
import { setupIssues } from '../agents/Setup';
import { spawnJitter } from '../training/Episode';
import { clamp, rng, quat, v3, type Quat } from '../util/math';
import type { AgentDef, SceneObject, TrainingConfig, Vec3 } from '../model/types';
import { forwardKinematics, thrustSurface } from '../skeleton/Skeleton';
import { isShown, worldTransform, zoneCenter } from '../scene/SceneUtil';
import { rangeActive, trackValue } from '../animation/Timeline';
import { toast } from '../ui/dom';
import { centroid } from '../geometry/MeshData';
import { newEmitter } from '../model/defaults';
import { PARTICLE_PRESETS } from '../particles/ParticleSystem';

// thrust exhaust: a short, fast flame; rate and speed are at output 1 and scale with the thrust level
const EXHAUST = { rate: 140, speed: 3, spread: 12, gravity: 0, drag: 1.5, lifespan: 0.35, size: 0.12, sizeEnd: 0.02, maxParticles: 300 };
// what turns its body as it pushes is a rotor: it blows air, not fire
const DOWNWASH = { color: '#dfeaf2', colorEnd: '#8fa3b0', opacity: 0.3, blend: 'normal' as const, spread: 7 };
// and one that empties a tank blows cold gas
const COLD_GAS = { color: '#ffffff', colorEnd: '#c9d6e2', opacity: 0.5, blend: 'normal' as const };

export type BrainSource = 'auto' | 'random' | 'saved' | 'champion' | 'default' | 'manual';
export interface WatchItem { genome: Genome; seed: number; label: string; score?: number; gen?: number; /** The training settings it was scored with, when these are not the current ones. */ config?: TrainingConfig }

export class SimController {
  sims: Sim[] = [];
  paused = false;
  speed = 1;
  kind: 'none' | 'preview' | 'watch' = 'none';
  brainLabel = '';
  /** The fitness the watched individual got in training; null for previews and groups. */
  watchScore: number | null = null;
  /** From how many attempts that score is the mean. The first of them is shown. */
  get tries() { return (this.items[0]?.config ?? store.project.training).attempts ?? 1; }
  lastOutcome = '';
  loopWatch = true;
  particlePreview = false;
  championProvider: () => Genome | null = () => null;
  /** The newest replay of what is being watched; the same list as long as there is nothing newer. */
  nextWatchProvider: (() => WatchItem[] | null) | null = null;
  isTraining: () => boolean = () => false;
  private acc = 0;
  /** This replay cut the one before it short, because it is better. */
  early = false;
  private seconds = 0; // this run has been moving on screen
  private low = 0; private high = 0; // scores of the replays since the person chose what to watch
  private over = false; // paused because the run came to its end, not by a person
  private away = false; // paused because the tab was hidden
  /** Everything the agent on show has done in this run. With several agents only the newest moment is kept. */
  readonly tape = new Tape();
  private firedThresholds = new Set<string>();
  manual: number[] = [];
  /** Motion-test joint targets, kept across restarts of a manual preview. */
  manualJoints: Record<string, number[]> = {};

  constructor(private vp: Viewport) {
    vp.onFrame.push(dt => this.tick(dt));
    // a run waits while the tab is hidden; nobody paused it, so the replay of a training goes on when the tab is back
    document.addEventListener('visibilitychange', () => {
      if (this.kind === 'none') return;
      if (document.hidden) { this.away = !this.paused; this.paused = true; }
      else if (this.away && this.nextWatchProvider && this.kind === 'watch') { this.away = false; this.paused = false; }
      store.emit('sim');
    });
  }

  get active() { return this.kind !== 'none'; }
  get primary() { return this.sims[0] ?? null; }
  /** One agent is running, so its run can be looked back at. */
  get single() { return this.sims.length === 1; }
  get lookingBack() { return this.tape.at !== null; }
  /** Stop and look at another moment of this run. At its end, that is where the run goes on. */
  seek(t: number) { if (!this.single) return; this.paused = true; this.over = false; this.tape.seek(t); this.show(); store.emit('sim'); }
  private show() { this.vp.updateSims(this.tape.shown, !this.lookingBack); }
  /** Keep what the last step did. */
  private record() {
    if (this.single) this.tape.add(momentOf(this.sims[0], this.tape.ago(0.25)));
    else this.tape.now = this.sims.length && this.vp.marking ? momentOf(this.sims[0]) : null;
  }

  private attempt = 0;
  /** Start a single-agent preview of the current agent. */
  async preview(source: BrainSource = 'auto') {
    await initPhysics();
    const p = store.project, a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0];
    const errs = setupIssues(p, a ?? null).filter(i => i.level === 'error');
    if (!a || (errs.length && source !== 'manual')) { toast(errs[0]?.text ?? 'No agent to preview.', 'error'); return; }
    const shape = brainShape(a), outs = a.actions.filter(x => x.enabled);
    let g: Genome | null = null;
    const champ = this.championProvider();
    const fits = (x: Genome | null) => !!x && compatible(x, shape.inputs.length, shape.outputs.length);
    if (source === 'manual') { this.brainLabel = 'Manual control'; }
    else if ((source === 'saved' || source === 'auto') && fits(a.savedBrain)) { g = a.savedBrain; this.brainLabel = 'Saved brain'; this.warnAbout(a.savedBrain!, a); }
    else if ((source === 'champion' || source === 'auto') && fits(champ)) { g = champ; this.brainLabel = 'Training champion'; }
    else if (!outs.length) this.brainLabel = 'Timeline only';
    else if (source !== 'random' && outs.some(x => x.formula)) this.brainLabel = 'Script';
    else if (source === 'default' || (source === 'auto' && outs.some(x => x.defaultValue))) this.brainLabel = 'Default outputs';
    else { g = createMLP(shape.inputs, shape.outputs, shape.hidden, shape.activation, rng(p.training.seed)); this.brainLabel = 'Random (untrained) brain'; if (source !== 'random' && source !== 'auto') toast('No compatible trained brain yet; using a random brain.', 'info'); }
    try {
      this.attempt = this.kind === 'preview' ? this.attempt + 1 : 0; // the first attempt is always the same one, each restart meets the next conditions
      const sim = new Sim(p, a.id, g, { seed: p.settings.seed + this.attempt, episodeSeconds: p.training.episodeSeconds });
      if (source === 'manual') {
        if (!(this.kind === 'preview' && this.brainLabel === 'Manual control' && this.manual.length === sim.actionLabels.length)) this.manual = outs.map(x => x.defaultValue);
        sim.manualActions = this.manual; sim.manualJoints = this.manualJoints;
      } else this.manualJoints = {};
      this.watchScore = null;
      this.setSims([sim], 'preview');
      store.check('preview');
    } catch (e) { toast((e as Error).message, 'error'); }
  }

  private warned: Genome | null = null;
  /** Say once what keeps a saved brain from doing what it learned: other sensors or actions, or another simulation. */
  warnAbout(g: Genome, a: AgentDef) {
    if (this.warned === g) return;
    const bad = misfit(g, brainShape(a).inputs, brainShape(a).outputs);
    if (bad) toast(`The saved brain may act differently: ${bad.text}`, 'warn', 8000);
    else if ((g.simulation ?? 1) !== SIMULATION) toast(`The saved brain learned in simulation ${g.simulation ?? 1}; this is simulation ${SIMULATION}. It still runs, but it may score lower until it is trained further.`, 'info', 8000);
    this.warned = g;
  }

  private items: WatchItem[] = []; // what is being watched, to start it again
  /** Watch genomes from training. The first one is in front: the camera, the plot and the marks belong to it. */
  watch(items: WatchItem[]) { return this.replay(items, true); }
  private async replay(items: WatchItem[], chosen = false, early = false) {
    await initPhysics();
    const p = store.project, a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0];
    if (!a || !items.length) { toast('Nothing to watch yet: train at least one generation.', 'info'); return; }
    try {
      const sims = items.map(it => { const cfg = it.config ?? p.training; return new Sim(p, a.id, it.genome, { seed: it.seed, episodeSeconds: cfg.episodeSeconds, jitter: spawnJitter(a, cfg) }); });
      this.brainLabel = items.length === 1 ? items[0].label : `${items[0].gen === undefined ? '' : `Generation ${items[0].gen} · `}${items.length} agents, best in front`;
      this.watchScore = items.length === 1 ? items[0].score ?? null : null;
      const score = items[0].score ?? 0; this.low = chosen ? score : Math.min(this.low, score); this.high = chosen ? score : Math.max(this.high, score);
      this.items = items;
      this.setSims(sims, 'watch', early);
    } catch (e) { toast((e as Error).message, 'error'); this.nextWatchProvider = null; } // the next generation would not run either
  }

  private setSims(sims: Sim[], kind: 'preview' | 'watch', early = false) {
    for (const s of this.sims) s.dispose();
    store.playing = 0; // a run has a clock of its own
    this.sims = sims; this.kind = kind; this.early = early; this.paused = this.over = this.away = false; this.acc = this.seconds = 0; this.lastOutcome = ''; this.firedThresholds.clear();
    this.vp.particles.clear(); this.clearExhaust(); this.tape.clear(); this.record();
    this.vp.setSims(sims, this.tape.shown);
    for (const s of sims.slice(0, 1)) this.handleEvents(s.events);
    store.emit('sim');
  }

  stop() {
    for (const s of this.sims) s.dispose();
    this.sims = []; this.kind = 'none'; this.paused = false; this.tape.clear();
    this.vp.setSims([]); this.vp.particles.clear(); this.clearExhaust(); this.vp.sync();
    store.emit('sim');
  }
  restart() {
    if (this.kind === 'watch') this.replay(this.nextWatchProvider?.() ?? this.items); // the newest there is, also when training has ended
    else if (this.kind === 'preview') this.preview(this.brainLabel === 'Manual control' ? 'manual' : this.brainLabel === 'Saved brain' ? 'saved' : this.brainLabel === 'Training champion' ? 'champion' : ['Default outputs', 'Script'].includes(this.brainLabel) ? 'default' : 'random');
  }
  togglePause() {
    if (this.paused && !this.lookingBack && this.sims.every(s => s.done)) this.restart(); // at the end there is nothing left to go on with
    else if (this.active) { this.paused = !this.paused; store.emit('sim'); } }
  /** Look at the moment before this one. */
  stepBack() { const m = this.tape.shown; if (m && this.single) this.seek(m.t - this.sims[0].dt / 2); }
  /** One step on: through what has been, then through what comes next. */
  stepOnce() {
    if (!this.active) return;
    this.paused = true; this.over = false;
    const { tape } = this; if (tape.at !== null) tape.at = tape.at + 1 < tape.list.length ? tape.at + 1 : null; else { this.advance(); if (!this.single) this.record(); }
    this.show(); store.emit('sim');
  }

  private advance() {
    let alive = false;
    this.sims.forEach((s, i) => { if (!s.done) { s.step(); alive = true; if (i === 0) { this.handleEvents(s.events); for (const x of [s, ...s.others]) this.emitExhaust(x); if (this.single) this.record(); } } });
    return alive;
  }

  /** A newer replay takes the place of this one when it is time, or this one plays again. Returns whether one starts. */
  private moveOn(): boolean {
    if (this.kind !== 'watch' || !this.loopWatch || !this.nextWatchProvider) return false;
    const next = this.nextWatchProvider(), newer = next && next !== this.items ? next[0].score ?? 0 : null;
    const ended = this.sims.every(s => s.done), what = whatNext({ held: this.lookingBack || (this.paused && !this.over), ended, seconds: this.seconds, score: this.items[0].score ?? 0, low: this.low, high: this.high }, newer, this.isTraining());
    if (what === 'stay') return false;
    this.replay(what === 'again' ? this.items : next!, false, !ended); return true;
  }

  /** One frame further. Returns whether anything still moves, so that the view can rest when nothing does. */
  private tick(dt: number): boolean {
    const flying = this.updateParticles(dt);
    if (!this.active) { this.playTimeline(dt); return flying || !!store.playing; }
    if (this.moveOn()) return true;
    if (this.paused) return false;
    this.seconds += dt;
    const { tape } = this;
    if (tape.at !== null) { // play what has been, up to where the run stands
      this.acc += dt * this.speed; const from = tape.list[tape.at].t, t = from + this.acc; tape.seek(t);
      if (tape.at === null || tape.list[tape.at].t > from) this.acc = tape.at === null ? 0 : t - tape.list[tape.at].t;
      if (tape.at === null && this.sims[0].done) this.paused = this.over = true;
      this.show(); store.emit('sim'); return !this.paused;
    }
    const step = this.sims[0].dt;
    this.acc += dt * this.speed;
    // capped: at most ~1/4 s of wall-clock work per frame worth of steps, so slow machines degrade gracefully
    const maxSteps = Math.max(1, Math.floor(240 / Math.max(1, this.sims.length)));
    let n = 0, alive = true;
    // The nearest step, not the last one: a step takes as long as a picture on most screens, and at the edge of a step a picture got none or two by chance, which made agents jerk.
    while (this.acc >= step / 2 && n < maxSteps) { alive = this.advance(); this.acc -= step; n++; if (!alive) break; }
    if (n >= maxSteps) this.acc = 0;
    if (!this.single) this.record();
    this.show();
    const s0 = this.sims[0];
    if (s0 && store.mode === 'animate') store.setFrame(Math.round(s0.frame()));
    if (!alive) {
      this.lastOutcome = s0.outcome;
      if (this.moveOn()) return true;
      this.paused = this.over = true;
    }
    store.emit('sim');
    return !this.paused;
  }

  /** Animate mode playback without a simulation. */
  private tAcc = 0;
  /** Play the timeline forward (1) or backward (-1), or stop it (0). Without a loop it starts over when it stands at the end of its way. */
  play(dir: number) {
    const a = store.project.animation; store.playing = dir; this.tAcc = 0;
    if (dir && !a.loop && store.frame === (dir > 0 ? a.end : a.start)) store.setFrame(dir > 0 ? a.start : a.end);
    store.emit('sim');
  }
  private playTimeline(dt: number) {
    if (!store.playing) return;
    const a = store.project.animation;
    this.tAcc += dt * a.fps * this.speed;
    const whole = Math.floor(this.tAcc); if (!whole) return;
    this.tAcc -= whole;
    let f = store.frame + whole * store.playing;
    if (f > a.end) { if (a.loop) f = a.start; else { f = a.end; store.playing = 0; } }
    if (f < a.start) { if (a.loop) f = a.end; else { f = a.start; store.playing = 0; } }
    store.setFrame(f);
    if (!store.playing) store.emit('sim'); // it reached the end: the buttons show Play again
  }

  // ---------------- particles ----------------

  private emitterPos(o: SceneObject): Vec3 {
    const p = store.project, at = o.emitter!.attach, sim = this.primary;
    if (at.kind === 'joint' && at.agentId) {
      if (sim && sim.agent.id === at.agentId) return this.tape.shown?.bodies.get(at.id)?.p ?? sim.bodyPos(at.id);
      const a = p.agents.find(x => x.id === at.agentId); const f = a && forwardKinematics(a).get(at.id); if (f) return f.p;
    }
    if (at.kind === 'object' || at.kind === 'zone' || at.kind === 'vertex' || at.kind === 'face') {
      const t = p.objects.find(x => x.id === at.id);
      if (t) {
        const tf = worldTransform(p, t), live = sim && (this.tape.shown?.env ?? sim.envTransforms()).get(t.id);
        const base = live ? { ...tf, p: live.p, q: live.q as Quat } : tf;
        if ((at.kind === 'vertex' || at.kind === 'face') && t.mesh) {
          const idx = at.index ?? 0;
          const local = at.kind === 'vertex' ? t.mesh.V[idx] : t.mesh.F[idx] ? centroid(t.mesh, t.mesh.F[idx]) : null;
          if (local) { const s = [local[0] * tf.s[0], local[1] * tf.s[1], local[2] * tf.s[2]] as Vec3; const r = rotate(base.q, s); return [base.p[0] + r[0], base.p[1] + r[1], base.p[2] + r[2]]; }
        }
        return t.zone ? zoneCenter(t.zone, base) : base.p;
      }
    }
    return worldTransform(p, o).p;
  }

  /** Returns whether there is anything to move. */
  private updateParticles(dt: number): boolean {
    const p = store.project, sources = new Map<string, { at: Vec3; continuous: boolean }>();
    const live = (this.active && !this.paused) || store.playing !== 0 || this.particlePreview;
    const frame = this.primary ? this.primary.frame() : store.frame;
    this.vp.particles.maxTotal = store.prefs.maxParticles;
    for (const o of p.objects) {
      if (o.type !== 'emitter' || !o.emitter) continue;
      const e = o.emitter, inRange = rangeActive(p, o.rangeId, frame), tv = trackValue(p.animation, `emitter:${o.id}:active`, frame);
      const continuous = live && this.vp.overlays.particles && (e.trigger === 'always' || (e.trigger === 'timeline' && inRange && (!tv || tv[0] > 0.5)));
      sources.set(o.id, { at: this.emitterPos(o), continuous });
    }
    this.vp.particles.update(this.paused ? 0 : dt * Math.min(this.speed, 4), sources);
    this.vp.exhaust.maxTotal = store.prefs.maxParticles;
    this.vp.exhaust.update(this.paused ? 0 : dt * Math.min(this.speed, 4), new Map());
    this.drawAir(dt);
    return !this.paused && (this.particlePreview || this.vp.particles.total + this.vp.exhaust.total > 0);
  }

  /** The air at the moment on show, also when that is an earlier one: it only depends on the place and the time. */
  private drawAir(dt: number) {
    const s = this.primary, now = this.tape.shown, air = this.vp.overlays.particles && s?.air;
    this.vp.air.update(this.paused || store.reducedMotion ? 0 : dt * Math.min(this.speed, 4), air || null, now?.root ?? s?.rootPos() ?? [0, 0, 0], now?.t ?? s?.t ?? 0, store.prefs.maxParticles);
  }

  private exhaustDefs = new Map<string, SceneObject>(); private exhaustAcc = new Map<string, number>();
  private clearExhaust() { this.exhaustDefs.clear(); this.exhaustAcc.clear(); this.vp.exhaust.sync([]); }

  /** One flame per thrust action of an agent: out of its body against the push, denser and faster the harder it pushes. Its size goes with
   *  its force, compared with the weight of the agent. */
  private emitExhaust(s: Sim) {
    if (!this.vp.overlays.particles) return;
    for (const t of s.thrusts) {
      const mag = Math.min(2, Math.abs(t.u)); if (mag < 0.02) continue;
      let def = this.exhaustDefs.get(t.actionId);
      if (!def) {
        const act = s.agent.actions.find(a => a.id === t.actionId)!, weight = 9.81 * [...s.bodies.values()].reduce((sum, b) => sum + b.mass(), 0);
        const size = Math.sqrt(clamp((act.maxForce ?? weight) / weight, 0.1, 4));
        def = newEmitter(); def.id = t.actionId; Object.assign(def.emitter!, PARTICLE_PRESETS.fire, EXHAUST, { size: EXHAUST.size * size, sizeEnd: EXHAUST.sizeEnd * size }, act.reaction ? DOWNWASH : act.propellant ? COLD_GAS : {});
        this.exhaustDefs.set(t.actionId, def); this.vp.exhaust.sync([...this.exhaustDefs.values()]);
      }
      const e = def.emitter!, k = t.u > 0 ? -1 : 1; // exhaust leaves against the push
      e.direction = [t.dir[0] * k, t.dir[1] * k, t.dir[2] * k]; e.speed = EXHAUST.speed * (e.size / EXHAUST.size) * (0.5 + mag / 2);
      const n = (this.exhaustAcc.get(t.actionId) ?? 0) + EXHAUST.rate * mag * s.dt, whole = Math.floor(n);
      this.exhaustAcc.set(t.actionId, n - whole);
      // from the thruster's mount, else from the body's surface on the exhaust side
      const at = t.at ?? v3.add(s.bodyPos(t.jointId), quat.rotate(s.bodyQuat(t.jointId), thrustSurface(s.agent, t.jointId, t.axis, t.u)));
      if (whole) this.vp.exhaust.emit(t.actionId, whole, at);
    }
  }

  private handleEvents(evs: SimEvent[]) {
    if (!evs.length || !this.vp.overlays.particles) return;
    const p = store.project;
    for (const ev of evs) for (const o of p.objects) {
      const e = o.emitter; if (o.type !== 'emitter' || !e || !isShown(p, o)) continue;
      const at = e.attach;
      let fire = false;
      if (ev.kind === 'particleAction') fire = ev.targetId === o.id;
      else if (ev.kind === 'spawn') fire = e.trigger === 'spawn';
      else if (ev.kind === 'collision') fire = e.trigger === 'collision' && (at.kind !== 'object' || at.id === ev.targetId);
      else if (ev.kind === 'goal') fire = e.trigger === 'goal' && (at.kind !== 'zone' || at.id === ev.targetId);
      else if (ev.kind === 'failure') fire = e.trigger === 'failure';
      else if (ev.kind === 'jointActive') fire = e.trigger === 'jointActive' && (at.kind !== 'joint' || at.id === ev.jointId);
      else if (ev.kind === 'reward') { const k = o.id; fire = e.trigger === 'rewardThreshold' && (ev.value ?? 0) >= e.threshold && !this.firedThresholds.has(k); if (fire) this.firedThresholds.add(k); }
      if (!fire || !rangeActive(p, o.rangeId, this.primary?.frame() ?? 0)) continue;
      this.vp.particles.emit(o.id, e.burst, at.kind === 'none' ? ev.p : this.emitterPos(o));
    }
  }

  /** Burst every 'generation' emitter (called by training when a generation completes). */
  generationBurst() {
    if (this.kind === 'watch') this.vp.request(); // a replay that has come to its end waits for this
    if (!this.vp.overlays.particles) return;
    for (const o of store.project.objects) if (o.type === 'emitter' && o.emitter?.trigger === 'generation' && isShown(store.project, o)) this.vp.particles.emit(o.id, o.emitter.burst, this.emitterPos(o));
    this.vp.request();
  }

  previewBurst(o: SceneObject) { if (o.emitter) this.vp.particles.emit(o.id, o.emitter.burst, this.emitterPos(o)); this.vp.request(); }
}

const rotate = (q: Quat, v: Vec3): Vec3 => {
  const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
};
