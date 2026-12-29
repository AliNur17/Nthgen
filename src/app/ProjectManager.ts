// Save / Save As / Open / Rename / Duplicate / Delete / Export / Import / recovery / unsaved-change guard.
import { store } from './Store';
import { h, modal, toast, confirmDialog, promptDialog, btn, icon, guard, patch } from '../ui/dom';
import { saveProject, loadProject, deleteProject, duplicateProject, listProjects, writeRecovery, leftRecoveries, dropRecovery, holdTab, ChangedElsewhere, downloadText, pickFile, type Loaded, type RecoveryCopy } from '../persistence/ProjectStorage';
import { copyRuns, deleteRuns, forgetDeleted, gatherRuns, keepLoose, withCopies } from '../persistence/RunStorage';
import { forgetDeletedRuns } from './Runs';
import { local, session } from '../util/storage';
import { serialize, deserialize } from '../persistence/Serializer';
import { uid } from '../model/defaults';
import type { AppMode, Project } from '../model/types';

const LAST = 'nthgen.last';
const slug = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'project';

export const CHECKLIST: [string, string][] = [
  ['agent', 'Select or create an agent'], ['objective', 'Create or select an objective'], ['preview', 'Run a preview'],
  ['changeObject', 'Move or change an object'], ['reward', 'Adjust a reward'], ['training', 'Train one generation'],
];

export class ProjectManager {
  saving = false;
  onBeforeLoad: () => void = () => {};
  onLoaded: (fresh: boolean) => void = () => {};
  onBeforeSave: () => void = () => {};
  /** Draws a project into a small picture. */
  draw: (p: Project, w: number, h: number) => HTMLCanvasElement = () => document.createElement('canvas');
  /** What closing this project would lose of its training, and how to keep it, in words; empty when nothing. */
  unsavedTraining: () => string = () => '';
  private told = '';
  constructor() {
    holdTab();
    let t = 0;
    store.on('project', () => { clearTimeout(t); t = window.setTimeout(() => { if (store.dirty && store.prefs.autosave) this.keepCopy(); }, 1500); });
    window.addEventListener('beforeunload', e => {
      if (store.dirty) writeRecovery(store.project, store.savedAt);
      if (store.dirty || this.unsavedTraining()) { e.preventDefault(); e.returnValue = ''; }
    });
  }
  /** Write the recovery copy, and say once when it is not complete. */
  private keepCopy() {
    const fit = writeRecovery(store.project, store.savedAt);
    if (fit !== 'all' && fit !== this.told) toast(fit === 'noRuns' ? 'This browser’s storage is nearly full, so the recovery copy leaves out your saved runs. Save the project to keep them.' : 'No recovery copy could be written: this browser’s storage is full or blocked. Save often, or export the project.', 'warn', 9000);
    this.told = fit;
  }

  /** Ask before discarding unsaved work. Resolves true when it is OK to continue. */
  async confirmDiscard(): Promise<boolean> {
    const dirty = store.dirty, training = this.unsavedTraining();
    if (!dirty && !training) return true;
    return new Promise(res => {
      let choice: 'cancel' | 'discard' | 'save' = 'cancel';
      modal(dirty ? 'Unsaved changes' : 'Unsaved training', [dirty ? h('p', {}, `“${store.project.meta.name}” has unsaved changes.`) : null, training ? h('p', {}, training) : null], [
        { label: 'Cancel' },
        { label: dirty ? 'Discard changes' : 'Discard results', cls: 'danger', onClick: () => { choice = 'discard'; dropRecovery(); if (store.savedAt === undefined) deleteRuns(store.project.id).catch(() => { /* nothing refers to them */ }); } },
        ...(dirty ? [{ label: 'Save', cls: 'primary', onClick: () => { choice = 'save' as const; } }] : []),
      ], { onClose: () => { if (choice === 'save') this.save().then(res); else res(choice === 'discard'); } });
    });
  }

  /** Open a project: as it is stored, new and not saved yet, or the untouched sample, which is not anybody's work. */
  load(p: Project, as: 'stored' | 'new' | 'sample' = 'stored', base = as === 'stored' ? p.meta.modified : undefined) {
    this.onBeforeLoad();
    store.load(p); forgetDeletedRuns();
    store.savedAt = base;
    store.mode = 'project'; store.setMode(p.editor.mode === 'project' ? 'build' : p.editor.mode);
    if (as === 'stored') local.set(LAST, p.id);
    if (as === 'new') store.dirty = true;
    this.onLoaded(as !== 'stored');
    store.emit('saved');
  }

  async save(): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    // fields apply their value when they lose focus: Ctrl+S while typing must include what is in the field
    const field = document.activeElement as HTMLElement | null;
    field?.blur(); field?.focus();
    this.onBeforeSave();
    try {
      await keepLoose(store.project); // runs of older versions, or of an imported file: once they are safe there, the project is stored without them
      for (let replace = false; ;) {
        const p = store.project, rev = store.rev;
        try { store.savedAt = p.meta.modified = await saveProject(p, store.savedAt, replace); store.markSaved(rev); break; }
        catch (e) {
          if (!(e instanceof ChangedElsewhere)) throw e;
          const choice = await this.askConflict(e.at);
          if (choice === 'cancel') return false;
          if (choice === 'copy') await this.becomeCopy(store.project.meta.name + ' copy'); else replace = true;
        }
      }
      if (!store.dirty) dropRecovery();
      local.set(LAST, store.project.id);
      toast('Project saved.', 'success', 1800);
      return true;
    } catch (e) {
      toast(`The project could not be saved: ${(e as Error).message}. Use Export to download a copy so no work is lost.`, 'error', 10000);
      return false;
    } finally { this.saving = false; }
  }

  private askConflict(at: number): Promise<'cancel' | 'copy' | 'replace'> {
    return new Promise(res => {
      let choice: 'cancel' | 'copy' | 'replace' = 'cancel';
      modal('Changed in another tab', [h('p', {}, `“${store.project.meta.name}” was saved somewhere else at ${new Date(at).toLocaleString()}, after you opened it here. Saving now would replace that version.`)], [
        { label: 'Cancel' },
        { label: 'Replace that version', cls: 'danger', onClick: () => { choice = 'replace'; } },
        { label: 'Save as a copy', cls: 'primary', onClick: () => { choice = 'copy'; } },
      ], { onClose: () => res(choice) });
    });
  }
  /** Go on with the open project under a new identity. */
  private async becomeCopy(name: string) {
    const from = store.project.id, id = uid(), stored = store.savedAt !== undefined;
    await copyRuns(from, id);
    if (!stored) await deleteRuns(from).catch(() => { /* nothing refers to them */ });
    const p: Project = { ...structuredClone(store.project), id };
    p.meta = { ...p.meta, name, created: Date.now() };
    store.load(p); store.dirty = true; store.savedAt = undefined;
  }

  async saveAs() {
    const name = await promptDialog('Save as', 'New project name', store.project.meta.name + ' copy');
    if (!name) return;
    await this.becomeCopy(name);
    await this.save();
  }

  async rename() {
    const name = await promptDialog('Rename project', 'Name', store.project.meta.name);
    if (name) store.commit('Rename project', p => { p.meta.name = name; });
  }

  async exportFile() { const p = await withCopies(store.project); downloadText(`${slug(p.meta.name)}.nthgen.json`, JSON.stringify(p, null, 1)); toast('Exported project file.', 'success', 1800); }

  async importFile() {
    const text = await pickFile('.json,.nthgen,application/json');
    if (text === null) return;
    const repairs: string[] = [];
    let p: Project;
    try { p = deserialize(text, repairs); }
    catch (e) { toast(`This file could not be imported: ${(e as Error).message}`, 'error', 8000); return; }
    if (!(await this.confirmDiscard())) return;
    p.id = uid(); // never overwrite a stored project on import
    const names = new Set((await listProjects()).map(x => x.name)), name = p.meta.name;
    for (let n = 2; names.has(p.meta.name); n++) p.meta.name = `${name} (${n})`;
    this.load(p, 'new');
    toast(`Imported “${p.meta.name}”. Save to keep it in this browser.`, 'success');
    this.tellRepairs(repairs);
  }

  /** Open a stored project. False when it could not be opened; the reason has then been shown. */
  async openStored(id: string): Promise<boolean> {
    const repairs: string[] = [], info: Partial<Loaded> = { repairs };
    try { this.load(await loadProject(id, info)); } catch (e) { toast((e as Error).message, 'error'); return false; }
    forgetDeleted(id, info.withProject ?? []);
    if (info.runsFailed) toast('The saved training runs of this project could not be read. They are not deleted: reload the page to try again.', 'warn', 9000);
    if (repairs.length) store.markUnsaved();
    this.tellRepairs(repairs);
    return true;
  }
  private tellRepairs(repairs: string[]) {
    if (!repairs.length) return;
    const shown = repairs.slice(0, 12), more = repairs.length - shown.length;
    modal('Project repaired', [
      h('p', {}, `Parts of “${store.project.meta.name}” were damaged. They were set to usable values, or left out where that was not possible. Save to keep the repaired version.`),
      h('ul', { class: 'repairs' }, shown.map(r => h('li', {}, r)), more ? h('li', {}, `and ${more} more`) : null),
    ], [{ label: 'OK', cls: 'primary' }]);
  }

  async openLast(): Promise<boolean> {
    const id = local.get(LAST);
    if (!id || !(await listProjects()).some(x => x.id === id)) return false; // deleted since: nothing to report
    const mode = session.get('nthgen.mode') as AppMode | null, ok = await this.openStored(id);
    if (ok && mode) store.setMode(mode); // a reload stays where you were
    return ok;
  }

  /** Offer what earlier tabs left unsaved, newest first, until one is recovered. The rest is offered next time. */
  async offerRecovery() {
    const copies = await leftRecoveries();
    if (!copies.length) return false;
    const stored = await listProjects();
    for (const c of copies) if (await this.askRecovery(c, stored.find(x => x.id === c.project.id)?.modified)) { await this.recover(c); return true; }
    return false;
  }
  private askRecovery(c: RecoveryCopy, saved = 0): Promise<boolean> {
    return new Promise(res => {
      let ok = false;
      modal('Recover unsaved work?', [
        h('p', {}, `Nthgen Lab found unsaved changes to “${c.project.meta.name}” from ${new Date(c.at).toLocaleString()}. They were probably left when the page closed unexpectedly.`),
        saved > c.at ? h('p', {}, `The project was saved again later, at ${new Date(saved).toLocaleString()}. Recovering does not replace that version.`) : null,
      ], [
        { label: 'Discard', cls: 'danger', onClick: () => { dropRecovery(c.key); if (!saved) deleteRuns(c.project.id).catch(() => { /* nothing refers to them */ }); } },
        { label: 'Recover', cls: 'primary', onClick: () => { ok = true; } },
      ], { onClose: () => res(ok), mustChoose: true }); // work is only thrown away by an answer, never by closing the question
    });
  }
  private async recover(c: RecoveryCopy) {
    let missing = false;
    if (c.noRuns) try { c.project.runs = (await loadProject(c.project.id)).runs; } catch { missing = true; }
    c.project.runs = (await gatherRuns(c.project.id, c.project.runs)).runs;
    this.load(c.project, 'new', c.base);
    this.tellRepairs(c.repairs);
    dropRecovery(c.key); this.keepCopy(); // moves the copy to this tab; there may not be room for both at once
    toast(missing ? 'Recovered, but its saved runs had not fitted into the recovery copy and are gone. Save to keep the rest.' : 'Recovered. Save to keep these changes.', missing ? 'warn' : 'success', missing ? 9000 : undefined);
  }

  async browser() {
    const list = h('div', { class: 'proj-list' });
    const m = modal('Open project', [h('div', { class: 'btn-row', style: 'margin-bottom:10px' }, btn('Import file…', () => { m.close(); guard(() => this.importFile()); }, { icon: 'upload', cls: 'small' })), list], [{ label: 'Close' }], { wide: true });
    const refresh = async () => {
      const ps = await listProjects();
      patch(list, ...(ps.length ? ps.map(s => h('div', { class: 'proj-item', 'data-key': s.id },
        icon('folder', 16),
        h('div', { class: 'nm', tabIndex: 0, role: 'button', onclick: () => open(s.id), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') open(s.id); } }, h('strong', {}, s.name, s.id === store.project.id ? ' (open)' : ''), h('span', {}, `${s.template || 'custom'} · ${s.runs} saved run${s.runs === 1 ? '' : 's'} · modified ${new Date(s.modified).toLocaleString()}`)),
        btn('', () => duplicate(s.id), { icon: 'copy', iconOnly: true, cls: 'small', title: 'Duplicate' }),
        btn('', () => exportOne(s.id), { icon: 'download', iconOnly: true, cls: 'small', title: 'Export' }),
        btn('', () => del(s.id, s.name, s.runs), { icon: 'trash', iconOnly: true, cls: 'small danger', title: 'Delete' }),
      )) : [h('div', { class: 'empty' }, 'No saved projects in this browser yet.')]));
    };
    const open = async (id: string) => {
      if (!(await this.confirmDiscard())) return;
      m.close(); if (!(await this.openStored(id))) this.browser();
    };
    const duplicate = async (id: string) => {
      try { const p = await duplicateProject(id); toast(`Duplicated as “${p.meta.name}”.`, 'success'); refresh(); } catch (e) { toast((e as Error).message, 'error'); }
    };
    const exportOne = async (id: string) => { try { const p = await withCopies(await loadProject(id)); downloadText(`${slug(p.meta.name)}.nthgen.json`, serialize(p)); } catch (e) { toast((e as Error).message, 'error'); } };
    const del = async (id: string, name: string, runs: number) => {
      if (!(await confirmDialog('Delete project', `Permanently delete “${name}”${runs ? ` and its ${runs} saved training run${runs === 1 ? '' : 's'}` : ''} from this browser? This cannot be undone. Export it first if you may need it.`))) return;
      if (id === store.project.id) store.project.runs = (await withCopies(store.project)).runs;
      try { await deleteProject(id); } catch (e) { toast(`“${name}” could not be deleted: ${(e as Error).message}.`, 'error'); return; }
      if (id === store.project.id) { store.savedAt = undefined; store.markUnsaved(); this.keepCopy(); } // the open copy exists only in memory now; saving re-creates it
      toast(`Deleted “${name}”.`, 'info'); refresh();
    };
    refresh();
  }
}
