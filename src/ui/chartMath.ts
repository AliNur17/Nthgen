// The arithmetic and wording behind the charts, kept free of the DOM so it can be tested.

export const fmt = (v: number) => Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);

/** Round axis values that always enclose min..max, so no line is cut off at the top or bottom. */
export function niceTicks(min: number, max: number, n = 4): number[] {
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / n, mag = 10 ** Math.floor(Math.log10(step0)), r = step0 / mag;
  const step = (r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10) * mag;
  // the tolerance keeps rounding noise (0.6000000001) from adding an empty step
  const lo = Math.floor(min / step + 1e-9), hi = Math.ceil(max / step - 1e-9);
  return Array.from({ length: hi - lo + 1 }, (_, i) => +((lo + i) * step).toPrecision(10));
}

export interface BarScale { max: number; signed: boolean }
/** One scale for one or more bar charts: the same length means the same value, and zero sits in the same place. */
export function barScale(...groups: number[][]): BarScale {
  const all = groups.flat().filter(Number.isFinite);
  return { max: Math.max(1e-9, ...all.map(Math.abs)), signed: all.some(v => v < 0) };
}
/** Where a bar starts and how long it is, in percent of the track. */
export function barSpan(v: number, sc: BarScale): { left: number; width: number } {
  const width = (Math.abs(v) / sc.max) * (sc.signed ? 50 : 100);
  return { left: sc.signed ? (v < 0 ? 50 - width : 50) : 0, width };
}

/** "0.10 to 0.35" for each of n equal bins between lo and hi. */
export function binRanges(lo: number, hi: number, n: number): string[] {
  const w = (hi - lo) / n;
  return Array.from({ length: n }, (_, i) => `${fmt(lo + w * i)} to ${fmt(i === n - 1 ? hi : lo + w * (i + 1))}`);
}

/** Move labels apart to at least `gap`, inside lo..hi, keeping their order. */
export function spread(ys: number[], gap: number, lo: number, hi: number): number[] {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a] - ys[b]), out = [...ys];
  order.forEach((id, k) => { out[id] = Math.max(lo, ys[id], k ? out[order[k - 1]] + gap : lo); });
  for (let k = order.length - 1; k >= 0; k--) out[order[k]] = Math.min(out[order[k]], k === order.length - 1 ? hi : out[order[k + 1]] - gap);
  return out;
}

const CHANNEL: [RegExp, string][] = [
  [/\.up\.([xyz])$/, ', up $1'], [/\.fwd\.([xyz])$/, ', forward $1'], [/\.v([xyz])$/, ', $1'],
  [/\.dir([XZ])$/, ', direction $1'], [/\.dist$/, ', distance'], [/\.sin$/, ', wave A'], [/\.cos$/, ', wave B'],
];
/** Readable form of a brain input or output name: "Body tilt.up.x" → "Body tilt, up X". Display only; the raw name stays the identifier. */
export function channelName(raw: string, kind: 'in' | 'out' = 'in'): string {
  const upper = (t: string) => t.replace(/([ ,]) ?([xyz])$/, (_, sep, a) => `${sep === ',' ? ', ' : ' '}${a.toUpperCase()}`);
  if (kind === 'out') return upper(raw.replace(/\.([xyz])$/, ' $1'));
  const ray = /^(.*)\[(\d+)\]$/.exec(raw);
  if (ray) return `${ray[1]}, ray ${+ray[2] + 1}`;
  for (const [re, to] of CHANNEL) if (re.test(raw)) return upper(raw.replace(re, to));
  const dot = raw.indexOf('.');
  if (dot < 0) return raw;
  const name = raw.slice(0, dot), rest = raw.slice(dot + 1);
  return /^[xyz]$/.test(rest) ? `${name}, ${rest.toUpperCase()}` : `${name}: ${upper(rest.replace(/\.([xyz])$/, ' $1'))}`;
}
/** What a neuron is called: inputs and outputs by what they carry, the ones between by where they are. */
export function nodeName(g: { nodes: { id: number; kind: 'in' | 'out' | 'hidden' | 'bias'; label: string }[] }, id: number): string {
  const n = g.nodes.find(x => x.id === id); if (!n) return 'nothing';
  if (n.kind === 'in' || n.kind === 'out') return channelName(n.label, n.kind);
  if (n.kind === 'bias') return 'Bias';
  const at = /^h(\d+)\.(\d+)$/.exec(n.label);
  return at ? `Hidden layer ${at[1]}, neuron ${at[2]}` : `Added neuron ${n.label.replace(/^n/, '')}`;
}
