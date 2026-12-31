// Project mode: home screen (templates, unsaved work, recent projects) and the New Project wizard.
import { h, clear, btn, modal, icon, toast, guard, patch } from './dom';
import { store } from '../app/Store';
import { TEMPLATES, type TemplateInfo } from '../templates/templates';
import { leftRecoveries, listProjects, type LeftWork, type ProjectSummary } from '../persistence/ProjectStorage';
import { LIMITS } from '../model/defaults';
import type { ProjectManager } from '../app/ProjectManager';
import { about, CHECKLIST } from '../app/ProjectManager';
import type { Algorithm } from '../model/types';

/** The key of the open project in the list of unsaved work. */
const OPEN = 'open';
const pictures = new Map<TemplateInfo, HTMLCanvasElement>();
/** Draw what the templates look like onto their cards, one after the other, so that the page answers meanwhile. Each is drawn once; the name next to it says what it is. */
async function paint(cards: Map<TemplateInfo, HTMLElement>, draw: ProjectManager['draw']) {
  for (const [t, el] of cards) {
    if (!pictures.has(t)) await new Promise(r => setTimeout(r));
    if (!el.isConnected) return;
    const from = pictures.get(t) ?? draw(t.build(t.name), 400, 180); pictures.set(t, from);
    el.querySelector('canvas')!.getContext('2d')!.drawImage(from, 0, 0);
  }
}
const card = (t: TemplateInfo, more: Record<string, unknown>) => h('button', { class: 'tpl', ...more }, h('canvas', { width: 400, height: 180, 'aria-hidden': 'true' }), h('span', { class: 'tpl-name' }, t.name), h('span', { class: 'tpl-goal' }, `${t.difficulty} · ${t.learns}`));

export function newProjectWizard(pm: ProjectManager, sel = TEMPLATES[0]) {
  const name = h('input', { type: 'text', value: sel.name, 'aria-label': 'Project name' });
  const desc = h('textarea', { rows: 2, 'aria-label': 'Description', placeholder: 'What should the agent learn?' });
  const seed = h('input', { type: 'number', value: '', placeholder: 'template default', 'aria-label': 'Random seed' });
  const fps = h('input', { type: 'number', value: '30', min: '1', max: '240', 'aria-label': 'Frame rate' });
  const algo = h('select', { 'aria-label': 'Algorithm' }, h('option', { value: '' }, 'Template default'), h('option', { value: 'ga' }, 'Genetic algorithm'), h('option', { value: 'es' }, 'Evolution strategy'), h('option', { value: 'neat' }, 'NEAT-style'));
  const pop = h('input', { type: 'number', value: '', placeholder: 'template default', min: '2', 'aria-label': 'Population size' });
  const ep = h('input', { type: 'number', value: '', placeholder: 'template default', min: '0.5', step: '0.5', 'aria-label': 'Episode length' });
  const detail = h('div', { class: 'tpl-detail' });
  const cards = new Map(TEMPLATES.map(t => [t, card(t, { role: 'option', onclick: () => { if (name.value === sel.name) name.value = t.name; sel = t; choose(); }, ondblclick: () => create() })]));
  const grid = h('div', { class: 'tpl-grid', role: 'listbox', 'aria-label': 'Templates' }, [...cards.values()]);
  const renderDetail = () => {
    clear(detail);
    detail.append(h('h3', {}, sel.name), h('span', { class: 'tag' }, sel.difficulty),
      h('div', { class: 'lbl' }, 'What it learns'), h('p', {}, sel.learns),
      h('div', { class: 'lbl' }, 'What it controls'), h('p', {}, sel.controls),
      h('div', { class: 'lbl' }, 'Try changing first'), h('ul', {}, sel.firstChanges.map(c => h('li', {}, c))),
      h('div', { class: 'lbl' }, 'Project'),
      h('label', { class: 'field col' }, h('span', { class: 'field-label' }, 'Name'), name),
      h('label', { class: 'field col' }, h('span', { class: 'field-label' }, 'Description'), desc),
      h('details', {}, h('summary', {}, 'More settings'),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Random seed'), seed),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Frame rate'), fps),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Algorithm'), algo),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Population'), pop),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Episode (s)'), ep)));
  };
  const choose = () => { for (const [t, c] of cards) { c.classList.toggle('sel', t === sel); c.setAttribute('aria-selected', String(t === sel)); } renderDetail(); };
  const create = () => guard(() => {
    const n = name.value.trim() || sel.name;
    const p = sel.build(n);
    p.meta.description = desc.value.trim();
    const sd = parseInt(seed.value, 10); if (Number.isFinite(sd)) { p.settings.seed = sd; p.training.seed = sd; }
    const within = (what: string, text: string, [min, max]: readonly [number, number]) => { const v = parseFloat(text); if (!(v >= min && v <= max)) throw new Error(`${what} must be between ${min} and ${max}.`); return v; };
    p.animation.fps = Math.round(within('Frame rate', fps.value, LIMITS.fps));
    if (algo.value) p.training.algorithm = algo.value as Algorithm;
    if (pop.value) p.training.populationSize = Math.round(within('Population', pop.value, LIMITS.population));
    if (ep.value) p.training.episodeSeconds = within('Episode length', ep.value, LIMITS.episode);
    if (p.agents.length) p.editor.checklist = Object.fromEntries(CHECKLIST.map(([k]) => [k, false]));
    pm.confirmDiscard().then(ok => { if (!ok) return; m.close(); pm.load(p, 'new'); toast(`Created “${n}”. Follow the hints at the bottom left to get started.`, 'success'); });
    return false;
  });
  choose();
  const m = modal('New experiment', [h('div', { class: 'wizard' }, grid, detail)], [{ label: 'Cancel' }, { label: 'Create project', cls: 'primary', onClick: () => { create(); return false; } }], { wide: true, form: true });
  cards.get(sel)!.scrollIntoView({ block: 'nearest' }); void paint(cards, pm.draw);
}

const TABS = ['templates', 'unsaved'] as const;
type Tab = (typeof TABS)[number];
/** The tab that a key goes to; undefined for keys that do not move. */
export const tabAt = (key: string, i: number, n: number) => ({ ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 } as Record<string, number | undefined>)[key];

const spoken = new Intl.RelativeTimeFormat('en');
/** How long ago something was, in words. */
export function ago(at: number, now = Date.now()) {
  const s = (now - at) / 1000;
  for (const [unit, length] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const) if (s >= length) return spoken.format(-Math.floor(s / length), unit);
  return 'just now';
}

/** The start page: templates, work that was not saved, and the stored projects. */
export class Home {
  private tab: Tab = 'templates';
  private left: LeftWork[] = []; private stored: ProjectSummary[] = [];
  /** The item whose Discard was pressed and that asks back. */
  private asking = '';
  /** What is on the page now. It is only drawn again when something differs, so that no press is lost. */
  private shown = '';
  private actions = h('div', { class: 'btn-row', style: 'margin-bottom:18px' });
  private tabs = h('div', { class: 'side-tabs', role: 'tablist', 'aria-label': 'Start from', onkeydown: (e: KeyboardEvent) => this.key(e) });
  private cards = new Map(TEMPLATES.map(t => [t, card(t, { onclick: () => newProjectWizard(this.pm, t) })]));
  private items = h('div', { class: 'proj-list' });
  private panels: Record<Tab, HTMLElement> = { templates: h('div', { role: 'tabpanel', id: 'panel-templates', 'aria-labelledby': 'tab-templates' }, h('div', { class: 'tpl-grid' }, [...this.cards.values()])), unsaved: h('div', { role: 'tabpanel', id: 'panel-unsaved', 'aria-labelledby': 'tab-unsaved', tabIndex: 0 }, this.items) };
  private recent = h('div', { class: 'proj-list' });
  private grid = h('div', { class: 'home-grid' }, h('div', {}, this.tabs, this.panels.templates, this.panels.unsaved), h('div', { class: 'recent' }, h('h2', {}, 'Recent projects'), this.recent));
  readonly el = h('div', { class: 'home' },
    h('h1', {}, 'Nthgen Lab'),
    h('p', { class: 'sub' }, 'Build a creature or machine, give it senses and goals, and watch it learn by evolution, all in your browser. Projects are kept in this browser, on this computer: press Save to keep your work.'),
    this.actions, this.grid);

  constructor(private pm: ProjectManager, private startTour: () => void) {
    const again = () => { if (this.el.isConnected) this.render(); };
    store.on('saved', again); store.on('project', again);
    for (const e of ['storage', 'focus']) window.addEventListener(e, again); // another tab saved, recovered or discarded something, or was closed
  }

  async render() {
    this.draw(); void paint(this.cards, this.pm.draw);
    [this.left, this.stored] = await Promise.all([leftRecoveries(), listProjects()]);
    this.draw();
  }
  /** Unsaved work, that of the open project first. */
  private get work(): LeftWork[] {
    const p = store.project;
    return [...(store.dirty ? [{ key: OPEN, id: p.id, name: p.meta.name, at: store.changedAt, base: store.savedAt }] : []), ...this.left];
  }
  private draw() {
    const p = store.project, work = this.work, going = !!(p.agents.length || p.objects.length), now = JSON.stringify([this.tab, this.asking, work, this.stored, going && p.meta.name, Math.floor(Date.now() / 60000)]);
    if (now === this.shown) return;
    this.shown = now;
    patch(this.actions,
      btn('New experiment…', () => newProjectWizard(this.pm), { icon: 'plus', cls: 'primary' }),
      btn('Open…', () => this.pm.browser(), { icon: 'open' }),
      btn('Import file…', () => this.pm.importFile(), { icon: 'upload' }),
      btn('Take the tour', this.startTour, { icon: 'help' }),
      going ? btn(`Continue “${p.meta.name}”`, () => store.setMode('build'), { icon: 'play' }) : null);
    const tab = (t: Tab, label: string, n = 0) => h('button', {
      class: 'side-tab' + (t === this.tab ? ' on' : ''), role: 'tab', id: `tab-${t}`, 'data-key': t, tabIndex: t === this.tab ? 0 : -1,
      'aria-selected': String(t === this.tab), 'aria-controls': `panel-${t}`, 'aria-label': n ? `${label}, ${n}` : label, onclick: () => this.show(t),
    }, label, n ? h('span', { class: 'tag' }, n) : null);
    patch(this.tabs, tab('templates', 'Templates'), tab('unsaved', 'Unsaved work', work.length));
    for (const t of TABS) this.panels[t].hidden = t !== this.tab;
    patch(this.items, work.length ? work.map(w => this.item(w)) : h('div', { class: 'empty' }, 'Nothing here. Work that you leave without saving waits here until you recover or discard it.'));
    this.grid.classList.toggle('with-recent', !!this.stored.length); // nothing saved yet: the templates have the page to themselves
    patch(this.recent, this.stored.slice(0, 12).map(s => h('div', { class: 'proj-item', 'data-key': s.id }, icon('folder', 16),
      h('div', { class: 'nm', role: 'button', tabIndex: 0, onclick: () => this.open(s.id), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.open(s.id); } } }, h('strong', {}, s.name), h('span', {}, about(s))))),
      this.stored.length > 12 ? btn('Show all…', () => this.pm.browser(), { cls: 'small' }) : null);
  }
  private item(w: LeftWork) {
    const open = w.key === OPEN, saved = this.stored.find(s => s.id === w.id);
    if (w.key === this.asking) return h('div', { class: 'proj-item', 'data-key': w.key, role: 'group', 'aria-label': `Discard “${w.name}”?`, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); this.ask(w, false); } } }, icon('warn', 16),
      h('div', { class: 'nm' }, h('strong', {}, w.name), h('span', {}, `Discard this work? ${saved ? 'The saved version stays.' : 'It has no saved version, so the whole project goes.'}${open ? ` ${this.pm.unsavedTraining()}` : ''}`)),
      btn('Keep', () => this.ask(w, false), { cls: 'small' }),
      h('button', { class: 'btn small danger', onclick: (e: MouseEvent) => { if (e.detail < 2) this.discard(w); /* the second press of a double-click is no answer */ } }, 'Discard'));
    return h('div', { class: 'proj-item', 'data-key': w.key, role: 'group', 'aria-label': w.name }, icon('folder', 16),
      h('div', { class: 'nm' }, h('strong', { title: w.name }, w.name), h('span', { title: new Date(w.at).toLocaleString() }, `Changed ${ago(w.at)}`), h('span', {}, !saved ? ' · never saved' : saved.modified > w.at ? ' · saved again since, which recovering does not undo' : '')),
      open ? h('span', { class: 'tag' }, 'open now') : null,
      open ? btn('Continue', () => store.setMode('build'), { cls: 'small' }) : btn('Recover', () => guard(() => this.pm.recover(w).then(() => this.render())), { cls: 'small' }),
      btn('Discard', () => this.ask(w, true), { cls: 'small' }));
  }

  private show(t: Tab) { this.tab = t; this.asking = ''; this.render(); }
  private key(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const to = tabAt(e.key, TABS.indexOf(this.tab), TABS.length);
    if (to !== undefined) { e.preventDefault(); this.show(TABS[to]); document.getElementById(`tab-${TABS[to]}`)?.focus(); }
    if (to !== undefined || /^(Delete|x)$/i.test(e.key)) e.stopPropagation(); // these mean something else in the 3D view behind this page
  }
  private buttons = (key: string) => this.items.querySelectorAll<HTMLElement>(`[data-key="${CSS.escape(key)}"] button`);
  private ask(w: LeftWork, on: boolean) { this.asking = on ? w.key : ''; this.draw(); this.buttons(w.key)[on ? 0 : 1]?.focus(); }
  private async discard(w: LeftWork) {
    const i = this.work.findIndex(x => x.key === w.key); this.asking = '';
    await (w.key === OPEN ? this.pm.discardOpen() : this.pm.discard(w)); await this.render();
    const next = this.work[Math.min(i, this.work.length - 1)];
    (next ? this.buttons(next.key)[0] : document.getElementById('tab-unsaved'))?.focus();
  }
  private async open(id: string) {
    if (id === store.project.id) { store.setMode('build'); return; }
    if (!(await this.pm.confirmDiscard())) return;
    await this.pm.openStored(id);
  }
}
