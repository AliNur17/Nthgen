// Short guided tour over the real interface. Skippable; reopen from Help.
import { h, btn, holdKeys } from './dom';
import { store } from '../app/Store';
import type { AppMode } from '../model/types';
import type { SheetTab } from './Sheet';
import { isTouch } from './phone';

interface Step { sel: string; title: string; text: string; /** The same for fingers. */ touch?: string; mode?: AppMode; panel?: SheetTab }

const STEPS: Step[] = [
  { sel: '.modes', title: 'One project, step by step', text: 'Build the world, Rig the body, Animate with keyframes, set up the Experiment, Train, then Analyze. Every mode edits the same project.' },
  { sel: '#toolbar', title: 'Tools', text: 'The tools for the current mode. Add holds shapes and lights, Draw holds sketching tools and objectives. Hover a tool to see what it does.', touch: 'The tools for the current mode. Add holds shapes and lights. Once you pick a tool, the line at the bottom says how it works.', mode: 'build' },
  { sel: '.axis-ball', title: 'Getting around', text: 'Drag to orbit, right-drag to pan, and use the wheel to zoom toward the cursor. Double-click anything to fly to it. To move through the scene, double-click, hold the second click and drag. Right-click for more. Drag this ball to orbit, or click an axis to look along it.', touch: 'Drag with one finger to orbit. Use two to zoom and to move sideways. Tap twice on something to fly to it; hold the second tap and drag to move through the scene. Hold still for a menu. Drag this ball to orbit, or tap an axis to look along it.', mode: 'build' },
  { sel: '#tree', title: 'Scene', text: 'Everything in the scene. Select something here or in the view and its settings open under Properties. Drag to re-parent, double-click to rename, hover for hide and lock.', touch: 'Everything in the scene. Select something here or in the view and its settings open under Properties. The row you tap shows Hide and Lock.', mode: 'build', panel: 'scene' },
  { sel: '.timeline', title: 'Timeline', text: 'Keyframes and time ranges. Ranges decide when objects, joints, rewards or particles are active during an episode.', mode: 'animate' },
  { sel: '#side', title: 'Experiment', text: 'Sensors are what the agent perceives, actions are what it can do, rewards define success. Run a preview to watch it live.', mode: 'experiment', panel: 'run' },
  { sel: '#side', title: 'Train and analyze', text: 'Start training to evolve brains. Watch the best agent, then open Analyze for charts and the neural network. Reopen this tour any time from Help.', mode: 'train', panel: 'run' },
];

/** `reveal` makes a panel visible that a step is about. */
export function startTour(reveal: (panel: SheetTab) => void, onDone: () => void) {
  let i = 0;
  const ring = h('div', { class: 'tour-ring' });
  const card = h('div', { class: 'tour-card', role: 'dialog', 'aria-modal': 'true', 'aria-live': 'polite', 'aria-label': 'Tour' });
  const startMode = store.mode;
  const end = () => { ring.remove(); card.remove(); release(); store.prefs.tutorialDone = true; store.savePrefs(); if (store.mode !== startMode) store.setMode(startMode === 'project' ? 'build' : startMode); onDone(); };
  const go = (n: number) => {
    if (n >= STEPS.length) { end(); return; }
    i = Math.max(0, n);
    const s = STEPS[i];
    if (s.mode && store.mode !== s.mode) store.setMode(s.mode);
    if (s.panel) reveal(s.panel);
    requestAnimationFrame(() => {
      const el = document.querySelector(s.sel) as HTMLElement | null;
      const r = el?.getBoundingClientRect() ?? new DOMRect(innerWidth / 2 - 100, innerHeight / 2 - 50, 200, 100);
      Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      card.replaceChildren(h('h2', {}, s.title), h('p', {}, (isTouch() && s.touch) || s.text), h('div', { class: 'tour-foot' }, h('span', { class: 'tour-step' }, `${i + 1} / ${STEPS.length}`),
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
  const release = holdKeys(card, end, e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(i + (e.key === 'ArrowRight' ? 1 : -1)); } });
  go(0);
}
