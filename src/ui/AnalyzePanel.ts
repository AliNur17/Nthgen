// Analyze mode: dashboard over the live session or saved runs, run comparison, and the brain viewer/editor.
import { h, btn, guard, toast, confirmDialog, promptDialog, note, numField, listen, patch } from './dom';
import { store } from '../app/Store';
import { lineChart, barChart, DASH } from './Charts';
import { barScale, binRanges, channelName } from './chartMath';
import { downloadText } from '../persistence/ProjectStorage';
import { brainShape } from '../agents/AgentIO';
import type { GenerationStats, SavedRun } from '../model/types';
import { statsCSV } from '../persistence/csv';
import type { Genome } from '../training/NeuralNetwork';
import { cloneGenome, compatible } from '../training/NeuralNetwork';
import type { TrainController } from './TrainPanel';
import type { SimController } from '../app/SimController';

const NS = 'http://www.w3.org/2000/svg';
const sv = <K extends keyof SVGElementTagNameMap>(tag: K, a: Record<string, string | number>) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, String(a[k])); return e; };


export class AnalyzePanel {
  readonly el = h('div', { class: 'analyze', role: 'region', 'aria-label': 'Analysis dashboard' });
  private source = 'session';
  private gen = -1;
  private compare = new Set<string>();
  private nn: NNView;
  constructor(private tc: TrainController, sim: SimController) {
    this.nn = new NNView(sim);
    store.on('training', () => { if (this.el.isConnected && this.source === 'session' && (this.gen === -1)) this.queue(); });
    store.on('project', () => { if (this.el.isConnected) this.queue(); });
  }
  /** Another project opens: show its own session, not a generation or run picked in the last one. */
  reset() { this.source = 'session'; this.gen = -1; this.compare.clear(); }
  private pending = false; private lastRender = 0;
  private queue() { if (this.pending) return; this.pending = true; setTimeout(() => requestAnimationFrame(() => { this.pending = false; this.lastRender = performance.now(); this.render(); }), Math.max(0, 500 - (performance.now() - this.lastRender))); }

  private current(): { stats: GenerationStats[]; champion: Genome | null; name: string; run?: SavedRun } {
    if (this.source !== 'session') { const r = store.project.runs.find(x => x.id === this.source); if (r) return { stats: r.stats, champion: r.champion, name: r.name, run: r }; this.source = 'session'; }
    const s = this.tc.session;
    return { stats: s.stats, champion: s.champion?.genome ?? null, name: 'Current session' };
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
    const agent = p.agents.find(a => a.id === p.training.agentId) ?? p.agents[0];
    const shape = agent ? brainShape(agent) : null;
    out.append(h('div', { class: 'analyze-head' },
      h('h2', {}, 'Analysis'), srcSel,
      stats.length ? h('span', { class: 'lbl', style: 'color:var(--text-2)' }, `Generation ${g?.gen ?? 0}${this.gen < 0 ? ' (latest)' : ''}`) : null,
      stats.length > 1 ? slider : null,
      h('span', { class: 'spacer', style: 'flex:1' }),
      btn('Export CSV', () => guard(() => { if (!stats.length) throw new Error('No data to export yet.'); downloadText(`${cur.name}.csv`, statsCSV(stats), 'text/csv'); }), { icon: 'download', cls: 'small' }),
      btn('Export JSON', () => guard(() => { if (!stats.length) throw new Error('No data to export yet.'); downloadText(`${cur.name}.json`, JSON.stringify(cur.run ?? { name: cur.name, stats, champion: cur.champion }, null, 1)); }), { icon: 'download', cls: 'small' }),
    ));
    if (!stats.length) {
      out.append(h('div', { class: 'empty', style: 'padding:60px' }, 'No training data yet.', h('br'), 'Train in Train mode, then come back here to see how the population improved.', h('br'), h('br'), btn('Go to Train mode', () => store.setMode('train'), { cls: 'primary' })));
      out.append(this.runsPanel());
      return;
    }
    const panel = (cls: string, ...kids: (Node | null)[]) => h('div', { class: 'panel ' + cls }, ...kids);
    const fit = stats.map(s => s.best);
    const improving = fit.length > 5 ? fit[fit.length - 1] - fit[Math.max(0, fit.length - 11)] : 0;
    // the average and the best individual are compared rule by rule, so both charts use one scale and one zero
    const rewards = barScale(Object.values(g.breakdown), Object.values(g.bestBreakdown)), bins = binRanges(g.worst, g.best, g.histogram.length);
    const sameScale = () => h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Average and best use the same scale, so bar lengths can be compared.');
    out.append(h('div', { class: 'dash' },
      panel('span2', lineChart('Fitness per generation', [{ name: 'Best', values: fit, slot: 0 }, { name: 'Average', values: stats.map(s => s.avg), slot: 1 }, { name: 'Median', values: stats.map(s => s.median), slot: 3, color: 'var(--text-1)', dash: '4 3' }, { name: 'Worst', values: stats.map(s => s.worst), slot: 2 }], { xLabel: 'Generation', height: 190, marker: gi }),
        fit.length > 15 && Math.abs(improving) < 1e-3 * Math.max(1, Math.abs(fit[fit.length - 1])) ? note('Best fitness has not improved for 10 generations. Try a larger mutation amount, a different reward, or a new seed.', 'warn') : null),
      panel('', lineChart('Success rates (%)', [{ name: 'Survival', values: stats.map(s => s.survival * 100), slot: 0 }, { name: 'Goal reached', values: stats.map(s => s.completion * 100), slot: 1 }], { xLabel: 'Generation', marker: gi })),
      panel('', barChart(`Fitness distribution (gen ${g.gen})`, bins.map((label, i) => ({ label, value: g.histogram[i], fmt: String(g.histogram[i]) }))),
        h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'How many individuals scored in each range.')),
      panel('', barChart(`Average reward by rule (gen ${g.gen})`, Object.entries(g.breakdown).map(([k, v]) => ({ label: k, value: v })), { scale: rewards }), sameScale()),
      panel('', barChart(`Best individual’s rewards (gen ${g.gen})`, Object.entries(g.bestBreakdown).map(([k, v]) => ({ label: k, value: v })), { scale: rewards }), sameScale()),
      panel('', barChart(`How episodes ended (gen ${g.gen})`, Object.entries(g.failures).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, value: v, fmt: String(v) })))),
      panel('', barChart(`Action usage (gen ${g.gen})`, g.actionActivity.map((v, i) => ({ label: shape?.outputs[i] ? channelName(shape.outputs[i], 'out') : `Output ${i + 1}`, value: v }))), h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Mean |output| per action. Near-zero bars are actions the population ignores.')),
      panel('', barChart(`Sensor activity (gen ${g.gen})`, g.sensorActivity.map((v, i) => ({ label: shape?.inputs[i] ? channelName(shape.inputs[i]) : `Input ${i + 1}`, value: v }))), h('p', { class: 'sec-help', style: 'padding:4px 0 0' }, 'Mean |reading|. A flat zero means the sensor never sees anything.')),
      panel('', lineChart('Population diversity', [{ name: 'Diversity', values: stats.map(s => s.diversity), slot: 0 }], { xLabel: 'Generation', marker: gi }), stats.some(s => s.species > 1) ? lineChart('Species', [{ name: 'Species', values: stats.map(s => s.species), slot: 1 }], { xLabel: 'Generation', height: 100 }) : null),
      panel('', lineChart('Generation time (s)', [{ name: 'Seconds', values: stats.map(s => s.ms / 1000), slot: 0 }], { xLabel: 'Generation', marker: gi }), lineChart('Average episode length (s)', [{ name: 'Seconds', values: stats.map(s => s.avgDuration), slot: 2 }], { xLabel: 'Generation', height: 100 })),
      panel('span2', this.nn.render(cur.champion, cur.name)),
      this.compareChart(),
      this.runsPanel(),
    ));
  }

  private compareChart() {
    const runs = store.project.runs.filter(r => this.compare.has(r.id));
    if (runs.length < 1) return h('div', { class: 'panel short' }, h('div', { class: 'chart-title' }, h('h2', {}, 'Compare runs')), h('p', { class: 'sec-help', style: 'padding:0' }, 'Tick two or more saved runs below to overlay their best fitness.'));
    // color follows the run's position in the project's run list, so toggling others never repaints it
    const all = store.project.runs;
    return h('div', { class: 'panel span2' }, lineChart('Best fitness: run comparison', runs.slice(0, 6).map(r => ({ name: r.name, values: r.stats.map(s => s.best), slot: all.indexOf(r) % 6, dash: DASH[all.indexOf(r) % 6] })), { xLabel: 'Generation', height: 180 }),
      runs.length > 6 ? note('Only the first six selected runs are drawn.', 'info') : null);
  }

  private runsPanel() {
    const runs = store.project.runs;
    return h('div', { class: 'panel span2' }, h('div', { class: 'chart-title' }, h('h2', {}, `Saved runs (${runs.length})`)),
      !runs.length ? h('p', { class: 'sec-help', style: 'padding:0' }, 'Use “Save run…” in Train mode to keep a run for comparison.') : null,
      h('div', { class: 'proj-list' }, runs.map(r => {
        const cb = h('input', { type: 'checkbox', checked: this.compare.has(r.id), 'aria-label': `Compare ${r.name}` });
        listen(cb, 'change', e => { (e.currentTarget as HTMLInputElement).checked ? this.compare.add(r.id) : this.compare.delete(r.id); this.render(); });
        const best = r.stats.length ? Math.max(...r.stats.map(s => s.best)) : 0;
        return h('div', { class: 'proj-item', 'data-key': r.id }, cb,
          h('div', { class: 'nm', onclick: () => { this.source = r.id; this.gen = -1; this.render(); } }, h('strong', {}, r.name), h('span', {}, `${r.algorithm.toUpperCase()} · ${r.stats.length} generations · best ${best.toFixed(2)} · pop ${r.config.populationSize} · ${new Date(r.created).toLocaleString()}`)),
          btn('', async () => { const n = await promptDialog('Rename run', 'Name', r.name); if (n) store.commit('Rename run', () => { r.name = n; }); }, { icon: 'edit', iconOnly: true, cls: 'small', title: 'Rename' }),
          btn('', () => guard(() => this.loadChampion(r)), { icon: 'brain', iconOnly: true, cls: 'small', title: 'Load this run’s champion into the agent' }),
          btn('', () => downloadText(`${r.name}.csv`, statsCSV(r.stats), 'text/csv'), { icon: 'download', iconOnly: true, cls: 'small', title: 'Export CSV' }),
          btn('', async () => { if (await confirmDialog('Delete run', `Delete the saved run “${r.name}”? This can be undone with Ctrl+Z.`)) { store.commit('Delete run', p => { p.runs = p.runs.filter(x => x.id !== r.id); }); if (this.source === r.id) this.source = 'session'; } }, { icon: 'trash', iconOnly: true, cls: 'small danger', title: 'Delete' }));
      })));
  }

  private loadChampion(r: SavedRun) {
    if (!r.champion) throw new Error('This run has no champion brain.');
    const p = store.project, a = p.agents.find(x => x.id === (r.config.agentId ?? p.training.agentId)) ?? p.agents[0];
    if (!a) throw new Error('There is no agent to load the brain into.');
    const sh = brainShape(a);
    if (!compatible(r.champion, sh.inputs.length, sh.outputs.length)) throw new Error('This brain does not fit the agent any more (its sensors or actions changed since the run).');
    store.commit('Load champion brain', () => { a.savedBrain = cloneGenome(r.champion!); });
    toast(`Loaded “${r.name}” champion into ${a.name}.`, 'success');
  }
}

/** Layered network diagram. Click a connection to select it; toggle or edit its weight; save into the agent. */
class NNView {
  private edited: Genome | null = null;
  private sourceKey = '';
  private selConn = -1;
  private timer = 0;
  constructor(private sim: SimController) {}

  render(source: Genome | null, sourceName: string): HTMLElement {
    const p = store.project, agent = p.agents.find(a => a.id === p.training.agentId) ?? p.agents[0];
    const srcs: [string, Genome | null][] = [[`${sourceName} champion`, source], ['Agent’s saved brain', agent?.savedBrain ?? null]];
    const chosen = srcs.find(s => s[1]) ?? srcs[0];
    const key = chosen[0] + (chosen[1] ? chosen[1].conns.length + ':' + chosen[1].nodes.length + ':' + chosen[1].conns.reduce((a, c) => a + c.w, 0).toFixed(4) : '');
    if (key !== this.sourceKey && !this.dirty) { this.sourceKey = key; this.edited = chosen[1] ? cloneGenome(chosen[1]) : null; this.selConn = -1; }
    const wrap = h('div', {}, h('div', { class: 'chart-title' }, h('h2', {}, 'Brain'), h('span', { class: 'legend' }, h('span', {}, h('i', { style: 'background:var(--chart-1)' }), 'positive weight'), h('span', {}, h('i', { style: 'background:var(--neg)' }), 'negative weight'), h('span', {}, 'dashed = disabled'))));
    const g = this.edited;
    if (!g) { wrap.append(h('p', { class: 'sec-help', style: 'padding:0' }, 'No brain to show yet: train a generation or save a brain into the agent.')); return wrap; }
    wrap.append(h('p', { class: 'sec-help', style: 'padding:0 0 6px' }, `${this.dirty ? 'Edited copy of ' : ''}${chosen[0]}: ${g.nodes.length} neurons, ${g.conns.filter(c => c.on).length}/${g.conns.length} active connections. Click a connection to inspect, disable or re-weight it. Edits change the real brain once saved.`));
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
      const line = sv('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: c.w >= 0 ? 'var(--chart-1)' : 'var(--neg)', 'stroke-width': i === this.selConn ? 3.5 : 0.6 + 2.4 * Math.abs(c.w) / maxW, 'stroke-opacity': i === this.selConn ? 1 : 0.25 + 0.6 * Math.abs(c.w) / maxW, class: 'conn' + (c.on ? '' : ' off') });
      const hit = sv('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: 'transparent', 'stroke-width': 7, class: 'conn' });
      const t = sv('title', {}); t.textContent = `${g.nodes.find(n => n.id === c.from)?.label} → ${g.nodes.find(n => n.id === c.to)?.label}: ${c.w.toFixed(3)}${c.on ? '' : ' (disabled)'}`; hit.append(t);
      hit.addEventListener('click', () => { this.selConn = i; store.emit('project'); });
      svg.append(line, hit);
    });
    const circles = new Map<number, SVGCircleElement>();
    for (const n of g.nodes) {
      const [x, y] = pos.get(n.id)!;
      const c = sv('circle', { cx: x, cy: y, r: 5, fill: n.kind === 'in' ? 'var(--bg-3)' : n.kind === 'out' ? 'var(--bg-3)' : n.kind === 'bias' ? 'var(--line-strong)' : 'var(--bg-2)', stroke: n.kind === 'out' ? 'var(--accent)' : 'var(--text-2)', 'stroke-width': 1.2, class: 'node-c' });
      circles.set(n.id, c);
      const tt = sv('title', {}); const name = n.kind === 'in' || n.kind === 'out' ? channelName(n.label, n.kind) : n.label; tt.textContent = `${name} (${n.kind})`; c.append(tt);
      svg.append(c);
      if (n.kind === 'in' || n.kind === 'bias' || n.kind === 'out') { const tx = sv('text', { x: n.kind === 'out' ? x + 9 : x - 9, y: y + 4, 'text-anchor': n.kind === 'out' ? 'start' : 'end' }); const room = n.kind === 'out' ? 21 : 30; tx.textContent = name.length > room ? name.slice(0, room - 1) + '…' : name; svg.append(tx); }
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
    const info = h('div', { class: 'nn-info' });
    const sc = g.conns[this.selConn];
    if (sc) {
      const from = g.nodes.find(n => n.id === sc.from)?.label, to = g.nodes.find(n => n.id === sc.to)?.label;
      info.append(h('span', {}, `${from} → ${to}`),
        numField('Weight', +sc.w.toFixed(4), v => { sc.w = Math.max(-20, Math.min(20, v)); this.dirty = true; store.emit('project'); }, { step: 0.1 }),
        btn(sc.on ? 'Disable' : 'Enable', () => { sc.on = !sc.on; this.dirty = true; store.emit('project'); }, { cls: 'small' }));
    }
    info.append(h('span', { class: 'spacer', style: 'flex:1' }),
      btn('Watch this brain', () => guard(() => { if (!agent) throw new Error('No agent.'); store.setMode('train'); this.sim.nextWatchProvider = null; this.sim.watch([{ genome: cloneGenome(g), seed: p.training.seed * 100003, label: this.dirty ? 'Edited brain' : chosen[0] }]); }), { icon: 'play', cls: 'small' }),
      btn('Save into agent', () => guard(() => {
        if (!agent) throw new Error('No agent.');
        const sh = brainShape(agent);
        if (!compatible(g, sh.inputs.length, sh.outputs.length)) throw new Error('This brain does not fit the agent any more (its sensors or actions changed).');
        store.commit('Save edited brain', () => { agent.savedBrain = cloneGenome(g); });
        this.dirty = false; toast(`Saved into ${agent.name}. Previews and new training runs start from it.`, 'success');
      }), { icon: 'save', cls: 'small primary' }),
      ...(this.dirty ? [btn('Discard edits', () => { this.dirty = false; this.sourceKey = ''; store.emit('project'); }, { cls: 'small' })] : []));
    wrap.append(info);
    return wrap;
  }
  private dirty = false;
}
