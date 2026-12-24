// Minimal SVG charts: line (crosshair + tooltip + table view) and horizontal bars (per-bar tooltip).
// Colors are the validated categorical slots in tokens.css, assigned in fixed order by series identity.
import { h } from './dom';

const NS = 'http://www.w3.org/2000/svg';
const s = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, String(attrs[k]));
  return el;
};
export const SLOT = (i: number) => `var(--chart-${(i % 6) + 1})`;
const fmt = (v: number) => Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);

export interface Series { name: string; values: number[]; slot: number; dashed?: boolean }

function niceTicks(min: number, max: number, n = 4) {
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / n, mag = 10 ** Math.floor(Math.log10(step0)), r = step0 / mag;
  const step = (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 0.5; v += step) out.push(+v.toPrecision(10));
  return out;
}

/** Line chart over x = index (+ xOffset). `title` names the measure; one y-axis only. */
export function lineChart(title: string, series: Series[], opts: { height?: number; xLabel?: string; xOffset?: number; marker?: number } = {}) {
  const H = opts.height ?? 150, L = 40, R = 46, T = 8, B = 20;
  let W = 400; // re-measured from the container so text stays at its CSS pixel size
  const wrap = h('div', { class: 'chart' });
  const n = Math.max(0, ...series.map(x => x.values.length));
  const legend = series.length > 1 ? h('span', { class: 'legend' }, series.map(x => h('span', {}, h('i', { style: `background:${SLOT(x.slot)}` }), x.name))) : null;
  let showTable = false;
  const tableBtn = h('button', { class: 'node-btn on', style: 'margin-left:auto', title: 'Show data as a table', 'aria-label': `Show ${title} as a table` }, 'table');
  wrap.append(h('div', { class: 'chart-title' }, h('h4', {}, title), legend, tableBtn));
  const body = h('div', {});
  wrap.append(body);
  tableBtn.onclick = () => { showTable = !showTable; tableBtn.textContent = showTable ? 'chart' : 'table'; render(); };
  const render = () => {
    W = Math.max(200, Math.round(wrap.clientWidth || W));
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
      const tx = s('text', { x: L - 4, y: Y(t) + 3, 'text-anchor': 'end' }); tx.textContent = fmt(t); tx.setAttribute('class', 'axis-t'); svg.append(tx);
    }
    const xt = s('text', { x: W - R, y: H - 4, 'text-anchor': 'end', class: 'axis-t' }); xt.textContent = `${opts.xLabel ?? ''} ${n - 1 + (opts.xOffset ?? 0)}`; svg.append(xt);
    const x0t = s('text', { x: L, y: H - 4, class: 'axis-t' }); x0t.textContent = String(opts.xOffset ?? 0); svg.append(x0t);
    if (opts.marker !== undefined && opts.marker >= 0 && opts.marker < n) svg.append(s('line', { x1: X(opts.marker), x2: X(opts.marker), y1: T, y2: H - B, stroke: 'var(--select)', 'stroke-width': 1, 'stroke-dasharray': '3 3' }));
    // direct end labels when they sit apart (<= 4 series)
    const ends: { y: number; x: Series }[] = [];
    for (const x of series) {
      const d = x.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
      svg.append(s('path', { d, fill: 'none', stroke: SLOT(x.slot), 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...(x.dashed ? { 'stroke-dasharray': '4 3' } : {}) }));
      const last = x.values[x.values.length - 1];
      if (Number.isFinite(last)) ends.push({ y: Y(last), x });
    }
    if (series.length <= 4) {
      ends.sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 11);
      for (const e of ends) { const t = s('text', { x: W - R + 4, y: e.y + 3, class: 'end-label' }); t.textContent = fmt(e.x.values[e.x.values.length - 1]); svg.append(t); }
    }
    // hover layer
    const cross = s('line', { y1: T, y2: H - B, stroke: 'var(--text-2)', 'stroke-width': 1, visibility: 'hidden' });
    const dots = series.map(x => { const c = s('circle', { r: 4, fill: SLOT(x.slot), stroke: 'var(--bg-1)', 'stroke-width': 2, visibility: 'hidden' }); svg.append(c); return c; });
    svg.append(cross);
    const hit = s('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
    svg.append(hit);
    const tip = h('div', { class: 'chart-tip', style: 'display:none' });
    hit.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1))));
      cross.setAttribute('x1', String(X(i))); cross.setAttribute('x2', String(X(i))); cross.setAttribute('visibility', 'visible');
      series.forEach((x, k) => { const v = x.values[i]; dots[k].setAttribute('visibility', Number.isFinite(v) ? 'visible' : 'hidden'); if (Number.isFinite(v)) { dots[k].setAttribute('cx', String(X(i))); dots[k].setAttribute('cy', String(Y(v))); } });
      tip.replaceChildren(h('div', { style: 'color:var(--text-2)' }, `${opts.xLabel ?? 'x'} ${i + (opts.xOffset ?? 0)}`), ...series.map(x => h('div', {}, h('i', { style: `display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px;background:${SLOT(x.slot)}` }), `${x.name}: ${x.values[i] === undefined ? '–' : fmt(x.values[i])}`)));
      tip.style.display = 'block';
      const left = (X(i) / W) * r.width;
      tip.style.left = `${left > r.width * 0.6 ? left - tip.offsetWidth - 10 : left + 10}px`; tip.style.top = '18px';
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); tip.style.display = 'none'; });
    body.append(svg, tip);
  };
  render();
  let lastW = 0;
  new ResizeObserver(() => { const w = Math.round(wrap.clientWidth); if (w && Math.abs(w - lastW) > 8) { lastW = w; render(); } }).observe(wrap);
  return wrap;
}

/** Horizontal bars (one measure). Negative values extend left of a zero line. */
export function barChart(title: string, rows: { label: string; value: number; slot?: number; fmt?: string }[], opts: { unit?: string } = {}) {
  const wrap = h('div', { class: 'chart' }, h('div', { class: 'chart-title' }, h('h4', {}, title)));
  if (!rows.length) { wrap.append(h('div', { class: 'empty' }, 'No data yet')); return wrap; }
  const max = Math.max(1e-9, ...rows.map(r => Math.abs(r.value)));
  const hasNeg = rows.some(r => r.value < 0);
  const list = h('div', { class: 'hbars', role: 'list' });
  for (const r of rows) {
    const w = (Math.abs(r.value) / max) * (hasNeg ? 50 : 100);
    const left = hasNeg ? (r.value < 0 ? 50 - w : 50) : 0;
    const label = r.fmt ?? fmt(r.value) + (opts.unit ?? '');
    list.append(h('div', { class: 'bar-row', role: 'listitem', title: `${r.label}: ${label}` },
      h('span', { class: 'bar-label' }, r.label),
      h('span', { class: 'bar-track' }, hasNeg ? h('i', { class: 'bar-zero' }) : null, h('b', { style: `left:${left}%;width:${Math.max(0.5, w)}%;background:${r.value < 0 && r.slot === undefined ? 'var(--chart-2)' : SLOT(r.slot ?? 0)}` })),
      h('span', { class: 'bar-val' }, label)));
  }
  wrap.append(list);
  return wrap;
}
