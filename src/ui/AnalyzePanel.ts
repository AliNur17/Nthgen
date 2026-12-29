// Analyze mode: dashboard over the live session or saved runs, run comparison, and the brain viewer/editor.
import { exportBrain, importBrain } from '../app/Brains';
import { h, btn, guard, toast, promptDialog, note, numField, listen, patch } from './dom';
import { store } from '../app/Store';
import { isPhone, largerScreen } from './phone';
import { lineChart, barChart, DASH } from './Charts';
import { barScale, binRanges, channelName, nodeName } from './chartMath';
import { downloadText } from '../persistence/ProjectStorage';
import { brainShape } from '../agents/AgentIO';
import type { AgentDef, GenerationStats, Project, SavedRun } from '../model/types';
import { statsCSV } from '../persistence/csv';
import type { Genome } from '../training/NeuralNetwork';
import { cloneGenome, misfit } from '../training/NeuralNetwork';
import { SIMULATION } from '../physics/Sim';
import { addRun, agentOfRun, championSeed, deletedRuns, deleteRun, projectOfRun, renameRun, scoreAgain, simulationOf, UNNAMED } from '../app/Runs';
import { differences, partAt } from '../app/runDiff';
import { sizeOfRuns, withCopies } from '../persistence/RunStorage';
import { uid } from '../model/defaults';
import { canGoOn, findings, GO_ON, goOnText, type TrainController } from './TrainPanel';
import { diagnose } from '../training/diagnosis';
import type { SimController } from '../app/SimController';

const NS = 'http://www.w3.org/2000/svg';
const sv = <K extends keyof SVGElementTagNameMap>(tag: K, a: Record<string, string | number>) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, String(a[k])); return e; };


export class AnalyzePanel {
  readonly el = h('div', { class: 'analyze', role: 'region', 'aria-label': 'Analysis dashboard' });
  private source = 'session';
  private gen = -1;
  private compare = new Set<string>();
  private nn: NNView;
  /** The projects the ticked runs were trained in; null for a run without a copy. */
  private trained = new Map<string, Project | null>();
  private space = { of: '', bytes: 0 };
  /** Open a project that is not stored yet. */
  openCopy: (p: Project) => void = () => {};
  constructor(private tc: TrainController, sim: SimController) {
    this.nn = new NNView(sim);
    tc.onRecord = r => { if (r.of && this.compare.has(r.of)) this.compare.add(r.id); };
    store.on('training', () => { if (this.el.isConnected && this.source === 'session' && (this.gen === -1)) this.queue(); });
    store.on('project', () => { if (this.el.isConnected) this.queue(); });
  }
  /** Another project opens: show its own session, not a generation or run picked in the last one. */
  reset() { this.source = 'session'; this.gen = -1; this.compare.clear(); this.trained.clear(); this.nn.reset(); }
  /** What leaving the project would lose here, in words; empty when nothing. */
  get unsaved() { return this.nn.edited ? 'Your changes to a brain in Analyze are not saved. To keep them, choose Cancel, then “Save into agent” in Analyze.' : ''; }
  private pending = false; private lastRender = 0;
  private queue() { if (this.pending) return; this.pending = true; setTimeout(() => requestAnimationFrame(() => { this.pending = false; this.lastRender = performance.now(); this.render(); }), Math.max(0, 500 - (performance.now() - this.lastRender))); }

  private current(): { stats: GenerationStats[]; champion: Genome | null; name: string; seed?: number; score?: number; run?: SavedRun } {
    if (this.source !== 'session') { const r = store.project.runs.find(x => x.id === this.source); if (r) return { stats: r.stats, champion: r.champion, name: r.name, seed: championSeed(r), score: r.championFitness, run: r }; this.source = 'session'; }
    const s = this.tc.session;
    return { stats: s.stats, champion: s.champion?.genome ?? null, name: 'Current session', seed: s.champion?.seed, score: s.champion?.result.fitness };
  }

  render() {
    // built off-page and swapped in one step: emptying the panel first collapses it and resets its scroll position
    const scroll = this.el.scrollTop, out = document.createDocumentFragment();
    this.build(out);
    patch(this.el, ...out.childNodes);
    if (this.el.scrollTop !== scroll) this.el.scrollTop = scroll; // only when clamped: setting it cancels a scroll in progress
  }

  private build(out: DocumentFragment) {
    const p = store.project, cur = this.current(), stats = cur.stats;
    const srcSel = h('select', { 'aria-label': 'Data source' }, h('option', { value: 'session' }, `Current session (${this.tc.session.stats.length} gen)`), p.runs.map(r => h('option', { value: r.id }, `${r.name} (${r.stats.length} gen)`)));
    srcSel.value = this.source;
    listen(srcSel, 'change', e => { this.source = (e.currentTarget as HTMLSelectElement).value; this.gen = -1; this.render(); });
    const gi = this.gen < 0 || this.gen >= stats.length ? stats.length - 1 : this.gen;
    const g = stats[gi];
    const slider = h('input', { type: 'range', min: '0', max: String(Math.max(0, stats.length - 1)), value: String(Math.max(0, gi)), 'aria-label': 'Generation', style: 'width:220px' });
    listen(slider, 'input', e => { const g = +(e.currentTarget as HTMLInputElement).value; this.gen = g === stats.length - 1 ? -1 : g; this.render(); });
    // the names the results were measured with: those of the brain that was trained, not of the agent as it is now
    const names = (kind: 'in' | 'out') => cur.champion?.nodes.filter(n => n.kind === kind).map(n => n.label) ?? [], shape = { inputs: names('in'), outputs: names('out') };
    out.append(h('div', { class: 'analyze-head' },
      h('h2', {}, 'Analysis'), srcSel,
      stats.length > 1 ? slider : null, // before its label: that changes its width, and would push the slider away under the pointer
      stats.length ? h('span', { class: 'lbl', style: 'color:var(--text-2)' }, `Generation ${(g?.gen ?? 0) + 1}${this.gen < 0 ? ' (latest)' : ''}`) : null,
      h('span', { class: 'spacer', style: 'flex:1' }),
      btn('Export CSV', () => guard(() => { if (!stats.length) throw new Error('No data to export yet.'); downloadText(`${cur.name}.csv`, statsCSV(stats), 'text/csv'); }), { icon: 'download', cls: 'small' }),
      btn('Export JSON', () => guard(async () => { if (!stats.length) throw new Error('No data to export yet.'); downloadText(`${cur.name}.json`, JSON.stringify(cur.run ? (await withCopies({ ...p, runs: [cur.run] })).runs[0] : { name: cur.name, stats, champion: cur.champion }, null, 1)); }), { icon: 'download', cls: 'small' }),
    ));
    if (!stats.length) {
      out.append(h('div', { class: 'empty', style: 'padding:60px' }, 'No training data yet.', h('br'), 'Train in Train mode, then come back here to see how the population improved.', h('br'), h('br'), btn('Go to Train mode', () => store.setMode('train'), { cls: 'primary' })));
      if (p.runs.length) out.append(this.compareChart()); // saved runs can be compared without a training of this session
      out.append(this.runsPanel());
      return;
    }
    const panel = (cls: string, ...kids: (Node | null)[]) => h('div', { class: 'panel ' + cls }, ...kids);
    const fit = stats.map(s => s.best);
    const improving = fit.length > 5 ? fit[fit.length - 1] - fit[Math.max(0, fit.length - 11)] : 0;
    // the average and the best individual are compared rule by rule, so both charts use one scale and one zero
    const rewards = barScale(Object.values(g.breakdown), Object.values(g.bestBreakdown)), bins = binRanges(g.worst, g.best, g.histogram.length);
    const sameScale = () => h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Average and best use the same scale, so bar lengths can be compared.');
    const from = cur.run ? (this.know([cur.run]) ? this.trained.get(cur.run.id) : null) : this.tc.session.project, shows = from ? findings(diagnose(stats.slice(0, gi + 1), from, cur.run?.config.episodeSeconds)) : null;
    out.append(h('div', { class: 'dash' },
      shows ? panel('whole', shows) : null,
      panel('span2', lineChart('Fitness per generation', [{ name: 'Best', values: fit, slot: 0 }, { name: 'Average', values: stats.map(s => s.avg), slot: 1 }, { name: 'Median', values: stats.map(s => s.median), slot: 3, color: 'var(--text-1)', dash: '4 3' }, { name: 'Worst', values: stats.map(s => s.worst), slot: 2 }], { xLabel: 'Generation', xOffset: 1, height: 190, marker: gi }),
        fit.length > 15 && Math.abs(improving) < 1e-3 * Math.max(1, Math.abs(fit[fit.length - 1])) ? note('Best fitness has not improved for 10 generations. Try a larger mutation amount, a different reward, or a new seed.', 'warn') : null),
      panel('', lineChart('Success rates (%)', [{ name: 'Survival', values: stats.map(s => s.survival * 100), slot: 0 }, { name: 'Goal reached', values: stats.map(s => s.completion * 100), slot: 1 }], { xLabel: 'Generation', xOffset: 1, marker: gi })),
      panel('', barChart(`Fitness distribution (gen ${g.gen + 1})`, bins.map((label, i) => ({ label, value: g.histogram[i], fmt: String(g.histogram[i]) }))),
        h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'How many individuals scored in each range.')),
      panel('', barChart(`Average reward by rule (gen ${g.gen + 1})`, Object.entries(g.breakdown).map(([k, v]) => ({ label: k, value: v })), { scale: rewards }), sameScale()),
      panel('', barChart(`Best individual’s rewards (gen ${g.gen + 1})`, Object.entries(g.bestBreakdown).map(([k, v]) => ({ label: k, value: v })), { scale: rewards }), sameScale()),
      panel('', barChart(`How episodes ended (gen ${g.gen + 1})`, Object.entries(g.failures).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v, fmt: String(v) })))),
      panel('', barChart(`Action usage (gen ${g.gen + 1})`, g.actionActivity.map((v, i) => ({ label: shape.outputs[i] ? channelName(shape.outputs[i], 'out') : `Output ${i + 1}`, value: v }))), h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Mean |output| per action. Near-zero bars are actions the population ignores.')),
      panel('', barChart(`Sensor activity (gen ${g.gen + 1})`, g.sensorActivity.map((v, i) => ({ label: shape.inputs[i] ? channelName(shape.inputs[i]) : `Input ${i + 1}`, value: v }))), h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Mean |reading|. A flat zero means the sensor never sees anything.')),
      panel('', lineChart('Population diversity', [{ name: 'Diversity', values: stats.map(s => s.diversity), slot: 0 }], { xLabel: 'Generation', xOffset: 1, marker: gi }), stats.some(s => s.species > 1) ? lineChart('Species', [{ name: 'Species', values: stats.map(s => s.species), slot: 1 }], { xLabel: 'Generation', xOffset: 1, height: 100 }) : null),
      panel('', lineChart('Generation time (s)', [{ name: 'Seconds', values: stats.map(s => s.ms / 1000), slot: 0 }], { xLabel: 'Generation', xOffset: 1, marker: gi }), lineChart('Average episode length (s)', [{ name: 'Seconds', values: stats.map(s => s.avgDuration), slot: 2 }], { xLabel: 'Generation', xOffset: 1, height: 100 })),
      panel('span2', this.nn.render(cur)),
      this.compareChart(),
      this.runsPanel(),
    ));
  }

  private compareChart() {
    const runs = store.project.runs.filter(r => this.compare.has(r.id));
    // color follows the run's position in the project's run list, so toggling others never repaints it
    const all = store.project.runs;
    if (runs.length < 1) return h('div', { class: 'panel short' }, h('div', { class: 'chart-title' }, h('h2', {}, 'Compare runs')), h('p', { class: 'sec-help', style: 'padding:0' }, 'Tick two or more saved runs below to overlay their best fitness and to see what was different.'),
      all.length > 1 ? h('div', { class: 'btn-row' }, btn('Compare the last two', () => { for (const r of all.slice(-2)) this.compare.add(r.id); this.render(); }, { cls: 'small' })) : null);
    return h('div', { class: 'panel span2' }, lineChart('Best fitness: run comparison', runs.slice(0, 6).map(r => ({ name: r.name, values: r.stats.map(s => s.best), slot: all.indexOf(r) % 6, dash: DASH[all.indexOf(r) % 6] })), { xLabel: 'Generation', xOffset: 1, height: 180 }),
      runs.length > 6 ? note('Only the first six selected runs are drawn.', 'info') : null,
      new Set(runs.map(simulationOf)).size > 1 ? note('These runs were scored by different versions of the simulation, so their heights cannot be compared. The list below says which version each run used.', 'warn') : null,
      this.changes(runs.slice(0, 6)));
  }

  /** True when the projects these runs were trained in have been read. If not, that is done now, and the panel is drawn again. */
  private know(runs: SavedRun[]) {
    const missing = runs.filter(r => !this.trained.has(r.id));
    if (missing.length) Promise.all(missing.map(async r => this.trained.set(r.id, await projectOfRun(r)))).then(() => this.queue());
    return !missing.length;
  }

  /** What was different between the ticked runs, and whether a repeated run went the same way. */
  private changes(runs: SavedRun[]) {
    if (runs.length < 2) return h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Tick another run to see what was different.');
    if (!this.know(runs)) return h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Reading what these runs were trained with…');
    const rows = differences(runs.map(r => ({ config: r.config, simulation: simulationOf(r), project: this.trained.get(r.id)! }))), shown = rows.slice(0, 40), blind = runs.filter(r => !this.trained.get(r.id));
    const same = runs.flatMap(r => { const of = r.of && runs.find(x => x.id === r.of); if (!of) return []; const at = partAt(of.stats, r.stats); return [note(at ? `“${r.name}” repeats “${of.name}”, but the scores differ from generation ${at} on.${r.skipped || of.skipped ? ' A generation was skipped in one of them.' : ''}` : `“${r.name}” repeats “${of.name}” with the same scores in every generation.`, at ? 'warn' : 'info')]; });
    return h('div', { class: 'run-diff' }, h('h3', { class: 'field-label' }, 'What was different'), same,
      rows.length ? h('div', { style: 'overflow:auto' }, h('table', { class: 'data-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Setting'), runs.map(r => h('th', {}, r.name)))),
        h('tbody', {}, shown.map(d => h('tr', {}, h('td', {}, d.what), d.values.map(v => h('td', {}, v))))))) : h('p', { class: 'sec-help', style: 'padding:0' }, 'Nothing: the same settings and the same project.'),
      rows.length > shown.length ? h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, `and ${rows.length - shown.length} more`) : null,
      blind.length ? note(`${blind.map(r => `“${r.name}”`).join(', ')} ${blind.length === 1 ? 'was' : 'were'} saved without a copy of the project, so only the training settings are compared there.`, 'info') : null);
  }

  /** How much of the browser's storage the runs take, measured again when they have changed. */
  private used() {
    const p = store.project, of = p.id + p.runs.map(r => r.id + (r.changed ?? 0)).join();
    if (this.space.of !== of) { this.space.of = of; sizeOfRuns(p.id).then(n => { if (this.space.bytes !== n) { this.space.bytes = n; if (this.el.isConnected) this.queue(); } }); }
    const n = this.space.bytes; return n ? ` They take up ${n < 1e6 ? `${Math.ceil(n / 1e3)} KB` : `${(n / 1e6).toFixed(1)} MB`} in this browser.` : '';
  }

  private runsPanel() {
    const runs = store.project.runs, gone = deletedRuns(), old = runs.some(r => simulationOf(r) !== SIMULATION);
    const tool = (icon: string, title: string, fn: () => void, cls = '') => btn('', fn, { icon, iconOnly: true, cls: 'small ' + cls, title });
    return h('div', { class: 'panel span2' }, h('div', { class: 'chart-title' }, h('h2', {}, `Saved runs (${runs.length})`)),
      !runs.length ? h('p', { class: 'sec-help', style: 'padding:0' }, 'Every training is kept here when it ends.') : h('p', { class: 'sec-help', style: 'padding:0 0 6px' }, `Every training is kept here when it ends: the last ${UNNAMED} without a name, and all that you give one.${this.used()}`),
      old ? note(`Runs marked “simulation ${Math.min(...runs.map(simulationOf))}” were scored by an earlier version of the simulation. Their scores cannot be compared with new ones; “Score again” runs their champion in the current version.`, 'info') : null,
      h('div', { class: 'proj-list' }, [...runs].reverse().map(r => { // the newest first
        const cb = h('input', { type: 'checkbox', checked: this.compare.has(r.id), 'aria-label': `Compare ${r.name}` });
        listen(cb, 'change', e => { (e.currentTarget as HTMLInputElement).checked ? this.compare.add(r.id) : this.compare.delete(r.id); this.render(); });
        const best = r.stats.length ? Math.max(...r.stats.map(s => s.best)) : 0, sim = simulationOf(r), again = r.again?.find(s => s.simulation === SIMULATION), of = runs.find(x => x.id === r.of);
        return h('div', { class: 'proj-item', 'data-key': r.id }, cb,
          h('div', { class: 'nm', onclick: () => { this.source = r.id; this.gen = -1; this.render(); } }, h('strong', {}, r.name),
            h('span', {}, `${r.auto ? 'no name yet · ' : ''}${of ? `repeats “${of.name}” · ` : ''}${r.algorithm.toUpperCase()} · ${r.stats.length} generation${r.stats.length === 1 ? '' : 's'} · best ${best.toFixed(2)}${sim === SIMULATION ? '' : ` in simulation ${sim}`}${again ? `, scored again: ${again.fitness.toFixed(2)}` : ''} · pop ${r.config.populationSize} · ${new Date(r.created).toLocaleString()}`)),
          sim !== SIMULATION && r.champion && !again ? btn('Score again', () => tell(scoreAgain(r).then(f => toast(`The champion of “${r.name}” scores ${f.toFixed(2)} in the current simulation.`, 'success'))), { cls: 'small', title: 'Run this champion once in the current version of the simulation' }) : null,
          r.simulation === undefined ? null : tool('rotate', 'Train this run again, with its project and settings as they were', () => { this.compare.add(r.id); tell(this.tc.again(r)); }),
          canGoOn(r) ? tool('play', `${goOnText(r)}: ${GO_ON[0].toLowerCase()}${GO_ON.slice(1)}`, () => tell(this.tc.goOn(r))) : null,
          tool('edit', 'Rename', async () => { const n = await promptDialog('Rename run', 'Name', r.name); if (n) await renameRun(r, n); }),
          tool('brain', 'Load this run’s champion into the agent', () => guard(() => this.loadChampion(r))),
          r.simulation === undefined ? null : tool('open', 'Open the project as it was when this run was trained', () => tell(this.openProject(r))),
          tool('download', 'Export CSV', () => downloadText(`${r.name}.csv`, statsCSV(r.stats), 'text/csv')),
          tool('trash', 'Delete', () => { if (this.source === r.id) this.source = 'session'; this.compare.delete(r.id); tell(deleteRun(r).then(() => toast(`Deleted “${r.name}”. It is listed below the saved runs until you close the project.`))); }, 'danger'));
      })),
      gone.length ? h('div', { class: 'proj-list', style: 'margin-top:10px' }, h('div', { class: 'field-label' }, 'Deleted: can be brought back until you close the project'),
        gone.map(r => h('div', { class: 'proj-item', 'data-key': 'gone-' + r.id }, h('div', { class: 'nm', style: 'cursor:default' }, r.name), btn('Bring back', () => tell(addRun(r)), { cls: 'small', icon: 'undo' })))) : null);
  }

  private async openProject(r: SavedRun) {
    const p = await projectOfRun(r);
    if (!p) throw new Error('The copy of the project could not be read.');
    const a = agentOfRun(p, r); if (a && r.champion) a.savedBrain = { ...cloneGenome(r.champion), simulation: simulationOf(r) };
    p.id = uid(); p.runs = []; p.training = { ...r.config }; p.meta.name = `${p.meta.name} (${r.name})`;
    this.openCopy(p);
  }

  private loadChampion(r: SavedRun) {
    if (!r.champion) throw new Error('This run has no champion brain.');
    const a = agentOfRun(store.project, r);
    if (!a) throw new Error('There is no agent to load the brain into.');
    const sh = brainShape(a), bad = misfit(r.champion, sh.inputs, sh.outputs);
    if (bad?.fatal) throw new Error(`This brain does not fit the agent any more: ${bad.text}`);
    store.commit('Load champion brain', () => { a.savedBrain = { ...cloneGenome(r.champion!), simulation: simulationOf(r), name: `${r.name} champion` }; });
    if (bad) toast(`Loaded “${r.name}” champion into ${a.name}, but it may act differently: ${bad.text}`, 'warn', 8000);
    else toast(`Loaded “${r.name}” champion into ${a.name}.`, 'success');
  }
}
/** Show what went wrong in something that takes a while. */
const tell = (work: Promise<unknown>) => { work.catch(e => toast((e as Error).message, 'error')); };

/** Layered network diagram. Click a connection to select it; toggle or edit its weight; save into the agent. */
class NNView {
  /** One state for each source (the session, every run, the agent), so that changes made to one brain never show up as another. */
  private states = new Map<string, { of: string; brain: Genome | null; sel: number; dirty: boolean }>();
  private timer = 0;
  constructor(private sim: SimController) {}
  reset() { this.states.clear(); }
  /** Some brain has changes that were not saved. */
  get edited() { return [...this.states.values()].some(s => s.dirty); }

  render(cur: { champion: Genome | null; name: string; seed?: number; score?: number; run?: SavedRun }): HTMLElement {
    const p = store.project, agent = p.agents.find(a => a.id === p.training.agentId) ?? p.agents[0];
    const own = !cur.champion, name = own ? 'Agent’s saved brain' : `${cur.name} champion`, brain = cur.champion ?? agent?.savedBrain ?? null;
    const id = own ? 'agent' : cur.run?.id ?? 'session', of = brain ? brain.conns.length + ':' + brain.nodes.length + ':' + brain.conns.reduce((a, c) => a + c.w, 0).toFixed(4) : '';
    let st = this.states.get(id);
    if (!st || (st.of !== of && !st.dirty)) this.states.set(id, (st = { of, brain: brain && cloneGenome(brain), sel: -1, dirty: false }));
    const my = st;
    const wrap = h('div', {}, h('div', { class: 'chart-title' }, h('h2', {}, 'Brain'), h('span', { class: 'legend' }, h('span', {}, h('i', { style: 'background:var(--chart-1)' }), 'positive weight'), h('span', {}, h('i', { style: 'background:var(--neg)' }), 'negative weight'), h('span', {}, 'dashed = disabled'))));
    const g = my.brain;
    if (!g) { wrap.append(h('p', { class: 'sec-help', style: 'padding:0' }, 'No brain to show yet: train a generation or save a brain into the agent.')); if (agent) wrap.append(btn('Import brain…', () => importBrain(agent.id), { icon: 'upload', cls: 'small' })); return wrap; }
    wrap.append(h('p', { class: 'sec-help', style: 'padding:0 0 6px' }, `${my.dirty ? 'Edited copy of ' : ''}${name}: ${g.nodes.length} neurons, ${g.conns.filter(c => c.on).length}/${g.conns.length} active connections. ${isPhone() ? `Tap a connection to read its weight. ${largerScreen('Editing weights')}` : 'Click a connection to inspect, disable or re-weight it. Edits change the real brain once saved.'}`));
    const svgWrap = h('div', { class: 'nn-wrap' });
    const layers = [...new Set(g.nodes.map(n => n.layer))].sort((a, b) => a - b);
    const cols = layers.map(l => g.nodes.filter(n => n.layer === l));
    const maxRows = Math.max(...cols.map(c => c.length));
    const W = 760, H = Math.max(160, Math.min(900, maxRows * 18 + 30)), padL = 200, padR = 150;
    const pos = new Map<number, [number, number]>();
    cols.forEach((c, ci) => c.forEach((n, ri) => pos.set(n.id, [padL + (cols.length === 1 ? 0 : (ci / (cols.length - 1)) * (W - padL - padR)), 15 + ((ri + 0.5) / c.length) * (H - 30)])));
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Neural network diagram' });
    const maxW = Math.max(1e-6, ...g.conns.map(c => Math.abs(c.w)));
    g.conns.forEach((c, i) => {
      const a = pos.get(c.from), b = pos.get(c.to); if (!a || !b) return;
      const line = sv('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: c.w >= 0 ? 'var(--chart-1)' : 'var(--neg)', 'stroke-width': i === my.sel ? 3.5 : 0.6 + 2.4 * Math.abs(c.w) / maxW, 'stroke-opacity': i === my.sel ? 1 : 0.25 + 0.6 * Math.abs(c.w) / maxW, class: 'conn' + (c.on ? '' : ' off') });
      const hit = sv('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: 'transparent', 'stroke-width': 7, class: 'conn' });
      const t = sv('title', {}); t.textContent = `${nodeName(g, c.from)} → ${nodeName(g, c.to)}: ${c.w.toFixed(3)}${c.on ? '' : ' (disabled)'}`; hit.append(t);
      hit.addEventListener('click', () => { my.sel = i; store.emit('project'); });
      svg.append(line, hit);
    });
    const circles = new Map<number, SVGCircleElement>();
    for (const n of g.nodes) {
      const [x, y] = pos.get(n.id)!;
      const c = sv('circle', { cx: x, cy: y, r: 5, fill: n.kind === 'in' ? 'var(--bg-3)' : n.kind === 'out' ? 'var(--bg-3)' : n.kind === 'bias' ? 'var(--line-strong)' : 'var(--bg-2)', stroke: n.kind === 'out' ? 'var(--accent)' : 'var(--text-2)', 'stroke-width': 1.2, class: 'node-c' });
      circles.set(n.id, c);
      const tt = sv('title', {}); const label = nodeName(g, n.id); tt.textContent = label; c.append(tt);
      svg.append(c);
      if (n.kind === 'in' || n.kind === 'bias' || n.kind === 'out') { const tx = sv('text', { x: n.kind === 'out' ? x + 9 : x - 9, y: y + 4, 'text-anchor': n.kind === 'out' ? 'start' : 'end' }); const room = n.kind === 'out' ? 21 : 30; tx.textContent = label.length > room ? label.slice(0, room - 1) + '…' : label; svg.append(tx); }
    }
    svgWrap.append(svg);
    wrap.append(svgWrap);
    // live activations while a simulation using this topology runs
    clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      if (!svg.isConnected) { clearInterval(this.timer); return; }
      const br = this.sim.primary?.brain;
      if (!br || br.genome.nodes.length !== g.nodes.length) { circles.forEach(c => c.setAttribute('fill-opacity', '1')); return; }
      br.genome.nodes.forEach((n, i) => { const c = circles.get(n.id); if (!c) return; const v = Math.max(-1, Math.min(1, br.values[i])); c.setAttribute('fill', v >= 0 ? 'var(--chart-1)' : 'var(--neg)'); c.setAttribute('fill-opacity', String(0.15 + 0.85 * Math.abs(v))); });
    }, 150);
    const info = h('div', { class: 'nn-info' }), simulation = own ? agent?.savedBrain?.simulation : cur.run ? simulationOf(cur.run) : SIMULATION;
    const called = () => { const n = own ? agent?.savedBrain?.name ?? `${agent?.name ?? 'Agent'} brain` : name; return my.dirty && !n.endsWith(', edited') ? `${n}, edited` : n; };
    const sc = g.conns[my.sel];
    if (sc) {
      const from = nodeName(g, sc.from), to = nodeName(g, sc.to);
      info.append(h('span', {}, `${from} → ${to}`),
        ...(isPhone() ? [h('span', {}, `weight ${sc.w.toFixed(4)}${sc.on ? '' : ', disabled'}`)] : [numField('Weight', +sc.w.toFixed(4), v => { sc.w = Math.max(-20, Math.min(20, v)); my.dirty = true; store.emit('project'); }, { step: 0.1 }),
        btn(sc.on ? 'Disable' : 'Enable', () => { sc.on = !sc.on; my.dirty = true; store.emit('project'); }, { cls: 'small' })]));
    }
    info.append(h('span', { class: 'spacer', style: 'flex:1' }),
      btn('Watch this brain', () => guard(() => { if (!agent) throw new Error('No agent.'); store.setMode('train'); this.sim.nextWatchProvider = null; tell(this.watch(g, agent, my.dirty ? null : cur, name)); }), { icon: 'play', cls: 'small' }),
      btn('Export brain', () => exportBrain(g, { name: called(), agent: agent?.name ?? '', simulation, score: own || my.dirty ? undefined : cur.score }), { icon: 'download', cls: 'small', title: 'Save this brain as a file, for the same body in another project' }),
      btn('Save into agent', () => guard(() => {
        if (!agent) throw new Error('No agent.');
        const sh = brainShape(agent), bad = misfit(g, sh.inputs, sh.outputs);
        if (bad?.fatal) throw new Error(`This brain does not fit the agent any more: ${bad.text}`);
        const name = called(); my.dirty = false;
        store.commit('Save edited brain', () => { agent.savedBrain = { ...cloneGenome(g), simulation, name }; });
        toast(`Saved into ${agent.name}. Previews and new training runs start from it.${bad ? ` It may act differently: ${bad.text}` : ''}`, bad ? 'warn' : 'success', bad ? 8000 : undefined);
      }), { icon: 'save', cls: 'small primary' }),
      ...(my.dirty ? [btn('Discard edits', () => { this.states.delete(id); store.emit('project'); }, { cls: 'small' })] : []));
    wrap.append(info);
    return wrap;
  }

  /** Replay a brain in the open project. An unchanged champion gets the episode it was scored in, and says when the project has changed since. */
  private async watch(g: Genome, agent: AgentDef, from: { seed?: number; score?: number; run?: SavedRun } | null, label: string) {
    const p = store.project, seed = from?.seed ?? p.training.seed * 100003;
    this.sim.nextWatchProvider = null;
    this.sim.watch([{ genome: cloneGenome(g), seed, label: from ? label : 'Edited brain', score: from?.score, config: from?.run?.config }]);
    if (!from?.run) return;
    const bad = misfit(g, brainShape(agent).inputs, brainShape(agent).outputs); if (bad?.fatal) return; // the replay has said so
    const then = await projectOfRun(from.run), old = simulationOf(from.run);
    const what = (x: Project) => JSON.stringify([x.settings, x.objects, x.agents.map(a => ({ ...a, savedBrain: null })), x.rewards, x.animation]);
    const why = old !== SIMULATION ? `it was trained in simulation ${old}` : then && what(then) !== what(p) ? 'the project has changed since it was trained' : '';
    if (why) toast(`This champion may score differently than in training: ${why}.`, 'info', 7000);
  }
}
