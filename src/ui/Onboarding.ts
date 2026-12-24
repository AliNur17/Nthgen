// Short guided tour over the real interface. Skippable; reopen from Help.
import { h, btn } from './dom';
import { store } from '../app/Store';
import type { AppMode } from '../model/types';

interface Step { sel: string; title: string; text: string; mode?: AppMode }

const STEPS: Step[] = [
  { sel: '.modes', title: 'One project, seven modes', text: 'Build the world, Rig the body, Animate with keyframes, set up the Experiment, Train, then Analyze. Every mode edits the same project.' },
  { sel: '#toolbar', title: 'Tools', text: 'Select and transform, add shapes, draw points and lines, mark objectives, place joints. Hover any tool to see what it does and its shortcut.', mode: 'build' },
  { sel: '#viewport-wrap', title: 'The viewport', text: 'Left-click selects. Drag empty space (or middle-drag, or Alt+left-drag) to orbit, right-drag pans, wheel zooms. F frames the selection.', mode: 'build' },
  { sel: '#tree', title: 'Hierarchy', text: 'Everything in the scene: agents with their joints, objects grouped by collection. Drag to re-parent, double-click to rename, eye and lock to hide or protect.' },
  { sel: '#side', title: 'Inspector', text: 'Settings for whatever is selected. Hover the ? next to a field label for an explanation.' },
  { sel: '.timeline', title: 'Timeline', text: 'Keyframes and time ranges. Ranges decide when objects, joints, rewards or particles are active during an episode.', mode: 'animate' },
  { sel: '#side', title: 'Experiment', text: 'Sensors are what the agent perceives, actions are what it can do, rewards define success. Run a preview to watch it live.', mode: 'experiment' },
  { sel: '#side', title: 'Train and analyze', text: 'Start training to evolve brains. Watch the best agent, then open Analyze for charts and the neural network. Reopen this tour any time from Help.', mode: 'train' },
];

export function startTour(onDone: () => void = () => {}) {
  let i = 0;
  const ring = h('div', { class: 'tour-ring' });
  const card = h('div', { class: 'tour-card', role: 'dialog', 'aria-live': 'polite', 'aria-label': 'Tour' });
  const startMode = store.mode;
  const end = () => { ring.remove(); card.remove(); document.removeEventListener('keydown', key, true); store.prefs.tutorialDone = true; store.savePrefs(); if (store.mode !== startMode) store.setMode(startMode === 'project' ? 'build' : startMode); onDone(); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); end(); } else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(i + 1); } else if (e.key === 'ArrowLeft') { e.stopPropagation(); go(i - 1); } };
  const go = (n: number) => {
    if (n >= STEPS.length) { end(); return; }
    i = Math.max(0, n);
    const s = STEPS[i];
    if (s.mode && store.mode !== s.mode) store.setMode(s.mode);
    requestAnimationFrame(() => {
      const el = document.querySelector(s.sel) as HTMLElement | null;
      const r = el?.getBoundingClientRect() ?? new DOMRect(innerWidth / 2 - 100, innerHeight / 2 - 50, 200, 100);
      Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      card.replaceChildren(h('h3', {}, s.title), h('p', {}, s.text), h('div', { class: 'tour-foot' }, h('span', { class: 'tour-step' }, `${i + 1} / ${STEPS.length}`),
        btn('Skip', end, { cls: 'small' }), i > 0 ? btn('Back', () => go(i - 1), { cls: 'small' }) : '', btn(i === STEPS.length - 1 ? 'Done' : 'Next', () => go(i + 1), { cls: 'small primary' })));
      const cw = 340, ch = card.offsetHeight || 150;
      let x = r.right + 14, y = r.top;
      if (x + cw > innerWidth - 8) x = r.left - cw - 14;
      if (x < 8) { x = Math.min(innerWidth - cw - 8, Math.max(8, r.left + r.width / 2 - cw / 2)); y = r.bottom + 14 + ch > innerHeight ? r.top - ch - 14 : r.bottom + 14; }
      Object.assign(card.style, { left: `${x}px`, top: `${Math.max(8, Math.min(innerHeight - ch - 8, y))}px` });
      (card.querySelector('.primary') as HTMLElement | null)?.focus();
    });
  };
  document.body.append(ring, card);
  document.addEventListener('keydown', key, true);
  go(0);
}
