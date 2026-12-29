// Edit-mode operations on the mesh being edited (store.meshSel). Each is one undo step.
import { store } from '../app/Store';
import * as M from '../geometry/MeshData';
import { objectOf } from '../app/Ops';
import { toast } from '../ui/dom';

export const meshParams = { extrude: 0.5, inset: 0.25, spinSteps: 12, spinAngle: 360, spinAxis: 1 as 0 | 1 | 2 };

export const MAX_SPIN = 360;

export function enterEditMode() {
  const s = store.active;
  const o = s?.kind === 'object' ? objectOf(s.id) : null;
  if (!o || o.type !== 'mesh' || !o.mesh) throw new Error('This operation requires an active mesh. Select a mesh object first.');
  if (o.locked) throw new Error('This object is locked. Unlock it in the Scene panel to edit it.');
  if (store.mode !== 'build') store.setMode('build');
  store.meshSel = { objectId: o.id, mode: store.meshSel?.mode ?? 'vertex', verts: new Set() };
  store.emit('meshsel');
}
export function exitEditMode() { store.meshSel = null; store.emit('meshsel'); }
export function toggleEditMode() { if (store.meshSel) exitEditMode(); else enterEditMode(); }
export function setSelectMode(m: 'vertex' | 'edge' | 'face') { if (!store.meshSel) enterEditMode(); store.meshSel!.mode = m; store.emit('meshsel'); }

function edit(label: string, fn: (m: import('../model/types').MeshData, sel: number[]) => number[] | void) {
  const ms = store.meshSel;
  if (!ms) throw new Error('This operation requires an active mesh in edit mode (select a mesh and press Tab).');
  const o = objectOf(ms.objectId)!;
  store.commit(label, () => {
    o.primitive = undefined; // edited primitives become custom meshes
    const m = o.mesh!, before = m.V.length, out = fn(m, [...ms.verts]);
    if (m.V.length < Math.min(2, before)) throw new M.MeshError(`That would leave nothing of “${o.name}”. To remove the whole object, press Tab to finish editing, then Delete.`);
    if (out) ms.verts = new Set(out);
    ms.verts = new Set([...ms.verts].filter(i => i < o.mesh!.V.length));
  });
  const issues = M.validate(o.mesh!);
  if (issues.length) toast(issues[0], 'warn');
  store.emit('meshsel');
}

const need = (sel: number[], n: number, what: string) => { if (sel.length < n) throw new M.MeshError(what); };

export const ops: Record<string, { label: string; keys?: string; help: string; run: () => void }> = {
  selectAll: { label: 'Select all', keys: 'A', help: 'Select every point (press again to deselect).', run: () => { const ms = store.meshSel!; const o = objectOf(ms.objectId)!; ms.verts = ms.verts.size === o.mesh!.V.length ? new Set() : new Set(o.mesh!.V.map((_, i) => i)); store.emit('meshsel'); } },
  selectLinked: { label: 'Select linked', keys: 'L', help: 'Grow the selection to all connected geometry.', run: () => { const ms = store.meshSel!; const o = objectOf(ms.objectId)!; ms.verts = new Set(M.selectLinked(o.mesh!, [...ms.verts])); store.emit('meshsel'); } },
  invert: { label: 'Invert', keys: 'Ctrl+I', help: 'Invert the selection.', run: () => { const ms = store.meshSel!; const o = objectOf(ms.objectId)!; ms.verts = new Set(o.mesh!.V.map((_, i) => i).filter(i => !ms.verts.has(i))); store.emit('meshsel'); } },
  extrude: { label: 'Extrude', keys: 'E', help: 'Pull the selection out along its normal by the extrude distance.', run: () => edit('Extrude', (m, s) => M.extrude(m, s, meshParams.extrude)) },
  inset: { label: 'Inset', keys: 'I', help: 'Create a smaller face inside each selected face.', run: () => edit('Inset', (m, s) => M.inset(m, s, meshParams.inset)) },
  fill: { label: 'Fill', keys: 'F', help: 'Make a face from a closed loop of selected points.', run: () => edit('Fill', (m, s) => { const fi = M.fill(m, s); return m.F[fi]; }) },
  connect: { label: 'Connect', keys: 'J', help: 'Connect two selected points with an edge (splits a face they share).', run: () => edit('Connect', (m, s) => { need(s, 2, 'Select exactly two points to connect.'); M.connect(m, s[0], s[1]); return s; }) },
  subdivide: { label: 'Subdivide', help: 'Split selected faces (or all faces if none are selected) into smaller faces.', run: () => edit('Subdivide', (m, s) => { M.subdivide(m, s.length ? s : null); }) },
  merge: { label: 'Merge', keys: 'M', help: 'Merge the selected points into one at their center.', run: () => edit('Merge', (m, s) => { M.merge(m, s); return []; }) },
  mergeDist: { label: 'Merge by distance', help: 'Weld points closer than 1 mm.', run: () => edit('Merge by distance', m => { M.mergeByDistance(m, 0.001); return []; }) },
  delete: { label: 'Delete', keys: 'X / Delete', help: 'Delete selected points and the faces that use them.', run: () => edit('Delete geometry', (m, s) => { need(s, 1, 'Select geometry to delete.'); M.deleteVerts(m, s); return []; }) },
  deleteFaces: { label: 'Delete faces', help: 'Delete selected faces only, keeping their outline.', run: () => edit('Delete faces', (m, s) => { const f = M.facesInside(m, s); if (!f.length) throw new M.MeshError('Select whole faces to delete them.'); M.deleteFaces(m, f); return []; }) },
  dissolve: { label: 'Dissolve', help: 'Remove points and join the faces around them.', run: () => edit('Dissolve', (m, s) => { need(s, 1, 'Select points to dissolve.'); M.dissolve(m, s); return []; }) },
  mirrorX: { label: 'Mirror X', help: 'Mirror the mesh across its local X = 0 plane and weld the seam.', run: () => edit('Mirror', m => { M.mirror(m, 0); }) },
  mirrorY: { label: 'Mirror Y', help: 'Mirror across local Y = 0.', run: () => edit('Mirror', m => { M.mirror(m, 1); }) },
  mirrorZ: { label: 'Mirror Z', help: 'Mirror across local Z = 0.', run: () => edit('Mirror', m => { M.mirror(m, 2); }) },
  spin: { label: 'Spin', help: 'Revolve the selected profile around the chosen local axis.', run: () => edit('Spin', (m, s) => { M.spin(m, s, meshParams.spinAxis, Math.min(MAX_SPIN, Math.max(3, meshParams.spinSteps)), meshParams.spinAngle); }) },
  flip: { label: 'Flip normals', help: 'Reverse the facing of selected faces (or all).', run: () => edit('Flip normals', (m, s) => { const f = M.facesInside(m, s); M.flip(m, f.length ? f : undefined); }) },
  recalc: { label: 'Recalculate normals', help: 'Make all faces point outward consistently.', run: () => edit('Recalculate normals', m => { M.orient(m); }) },
};
