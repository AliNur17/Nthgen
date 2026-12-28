// Save / Save As / Open / Rename / Duplicate / Delete / Export / Import / recovery / unsaved-change guard.
import { store } from './Store';
import { h, modal, toast, confirmDialog, promptDialog, btn, icon, guard } from '../ui/dom';
import { saveProject, loadProject, deleteProject, listProjects, writeRecovery, readRecovery, isStaleRecovery, clearRecovery, downloadText, pickFile } from '../persistence/ProjectStorage';
import { serialize, deserialize } from '../persistence/Serializer';
import { uid } from '../model/defaults';
import type { Project } from '../model/types';

const LAST = 'nthgen.last';
const slug = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'project';

export const CHECKLIST: [string, string][] = [
  ['agent', 'Select or create an agent'], ['objective', 'Create or select an objective'], ['preview', 'Run a preview'],
  ['changeObject', 'Move or change an object'], ['reward', 'Adjust a reward'], ['training', 'Train one generation'],
];

export class ProjectManager {
  saving = false;
  onBeforeLoad: () => void = () => {};
  onLoaded: () => void = () => {};
  onBeforeSave: () => void = () => {};
  constructor() {
    let t = 0;
    store.on('project', () => { clearTimeout(t); t = window.setTimeout(() => { if (store.dirty && store.prefs.autosave) writeRecovery(store.project); }, 1500); });
    window.addEventListener('beforeunload', e => { if (store.dirty) { writeRecovery(store.project); e.preventDefault(); e.returnValue = ''; } });
  }

  /** Ask before discarding unsaved work. Resolves true when it is OK to continue. */
  async confirmDiscard(): Promise<boolean> {
    if (!store.dirty) return true;
    return new Promise(res => {
      let choice: 'cancel' | 'discard' | 'save' = 'cancel';
      modal('Unsaved changes', [h('p', {}, `“${store.project.meta.name}” has unsaved changes.`)], [
        { label: 'Cancel' },
        { label: 'Discard changes', cls: 'danger', onClick: () => { choice = 'discard'; clearRecovery(); } },
        { label: 'Save', cls: 'primary', onClick: () => { choice = 'save'; } },
      ], { onClose: () => { if (choice === 'save') this.save().then(res); else res(choice === 'discard'); } });
    });
  }

  load(p: Project, fresh = false) {
    this.onBeforeLoad();
    store.load(p);
    store.mode = 'project'; store.setMode(p.editor.mode === 'project' ? 'build' : p.editor.mode);
    localStorage.setItem(LAST, p.id);
    if (fresh) store.dirty = true;
    this.onLoaded();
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
      await saveProject(store.project);
      store.markSaved(); clearRecovery();
      localStorage.setItem(LAST, store.project.id);
      toast('Project saved.', 'success', 1800);
      return true;
    } catch (e) {
      toast(`The project could not be saved: ${(e as Error).message}. Use Export to download a copy so no work is lost.`, 'error', 10000);
      return false;
    } finally { this.saving = false; }
  }

  async saveAs() {
    const name = await promptDialog('Save as', 'New project name', store.project.meta.name + ' copy');
    if (!name) return;
    const p: Project = { ...structuredClone(store.project), id: uid() };
    p.meta = { ...p.meta, name, created: Date.now() };
    store.load(p); store.dirty = true;
    await this.save();
  }

  async rename() {
    const name = await promptDialog('Rename project', 'Name', store.project.meta.name);
    if (name) store.commit('Rename project', p => { p.meta.name = name; });
  }

  exportFile() { downloadText(`${slug(store.project.meta.name)}.nthgen.json`, JSON.stringify(JSON.parse(serialize(store.project)), null, 1)); toast('Exported project file.', 'success', 1800); }

  async importFile() {
    const text = await pickFile('.json,.nthgen,application/json');
    if (text === null) return;
    let p: Project;
    try { p = deserialize(text); }
    catch (e) { toast(`This file could not be imported: ${(e as Error).message}`, 'error', 8000); return; }
    if (!(await this.confirmDiscard())) return;
    p.id = uid(); // never overwrite a stored project on import
    this.load(p, true);
    toast(`Imported “${p.meta.name}”. Save to keep it in this browser.`, 'success');
  }

  async openLast(): Promise<boolean> {
    const id = localStorage.getItem(LAST);
    if (!id) return false;
    try { this.load(await loadProject(id)); return true; } catch { return false; }
  }

  /** Offer the recovery copy if it is newer than what is stored. */
  async offerRecovery() {
    const r = readRecovery();
    if (!r) return false;
    const list = await listProjects();
    if (isStaleRecovery(r, list.find(x => x.id === r.id)?.modified)) { clearRecovery(); return false; }
    return new Promise<boolean>(res => {
      let ok = false;
      modal('Recover unsaved work?', [h('p', {}, `Nthgen Lab found unsaved changes to “${r.meta.name}” from ${new Date(r.meta.modified || Date.now()).toLocaleString()}. They were probably left when the page closed unexpectedly.`)], [
        { label: 'Discard', cls: 'danger', onClick: () => { clearRecovery(); } },
        { label: 'Recover', cls: 'primary', onClick: () => { ok = true; this.load(r, true); toast('Recovered. Save to keep these changes.', 'success'); } },
      ], { onClose: () => res(ok), mustChoose: true }); // there is one recovery slot and the next edit overwrites it, so closing without an answer would lose the work
    });
  }

  async browser() {
    const list = h('div', { class: 'proj-list' });
    const m = modal('Open project', [h('div', { class: 'btn-row', style: 'margin-bottom:10px' }, btn('Import file…', () => { m.close(); guard(() => this.importFile()); }, { icon: 'upload', cls: 'small' })), list], [{ label: 'Close' }], { wide: true });
    const refresh = async () => {
      const ps = await listProjects();
      list.replaceChildren(...(ps.length ? ps.map(s => h('div', { class: 'proj-item' },
        icon('folder', 16),
        h('div', { class: 'nm', tabIndex: 0, role: 'button', onclick: () => open(s.id), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') open(s.id); } }, h('strong', {}, s.name, s.id === store.project.id ? ' (open)' : ''), h('span', {}, `${s.template || 'custom'} · ${s.runs} saved run(s) · modified ${new Date(s.modified).toLocaleString()}`)),
        btn('', () => duplicate(s.id), { icon: 'copy', iconOnly: true, cls: 'small', title: 'Duplicate' }),
        btn('', () => exportOne(s.id), { icon: 'download', iconOnly: true, cls: 'small', title: 'Export' }),
        btn('', () => del(s.id, s.name), { icon: 'trash', iconOnly: true, cls: 'small danger', title: 'Delete' }),
      )) : [h('div', { class: 'empty' }, 'No saved projects in this browser yet.')]));
    };
    const open = async (id: string) => {
      if (!(await this.confirmDiscard())) return;
      try { this.load(await loadProject(id)); m.close(); } catch (e) { toast((e as Error).message, 'error'); }
    };
    const duplicate = async (id: string) => {
      try { const p = await loadProject(id); p.id = uid(); p.meta.name += ' copy'; p.meta.created = Date.now(); await saveProject(p); toast(`Duplicated as “${p.meta.name}”.`, 'success'); refresh(); } catch (e) { toast((e as Error).message, 'error'); }
    };
    const exportOne = async (id: string) => { try { const p = await loadProject(id); downloadText(`${slug(p.meta.name)}.nthgen.json`, serialize(p)); } catch (e) { toast((e as Error).message, 'error'); } };
    const del = async (id: string, name: string) => {
      if (!(await confirmDialog('Delete project', `Permanently delete “${name}” from this browser? This cannot be undone. Export it first if you may need it.`))) return;
      await deleteProject(id);
      if (id === store.project.id) store.dirty = true; // the open copy still exists in memory; saving re-creates it
      toast(`Deleted “${name}”.`, 'info'); refresh();
    };
    refresh();
  }
}
