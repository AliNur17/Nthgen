// Project mode: home screen (templates + recent projects) and the New Project wizard.
import { h, clear, btn, modal, icon, toast, guard } from './dom';
import { store } from '../app/Store';
import { TEMPLATES, templateById, type TemplateInfo } from '../templates/templates';
import { listProjects } from '../persistence/ProjectStorage';
import { LIMITS } from '../model/defaults';
import type { ProjectManager } from '../app/ProjectManager';
import { CHECKLIST } from '../app/ProjectManager';
import type { Algorithm } from '../model/types';

const pictures = new Map<string, HTMLCanvasElement>();
/** What a template looks like. Each is drawn once; the name next to it says what it is. */
function templatePicture(t: TemplateInfo, draw: ProjectManager['draw']) {
  let from = pictures.get(t.id); if (!from) pictures.set(t.id, from = draw(t.build(t.name), 400, 180));
  const c = h('canvas', { width: from.width, height: from.height, 'aria-hidden': 'true' }); c.getContext('2d')!.drawImage(from, 0, 0);
  return c;
}

export function newProjectWizard(pm: ProjectManager, initial = 'quadruped') {
  let sel = templateById(initial);
  const name = h('input', { type: 'text', value: sel.name, 'aria-label': 'Project name' });
  const desc = h('textarea', { rows: 2, 'aria-label': 'Description', placeholder: 'What should the agent learn?' });
  const seed = h('input', { type: 'number', value: '1', 'aria-label': 'Random seed' });
  const fps = h('input', { type: 'number', value: '30', min: '1', max: '240', 'aria-label': 'Frame rate' });
  const algo = h('select', { 'aria-label': 'Algorithm' }, h('option', { value: '' }, 'Template default'), h('option', { value: 'ga' }, 'Genetic algorithm'), h('option', { value: 'es' }, 'Evolution strategy'), h('option', { value: 'neat' }, 'NEAT-style'));
  const pop = h('input', { type: 'number', value: '', placeholder: 'template default', min: '2', 'aria-label': 'Population size' });
  const ep = h('input', { type: 'number', value: '', placeholder: 'template default', min: '0.5', step: '0.5', 'aria-label': 'Episode length' });
  const detail = h('div', { class: 'tpl-detail' });
  const grid = h('div', { class: 'tpl-grid', role: 'listbox', 'aria-label': 'Templates' });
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
  const renderGrid = () => {
    clear(grid);
    for (const t of TEMPLATES) grid.append(h('button', {
      class: 'tpl' + (t === sel ? ' sel' : ''), role: 'option', 'aria-selected': String(t === sel),
      onclick: () => { if (name.value === sel.name) name.value = t.name; sel = t; renderGrid(); renderDetail(); },
      ondblclick: () => create(),
    }, templatePicture(t, pm.draw), h('span', { class: 'tpl-name' }, t.name), h('span', { style: 'color:var(--text-2)' }, `${t.difficulty} · ${t.learns}`)));
  };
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
    if (sel.id !== 'blank') p.editor.checklist = Object.fromEntries(CHECKLIST.map(([k]) => [k, false]));
    pm.confirmDiscard().then(ok => { if (!ok) return; m.close(); pm.load(p, 'new'); toast(`Created “${n}”. Follow the hints above the tools to get started.`, 'success'); });
    return false;
  });
  renderGrid(); renderDetail();
  const m = modal('New experiment', [h('div', { class: 'wizard' }, grid, detail)], [{ label: 'Cancel' }, { label: 'Create project', cls: 'primary', onClick: () => { create(); return false; } }], { wide: true, form: true });
}

export class Home {
  readonly el = h('div', { class: 'home' });
  constructor(private pm: ProjectManager, private startTour: () => void) {}
  async render() {
    clear(this.el);
    const recent = h('div', { class: 'proj-list' }), grid = h('div', { class: 'home-grid' });
    this.el.append(
      h('h1', {}, 'Nthgen Lab'),
      h('p', { class: 'sub' }, 'Build a creature or machine, give it senses and goals, and watch it learn by evolution, all in your browser. Projects are kept in this browser, on this computer: press Save to keep your work.'),
      h('div', { class: 'btn-row', style: 'margin-bottom:18px' },
        btn('New experiment…', () => newProjectWizard(this.pm), { icon: 'plus', cls: 'primary' }),
        btn('Open…', () => this.pm.browser(), { icon: 'open' }),
        btn('Import file…', () => this.pm.importFile(), { icon: 'upload' }),
        btn('Take the tour', this.startTour, { icon: 'help' }),
        store.project.agents.length || store.project.objects.length ? btn(`Continue “${store.project.meta.name}”`, () => store.setMode('build'), { icon: 'play' }) : null),
      grid);
    grid.append(h('div', {}, h('h2', {}, 'Start from a template'), h('div', { class: 'tpl-grid' }, TEMPLATES.map(t => h('button', { class: 'tpl', onclick: () => newProjectWizard(this.pm, t.id) }, templatePicture(t, this.pm.draw), h('span', { class: 'tpl-name' }, t.name), h('span', { style: 'color:var(--text-2)' }, `${t.difficulty} · ${t.learns}`))))));
    const list = await listProjects(); if (!list.length) return; // nothing saved yet: the templates have the page to themselves
    grid.classList.add('with-recent'); grid.append(h('div', {}, h('h2', {}, 'Recent projects'), recent));
    recent.append(...list.slice(0, 12).map(s => h('div', { class: 'proj-item' }, icon('folder', 16),
      h('div', { class: 'nm', role: 'button', tabIndex: 0, onclick: () => this.open(s.id), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') this.open(s.id); } }, h('strong', {}, s.name), h('span', {}, `${s.template || 'custom'} · ${s.runs} saved run${s.runs === 1 ? '' : 's'} · ${new Date(s.modified).toLocaleString()}`)))),
      list.length > 12 ? btn('Show all…', () => this.pm.browser(), { cls: 'small' }) : '');
  }
  private async open(id: string) {
    if (id === store.project.id) { store.setMode('build'); return; }
    if (!(await this.pm.confirmDiscard())) return;
    await this.pm.openStored(id);
  }
}
