// Train mode: configuration, controls, live metrics and charts. Owns the TrainingSession.
import { h, section, btn, note, guard, toast, selectField, numField, checkField, promptDialog } from './dom';
import { store } from '../app/Store';
import { TrainingSession, type Individual } from '../training/TrainingSession';
import { lineChart, barChart } from './Charts';
import { agentIssues, brainShape } from '../agents/AgentIO';
import { uid } from '../model/defaults';
import type { SimController, WatchItem } from '../app/SimController';
import type { Algorithm, SavedRun } from '../model/types';
import { rng } from '../util/math';

export const ALGO_HELP: Record<Algorithm, string> = {
  ga: 'Genetic algorithm: keeps the best brains, mixes them (crossover) and adds random mutations. Robust default.',
  es: 'Evolution strategy: estimates which direction to nudge all weights from many noisy samples. Smooth progress on continuous control.',
  neat: 'NEAT-style: starts with minimal networks and grows new neurons and connections over time; groups similar brains into species.',
  rl: 'Reinforcement learning (PPO etc.) is not implemented in this version.',
};

export class TrainController {
  readonly session = new TrainingSession();
  private lastGen = -1;
  private kept = true; // the results so far were saved as a run or into the agent
  constructor(private sim: SimController) {
    this.session.onUpdate = () => {
      if (this.session.gen !== this.lastGen) { this.lastGen = this.session.gen; if (this.session.gen > 0) { this.kept = false; this.sim.generationBurst(); if (this.session.gen === 1) { store.check('training'); this.autoWatch(); } } }
      if (this.session.state === 'error') toast('Training stopped: ' + this.session.error, 'error', 8000);
      store.emit('training');
    };
    sim.championProvider = () => this.session.champion?.genome ?? null;
  }
  get state() { return this.session.state; }
  /** What leaving the project would lose, in words; empty when nothing. */
  get unsaved() {
    const n = this.session.stats.length;
    if (this.state === 'running' || this.state === 'paused') return `Training is ${this.state} and would end.`;
    return n && !this.kept ? `The results of the last training (${n} generation${n === 1 ? '' : 's'}) are not saved.` : '';
  }
  /** Another project opens: nothing learned here may show up there. */
  forget() { this.session.reset(); this.lastGen = -1; this.kept = true; this.sim.nextWatchProvider = null; }

  start(fromChampion = false) {
    const p = store.project;
    if (p.training.algorithm === 'rl') throw new Error('Reinforcement learning is not implemented yet. Choose Genetic algorithm, Evolution strategy or NEAT-style.');
    const a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0];
    const errs = agentIssues(a ?? null).filter(i => i.level === 'error');
    if (errs.length) throw new Error(errs[0].text);
    if (!p.rewards.length && !p.objects.some(o => o.zone && ['goal', 'finish', 'reward', 'path', 'hazard', 'penalty', 'boundary'].includes(o.zone.role))) throw new Error('Training cannot begin without a reward: add a reward rule or a goal zone so the agent knows what to improve.');
    this.sim.stop();
    const seed = fromChampion ? this.session.champion?.genome ?? a?.savedBrain ?? null : a?.savedBrain ?? null;
    this.session.start(p, seed);
    if (!p.training.agentId && a) p.training.agentId = a.id;
  }

  /** Individuals to watch, replaying the exact episode seed they were evaluated with. */
  watchItems(which: 'best' | 'random' | 'all' | 'champion'): WatchItem[] {
    const g = this.session.lastGeneration;
    const gen = this.session.stats.at(-1)?.gen ?? 0; // the generation these came from; session.gen is already the next one
    const item = (x: Individual, label: string): WatchItem => ({ genome: x.genome, seed: x.seed, label, score: x.result.fitness, gen });
    if (which === 'champion') { const c = this.session.champion; return c ? [item(c, 'Champion')] : []; }
    if (!g.length) return [];
    if (which === 'best') { const b = g.reduce((m, x) => (x.result.fitness > m.result.fitness ? x : m)); return [item(b, `Generation ${gen} · best`)]; }
    if (which === 'random') { const r = g[Math.floor(Math.random() * g.length)]; return [item(r, `Generation ${gen} · random`)]; }
    // shortcut: 'all' caps at 24 simultaneous sims to stay interactive; raise if rendering gets cheaper
    return g.slice(0, 24).map((x, i) => item(x, `#${i}`));
  }
  /** The first generation is in: show its best agent, unless something else is running or the person turned this off. */
  private autoWatch() { if (store.prefs.autoWatch && store.mode === 'train' && !this.sim.active) this.watch('best'); }
  watch(which: 'best' | 'random' | 'all' | 'champion') {
    const items = this.watchItems(which);
    this.sim.nextWatchProvider = which === 'champion' ? null : () => (this.session.state === 'running' ? this.watchItems(which) : null);
    this.sim.watch(items);
  }

  saveRun(name: string) {
    const s = this.session;
    if (!s.stats.length) throw new Error('There is nothing to save yet: train at least one generation.');
    const run: SavedRun = { id: uid(), name, created: Date.now(), algorithm: store.project.training.algorithm, config: { ...store.project.training }, stats: structuredClone(s.stats), champion: s.champion ? structuredClone(s.champion.genome) : null, championFitness: s.champion?.result.fitness ?? 0 };
    store.commit('Save training run', p => { p.runs.push(run); });
    this.kept = true;
    toast(`Saved run “${name}”.`, 'success');
    return run;
  }
  saveChampionToAgent() {
    const c = this.session.champion; if (!c) throw new Error('No champion yet.');
    const p = store.project, a = p.agents.find(x => x.id === p.training.agentId) ?? p.agents[0];
    if (!a) throw new Error('No agent.');
    const sh = brainShape(a);
    if (sh.inputs.length !== c.genome.nodes.filter(n => n.kind === 'in').length || sh.outputs.length !== c.genome.nodes.filter(n => n.kind === 'out').length) throw new Error('The agent’s sensors or actions changed since training started, so this brain no longer fits. Retrain to update it.');
    store.commit('Save champion brain', () => { a.savedBrain = structuredClone(c.genome); });
    this.kept = true;
    toast(`Saved the champion brain into “${a.name}”. Preview it in Experiment mode.`, 'success');
  }
}

export class TrainPanel {
  readonly el = h('div', { class: 'train-panel' });
  private pending = false;
  private lastRender = 0;
  constructor(private tc: TrainController) {
    store.on('training', () => this.queue());
    store.on('project', () => { if (this.tc.state !== 'running') this.queue(); });
  }
  private queue() {
    if (this.pending || !this.el.isConnected) return;
    this.pending = true;
    const wait = Math.max(0, 250 - (performance.now() - this.lastRender));
    setTimeout(() => requestAnimationFrame(() => { this.pending = false; this.lastRender = performance.now(); this.render(); }), wait);
  }

  render() {
    const scroll = this.el.parentElement?.scrollTop ?? 0;
    const s = this.tc.session, cfg = store.project.training, st = s.state, running = st === 'running' || st === 'paused';
    const last = s.stats[s.stats.length - 1];
    const upd = (label: string, fn: () => void) => guard(() => store.commit(label, fn));
    // swapped in one step (no emptying first), so the sidebar keeps its scroll position
    this.el.replaceChildren(
      !running && !s.gen ? '' : h('div', { class: 'status-strip' }, h('span', { class: 'state ' + st }, st), h('span', {}, running || s.gen ? `Generation ${s.gen}${cfg.generations ? ' / ' + cfg.generations : ''}` : 'Not started'), h('span', { class: 'spacer' }), running ? h('span', { style: 'color:var(--text-2)' }, s.workerCount ? `${s.workerCount} workers` : 'main thread') : null),
      h('div', { class: 'pad' },
        st === 'error' ? note(s.error, 'error') : null,
        h('div', { class: 'train-controls' },
          !running ? btn(s.gen ? 'Restart' : 'Start', () => guard(() => this.tc.start(false)), { icon: 'play', cls: 'primary', title: 'Start training from scratch (or from the agent’s saved brain).' }) : st === 'running' ? btn('Pause', () => s.pause(), { icon: 'pause' }) : btn('Resume', () => s.resume(), { icon: 'play', cls: 'primary' }),
          running && btn('Stop', () => s.stop(), { icon: 'stop' }),
          st === 'running' && btn('Skip gen', () => s.skip(), { title: 'Finish the current generation now (unevaluated individuals score as the worst).' }),
        ),
        !running && s.champion ? btn('Continue from champion', () => guard(() => this.tc.start(true)), { cls: 'small', title: 'Start a new run seeded with the current champion brain.' }) : null,
        !s.lastGeneration.length && !s.champion ? null : h('div', { class: 'watch-row' }, h('span', { class: 'field-label' }, 'Watch'),
          btn('Best', () => this.tc.watch('best'), { cls: 'small', icon: 'eye', disabled: !s.lastGeneration.length, title: 'Replay the best individual of the last generation (same random seed it was scored with).' }),
          btn('Random', () => this.tc.watch('random'), { cls: 'small', disabled: !s.lastGeneration.length }),
          btn('All', () => this.tc.watch('all'), { cls: 'small', disabled: !s.lastGeneration.length, title: 'Show up to 24 individuals at once.' }),
          btn('Champion', () => this.tc.watch('champion'), { cls: 'small', disabled: !s.champion })),
        !s.stats.length && !s.champion && !store.project.runs.length ? null : h('div', { class: 'watch-row' },
          btn('Save run…', async () => { const n = await promptDialog('Save training run', 'Run name', `${store.project.meta.name} · gen ${s.gen}`); if (n) guard(() => this.tc.saveRun(n)); }, { cls: 'small', icon: 'save', disabled: !s.stats.length }),
          btn('Use champion brain', () => guard(() => this.tc.saveChampionToAgent()), { cls: 'small', icon: 'brain', disabled: !s.champion, title: 'Store the champion brain in the agent so previews and future runs use it.' }),
          btn('Analyze', () => store.setMode('analyze'), { cls: 'small', icon: 'chart', disabled: !s.stats.length && !store.project.runs.length })),
        last ? this.metrics(last) : h('p', { class: 'sec-help', style: 'padding:0' }, (running ? 'The first results appear after one generation. ' : 'Press Start. ') + 'Each generation, every brain in the population runs one episode and gets a fitness score; the best are kept and varied to form the next generation.'),
        last && last.ms / Math.max(1, cfg.populationSize) > 400 ? note(`Each episode takes ~${(last.ms / cfg.populationSize / 1000 * Math.max(1, s.workerCount)).toFixed(1)}s of CPU. Shorter episodes, fewer rays or a lower physics rate will train faster.`, 'warn') : null,
        s.stats.length ? lineChart('Fitness', [{ name: 'Best', values: s.stats.map(x => x.best), slot: 0 }, { name: 'Average', values: s.stats.map(x => x.avg), slot: 1 }, { name: 'Worst', values: s.stats.map(x => x.worst), slot: 2 }], { xLabel: 'Generation', height: 140 }) : null,
        last ? this.failures(last) : null,
        last && Object.keys(last.breakdown).length ? barChart('Average reward by rule (last generation)', Object.entries(last.breakdown).map(([k, v]) => ({ label: k, value: v }))) : null,
      ),
      section('Configuration', [
        running ? note('Changes apply the next time you start training.', 'info') : null,
        selectField('Algorithm', cfg.algorithm, [['ga', 'Genetic algorithm'], ['es', 'Evolution strategy'], ['neat', 'NEAT-style'], ...(cfg.algorithm === 'rl' ? [['rl', 'Reinforcement learning (not implemented)'] as [Algorithm, string]] : [])], v => upd('Algorithm', () => { cfg.algorithm = v; }), { help: ALGO_HELP[cfg.algorithm] }),
        cfg.algorithm === 'rl' ? note('Reinforcement learning is planned but not implemented. Training will refuse to start with this choice.', 'warn') : null,
        numField('Population', cfg.populationSize, v => upd('Population size', () => { cfg.populationSize = Math.round(v); }), { min: 2, max: 1000, step: 4, help: 'Brains evaluated per generation. More explores better but each generation takes longer.' }),
        cfg.populationSize < 2 ? note('Training cannot begin until a population size of at least 2 is set.', 'error') : null,
        cfg.populationSize > 300 ? note('Large populations are slow on ordinary laptops.', 'warn') : null,
        numField('Generations', cfg.generations, v => upd('Generations', () => { cfg.generations = Math.max(0, Math.round(v)); }), { min: 0, step: 10, help: '0 = keep going until you stop.' }),
        numField('Episode length', cfg.episodeSeconds, v => upd('Episode length', () => { if (!(v > 0)) throw new Error('Episode length must be positive.'); cfg.episodeSeconds = v; }), { min: 0.5, step: 0.5, unit: 's' }),
        checkField('Watch the best', store.prefs.autoWatch, v => { store.prefs.autoWatch = v; store.savePrefs(); }, { help: 'Replay the best agent as soon as the first generation is done. Turn this off if training or the picture is slow on your computer.' }),
      ], { open: !running && !s.gen }),
      section('Advanced', [
        numField(cfg.algorithm === 'es' ? 'Learning rate' : 'Mutation rate', cfg.mutationRate, v => upd('Mutation rate', () => { cfg.mutationRate = v; }), { min: 0, max: 1, step: 0.01, help: cfg.algorithm === 'es' ? 'How far the mean brain moves each generation.' : 'Chance each weight is changed.' }),
        numField(cfg.algorithm === 'es' ? 'Noise (σ)' : 'Mutation amount', cfg.mutationAmount, v => upd('Mutation amount', () => { cfg.mutationAmount = v; }), { min: 0, step: 0.05, help: 'Size of random weight changes.' }),
        cfg.algorithm !== 'es' ? numField('Crossover', cfg.crossover, v => upd('Crossover', () => { cfg.crossover = v; }), { min: 0, max: 1, step: 0.05, help: 'Chance a child mixes two parents instead of copying one.' }) : null,
        cfg.algorithm !== 'es' ? numField('Elitism', cfg.elitism, v => upd('Elitism', () => { cfg.elitism = Math.max(0, Math.round(v)); }), { min: 0, step: 1, help: 'Best brains copied unchanged to the next generation.' }) : null,
        cfg.algorithm === 'ga' ? selectField('Selection', cfg.selection, [['tournament', 'Tournament'], ['roulette', 'Roulette (fitness-proportional)'], ['rank', 'Rank']], v => upd('Selection', () => { cfg.selection = v; })) : null,
        numField('Random seed', cfg.seed, v => upd('Seed', () => { cfg.seed = Math.round(v); }), { step: 1, help: 'Same seed + same settings = reproducible run.' }),
        h('div', { class: 'btn-row' }, btn('New seed', () => upd('Seed', () => { cfg.seed = Math.floor(rng(Date.now()).next() * 1e6); }), { cls: 'small' })),
        numField('Workers', cfg.workers, v => upd('Workers', () => { cfg.workers = Math.max(0, Math.min(16, Math.round(v))); }), { min: 0, max: 16, step: 1, help: 'Parallel evaluation threads. 0 = automatic (CPU cores − 1).' }),
        checkField('Keep champion', cfg.preserveChampion, v => upd('Keep champion', () => { cfg.preserveChampion = v; }), { help: 'The champion is the best brain across all generations, not just the latest.' }),
        checkField('Vary spawn each generation', cfg.randomizeSpawn, v => upd('Randomize spawn', () => { cfg.randomizeSpawn = v; })),
      ], { id: 'train.advanced', open: false }),
    );
    const sc = this.el.parentElement;
    if (sc && sc.scrollTop !== scroll) sc.scrollTop = scroll; // only when clamped: setting it cancels a scroll in progress
  }

  private metrics(l: NonNullable<TrainController['session']['stats'][number]>) {
    const s = this.tc.session, prev = s.stats[s.stats.length - 2];
    const d = (a: number, b?: number) => (b === undefined ? '' : `${a - b >= 0 ? '+' : ''}${(a - b).toFixed(2)} vs prev`);
    const m = (k: string, v: string, sub = '', cls = '') => h('div', { class: 'metric' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + cls }, v), h('div', { class: 'd' }, sub));
    return h('div', { class: 'metrics' },
      m('Best', l.best.toFixed(2), d(l.best, prev?.best)),
      m('Average', l.avg.toFixed(2), d(l.avg, prev?.avg)),
      m('Champion', (s.champion?.result.fitness ?? 0).toFixed(2), s.champion ? s.champion.result.outcome : ''),
      m('Completion', `${Math.round(l.completion * 100)}%`, 'reached the goal', l.completion > 0 ? 'good' : ''),
      m('Survival', `${Math.round(l.survival * 100)}%`, 'did not fail', l.survival < 0.2 ? 'bad' : ''),
      m('Gen time', `${(l.ms / 1000).toFixed(1)}s`, `generation ${l.gen}`),
      m('Diversity', l.diversity.toFixed(2), l.species > 1 ? `${l.species} species` : ''),
    );
  }
  private failures(l: { failures: Record<string, number> }) {
    const entries = Object.entries(l.failures).sort((a, b) => b[1] - a[1]);
    const n = entries.reduce((a, [, v]) => a + v, 0) || 1;
    return h('div', {}, h('div', { class: 'field-label', style: 'margin-bottom:4px' }, 'How episodes ended (last generation)'),
      h('div', { class: 'failures' }, entries.map(([k, v]) => h('div', {}, h('span', {}, k), h('span', { class: 'bar' }, h('i', { style: `width:${(v / n) * 100}%;background:${/goal|finish|reached/i.test(k) ? 'var(--ok)' : /timed/i.test(k) ? 'var(--text-2)' : 'var(--err)'}` })), h('span', { style: 'font:var(--fs-s) var(--mono);text-align:right' }, String(v))))));
  }
}

