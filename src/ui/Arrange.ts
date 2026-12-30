// Lining up, spacing, and rows and fields of copies: a small panel and two dialogs, reached from the right-click menu and the search.
import { store } from '../app/Store';
import * as Ops from '../app/Ops';
import { boxOf, posed, type Axis, type Scatter } from '../scene/Arrange';
import { MAX_SEED } from '../model/defaults';
import { btn, guard, h, modal, numField, numInput, selectField } from './dom';
import { popover, menuSep } from './menu';

const SIDES: [string, string, string][] = [['Left', 'Middle', 'Right'], ['Bottom', 'Middle', 'Top'], ['Back', 'Middle', 'Front']];

export function arrangePanel(at: { x: number; y: number }) {
  const n = Ops.arrangeable(), last = store.active?.kind === 'object' ? Ops.objectOf(store.active.id) : null; if (!last || n < 2) return;
  let gap: number | null = null;
  const field = numInput('Gap', 0, v => { gap = v; }, { step: 0.25, title: 'Empty: equal gaps, and the two at the ends stay' }); field.value = ''; field.placeholder = 'equal';
  field.addEventListener('input', () => { if (!field.value.trim()) gap = null; });
  popover(at, [
    h('p', { class: 'menu-title' }, `Align with “${last.name}”`),
    h('div', { class: 'align-grid' }, SIDES.flatMap((s, k) => [h('b', { class: 'ax-' + 'xyz'[k] }, 'XYZ'[k]), ...s.map((label, i) => btn(label, () => guard(() => Ops.alignSelection(k as Axis, (i - 1) as -1 | 0 | 1)), { cls: 'small', title: `${label} sides in line, along ${'XYZ'[k]}` }))])),
    menuSep(),
    h('p', { class: 'menu-title' }, 'Even gaps'),
    h('div', { class: 'gap-row' }, h('span', { class: 'with-unit' }, field, h('span', { class: 'unit' }, 'm')), ...SIDES.map((_, k) => btn('XYZ'[k], () => guard(() => { field.blur(); if (gap === null && n < 3) throw new Error('For two objects, type the gap first.'); Ops.spaceSelection(k as Axis, gap); }), { cls: 'small', title: `Same gap between neighbors along ${'XYZ'[k]}` }))),
  ], { label: 'Align and space' });
}

const WAYS: [string, string][] = [['0+', 'Right (+X)'], ['0-', 'Left (−X)'], ['2+', 'Front (+Z)'], ['2-', 'Back (−Z)'], ['1+', 'Up (+Y)']];
let row = { n: 5, way: '0+', gap: 0.5 }; // the last choice comes up again
export function rowDialog() {
  const ids = store.selection.filter(s => s.kind === 'object').map(s => s.id); if (!Ops.arrangeable()) return;
  const b = boxOf(posed(store.project, store.frame), ids), note = h('p', { class: 'help-text', 'aria-live': 'polite' });
  const say = () => { const k = +row.way[0], size = b.max[k] - b.min[k]; note.textContent = `The row is ${+(row.n * size + (row.n - 1) * row.gap).toFixed(3)} m long, from the first to the last.`; };
  modal('Row of copies', [
    numField('How many', row.n, v => { row = { ...row, n: v }; say(); }, { int: true, min: 2, max: 200, help: 'The original counts too.' }),
    selectField('Direction', row.way, WAYS, v => { row = { ...row, way: v }; say(); }),
    numField('Gap', row.gap, v => { row = { ...row, gap: v }; say(); }, { step: 0.25, unit: 'm', help: 'Free space between one and the next.' }), note,
  ], [{ label: 'Cancel' }, { label: 'Make the row', cls: 'primary', onClick: () => { guard(() => Ops.copyRow(row.n, +row.way[0] as Axis, row.way[1] === '+' ? 1 : -1, row.gap)); } }], { form: true });
  say();
}
let field: Scatter = { n: 20, width: 6, depth: 6, turn: 180, size: 0.3, seed: 1 };
export function scatterDialog() {
  if (!Ops.arrangeable()) return;
  const set = (k: keyof Scatter, by = 1) => (v: number) => { field = { ...field, [k]: v / by }; };
  modal('Scatter copies', [
    numField('How many', field.n, set('n'), { int: true, min: 1, max: 200, help: 'The original stays where it is and does not count. Several selected objects take turns.' }),
    numField('Width', field.width, set('width'), { min: 0, step: 0.5, unit: 'm', help: 'Along X, with the selection in the middle.' }),
    numField('Depth', field.depth, set('depth'), { min: 0, step: 0.5, unit: 'm', help: 'Along Z, with the selection in the middle.' }),
    numField('Turn by up to', field.turn, set('turn'), { min: 0, max: 180, step: 15, unit: '°', help: 'About the vertical, either way.' }),
    numField('Size differs by up to', field.size * 100, set('size', 100), { min: 0, max: 90, step: 5, unit: '%', help: 'Larger and smaller. Mass goes with the size.' }),
    numField('Variation', field.seed, set('seed'), { int: true, min: 1, max: MAX_SEED, help: 'The same number always gives the same places.' }),
    h('p', { class: 'help-text' }, 'Each copy comes down from above until it rests on what is there. Rocks and rough ground get different shapes.'),
  ], [{ label: 'Cancel' }, { label: 'Scatter', cls: 'primary', onClick: () => { guard(() => Ops.scatterSelection(field)); } }], { form: true });
}
