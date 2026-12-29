// The library of own objects and agents: keeping the selection, and picking something to insert.
import type { Project, Vec3 } from '../model/types';
import { store } from '../app/Store';
import * as Ops from '../app/Ops';
import { posed } from '../scene/Arrange';
import { migrate } from '../persistence/Serializer';
import { dropFromLibrary, keepInLibrary, listLibrary, pack, type LibraryItem } from '../persistence/Library';
import { btn, clear, confirmDialog, guard, h, modal, promptDialog, toast } from './dom';

const picked = () => ({ objects: store.selection.filter(s => s.kind === 'object').map(s => s.id), agents: store.selection.filter(s => s.kind === 'agent').map(s => s.id) });
export const canKeep = () => { const { objects, agents } = picked(); return objects.length + agents.length > 0; };

export async function saveToLibrary() {
  const { objects, agents } = picked(); if (!canKeep()) return;
  const last = store.active, name = await promptDialog('Save to library', 'Name', (last?.kind === 'agent' ? Ops.agentOf(last.id) : Ops.objectOf(last?.id))?.name ?? 'My object'); if (!name) return;
  try { const it = await keepInLibrary(pack(posed(store.project, store.frame), objects, agents, name)); toast(`“${it.name}” is in the library (${it.what}). Add → From library… puts a copy into any project in this browser.`, 'success'); }
  catch (e) { toast(`It could not be kept in the library: ${(e as Error).message}.`, 'error'); }
}

export async function openLibrary(draw: (p: Project, w: number, h: number) => HTMLCanvasElement, at: () => Vec3) {
  let items: LibraryItem[]; try { items = await listLibrary(); } catch (e) { toast(`The library cannot be read: ${(e as Error).message}.`, 'error'); return; }
  const grid = h('div', { class: 'tpl-grid lib-grid' });
  const card = (it: LibraryItem) => {
    let pic: HTMLElement; try { pic = draw(migrate(JSON.parse(it.project)), 380, 220); pic.setAttribute('aria-hidden', 'true'); } catch { pic = h('div', { class: 'no-pic' }, 'No picture'); }
    return h('div', { class: 'lib-item' },
      h('button', { class: 'tpl', title: `Add a copy of “${it.name}” to the scene`, onclick: () => { m.close(); guard(() => { Ops.insertFrom(it, at()); toast(`Added a copy of “${it.name}”.`, 'success'); }); } }, pic, h('b', {}, it.name), h('span', { class: 'lib-what' }, it.what)),
      btn('', async () => { if (!(await confirmDialog('Remove from library', `Remove “${it.name}” from the library? Copies in your projects stay.`, 'Remove'))) return; try { await dropFromLibrary(it.id); items = items.filter(x => x !== it); render(); } catch (e) { toast(`It could not be removed: ${(e as Error).message}.`, 'error'); } }, { icon: 'trash', iconOnly: true, cls: 'ghost small', title: `Remove “${it.name}” from the library` }));
  };
  const render = () => { clear(grid); if (items.length) grid.append(...items.map(card)); else grid.append(h('p', { class: 'empty' }, 'Nothing is in the library yet. Right-click an object or an agent in the scene and choose “Save to library…”.')); };
  const m = modal('Library', [h('p', { class: 'help-text' }, 'Your own objects and agents, kept in this browser. Choosing one adds a copy.'), grid], [{ label: 'Close' }], { wide: true });
  render();
}
