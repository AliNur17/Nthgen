// Values typed while a handle is dragged: "1.5", "25 cm", "-90", "50%".
export type TypedKind = 'translate' | 'rotate' | 'scale';

const UNITS: Record<TypedKind, Record<string, number>> = {
  translate: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, '"': 0.0254, ft: 0.3048, "'": 0.3048 },
  rotate: { '°': 1, deg: 1, rad: 180 / Math.PI },
  scale: { x: 1, '×': 1, '%': 0.01 },
};

/** The value in metres, degrees or as a factor; null while the text is no complete value. */
export function readTyped(text: string, kind: TypedKind): number | null {
  const m = /^([+-]?)(\d+(?:[.,]\d*)?|[.,]\d+)\s*(\D*)$/.exec(text.trim()); if (!m) return null;
  const unit = m[3].trim().toLowerCase(), k = unit ? UNITS[kind][unit] : 1, v = +(m[1] + m[2].replace(',', '.')) * (k ?? NaN);
  return Number.isFinite(v) && !(kind === 'scale' && v === 0) ? +v.toFixed(9) : null; // nothing can be scaled back from 0
}

/** The text after one more key; null when the key means nothing here. A unit needs a number before it. */
export function typeKey(text: string, key: string, kind: TypedKind): string | null {
  if (key === 'Backspace') return text ? text.slice(0, -1) : null;
  if (/^[\d.,]$/.test(key)) return /[a-z%°"'×]/i.test(text) ? null : text + key;
  if (key === '-' || key === '+') return text.startsWith('-') ? text.slice(1) : key === '-' ? '-' + text : null; // the sign can be changed at any time
  if (!/\d/.test(text)) return null;
  if (key === ' ') return /\s$/.test(text) ? null : text + key;
  const unit = (/[^\d.,\s+-]*$/.exec(text)![0] + key).toLowerCase();
  return key.length === 1 && Object.keys(UNITS[kind]).some(u => u.startsWith(unit)) ? text + key : null;
}
