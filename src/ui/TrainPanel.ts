// Train mode: configuration, controls, live metrics and charts. Owns the TrainingSession.
import { h, section, btn, note, guard, toast, selectField, numField, checkField, promptDialog, patch } from './dom';
import { store } from '../app/Store';
import { TrainingSession, type Individual } from '../training/TrainingSession';
import { lineChart, barChart } from './Charts';
import { conditionsField, issueNotes } from './Cards';
import { diagnose, ending, type Finding } from '../training/diagnosis';
import { brainShape } from '../agents/AgentIO';
import { setupIssues } from '../agents/Setup';
import { misfit } from '../training/NeuralNetwork';
import { SIMULATION } from '../physics/Sim';
import { addRun, agentOfRun, projectOfRun, recordRun, renameRun, simulationOf } from '../app/Runs';
import { closeTraining, dropCheckpoints, findCheckpoints, hasCheckpoint, holdTraining, keepCheckpoint, openTraining, readCheckpoint } from '../persistence/Checkpoints';
import { migrate } from '../persistence/Serializer';
import type { Snapshot } from '../training/Checkpoint';
import { partAt } from '../app/runDiff';
import { LIMITS, uid } from '../model/defaults';
import type { SimController, WatchItem } from '../app/SimController';
import { CHANCE, CURVES, CURVES_ES, GENERATION, GENERATION_ES } from '../app/guide';
import { middle, places, ranked, type Watched } from '../app/watch';
import type { Algorithm, Project, SavedRun } from '../model/types';
import { rng } from '../util/math';

export const ALGO_HELP: Record<Algorithm, string> = {
  ga: 'Genetic algorithm: the best quarter of a generation become parents. Their children are mixed (crossover) and changed a little by chance; the best brain stays. Robust default.',
  es: 'Evolution strategy: tries many small changes around one mean brain, then moves it towards the best quarter of them. Smooth progress on continuous control.',
  neat: 'NEAT-style: starts with minimal networks and grows new neurons and connections over time; groups similar brains into species, and breeds that of the best brain first.',
  rl: 'Reinforcement learning (PPO etc.) is not implemented in this version.',
};

const noLongerFits = (why: string) => `The agent’s sensors or actions changed since training started, so this brain no longer fits: ${why} Start a new training.`;

/** How many generations a run has when it has gone on: those it still lacks, or as many again. 0: until it is stopped. */
export const goalOf = (r: SavedRun) => { const n = r.config.generations; return !n ? 0 : r.stats.length < n ? n : r.stats.length + n; };
export const canGoOn = (r: SavedRun | null) => !!r && hasCheckpoint(r.id) && simulationOf(r) === SIMULATION;
export const goOnText = (r: SavedRun) => (goalOf(r) ? `Go on to generation ${goalOf(r)}` : 'Go on training');
const WRITE_MS = 5000; // between two checkpoints

function runOf(id: string, name: string, s: Snapshot, project: Project | undefined): SavedRun {
  return { id, name, created: Date.now(), algorithm: s.cfg.algorithm, config: { ...s.cfg }, stats: structuredClone(s.stats), champion: s.champion ? structuredClone(s.champion.genome) : null, championFitness: s.champion?.result.fitness ?? 0, championSeed: s.champion?.seed, simulation: s.simulation, project, ...(s.skipped ? { skipped: true } : {}) };
}

export class TrainController {
  readonly session = new TrainingSession();
  private lastGen = -1;
  private kept = true; // the results so far were saved as a run or into the agent
  private ended = true; // the end of this training has been dealt with
  private record = ''; // id of this training in the list of runs, once it has ended
  private id = ''; private pid = ''; // of this training, and of the project it belongs to
  private from = 0; // generations it had when it went on
  private free = () => {}; private of?: string;
  private written = { gen: -1, at: 0, cost: 0 };
  /** Trainings that were cut off with their tab, by the id of their run. */
  readonly interrupted = new Set<string>();
  private repeats: SavedRun | null = null;
  private due = false; // the best of this training has not been shown yet
  /** A training was kept as a run. */
  onRecord: (run: SavedRun) => void = () => {};
  constructor(private sim: SimController) {
    this.session.onUpdate = () => {
      if (this.session.gen !== this.lastGen) { this.lastGen = this.session.gen; if (this.session.gen > this.from) { this.kept = false; this.sim.generationBurst(); if (this.session.gen === this.from + 1) store.check('training'); this.autoWatch(); this.checkpoint(); } }
      if (this.session.state === 'error') toast('Training stopped: ' + this.session.error, 'error', 8000);
      if (this.session.state === 'paused') this.checkpoint(true);
      if (this.session.running) this.ended = false; else if (this.session.state !== 'paused' && !this.ended) { this.ended = true; if (this.session.stats.length) this.keep(); else if (this.id) { closeTraining(this.pid, this.id); this.free(); } }
      store.emit('training');
    };
    sim.championProvider = () => this.session.champion?.genome ?? null; sim.isTraining = () => this.session.running;
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.checkpoint(true); }); // the tab may be closed next
  }
  /** Mark a training as under way. */
  private open(id: string, from = 0, of?: string) {
    this.id = id; this.due = true; this.pid = store.project.id; this.from = from; this.written = { gen: from || -1, at: 0, cost: 0 }; this.interrupted.delete(id);
    this.of = of; this.free(); this.free = holdTraining(id); this.mark();
  }
  private mark() { return openTraining(this.pid, { id: this.id, at: Date.now(), project: JSON.stringify(this.session.project), of: this.of }); }
  /** With “Save as”, the project got another identity: its training goes with it. */
  private async move() {
    if (!this.id || this.pid === store.project.id) return;
    const from = this.pid; this.pid = store.project.id; await this.mark(); await dropCheckpoints(from, [this.id]);
  }
  /** Write down where the training stands. Not after every generation: that would slow down fast ones. */
  private async checkpoint(now = false) {
    const s = this.session, w = this.written; if (!this.id || (s.state !== 'running' && s.state !== 'paused') || s.gen <= 0 || w.gen === s.gen || (!now && performance.now() - w.at < Math.max(WRITE_MS, w.cost * 20))) return;
    const t0 = performance.now(); w.gen = s.gen; w.at = t0;
    const state = s.snapshot(), { id } = this; await this.move(); if (this.id !== id) return;
    await keepCheckpoint(this.pid, id, state); w.cost = performance.now() - t0;
  }
  /** A project was opened: trainings of it that were cut off go into its list of runs, as far as they had come. */
  async recover() {
    const p = store.project, left = await findCheckpoints(p.id), here = () => store.project.id === p.id; this.interrupted.clear();
    for (const t of left) {
      const s = await readCheckpoint(p.id, t.id), old = p.runs.find(r => r.id === t.id);
      try {
        if (!here()) return;
        if (s && s.gen > (old?.stats.length ?? 0)) {
          const run = runOf(t.id, '', s, migrate(JSON.parse(t.project))); if (t.of) run.of = t.of;
          if (!(await recordRun(run))) continue; // next time
          if (here() && canGoOn(run)) this.interrupted.add(run.id);
          toast(`Training was interrupted in generation ${run.stats.length + 1}. What it had learned until then is kept as “${run.name}”, and it can go on from there in Train.`, 'info', 9000);
        }
      } catch { /* its project cannot be read */ }
      await closeTraining(p.id, t.id);
    }
    store.emit('training'); store.emit('project');
  }
  /** Go on with a run exactly where it stopped, in the project it was trained in. */
  async goOn(r: SavedRun) {
    if (this.state === 'running' || this.state === 'paused') throw new Error(`A training is ${this.state}. Stop it first.`);
    const s = await readCheckpoint(store.project.id, r.id), p = await projectOfRun(r);
    if (!s || !p) throw new Error('What this run needs to go on could not be read.');
    p.runs = []; p.training = { ...s.cfg };
    this.sim.stop(); this.repeats = null; this.lastGen = s.gen; this.from = s.gen;
    this.session.start(p, null, goalOf(r), s); this.record = ''; this.open(r.id, s.gen, r.of);
    store.setMode('train'); toast(`“${r.name}” goes on from generation ${s.gen + 1}, in its project as it was then.`, 'info');
  }
  get state() { return this.session.state; }
  /** What leaving the project would lose, in words; empty when nothing. */
  get unsaved() {
    const n = this.session.stats.length;
    const how = ' To keep the results, choose Cancel, then “Save run…” in Train.';
    if (this.state === 'running' || this.state === 'paused') return `Training is ${this.state} and would end.${store.savedAt === undefined ? how : n ? ' The generations so far stay in the list of runs, and it can go on from there.' : ''}`;
    return n && !this.kept ? `The results of the last training (${n} generation${n === 1 ? '' : 's'}) are not saved.${how}` : '';
  }
  /** Another project opens: nothing learned here may show up there. */
  forget() {
    if (store.savedAt === undefined) this.ended = true; // it goes with a project that is not kept
    this.session.reset(); this.free(); this.lastGen = -1; this.kept = true; this.ended = true; this.record = this.id = ''; this.from = 0; this.repeats = null; this.interrupted.clear(); this.sim.nextWatchProvider = null;
  }

  /** The training as a run, as it was trained: the settings and the project may have changed since the start. */
  private asRun(name: string): SavedRun { return runOf(this.record ? uid() : this.id, name, this.session.snapshot(), this.session.project); }
  /** Training has ended: it goes into the list of runs without being asked. */
  private async keep() {
    const run = this.asRun(''), first = this.repeats, { project } = this.session, { id, free, pid: from } = this, pid = store.project.id, state = this.session.snapshot(); this.repeats = null;
    if (first) run.of = first.id;
    if (first) { const at = partAt(first.stats, run.stats), n = Math.min(first.stats.length, run.stats.length); toast(at ? `This training went as “${first.name}” only until generation ${at - 1}.${first.skipped || run.skipped ? ' A generation was skipped in one of them.' : ''}` : `The same scores as “${first.name}” in ${n === 1 ? 'the one generation' : `all ${n} generations`}.`, at ? 'warn' : 'success', 8000); }
    const safe = await recordRun(run); // at once: another project may be about to open
    if (safe) { if (from !== pid) await dropCheckpoints(from, [id]); await keepCheckpoint(pid, id, state); }
    await closeTraining(from, id); free();
    if (!safe) return; // then the old way: “Save run…”, and a warning before the results are lost
    if (this.session.project !== project || !this.session.stats.length) return; // another training has started, or the project was closed
    this.record = run.id; this.kept = true; this.onRecord(run); store.emit('training');
  }
  /** This training in the list of runs, once it has ended and while it is there. */
  get recorded() { return store.project.runs.find(r => r.id === this.record) ?? null; }

  /** Train once more what a run was trained with: its project as it was then, its settings, its seed and the brain it started from. */
  async again(r: SavedRun) {
    if (this.state === 'running' || this.state === 'paused') throw new Error(`A training is ${this.state}. Stop it first.`);
    const p = await projectOfRun(r);
    if (!p) throw new Error('This run has no copy of its project, so it cannot be repeated.');
    p.runs = []; p.training = { ...r.config };
    this.sim.stop(); this.lastGen = -1; this.from = 0; this.record = '';
    this.session.start(p, agentOfRun(p, r)?.savedBrain, r.stats.length, undefined, r.config.learner ?? 1); // bred by the rules of its time
    this.repeats = r; this.open(uid(), 0, r.id);
    store.setMode('train');
    const old = simulationOf(r) !== SIMULATION ? `It was trained in simulation ${simulationOf(r)}, so the new scores will differ.` : r.skipped ? 'A generation was skipped in it, so the new scores can differ from there on.' : '';
    toast(`Training “${r.name}” again, with its project as it was then. ${old}`, old ? 'warn' : 'info', old ? 8000 : 5000);
  }

  start(fromChampion = false) {
    const p = store.project;
    if (p.training.algorithm === 'rl') throw new Error('Reinforcement learning is not implemented yet. Choose Genetic algorithm, Evolution strategy or NEAT-style.');
    const a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0];
    const errs = setupIssues(p, a ?? null, 'train').filter(i => i.level === 'error');
    if (errs.length) throw new Error(errs[0].text);
    this.sim.stop(); this.repeats = null; this.from = 0;
    const champion = fromChampion ? this.session.champion?.genome : undefined, seed = champion ?? a?.savedBrain ?? null, sh = brainShape(a), bad = seed && misfit(seed, sh.inputs, sh.outputs);
    if (champion && bad?.fatal) throw new Error(noLongerFits(bad.text));
    this.session.start(p, seed); this.record = ''; this.open(uid());
    if (seed && bad?.fatal) toast(`The agent’s saved brain no longer fits, so training starts from random brains: ${bad.text}`, 'warn', 8000);
    else if (champion && bad) toast(`The champion may act differently than before: ${bad.text}`, 'warn', 8000);
    else if (seed && !champion) this.sim.warnAbout(seed, a);
    if (!p.training.agentId && a) p.training.agentId = a.id;
  }

  /** Individuals to watch, replaying the exact episode seed they were evaluated with. */
  watchItems(which: Watched): WatchItem[] {
    const { stats, cfg, champion: c } = this.session, gen = (stats.at(-1)?.gen ?? 0) + 1; // the generation these came from, counted from 1
    const item = (x: Individual, label: string): WatchItem => ({ genome: x.genome, seed: x.seed, label, score: x.result.fitness, gen, config: cfg });
    if (which === 'champion') {
      const from = !c ? -1 : cfg.preserveChampion && !this.session.unlike ? stats.findIndex(s => s.best === c.result.fitness) : stats.length - 1;
      return c ? [item(c, from < 0 ? 'Champion' : `Champion · from generation ${stats[from].gen + 1}`)] : [];
    }
    const g = ranked(this.session.lastGeneration), n = g.length, mid = middle(n); if (!n) return [];
    if (which === 'best') return [item(g[0], `Generation ${gen} · best`)];
    if (which === 'typical') return [item(g[mid], `Generation ${gen} · typical, rank ${mid + 1} of ${n}`)];
    return places(n).map(i => item(g[i], `Generation ${gen} · rank ${i + 1} of ${n}`)); // the best is number one: the camera follows it
  }
  /** Generations are coming in: show the best agent, unless something else is running or the person turned this off. Once: a replay that was closed stays closed. */
  private autoWatch() { if (this.due && store.prefs.autoWatch && store.mode === 'train' && !this.sim.active) this.watch('best'); }
  /** What is being replayed, while it is. */
  get watching() { return this.sim.kind === 'watch' && this.sim.nextWatchProvider ? this.asked : null; }
  private asked: Watched | null = null;
  watch(which: Watched) {
    const s = this.session; let of: unknown, items: WatchItem[] = [];
    // asked in every frame, so a generation is ranked only once
    const newest = () => { const now = which === 'champion' ? s.champion : s.lastGeneration; if (now !== of) { of = now; items = this.watchItems(which); } return items.length ? items : null; };
    const first = newest(); if (first) { this.asked = which; this.due = false; this.sim.nextWatchProvider = newest; }
    this.sim.watch(first ?? []);
  }

  saveRun(name: string) {
    const s = this.session;
    if (!s.stats.length) throw new Error('There is nothing to save yet: train at least one generation.');
    const there = this.recorded, run = there?.auto ? there : this.asRun(name); // it only gets its name when it is in the list already
    this.kept = true;
    (run === there ? renameRun(run, name) : addRun(run)).then(safe => toast(safe ? `Saved run “${name}”.` : `Saved run “${name}” with the project. Save the project to keep it.`, 'success', safe ? undefined : 6000));
    return run;
  }
  saveChampionToAgent() {
    const c = this.session.champion; if (!c) throw new Error('No champion yet.');
    const p = store.project, a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0];
    if (!a) throw new Error('No agent.');
    const sh = brainShape(a), bad = misfit(c.genome, sh.inputs, sh.outputs);
    if (bad?.fatal) throw new Error(noLongerFits(bad.text));
    store.commit('Save champion brain', () => { a.savedBrain = { ...structuredClone(c.genome), simulation: SIMULATION, name: `Champion of ${this.session.stats.length} generation${this.session.stats.length === 1 ? '' : 's'}` }; });
    this.kept = true;
    if (bad) toast(`Saved the champion brain into “${a.name}”, but it may act differently: ${bad.text}`, 'warn', 8000);
    else toast(`Saved the champion brain into “${a.name}”. Preview it in Experiment mode.`, 'success');
  }
}

/** What the results show, as short notes. */
export const findings = (xs: Finding[]) => (xs.length ? h('div', { class: 'findings', role: 'group', 'aria-label': 'What the results show' }, h('div', { class: 'field-label' }, 'What the results show'), xs.map(f => note(f.text, f.level === 'good' ? 'info' : f.level))) : null);

export const GO_ON = 'Train this run further exactly where it stopped, as if it had never ended';
const tell = (work: Promise<unknown>) => { work.catch(e => toast((e as Error).message, 'error')); };

const WATCH: [Watched, string, string][] = [['best', 'Best', 'Replay the best of the last generation, with the random seed it was scored with. While training runs, a clearly better one takes its place'], ['typical', 'Typical', 'Replay the agent with the middle score of the last generation. When it gets better too, the whole population learns, not only the best'], ['all', 'All', 'Up to 24 of the last generation at once, from the best to the worst. The camera follows the best'], ['champion', 'Champion', 'Replay the best of all generations']];

export class TrainPanel {
  readonly el = h('div', { class: 'train-panel' });
  private pending = false;
  private lastRender = 0;
  private shown: Watched | null = null;
  constructor(private tc: TrainController) {
    store.on('training', () => this.queue());
    store.on('project', () => { if (this.tc.state !== 'running') this.queue(); });
    store.on('sim', () => { if (this.tc.watching !== this.shown) this.queue(); });
  }
  private queue() {
    if (this.pending || !this.el.isConnected) return;
    this.pending = true;
    const wait = Math.max(0, 250 - (performance.now() - this.lastRender));
    setTimeout(() => requestAnimationFrame(() => { this.pending = false; this.lastRender = performance.now(); this.render(); }), wait);
  }

  render() {
    const s = this.tc.session, cfg = store.project.training, st = s.state, running = st === 'running' || st === 'paused';
    const own = s.gen ? s.cfg : cfg; // what the results came from; the settings may have changed since
    const last = s.stats[s.stats.length - 1], watching = this.shown = this.tc.watching;
    const upd = (label: string, fn: () => void) => guard(() => store.commit(label, fn));
    patch(this.el,
      !running && !s.gen ? '' : h('div', { class: 'status-strip' }, h('span', { class: 'state ' + st }, st), h('span', {}, running || s.gen ? `Generation ${s.shownGen}${s.limit ? ' / ' + s.limit : ''}` : 'Not started'), h('span', { class: 'spacer' }), running ? h('span', { style: 'color:var(--text-2)' }, s.workerCount ? `${s.workerCount} workers` : 'main thread') : null),
      h('div', { class: 'pad' },
        st === 'error' ? note(s.error, 'error') : null,
        // one main button; what can be done with the result comes below the result
        h('div', { class: 'train-controls' },
          !running ? btn(s.gen ? 'Restart' : 'Start', () => guard(() => this.tc.start(false)), { key: 'run', icon: 'play', cls: 'primary', title: 'Start training from scratch (or from the agent’s saved brain).' }) : st === 'running' ? btn('Pause', () => s.pause(), { key: 'run', icon: 'pause', cls: 'primary' }) : btn('Resume', () => s.resume(), { key: 'run', icon: 'play', cls: 'primary' }),
          running && btn('Stop', () => s.stop(), { icon: 'stop' })),
        ...(running ? [] : [...this.tc.interrupted].map(id => store.project.runs.find(r => r.id === id)).filter(r => r && canGoOn(r)).slice(-1).map(r => h('div', { class: 'note info' }, h('div', {}, `“${r!.name}” was interrupted in generation ${r!.stats.length + 1}.`, h('div', { class: 'btn-row', style: 'margin-top:6px' }, btn(goOnText(r!), () => tell(this.tc.goOn(r!)), { cls: 'small', icon: 'play', title: GO_ON })))))),
        // what will go wrong, before it does
        running ? null : issueNotes(setupIssues(store.project, store.project.agents.find(x => x.id === cfg.agentId) ?? store.project.agents[0] ?? null, 'train')),
        last ? null : h('p', { class: 'sec-help', style: 'padding:0' }, `${running ? 'The first results appear after one generation. ' : 'Press Start. '}${cfg.algorithm === 'es' ? GENERATION_ES : GENERATION} ${CHANCE}`),
        s.stats.length ? lineChart('Fitness', [{ name: 'Best', values: s.stats.map(x => x.best), slot: 0 }, { name: 'Average', values: s.stats.map(x => x.avg), slot: 1 }, { name: 'Worst', values: s.stats.map(x => x.worst), slot: 2 }], { xLabel: 'Generation', xOffset: 1, height: 140 }) : null,
        s.stats.length > 1 && s.stats.length <= 10 ? h('p', { class: 'sec-help', style: 'padding:0' }, own.algorithm === 'es' ? CURVES_ES : CURVES) : null, // read once, then it only takes room
        last ? this.values(last) : null,
        last ? findings(diagnose(s.stats, s.project)) : null,
        last && last.ms / Math.max(1, own.populationSize * (own.attempts ?? 1)) > 400 ? note(`Each episode takes ~${(last.ms / own.populationSize / (own.attempts ?? 1) / 1000 * Math.max(1, s.workerCount)).toFixed(1)}s of CPU. Shorter episodes, fewer rays or a lower physics rate will train faster.`, 'warn') : null,
        !s.lastGeneration.length && !s.champion ? null : h('div', { class: 'watch-row' }, h('span', { class: 'field-label' }, 'Watch'),
          h('div', { class: 'modes', role: 'group', 'aria-label': 'Watch' }, WATCH.map(([id, label, title]) => h('button', { class: watching === id ? 'active' : '', 'aria-pressed': String(watching === id), title, disabled: id === 'champion' ? !s.champion : !s.lastGeneration.length, onclick: () => this.tc.watch(id) }, label)))),
        !running && !s.stats.length && !s.champion ? null : h('div', { class: 'watch-row' },
          s.stats.length ? btn('Save run…', async () => { const n = await promptDialog('Save training run', 'Run name', `${store.project.meta.name} · gen ${s.gen}`); if (n) guard(() => this.tc.saveRun(n)); }, { cls: 'small', icon: 'save', title: 'Give this training a name. A run with a name is never removed by itself.' }) : null,
          s.champion ? btn('Use champion brain', () => guard(() => this.tc.saveChampionToAgent()), { cls: 'small', icon: 'brain', title: 'Store the champion brain in the agent so previews and future runs use it.' }) : null,
          !running && s.stats.length && canGoOn(this.tc.recorded) ? btn(goOnText(this.tc.recorded!), () => tell(this.tc.goOn(this.tc.recorded!)), { cls: 'small', icon: 'play', title: GO_ON }) : null,
          !running && s.champion ? btn('Start from champion', () => guard(() => this.tc.start(true)), { cls: 'small', title: 'Start a new training from variations of the champion brain, with the settings as they are now.' }) : null,
          st === 'running' ? btn('Skip generation', () => s.skip(), { cls: 'small', title: 'Finish the current generation now. Brains that have not run yet rank below all that have.' }) : null),
        !running && this.tc.recorded ? h('p', { class: 'sec-help', style: 'padding:0' }, `Kept as “${this.tc.recorded.name}”. Compare it with other runs in Analyze.`) : null,
        last ? this.failures(last) : null,
        last && Object.keys(last.breakdown).length ? barChart('Average reward by rule (last generation)', Object.entries(last.breakdown).map(([k, v]) => ({ label: k, value: v }))) : null,
      ),
      section('Configuration', [
        running ? note('Changes apply the next time you start training.', 'info') : null,
        selectField('Algorithm', cfg.algorithm, [['ga', 'Genetic algorithm'], ['es', 'Evolution strategy'], ['neat', 'NEAT-style'], ...(cfg.algorithm === 'rl' ? [['rl', 'Reinforcement learning (not implemented)'] as [Algorithm, string]] : [])], v => upd('Algorithm', () => { cfg.algorithm = v; }), { help: ALGO_HELP[cfg.algorithm] }),
        cfg.algorithm === 'rl' ? note('Reinforcement learning is planned but not implemented. Training will refuse to start with this choice.', 'warn') : null,
        numField('Population', cfg.populationSize, v => upd('Population size', () => { cfg.populationSize = v; }), { min: LIMITS.population[0], max: LIMITS.population[1], int: true, step: 4, help: 'Brains evaluated per generation. More explores better but each generation takes longer.' }),
        cfg.populationSize < 2 ? note('Training cannot begin until a population size of at least 2 is set.', 'error') : null,
        cfg.algorithm === 'es' && cfg.populationSize === 2 ? note('The evolution strategy needs a population of at least 3.', 'error') : null,
        cfg.populationSize > 300 ? note('Large populations are slow on ordinary laptops.', 'warn') : null,
        numField('Generations', cfg.generations, v => upd('Generations', () => { cfg.generations = v; }), { min: 0, int: true, step: 10, help: '0 = keep going until you stop.' }),
        numField('Episode length', cfg.episodeSeconds, v => upd('Episode length', () => { cfg.episodeSeconds = v; }), { min: LIMITS.episode[0], max: LIMITS.episode[1], step: 0.5, unit: 's' }),
        numField('Attempts per brain', cfg.attempts ?? 1, v => upd('Attempts per brain', () => { if (v > 1) cfg.attempts = v; else delete cfg.attempts; }), { min: LIMITS.attempts[0], max: LIMITS.attempts[1], int: true, help: 'Each brain is tried this many times in a generation, every time under other random conditions, and its score is the mean. That tells skill from luck, but a generation takes that many times as long.' }),
        checkField('Watch the best', store.prefs.autoWatch, v => { store.prefs.autoWatch = v; store.savePrefs(); }, { help: 'Replay the best agent as soon as the first generation is done, and change to a clearly better one soon after it is found. Compare it with Typical in the Watch row: when both improve, the whole population learns. Turn this off if training or the picture is slow on your computer.' }),
      ], { open: !running && !s.gen }),
      section('Advanced', [
        numField(cfg.algorithm === 'es' ? 'Learning rate' : 'Mutation rate', cfg.mutationRate, v => upd('Mutation rate', () => { cfg.mutationRate = v; }), { min: 0, max: 1, step: 0.01, help: cfg.algorithm === 'es' ? 'How far the mean brain moves each generation. 0.1 takes it all the way to the middle of the best samples.' : 'Chance each weight is changed.' }),
        numField(cfg.algorithm === 'es' ? 'Noise (σ)' : 'Mutation amount', cfg.mutationAmount, v => upd('Mutation amount', () => { cfg.mutationAmount = v; }), { min: 0, step: 0.05, help: 'Size of random weight changes at the start. Then it follows the results: larger when more than one change in five helps, smaller when fewer do.' }),
        cfg.algorithm === 'es' && !(cfg.mutationAmount > 0) ? note('The evolution strategy cannot work without noise: use a value above 0, for example 0.1.', 'error') : null,
        cfg.algorithm !== 'es' ? numField('Crossover', cfg.crossover, v => upd('Crossover', () => { cfg.crossover = v; }), { min: 0, max: 1, step: 0.05, help: 'Chance a child mixes two parents instead of copying one.' }) : null,
        cfg.algorithm !== 'es' ? numField('Elitism', cfg.elitism, v => upd('Elitism', () => { cfg.elitism = v; }), { min: 0, int: true, help: 'Best brains copied unchanged to the next generation. With “Keep champion” it is at least one.' }) : null,
        cfg.algorithm === 'ga' ? selectField('Selection', cfg.selection, [['tournament', 'Tournament'], ['roulette', 'Roulette (fitness-proportional)'], ['rank', 'Rank']], v => upd('Selection', () => { cfg.selection = v; })) : null,
        numField('Random seed', cfg.seed, v => upd('Seed', () => { cfg.seed = v; }), { int: true, help: 'Same seed + same settings = reproducible run.' }),
        h('div', { class: 'btn-row' }, btn('New seed', () => upd('Seed', () => { cfg.seed = Math.floor(rng(Date.now()).next() * 1e6); }), { cls: 'small' })),
        numField('Workers', cfg.workers, v => upd('Workers', () => { cfg.workers = v; }), { min: LIMITS.workers[0], max: LIMITS.workers[1], int: true, help: 'Parallel evaluation threads. 0 = automatic: one less than the CPU has cores, at most 8.' }),
        checkField('Keep champion', cfg.preserveChampion, v => upd('Keep champion', () => { cfg.preserveChampion = v; }), { help: 'The champion is the best brain across all generations, not just the latest. It also stays in every generation, where it is tested again.' }),
        conditionsField(),
      ], { id: 'train.advanced', open: false }),
    );
  }

  private values(l: NonNullable<TrainController['session']['stats'][number]>) {
    const s = this.tc.session, prev = s.stats[s.stats.length - 2], pct = (v: number) => `${Math.round(v * 100)}%`;
    const since = (a: number, b?: number) => (b === undefined || Math.abs(a - b) < 0.005 ? '' : `${a >= b ? '+' : '−'}${Math.abs(a - b).toFixed(2)}`);
    const v = (name: string, value: string, title: string, sub = '', cls = '') => h('div', { title }, h('dt', {}, name), h('dd', { class: cls }, value, sub ? h('small', {}, sub) : null));
    return h('dl', { class: 'values' },
      v('Best', l.best.toFixed(2), 'Highest score of the last generation, and the change since the one before', since(l.best, prev?.best)),
      v('Average', l.avg.toFixed(2), 'Average score of the last generation, and the change since the one before', since(l.avg, prev?.avg)),
      v('Champion', (s.champion?.result.fitness ?? 0).toFixed(2), `${s.unlike ? 'Best score of the newest generation: the generations meet different conditions, so their scores cannot be compared' : 'Best score of all generations'}${s.champion ? `. Its episode ended: ${s.champion.result.outcome}` : ''}`),
      v('Time', `${(l.ms / 1000).toFixed(1)} s`, 'How long the last generation took'),
      v('Completed', pct(l.completion), s.cfg.attempts! > 1 ? 'Share of the brains that succeeded in more than half of their attempts' : 'Share that succeeded', '', l.completion > 0 ? 'good' : ''),
      v('Survived', pct(l.survival), 'Share that did not fail', '', l.survival < 0.2 ? 'bad' : ''),
      v('Diversity', l.diversity.toFixed(2), 'How different the brains are from each other', l.species > 1 ? `${l.species} species` : ''),
    );
  }
  private failures(l: { failures: Record<string, number> }) {
    const entries = Object.entries(l.failures).sort((a, b) => b[1] - a[1]);
    const n = entries.reduce((a, [, v]) => a + v, 0) || 1;
    return h('div', {}, h('div', { class: 'field-label', style: 'margin-bottom:4px' }, 'How episodes ended (last generation)'),
      h('div', { class: 'failures' }, entries.map(([k, v]) => h('div', {}, h('span', {}, k), h('span', { class: 'bar' }, h('i', { style: `width:${(v / n) * 100}%;background:${{ success: 'var(--ok)', time: 'var(--text-2)', failure: 'var(--err)' }[ending(this.tc.session.project, k)]}` })), h('span', { style: 'font:var(--fs-s) var(--mono);text-align:right' }, String(v))))));
  }
}

