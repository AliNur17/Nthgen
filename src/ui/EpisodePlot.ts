// The run so far as a plot: point at a moment in it and the view, the values and the marks show that moment.
import { h, btn, listen, patch, selectField } from './dom';
import { DASH } from './Charts';
import { channelName, fmt } from './chartMath';
import { PLOTS, lines, type PlotKind } from '../app/Tape';
import { store } from '../app/Store';
import { dofLabel, jointDofs } from '../agents/AgentIO';
import type { SimController } from '../app/SimController';
import type { Moment } from '../physics/Moment';

interface Line { name: string; values: number[]; slot: number }
const seconds = (t: number) => `${t.toFixed(2)} s`;

export class EpisodePlot {
  readonly el = h('div', { class: 'episode', role: 'region', 'aria-label': 'Episode so far' });
  private kind: PlotKind = 'gain';
  /** The one line that stands out, by name. */
  private only: string | null = null;
  private canvas = h('canvas', { 'aria-hidden': 'true' });
  private slider = h('div', { class: 'episode-plot', tabindex: '0', role: 'slider', 'aria-label': 'Moment of the episode', 'aria-valuemin': '0' }, this.canvas);
  private legend = h('div', { class: 'episode-legend' });
  private data: Line[] = []; private all: Moment[] = []; private of: Moment | null = null; private drawn = '';
  private over: number | null = null; // the pointer, in CSS pixels
  private last = 0;

  constructor(private sim: SimController) {
    const at = (e: PointerEvent) => { const r = this.slider.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * this.span; };
    listen(this.slider, 'pointerdown', e => { const p = e as PointerEvent; if (p.button) return; this.slider.setPointerCapture(p.pointerId); sim.seek(at(p)); });
    listen(this.slider, 'pointermove', e => { const p = e as PointerEvent; this.over = p.offsetX; if (this.slider.hasPointerCapture(p.pointerId)) sim.seek(at(p)); else this.draw(); });
    listen(this.slider, 'pointerleave', () => { this.over = null; this.draw(); });
    listen(this.slider, 'keydown', e => {
      const k = e as KeyboardEvent, t = sim.tape.shown?.t ?? 0; if (k.ctrlKey || k.altKey || k.metaKey) return;
      const go: Record<string, () => void> = { ArrowLeft: () => sim.stepBack(), ArrowDown: () => sim.stepBack(), ArrowRight: () => sim.stepOnce(), ArrowUp: () => sim.stepOnce(), PageDown: () => sim.seek(t - 1), PageUp: () => sim.seek(t + 1), Home: () => sim.seek(0), End: () => sim.seek(Infinity) };
      if (go[k.key]) { k.preventDefault(); k.stopPropagation(); go[k.key](); }
    });
    new ResizeObserver(() => this.draw()).observe(this.slider);
    this.build();
  }

  /** Below the view, with the names and values of its lines, instead of in the run's panel. */
  get wide() { return store.prefs.widePlot; }
  build() {
    patch(this.el,
      h('div', { class: 'episode-head' }, selectField('Plot', this.kind, PLOTS, v => { this.kind = v as PlotKind; this.only = null; this.of = null; this.build(); this.update(true); }),
        btn('', () => { store.prefs.widePlot = !this.wide; store.savePrefs(); this.build(); this.update(true); }, { icon: this.wide ? 'collapse' : 'expand', iconOnly: true, cls: 'small ghost', key: 'wide', title: this.wide ? 'Put the plot back into the panel' : 'Show the plot large, below the view' })),
      this.slider, this.legend);
    this.el.classList.toggle('wide', this.wide); this.legend.hidden = !this.wide;
  }

  /** Seconds that the width stands for. It grows in whole steps, so the lines do not creep while they are drawn. */
  private get span() { const s = this.sim.primary, now = this.sim.tape.now; if (!s || !now) return 1; return s.done ? Math.max(now.t, 0.1) : Math.min(s.T, (Math.floor(now.t / 5) + 1) * 5); }

  update(force = false) {
    const { tape, primary: s } = this.sim; if (!s || !tape.now || !this.el.isConnected) return;
    const now = performance.now(); if (!force && !this.sim.paused && now - this.last < 80) return; this.last = now;
    if (this.of !== tape.now || force) {
      this.of = tape.now; this.all = tape.all;
      const sensors = s.sensorLabels.map(l => channelName(l)), actions = s.actionLabels.map(l => channelName(l, 'out')), joints = jointDofs(s.agent.joints.filter(j => j.parentId)).map(({ j, dof }) => dofLabel(j, dof));
      // rules keep the color they got when they first paid
      this.data = lines(this.all, this.kind, { sensors, actions, joints }).map((l, i) => ({ ...l, slot: i }));
      if (this.only && !this.data.some(l => l.name === this.only)) this.only = null;
    }
    this.fillLegend(); this.draw();
    const m = tape.shown!; for (const [k, v] of Object.entries({ 'aria-valuemax': tape.now.t.toFixed(2), 'aria-valuenow': m.t.toFixed(2), 'aria-valuetext': `${seconds(m.t)}, reward ${m.reward.toFixed(2)}` })) this.slider.setAttribute(k, v);
  }

  private index() { const m = this.sim.tape.shown!, i = this.all.indexOf(m); return i < 0 ? this.all.length - 1 : i; }
  private fillLegend() {
    if (!this.wide) return;
    const i = this.index(), key = this.data.map(l => l.name).join('\n') + '|' + this.only;
    if (this.legend.dataset.of !== key) {
      this.legend.dataset.of = key;
      patch(this.legend, ...(this.data.length ? this.data.map(l => h('button', { class: 'legend-row', 'data-key': l.name, 'aria-pressed': String(this.only === l.name), title: 'Show this line alone', onclick: () => { this.only = this.only === l.name ? null : l.name; this.update(true); } }, h('i', { style: `background:var(--chart-${(l.slot % 6) + 1})` }), h('span', {}, l.name), h('b', {}))) : [h('p', { class: 'help-text' }, 'No rule has paid anything yet.')]));
    }
    this.legend.querySelectorAll('b').forEach((b, k) => { const t = fmt(this.data[k]?.values[i] ?? 0); if (b.textContent !== t) b.textContent = t; });
  }

  private draw() {
    const w = this.slider.clientWidth, H = this.slider.clientHeight, m = this.sim.tape.shown; if (!w || !m || !this.sim.primary) return;
    const k = Math.min(2, devicePixelRatio || 1), c = this.canvas, css = getComputedStyle(this.slider), col = (n: string) => css.getPropertyValue(n).trim(), g = c.getContext('2d')!, size = `${w}x${H}x${k}`;
    if (this.drawn !== size) { this.drawn = size; c.width = w * k; c.height = H * k; }
    g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, H); g.font = `${css.fontSize} ${col('--mono')}`;
    const show = this.data.filter(l => !this.only || l.name === this.only), n = this.all.length, X = (t: number) => (t / this.span) * w;
    let lo = 0, hi = 0; for (const l of show) for (const v of l.values) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi - lo < 1e-9) hi = lo + 1;
    const T = 14, Y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - 4), many = show.length > 6;
    g.lineWidth = 1; g.strokeStyle = col('--line-strong'); g.beginPath(); g.moveTo(0, Math.round(Y(0)) + 0.5); g.lineTo(w, Math.round(Y(0)) + 0.5); g.stroke();
    for (const l of show) {
      g.strokeStyle = col(`--chart-${(l.slot % 6) + 1}`); g.lineWidth = many ? 1 : 1.75; g.lineJoin = 'round'; g.setLineDash((DASH[Math.floor(l.slot / 6) % DASH.length] || '').split(' ').filter(Boolean).map(Number)); g.beginPath();
      // at most a low and a high value for each pixel, so that no spike is lost
      for (let i = 0, first = true; i < n;) {
        const x = Math.round(X(this.all[i].t)); let a = i, b = i;
        for (; i < n && Math.round(X(this.all[i].t)) === x; i++) { if (l.values[i] < l.values[a]) a = i; if (l.values[i] > l.values[b]) b = i; }
        for (const j of a < b ? [a, b] : a > b ? [b, a] : [a]) { if (first) g.moveTo(x, Y(l.values[j])); else g.lineTo(x, Y(l.values[j])); first = false; }
      }
      g.stroke();
    }
    g.setLineDash([]); g.lineWidth = 1; g.fillStyle = col('--text-2'); g.textBaseline = 'top';
    g.textAlign = 'left'; g.fillText(fmt(hi), 3, 1); if (lo < 0) { g.textBaseline = 'bottom'; g.fillText(fmt(lo), 3, H - 1); }
    g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillText(`${+this.span.toFixed(1)} s`, w - 3, H - 1);
    const line = (x: number, color: string, text: string) => { g.strokeStyle = g.fillStyle = color; g.beginPath(); g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, H); g.stroke(); g.textBaseline = 'top'; const right = x > w - 60; g.textAlign = right ? 'right' : 'left'; g.fillText(text, x + (right ? -4 : 4), 1); };
    const now = this.sim.tape.now!; g.fillStyle = col('--bg-2'); g.globalAlpha = 0.7; g.fillRect(X(now.t) + 1, 0, w, H); g.globalAlpha = 1; // not yet simulated
    if (this.over !== null && this.over <= X(now.t)) line(this.over, col('--text-2'), Math.abs(this.over - X(m.t)) > 50 ? seconds((this.over / w) * this.span) : '');
    line(Math.min(w - 1, X(m.t)), col('--text-0'), seconds(m.t));
  }
}
