import { describe, it, expect } from 'vitest';
import { dockFor, entryItems, PRECISE, TOOLS } from '../src/ui/dock';
import type { AppMode } from '../src/model/types';

const MODES: AppMode[] = ['project', 'build', 'rig', 'animate', 'experiment', 'train', 'analyze'];
// what the full-length toolbar offered before tools became contextual; mesh.toggle now lives in the inspector and right-click menu
const OLD_TOOLBAR = ['tool.select', 'tool.boxselect', 'tool.move', 'tool.rotate', 'tool.scale', 'tool.measure', 'add.cube', 'add.sphere', 'add.cylinder', 'add.cone', 'add.capsule', 'add.plane', 'add.obj',
  'tool.points', 'tool.lines', 'tool.polygon', 'tool.freehand', 'tool.objective', 'tool.joint', 'add.agent', 'add.sensor', 'add.emitter', 'add.light', 'add.camera'];
const all = (m: AppMode, active: string | null = null) => dockFor(m, active).flatMap(entryItems);

describe('dock', () => {
  it('still reaches every tool the old toolbar had', () => {
    const reachable = new Set(MODES.flatMap(m => all(m)));
    expect(OLD_TOOLBAR.filter(c => !reachable.has(c))).toEqual([]);
  });
  it('stays small, and is empty where there is no 3D view', () => {
    for (const m of MODES) expect(dockFor(m, null).length).toBeLessThanOrEqual(7);
    expect(dockFor('project', null)).toEqual([]); expect(dockFor('analyze', null)).toEqual([]);
  });
  it('shows a tool picked by shortcut in a mode that does not list it, once', () => {
    expect(all('train')).not.toContain('tool.lines');
    expect(all('train', 'tool.lines').filter(c => c === 'tool.lines')).toHaveLength(1);
    expect(dockFor('build', 'tool.lines')).toEqual(dockFor('build', null));
  });
  it('leaves out on a phone what needs a precise pointer, and says so where it would be', () => {
    const phone = (m: AppMode) => dockFor(m, null, true);
    for (const m of MODES) { expect(phone(m).length).toBeLessThanOrEqual(7); for (const c of phone(m).flatMap(entryItems)) { expect(PRECISE).not.toContain(c.replace('tool.', '')); expect(TOOLS[c], c).toBeDefined(); } }
    for (const m of ['build', 'rig', 'experiment'] as const) expect(phone(m).filter(e => typeof e === 'object' && 'note' in e && /larger screen/.test(e.note ?? ''))).toHaveLength(1);
    expect(PRECISE.filter(t => !TOOLS['tool.' + t])).toEqual([]);
  });
  it('describes every tool it offers', () => {
    for (const m of MODES) for (const c of all(m)) expect(TOOLS[c], c).toBeDefined();
  });
});
