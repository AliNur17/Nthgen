// Project mode: home screen (templates + recent projects) and the New Project wizard.
import { h, clear, btn, modal, icon, toast, guard } from './dom';
import { store } from '../app/Store';
import { TEMPLATES, templateById, type TemplateInfo } from '../templates/templates';
import { listProjects, loadProject } from '../persistence/ProjectStorage';
import { forwardKinematics } from '../skeleton/Skeleton';
import { worldTransform } from '../scene/SceneUtil';
import { zoneColors } from '../model/defaults';
import type { ProjectManager } from '../app/ProjectManager';
import { CHECKLIST } from '../app/ProjectManager';
import type { Algorithm, BodyPart, Project, Vec3 } from '../model/types';

const NS = 'http://www.w3.org/2000/svg';
const sv = <K extends keyof SVGElementTagNameMap>(tag: K, a: Record<string, string | number>) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, String(a[k])); return e; };

const previewCache = new Map<string, Project>();
const built = (t: TemplateInfo) => { let p = previewCache.get(t.id); if (!p) { p = t.build(t.name); previewCache.set(t.id, p); } return p; };

/** A body part seen from the side: centre, width and height in metres, corner radius, and turn in degrees. */
function partShape(pt: BodyPart, at: Vec3) {
  const side = Math.abs(Math.abs(pt.rotation[0]) - 90) < 1, w = pt.size[0], h = side ? pt.size[2] : pt.size[1]; // turned toward the viewer: its depth becomes its height
  return { x: at[0] + pt.offset[0], y: at[1] + pt.offset[1], w, h: pt.shape === 'sphere' ? w : h, r: pt.shape === 'sphere' || pt.shape === 'capsule' || (pt.shape === 'cylinder' && side) ? Math.min(w, h) / 2 : 0.01, turn: -pt.rotation[2] };
}

/** Side view (X right, Y up) drawn from the template's real geometry: zones, scene objects, and the agent. The agent fills the card; what lies far off is cut at the edge. */
export function templatePreview(t: TemplateInfo) {
  const p = built(t);
  const svg = sv('svg', { viewBox: '0 0 200 90', role: 'img', 'aria-label': `${t.name} side view` });
  const pts: [number, number][] = [];
  const agents = p.agents.map(a => { const fk = forwardKinematics(a); return { a, fk }; });
  for (const { a, fk } of agents) {
    for (const f of fk.values()) pts.push([f.p[0], f.p[1]]);
    for (const pt of a.parts) { const b = partShape(pt, fk.get(pt.jointId)!.p), r = Math.abs(Math.sin(b.turn * Math.PI / 180)), hw = (b.w * (1 - r) + b.h * r) / 2, hh = (b.h * (1 - r) + b.w * r) / 2; pts.push([b.x - hw, b.y - hh], [b.x + hw, b.y + hh]); }
  }
  if (!agents.length) for (const o of p.objects) if (o.type === 'mesh' || o.type === 'zone') { const w = worldTransform(p, o); pts.push([w.p[0], w.p[1]]); }
  if (!pts.length) pts.push([0, 0]);
  // room on both sides of the agent, so the ground it stands on and anything near it stay in view
  const lo = Math.min(...pts.map(q => q[0])), hi = Math.max(...pts.map(q => q[0])), low = Math.min(...pts.map(q => q[1])), top = Math.max(low + 0.15, ...pts.map(q => q[1]));
  const base = low > top - low ? low - (top - low) * 0.8 : 0; // one that hangs in the air is framed there, not from the ground up
  const s = Math.min(130 / (hi - lo || 1), 68 / (top - base)), X = (x: number) => 100 + (x - (lo + hi) / 2) * s, Y = (y: number) => 84 - (y - base) * s;
  svg.append(sv('line', { x1: 0, x2: 200, y1: Y(0), y2: Y(0), stroke: '#3a404a', 'stroke-width': 1 }));
  for (const o of p.objects) {
    if (o.type !== 'mesh' && o.type !== 'zone') continue;
    const w = worldTransform(p, o);
    let wx = w.s[0], hy = w.s[1];
    if (o.primitive) { wx *= o.primitive.size[0]; hy *= o.primitive.size[1]; }
    if (o.zone?.shape === 'polygon' || o.zone?.shape === 'polyline') { const xs = o.zone.points.map(q => q[0] + w.p[0]); wx = Math.max(...xs) - Math.min(...xs) || 0.2; hy = o.zone.height || 0.1; }
    if (o.mesh && !o.primitive && !o.zone) { const xs = o.mesh.V.map(v => v[0]), ys = o.mesh.V.map(v => v[1]); wx = (Math.max(...xs) - Math.min(...xs)) * w.s[0]; hy = (Math.max(...ys) - Math.min(...ys)) * w.s[1]; }
    const col = o.zone ? zoneColors[o.zone.role] : o.material.color;
    svg.append(sv('rect', { x: X(w.p[0] - wx / 2), y: Y(w.p[1] + hy / 2), width: Math.max(1, wx * s), height: Math.max(1, hy * s), fill: col, 'fill-opacity': o.zone ? 0.25 : 0.6, stroke: col, 'stroke-opacity': 0.8, rx: o.zone?.shape === 'sphere' ? 99 : 1 }));
  }
  // a goal beyond the edge is pointed at instead
  for (const o of p.objects) if (agents.length && o.zone && ['goal', 'finish'].includes(o.zone.role)) {
    const x = X(worldTransform(p, o).p[0]), d = x > 200 ? 1 : x < 0 ? -1 : 0, e = d > 0 ? 190 : 10;
    if (d) svg.append(sv('path', { d: `M${e - 3 * d},${Y(0) - 14}l${5 * d},5l${-5 * d},5`, fill: 'none', stroke: zoneColors[o.zone.role], 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }
  for (const { a, fk } of agents) {
    for (const pt of a.parts) {
      const b = partShape(pt, fk.get(pt.jointId)!.p);
      svg.append(sv('rect', { x: X(b.x - b.w / 2), y: Y(b.y + b.h / 2), width: b.w * s, height: b.h * s, rx: b.r * s, fill: pt.color, stroke: '#0b0d10', 'stroke-width': 1, transform: `rotate(${b.turn} ${X(b.x)} ${Y(b.y)})` }));
    }
    for (const j of a.joints) { if (!j.parentId || a.parts.some(pt => pt.jointId === j.id)) continue; const pa = fk.get(j.parentId)!.p, c = fk.get(j.id)!.p; svg.append(sv('line', { x1: X(pa[0]), y1: Y(pa[1]), x2: X(c[0]), y2: Y(c[1]), stroke: '#c9d1dc', 'stroke-width': 2, 'stroke-linecap': 'round' })); }
    for (const j of a.joints) { const c = fk.get(j.id)!.p; svg.append(sv('circle', { cx: X(c[0]), cy: Y(c[1]), r: j.parentId ? 2 : 3, fill: j.controlMode === 'ai' ? '#4c9aff' : j.controlMode === 'stiff' ? '#8a94a6' : j.controlMode === 'free' ? '#d0d6de' : '#e8c547' })); }
  }
  return svg;
}

export function newProjectWizard(pm: ProjectManager, initial = 'quadruped') {
  let sel = templateById(initial);
  const name = h('input', { type: 'text', value: sel.name, 'aria-label': 'Project name' });
  const desc = h('textarea', { rows: 2, 'aria-label': 'Description', placeholder: 'What should the agent learn?' });
  const seed = h('input', { type: 'number', value: '1', 'aria-label': 'Random seed' });
  const units = h('select', { 'aria-label': 'Units' }, h('option', { value: 'm' }, 'Meters'), h('option', { value: 'cm' }, 'Centimeters (display only)'));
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
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Units'), units),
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
    }, templatePreview(t), h('span', { class: 'tpl-name' }, t.name), h('span', { style: 'color:var(--text-2)' }, `${t.difficulty} · ${t.learns}`)));
  };
  const create = () => guard(() => {
    const n = name.value.trim() || sel.name;
    const p = sel.build(n);
    p.meta.description = desc.value.trim();
    const sd = parseInt(seed.value, 10); if (Number.isFinite(sd)) { p.settings.seed = sd; p.training.seed = sd; }
    p.settings.units = units.value as 'm' | 'cm';
    const f = parseInt(fps.value, 10); if (!(f >= 1 && f <= 240)) throw new Error('Frame rate must be between 1 and 240.'); p.animation.fps = f;
    if (algo.value) p.training.algorithm = algo.value as Algorithm;
    if (pop.value) { const v = parseInt(pop.value, 10); if (!(v >= 2)) throw new Error('Training cannot begin until a population size of at least 2 is set.'); p.training.populationSize = v; }
    if (ep.value) { const v = parseFloat(ep.value); if (!(v > 0)) throw new Error('Episode length must be positive.'); p.training.episodeSeconds = v; }
    if (sel.id !== 'blank') p.editor.checklist = Object.fromEntries(CHECKLIST.map(([k]) => [k, false]));
    pm.confirmDiscard().then(ok => { if (!ok) return; m.close(); pm.load(p, 'new'); toast(`Created “${n}”. Follow the hints above the tools to get started.`, 'success'); });
    return false;
  });
  renderGrid(); renderDetail();
  const m = modal('New experiment', [h('div', { class: 'wizard' }, grid, detail)], [{ label: 'Cancel' }, { label: 'Create project', cls: 'primary', onClick: () => { create(); return false; } }], { wide: true });
}

export class Home {
  readonly el = h('div', { class: 'home' });
  constructor(private pm: ProjectManager, private startTour: () => void) {}
  async render() {
    clear(this.el);
    const recent = h('div', { class: 'proj-list' }, h('div', { class: 'empty' }, 'Loading…'));
    this.el.append(
      h('h1', {}, 'Nthgen Lab'),
      h('p', { class: 'sub' }, 'Build a creature or machine, give it senses and goals, and watch it learn by evolution, all in your browser. Projects are kept in this browser, on this computer: press Save to keep your work.'),
      h('div', { class: 'btn-row', style: 'margin-bottom:18px' },
        btn('New experiment…', () => newProjectWizard(this.pm), { icon: 'plus', cls: 'primary' }),
        btn('Open…', () => this.pm.browser(), { icon: 'open' }),
        btn('Import file…', () => this.pm.importFile(), { icon: 'upload' }),
        btn('Take the tour', this.startTour, { icon: 'help' }),
        store.project.agents.length || store.project.objects.length ? btn(`Continue “${store.project.meta.name}”`, () => store.setMode('build'), { icon: 'play' }) : null),
      h('div', { class: 'home-grid' },
        h('div', {}, h('h3', {}, 'Start from a template'), h('div', { class: 'tpl-grid' }, TEMPLATES.map(t => h('button', { class: 'tpl', onclick: () => newProjectWizard(this.pm, t.id) }, templatePreview(t), h('span', { class: 'tpl-name' }, t.name), h('span', { style: 'color:var(--text-2)' }, `${t.difficulty} · ${t.learns}`))))),
        h('div', {}, h('h3', {}, 'Recent projects'), recent)));
    const list = await listProjects();
    recent.replaceChildren(...(list.length ? list.slice(0, 12).map(s => h('div', { class: 'proj-item' }, icon('folder', 16),
      h('div', { class: 'nm', role: 'button', tabIndex: 0, onclick: () => this.open(s.id), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') this.open(s.id); } }, h('strong', {}, s.name), h('span', {}, `${s.template || 'custom'} · ${s.runs} run(s) · ${new Date(s.modified).toLocaleString()}`)))) : [h('div', { class: 'empty' }, 'No saved projects yet. Pick a template to begin.')]),
      list.length > 12 ? btn('Show all…', () => this.pm.browser(), { cls: 'small' }) : '');
  }
  private async open(id: string) {
    if (id === store.project.id) { store.setMode('build'); return; }
    if (!(await this.pm.confirmDiscard())) return;
    try { this.pm.load(await loadProject(id)); } catch (e) { toast((e as Error).message, 'error'); }
  }
}
