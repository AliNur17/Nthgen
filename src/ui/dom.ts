// Minimal DOM helpers: element builder, form fields with built-in help text, icons, toasts, dialogs.
import type { Vec3 } from '../model/types';
import { session } from '../util/storage';

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown> & { class?: string; style?: string };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k in el && !k.startsWith('aria') && !k.startsWith('data')) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, kids);
  return el;
}
function append(el: Node, kids: Child[]) {
  for (const c of kids) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const clear = (el: Element) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// ---------- icons (24px stroke icons, drawn for this app) ----------
const P: Record<string, string> = {
  select: 'M5 3l14 8-6 2-3 6z', box: 'M4 4h16v16H4z M4 4l0 0', move: 'M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3',
  rotate: 'M20 12a8 8 0 1 1-3-6.3M20 4v5h-5', scale: 'M4 20L20 4M14 4h6v6M4 14v6h6', measure: 'M3 17L17 3l4 4L7 21z M7 13l2 2M10 10l2 2M13 7l2 2',
  cube: 'M12 2l9 5v10l-9 5-9-5V7z M12 12l9-5M12 12v10M12 12L3 7', sphere: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18 M3 12c3 3 15 3 18 0',
  cylinder: 'M5 6c0-2 14-2 14 0v12c0 2-14 2-14 0z M5 6c0 2 14 2 14 0', capsule: 'M8 8a4 4 0 0 1 8 0v8a4 4 0 0 1-8 0z', cone: 'M12 3l7 16c-2 2-12 2-14 0z',
  plane: 'M2 16l6-8h14l-6 8z', mesh: 'M4 8l8-5 8 5v8l-8 5-8-5z M4 8l8 5 8-5M12 13v8', points: 'M5 5h.01M12 8h.01M19 5h.01M8 17h.01M17 16h.01',
  lines: 'M4 18l5-10 6 6 5-10', polygon: 'M12 3l8 6-3 10H7L4 9z', freehand: 'M3 17c3-6 5 2 8-4s5-6 7-2 2 6 3 5', objective: 'M5 21V4h10l-2 4 2 4H5',
  skeleton: 'M12 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M12 7v7M12 14l-4 7M12 14l4 7M8 10h8', joint: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6 M12 3v6M12 15v6', sensor: 'M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a5 5 0 0 0 0 8M16 8a5 5 0 0 1 0 8',
  particles: 'M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2', camera: 'M3 7h13v10H3z M16 10l5-3v10l-5-3z', light: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10c1 1 1 2 1 3h6c0-1 0-2 1-3a6 6 0 0 0-4-10z',
  play: 'M7 4l13 8-13 8z', pause: 'M7 4h4v16H7zM14 4h4v16h-4z', stop: 'M6 6h12v12H6z', stepf: 'M6 5l9 7-9 7zM17 5v14', stepb: 'M18 5l-9 7 9 7zM7 5v14', playb: 'M17 4L4 12l13 8z',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3', redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3', save: 'M5 3h11l3 3v15H5z M8 3v6h8V3M8 21v-7h8v7', open: 'M3 7h7l2 2h9v10H3z', plus: 'M12 5v14M5 12h14',
  help: 'M12 21a9 9 0 1 0 0-18a9 9 0 1 0 0 18M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 1-1 1.7M12 17h.01', cmd: 'M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z', gear: 'M12 15a3 3 0 1 0 0-6a3 3 0 1 0 0 6M19 12l2-1-1-3-2 .2-1.4-1.4L17 5l-3-1-1 2h-2L10 4 7 5l.4 1.8L6 8.2 4 8 3 11l2 1v0l-2 1 1 3 2-.2 1.4 1.4L7 19l3 1 1-2h2l1 2 3-1-.4-1.8 1.4-1.4 2 .2 1-3z',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6', eyeoff: 'M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3 3.5M6.6 6.6C3.9 8.3 2 12 2 12s4 7 10 7a9 9 0 0 0 4.4-1.1',
  lock: 'M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4', unlock: 'M6 11h12v10H6z M8 11V7a4 4 0 0 1 7.5-2', trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 14h10l1-14M9 7V4h6v3', copy: 'M8 8h12v12H8z M4 16V4h12',
  chevron: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', x: 'M6 6l12 12M18 6L6 18', check: 'M5 12l5 5 9-10', warn: 'M12 3l10 18H2z M12 10v4M12 17h.01', info: 'M12 21a9 9 0 1 0 0-18a9 9 0 1 0 0 18M12 11v6M12 7h.01',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h0V4zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3V4z', chart: 'M4 20V4M4 20h16M8 16l4-5 3 3 5-7', flag: 'M5 21V4h12l-2 4 2 4H5', key: 'M12 4l6 8-6 8-6-8z',
  frame: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5 M9 9h6v6H9z', fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', grid: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18', wire: 'M12 2l9 5v10l-9 5-9-5V7z M3 7l18 10M21 7L3 17',
  loop: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3', first: 'M6 5v14M19 5l-9 7 9 7z', last: 'M18 5v14M5 5l9 7-9 7z', prev: 'M5 12l7-6v12zM12 12l7-6v12z', next: 'M19 12l-7-6v12zM12 12L5 6v12z', reverse: 'M17 4L4 12l13 8z',
  folder: 'M3 6h6l2 2h10v11H3z', download: 'M12 4v12M7 11l5 5 5-5M5 20h14', upload: 'M12 20V8M7 13l5-5 5 5M5 4h14', edit: 'M4 20h4L19 9l-4-4L4 16z', dots: 'M5 12h.01M12 12h.01M19 12h.01', search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M16 16l5 5', sync: 'M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4M4 4v4h4M20 20v-4h-4',
};
export function icon(name: string, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', String(size)); s.setAttribute('height', String(size)); s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'icon');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', P[name] ?? P.dots);
  s.appendChild(p);
  return s;
}

export function btn(label: string, onClick: () => void, opts: { icon?: string; title?: string; cls?: string; disabled?: boolean; iconOnly?: boolean; shortcut?: string } = {}) {
  const tip = [opts.title ?? label, opts.shortcut ? `(${opts.shortcut})` : ''].filter(Boolean).join(' ');
  return h('button', { class: 'btn ' + (opts.cls ?? '') + (opts.iconOnly ? ' icon-only' : ''), onclick: onClick, title: tip, 'aria-label': opts.iconOnly ? tip : undefined, disabled: opts.disabled }, opts.icon ? icon(opts.icon) : null, opts.iconOnly ? null : h('span', {}, label));
}

// ---------- fields ----------
export interface FieldOpts { help?: string; disabled?: boolean }
const helpOpen = new Set<string>(); // panels are redrawn on every change, so an opened explanation is remembered here
let ids = 0;
/** The “?” beside a label and the text it opens. Hover shows the same text as a tooltip. */
export function help(label: string, text: string): [HTMLButtonElement, HTMLElement] {
  const body = h('span', { class: 'help-text', id: `help${++ids}`, hidden: !helpOpen.has(text) }, text);
  const b = h('button', {
    type: 'button', class: 'help-dot', 'aria-label': `Help: ${label}`, 'aria-expanded': String(!body.hidden), 'aria-controls': body.id,
    // it sits inside a label or a summary: opening help must not also press the field or fold the section
    onclick: (e: Event) => { e.preventDefault(); e.stopPropagation(); body.hidden = !body.hidden; body.hidden ? helpOpen.delete(text) : helpOpen.add(text); b.setAttribute('aria-expanded', String(!body.hidden)); },
  }, '?');
  return [b, body];
}
const row = (label: string, ctl: HTMLElement, o: FieldOpts = {}) => {
  const [dot, text] = o.help ? help(label, o.help) : [null, null];
  const input = ctl.matches('input, select') ? ctl : ctl.querySelector('input, select');
  if (input) { input.id ||= `f${++ids}`; if (text) input.setAttribute('aria-describedby', text.id); }
  return h('label', { class: 'field', title: o.help ?? '', htmlFor: input?.id }, h('span', { class: 'field-label' }, h('span', { class: 'field-name' }, label), dot), ctl, text);
};

/** The one rule for every field: it shows the value in use. An empty or unreadable entry goes back to it, and so does a refused one (`guard` says why); a limited or rounded entry shows what was taken. */
function field<T>(el: HTMLInputElement | HTMLSelectElement, read: () => T | null, show: (v: T) => string, take: (v: T) => void) {
  let used = el.value;
  el.addEventListener('change', () => {
    const v = read(), before = refusals;
    if (v !== null) { guard(() => take(v)); if (refusals === before) used = show(v); }
    el.value = used;
  });
}
export interface NumOpts { step?: number; min?: number; max?: number; /** Whole numbers only. */ int?: boolean; unit?: string }
const readNum = (inp: HTMLInputElement, o: NumOpts) => () => { const v = parseFloat(inp.value); return Number.isFinite(v) ? Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, o.int ? Math.round(v) : v)) : null; };
const showNum = (v: number) => String(round(v));
/** A bare number box, for toolbars; everywhere else use numField. */
export function numInput(label: string, value: number, onChange: (v: number) => void, o: NumOpts & { disabled?: boolean; cls?: string; title?: string } = {}) {
  const inp = h('input', { type: 'number', value: showNum(value), step: String(o.step ?? (o.int ? 1 : 0.1)), min: o.min, max: o.max, disabled: o.disabled, class: o.cls ?? '', title: o.title ?? '', 'aria-label': label });
  field(inp, readNum(inp, o), showNum, onChange);
  return inp;
}
export function numField(label: string, value: number, onChange: (v: number) => void, o: FieldOpts & NumOpts = {}) {
  const inp = numInput(label, value, onChange, { ...o, title: '' });
  return row(label, o.unit ? h('span', { class: 'with-unit' }, inp, h('span', { class: 'unit' }, o.unit)) : inp, o);
}
export function vecField(label: string, value: Vec3, onChange: (v: Vec3) => void, o: FieldOpts & { step?: number } = {}) {
  let used = value;
  const ins = value.map((v, i) => numInput(`${label} ${'XYZ'[i]}`, v, n => { const next = used.map((x, k) => (k === i ? n : x)) as Vec3; const before = refusals; onChange(next); if (refusals === before) used = next; }, { step: o.step, disabled: o.disabled, cls: 'axis-' + 'xyz'[i] }));
  return row(label, h('span', { class: 'vec3' }, ins), o);
}
export function textField(label: string, value: string, onChange: (v: string) => void, o: FieldOpts & { placeholder?: string; /** May not be left empty. */ required?: boolean } = {}) {
  const inp = h('input', { type: 'text', value, placeholder: o.placeholder ?? '', disabled: o.disabled, 'aria-label': label });
  field(inp, () => (o.required ? inp.value.trim() || null : inp.value), v => v, onChange);
  return row(label, inp, o);
}
export function selectField<T extends string>(label: string, value: T, options: (T | [T, string])[], onChange: (v: T) => void, o: FieldOpts = {}) {
  const sel = h('select', { disabled: o.disabled, 'aria-label': label }, options.map(op => { const [v, t] = Array.isArray(op) ? op : [op, op]; return h('option', { value: v, selected: v === value }, t); }));
  field(sel, () => sel.value as T, v => v, onChange);
  return row(label, sel, o);
}
export function checkField(label: string, value: boolean, onChange: (v: boolean) => void, o: FieldOpts = {}) {
  const inp = h('input', { type: 'checkbox', checked: value, disabled: o.disabled, 'aria-label': label });
  inp.addEventListener('change', () => { const before = refusals; guard(() => onChange(inp.checked)); if (refusals !== before) inp.checked = !inp.checked; });
  return row(label, inp, o);
}
export function colorField(label: string, value: string, onChange: (v: string) => void, o: FieldOpts = {}) {
  const inp = h('input', { type: 'color', value, disabled: o.disabled, 'aria-label': label });
  inp.addEventListener('change', () => onChange(inp.value));
  return row(label, inp, o);
}
export function rangeField(label: string, value: number, min: number, max: number, onInput: (v: number) => void, onCommit: (v: number) => void, o: FieldOpts & { step?: number } = {}) {
  const out = h('span', { class: 'range-val' }, String(round(value)));
  const inp = h('input', { type: 'range', min, max, step: o.step ?? 1, value: String(value), disabled: o.disabled, 'aria-label': label });
  inp.addEventListener('input', () => { out.textContent = String(round(+inp.value)); onInput(+inp.value); });
  inp.addEventListener('change', () => onCommit(+inp.value));
  return row(label, h('span', { class: 'range-wrap' }, inp, out), o);
}
export const round = (v: number) => Math.round(v * 1000) / 1000;

const sectionKey = (id: string) => 'nthgen.sec.' + id;
/** Make a section start open the next time it is drawn. */
export const openSection = (id: string) => session.set(sectionKey(id), '1');
/** A collapsible block. Its open state is remembered for the session; `help` sits behind its “?”. */
export function section(title: string, body: Child[], opts: { open?: boolean; help?: string; id?: string } = {}) {
  const key = sectionKey(opts.id ?? title);
  const stored = session.get(key);
  const [dot, text] = opts.help ? help(title, opts.help) : [null, null];
  const d = h('details', { class: 'section', open: stored === null ? opts.open !== false : stored === '1' },
    h('summary', { title: opts.help ?? '' }, h('span', { class: 'sec-title' }, title, dot), text), body);
  d.addEventListener('toggle', () => session.set(key, d.open ? '1' : '0'));
  return d;
}
export const note = (text: string, level: 'info' | 'warn' | 'error' = 'info') => h('div', { class: 'note note-' + level, role: level === 'error' ? 'alert' : undefined }, icon(level === 'info' ? 'info' : 'warn', 14), h('span', {}, text));

// ---------- toasts ----------
let toastHost: HTMLElement | null = null;
export function toast(text: string, level: 'info' | 'success' | 'warn' | 'error' = 'info', ms = 3500) {
  toastHost ??= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const t = h('div', { class: 'toast toast-' + level }, icon(level === 'success' ? 'check' : level === 'info' ? 'info' : 'warn', 16), h('span', {}, text), h('button', { class: 'toast-x', 'aria-label': 'Dismiss', onclick: () => t.remove() }, icon('x', 14)));
  toastHost.appendChild(t);
  setTimeout(() => t.remove(), level === 'error' ? ms * 2 : ms);
}
let refusals = 0; // how often `guard` has caught an error: a field compares it to learn that its value was refused
/** Run an action and turn any thrown error into a visible message (never fail silently). */
export function guard<T>(fn: () => T): T | undefined {
  try { return fn(); } catch (e) { refusals++; toast((e as Error).message || String(e), 'error'); return undefined; }
}

// ---------- what takes the keyboard for itself: dialogs, the command palette, the tour ----------
interface Layer { box: HTMLElement; escape: () => void; key?: (e: KeyboardEvent) => void }
const layers: Layer[] = [];
export const keysHeld = () => layers.length > 0;
/** What Tab can reach inside an element. */
export const controls = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])')].filter(e => !e.hasAttribute('disabled') && e.getClientRects().length > 0);
function layerKey(e: KeyboardEvent) {
  const { box, escape, key } = layers.at(-1)!;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); escape(); }
  else if (e.key === 'Tab') {
    const c = controls(box), i = c.indexOf(document.activeElement as HTMLElement);
    if (i < 0 || i === (e.shiftKey ? 0 : c.length - 1)) { e.preventDefault(); c.at(e.shiftKey ? -1 : 0)?.focus(); }
  } else key?.(e);
}
/** Give the keyboard to a box until the returned function is called. Only the box on top hears keys, Tab stays inside it, and afterwards the focus goes back to where it was. */
export function holdKeys(box: HTMLElement, escape: () => void, key?: (e: KeyboardEvent) => void) {
  const before = document.activeElement as HTMLElement | null, me: Layer = { box, escape, key };
  if (!layers.length) document.addEventListener('keydown', layerKey, true);
  layers.push(me);
  return () => {
    const i = layers.indexOf(me); if (i < 0) return;
    layers.splice(i, 1);
    if (!layers.length) document.removeEventListener('keydown', layerKey, true);
    const under = layers.at(-1)?.box;
    if (before?.isConnected && (!under || under.contains(before))) before.focus(); else if (under) controls(under)[0]?.focus();
  };
}
/** Redraw a part of the page that has the focus: the control of the same name gets it back, or the nearest one left. */
export function redraw(root: HTMLElement, draw: () => void) {
  const a = document.activeElement as HTMLElement | null, name = (e: HTMLElement) => e.tagName + (e.getAttribute('aria-label') ?? e.textContent);
  const same = a && a !== root && root.contains(a) ? () => controls(root).filter(e => name(e) === name(a)) : null, nth = same ? same().indexOf(a!) : -1;
  draw();
  if (!same || a!.isConnected) return;
  const top = layers.at(-1)?.box;
  (same()[nth] ?? same().at(-1) ?? controls(root)[0] ?? (top && controls(top)[0]))?.focus({ preventScroll: true });
}

// ---------- dialogs ----------
export function modal(title: string, body: Child[], buttons: { label: string; cls?: string; onClick?: () => boolean | void; value?: string }[], opts: { wide?: boolean; onClose?: () => void; /** Only the buttons close it: no X, Escape or press outside. */ mustChoose?: boolean; /** Something to fill in: Enter in a field presses the main button, and a press outside does not throw away what was typed. */ form?: boolean } = {}): { close: () => void; el: HTMLElement } {
  const close = () => { if (!back.isConnected) return; back.remove(); release(); opts.onClose?.(); };
  let typed = false;
  const dlg = h('div', { class: 'modal' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', {}, title), opts.mustChoose ? null : h('button', { class: 'btn icon-only', 'aria-label': 'Close', onclick: close }, icon('x'))),
    h('div', { class: 'modal-body' }, body),
    buttons.length ? h('div', { class: 'modal-foot' }, buttons.map(b => h('button', { class: 'btn ' + (b.cls ?? ''), onclick: () => { if (b.onClick?.() !== false) close(); } }, b.label))) : null);
  const back = h('div', { class: 'modal-back', onmousedown: (e: Event) => { if (e.target === back && !opts.mustChoose && !(opts.form && typed)) close(); } }, dlg);
  dlg.addEventListener('input', () => { typed = true; });
  // the second press of the double-click that opened this dialog is not an answer to it
  const opened = performance.now();
  for (const t of ['mousedown', 'click'] as const) back.addEventListener(t, e => { if (e.detail > 1 && performance.now() - opened < 600) { e.preventDefault(); e.stopPropagation(); } }, true);
  const release = holdKeys(dlg, () => { if (!opts.mustChoose) close(); }, e => {
    if (e.key !== 'Enter' || !opts.form || !(e.target as HTMLElement).matches('input:not([type=checkbox])')) return;
    e.preventDefault(); e.stopPropagation(); // or the same press would go on to the button that gets the focus back
    if (!e.repeat) dlg.querySelector<HTMLElement>('.modal-foot .primary')?.click();
  });
  document.body.appendChild(back);
  setTimeout(() => (dlg.contains(document.activeElement) ? null : dlg.querySelector<HTMLElement>('input, select, .primary') ?? dlg.querySelector<HTMLElement>('button'))?.focus(), 0);
  return { close, el: dlg };
}

export function confirmDialog(title: string, text: string, okLabel = 'Delete', danger = true): Promise<boolean> {
  return new Promise(res => {
    let ok = false;
    modal(title, [h('p', {}, text)], [{ label: 'Cancel' }, { label: okLabel, cls: danger ? 'danger' : 'primary', onClick: () => { ok = true; } }], { onClose: () => res(ok) });
  });
}

export function promptDialog(title: string, label: string, value: string): Promise<string | null> {
  return new Promise(res => {
    let out: string | null = null;
    const inp = h('input', { type: 'text', value, 'aria-label': label, class: 'wide-input' });
    modal(title, [h('label', { class: 'field col' }, h('span', { class: 'field-label' }, label), inp)], [{ label: 'Cancel' }, { label: 'OK', cls: 'primary', onClick: () => { out = inp.value.trim() || null; } }], { onClose: () => res(out), form: true });
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
  });
}

export function choiceDialog(title: string, text: string, choices: { value: string; label: string; desc?: string }[]): Promise<string | null> {
  return new Promise(res => {
    let out: string | null = null;
    const m = modal(title, [h('p', {}, text), h('div', { class: 'choices' }, choices.map(c => h('button', { class: 'choice', onclick: () => { out = c.value; m.close(); } }, h('strong', {}, c.label), c.desc ? h('span', {}, c.desc) : null)))], [{ label: 'Cancel' }], { onClose: () => res(out) });
  });
}
