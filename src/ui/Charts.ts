// Minimal SVG charts: line (crosshair + tooltip + table view) and horizontal bars (per-bar tooltip).
// Colors are the validated categorical slots in tokens.css, assigned in fixed order by series identity.
import { h } from './dom';
import { barScale, barSpan, fmt, niceTicks, spread, type BarScale } from './chartMath';

const NS = 'http://www.w3.org/2000/svg';
const s = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, String(attrs[k]));
  return el;
};
export const SLOT = (i: number) => `var(--chart-${(i % 6) + 1})`;
/** Dash pattern per slot, for charts with more lines than colours can keep apart (colour-blind readers included). */
export const DASH = ['', '7 4', '2 4', '10 4 2 4', '4 3', '12 3 2 3 2 3'];

/** `color` overrides the slot for a line that is context rather than one of the compared things. */
export interface Series { name: string; values: number[]; slot: number; color?: string; dash?: string }
const stroke = (x: Series) => x.color ?? SLOT(x.slot);
const swatch = (x: Series) => { const g = s('svg', { class: 'swatch', width: 18, height: 8, 'aria-hidden': 'true' }); g.append(s('line', { x1: 1, x2: 17, y1: 4, y2: 4, stroke: stroke(x), 'stroke-width': 2.5, ...(x.dash ? { 'stroke-dasharray': x.dash } : {}) })); return g; };

const asTable = new Set<string>(); // charts are drawn anew after every generation, so this is remembered here
/** Line chart over x = index (+ xOffset). `title` names the measure; one y-axis only. */
export function lineChart(title: string, series: Series[], opts: { height?: number; xLabel?: string; xOffset?: number; marker?: number } = {}) {
  const last = (x: Series) => fmt(x.values[x.values.length - 1]), short = (t: string) => (t.length > 16 ? t.slice(0, 15) + '…' : t);
  const margin = (text: (x: Series) => string) => Math.max(46, ...series.filter(x => x.values.length).map(x => text(x).length * 6.6 + 18));
  const H = opts.height ?? 150, L = 44, T = 8, B = 22;
  let endText = last, R = 46;
  let W = 400; // re-measured from the container so text stays at its CSS pixel size
  const wrap = h('div', { class: 'chart' });
  const n = Math.max(0, ...series.map(x => x.values.length));
  const legend = series.length > 1 ? h('span', { class: 'legend' }, series.map(x => h('span', {}, swatch(x), x.name))) : null;
  let showTable = asTable.has(title);
  const label = () => ({ text: showTable ? 'chart' : 'table', name: `Show ${title} as a ${showTable ? 'chart' : 'table'}` });
  const tableBtn = h('button', { class: 'node-btn on', style: 'margin-left:auto', 'data-key': 'table ' + title, title: label().name, 'aria-label': label().name, onclick: (e: Event) => {
    showTable = !showTable; showTable ? asTable.add(title) : asTable.delete(title);
    const b = e.currentTarget as HTMLElement; b.textContent = label().text; b.title = label().name; b.setAttribute('aria-label', b.title); render();
  } }, label().text);
  wrap.append(h('div', { class: 'chart-title' }, h('h2', {}, title), legend, tableBtn));
  const body = h('div', {});
  wrap.append(body);
  const render = () => {
    W = Math.max(200, Math.round(body.clientWidth || W));
    // each line's end carries its name, so colour is never the only way to tell lines apart; a narrow chart leaves that to the legend
    const named = (x: Series) => `${short(x.name)} ${last(x)}`;
    endText = series.length > 1 && margin(named) < W * 0.3 ? named : last; R = margin(endText);
    body.replaceChildren();
    if (!n) { body.append(h('div', { class: 'empty', style: 'height:' + H + 'px;display:grid;place-items:center' }, 'No data yet')); return; }
    if (showTable) {
      const x0 = opts.xOffset ?? 0;
      body.append(h('div', { style: `max-height:${H + 20}px;overflow:auto` }, h('table', { class: 'data-table' },
        h('thead', {}, h('tr', {}, h('th', {}, opts.xLabel ?? 'x'), ...series.map(x => h('th', {}, x.name)))),
        h('tbody', {}, Array.from({ length: n }, (_, i) => h('tr', {}, h('td', {}, String(i + x0)), ...series.map(x => h('td', {}, x.values[i] === undefined ? '' : fmt(x.values[i])))))))));
      return;
    }
    const all = series.flatMap(x => x.values).filter(Number.isFinite);
    const ticks = niceTicks(Math.min(...all), Math.max(...all));
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const X = (i: number) => L + (n <= 1 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R));
    const Y = (v: number) => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
    // fixed height: first drawn off-page at a guessed width and redrawn once measured, so it must not change height
    // in between (that resized the page around it and the browser shifted its scroll position)
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': `${title} line chart` });
    for (const t of ticks) {
      svg.append(s('line', { class: 'gridline', x1: L, x2: W - R, y1: Y(t), y2: Y(t) }));
      const tx = s('text', { x: L - 4, y: Y(t) + 4, 'text-anchor': 'end' }); tx.textContent = fmt(t); tx.setAttribute('class', 'axis-t'); svg.append(tx);
    }
    const xt = s('text', { x: W - R, y: H - 4, 'text-anchor': 'end', class: 'axis-t' }); xt.textContent = `${opts.xLabel ?? ''} ${n - 1 + (opts.xOffset ?? 0)}`; svg.append(xt);
    if (n > 1) { const x0t = s('text', { x: L, y: H - 4, class: 'axis-t' }); x0t.textContent = String(opts.xOffset ?? 0); svg.append(x0t); }
    if (opts.marker !== undefined && opts.marker >= 0 && opts.marker < n) svg.append(s('line', { x1: X(opts.marker), x2: X(opts.marker), y1: T, y2: H - B, stroke: 'var(--text-2)', 'stroke-width': 1, 'stroke-dasharray': '3 3' }));
    // every line is named at its end; crowded labels move apart, with a tick in the line's colour
    const ends: { y: number; x: Series }[] = [];
    for (const x of series) {
      const d = x.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
      svg.append(s('path', { d, fill: 'none', stroke: stroke(x), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': x.dash ? 'butt' : 'round', ...(x.dash ? { 'stroke-dasharray': x.dash } : {}) }));
      if (x.values.length === 1 && Number.isFinite(x.values[0])) svg.append(s('circle', { class: 'only', cx: X(0), cy: Y(x.values[0]), r: 3.5, fill: stroke(x) })); // a line of one value has no length
      const v = x.values[x.values.length - 1];
      if (Number.isFinite(v)) ends.push({ y: Y(v), x });
    }
    spread(ends.map(e => e.y), 14, T + 4, H - B).forEach((y, i) => {
      const e = ends[i], xe = X(e.x.values.length - 1);
      if (series.length > 1) svg.append(s('line', { x1: Math.max(xe, W - R) + 2, y1: xe < W - R ? y : e.y, x2: W - R + 9, y2: y, stroke: stroke(e.x), 'stroke-width': 2 }));
      const t = s('text', { x: W - R + (series.length > 1 ? 13 : 4), y: y + 4, class: 'end-label' }); t.textContent = endText(e.x); svg.append(t);
    });
    // hover layer
    const cross = s('line', { y1: T, y2: H - B, stroke: 'var(--text-2)', 'stroke-width': 1, visibility: 'hidden' });
    const dots = series.map(x => { const c = s('circle', { r: 4, fill: stroke(x), stroke: 'var(--bg-1)', 'stroke-width': 2, visibility: 'hidden' }); svg.append(c); return c; });
    svg.append(cross);
    const hit = s('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
    svg.append(hit);
    const tip = h('div', { class: 'chart-tip', style: 'display:none' });
    hit.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1))));
      cross.setAttribute('x1', String(X(i))); cross.setAttribute('x2', String(X(i))); cross.setAttribute('visibility', 'visible');
      series.forEach((x, k) => { const v = x.values[i]; dots[k].setAttribute('visibility', Number.isFinite(v) ? 'visible' : 'hidden'); if (Number.isFinite(v)) { dots[k].setAttribute('cx', String(X(i))); dots[k].setAttribute('cy', String(Y(v))); } });
      tip.replaceChildren(h('div', { style: 'color:var(--text-2)' }, `${opts.xLabel ?? 'x'} ${i + (opts.xOffset ?? 0)}`), ...series.map(x => h('div', {}, swatch(x), ` ${x.name}: ${x.values[i] === undefined ? '–' : fmt(x.values[i])}`)));
      tip.style.display = 'block';
      const left = (X(i) / W) * r.width;
      tip.style.left = `${left > r.width * 0.6 ? left - tip.offsetWidth - 10 : left + 10}px`; tip.style.top = '18px';
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); tip.style.display = 'none'; });
    body.append(svg, tip);
  };
  render();
  let lastW = 0;
  // the drawing is measured, not the frame: when the frame's button has the focus, an update keeps the old frame and puts the new drawing in it (patch)
  new ResizeObserver(() => { const w = Math.round(body.clientWidth); if (w && Math.abs(w - lastW) > 8) { lastW = w; render(); } }).observe(body);
  return wrap;
}

/** Horizontal bars (one measure). Negative values extend left of a zero line. Pass one `scale` to charts that are read side by side. */
export function barChart(title: string, rows: { label: string; value: number; slot?: number; fmt?: string }[], opts: { unit?: string; scale?: BarScale } = {}) {
  const wrap = h('div', { class: 'chart' }, h('div', { class: 'chart-title' }, h('h2', {}, title)));
  if (!rows.length) { wrap.append(h('div', { class: 'empty' }, 'No data yet')); return wrap; }
  const sc = opts.scale ?? barScale(rows.map(r => r.value));
  const list = h('div', { class: 'hbars', role: 'list' });
  for (const r of rows) {
    const { left, width } = barSpan(r.value, sc);
    const label = r.fmt ?? fmt(r.value) + (opts.unit ?? '');
    list.append(h('div', { class: 'bar-row', role: 'listitem', title: `${r.label}: ${label}` },
      h('span', { class: 'bar-label' }, r.label),
      h('span', { class: 'bar-track' }, sc.signed ? h('i', { class: 'bar-zero' }) : null, h('b', { style: `left:${left}%;width:${r.value ? Math.max(0.5, width) : 0}%;background:${r.value < 0 ? 'var(--neg)' : SLOT(r.slot ?? 0)}` })),
      h('span', { class: 'bar-val' }, label)));
  }
  wrap.append(list);
  return wrap;
}
