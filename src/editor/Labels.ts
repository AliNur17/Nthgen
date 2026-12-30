// Text that belongs to a point in the scene. All of it goes through this one layer: it follows the camera, keeps to
// whole pixels so that it stays sharp, and never lets two labels cover each other.
import { h, icon } from '../ui/dom';
import type { Vec3, ZoneRole } from '../model/types';

export interface Label {
  /** A point, or where it is right now for things that move. */
  at: Vec3 | (() => Vec3);
  text: string;
  icon?: string;
  /** Where labels would overlap, the higher one stays; among equals the nearer one. */
  rank: number;
  /** Pixels away from the point; without it, just above. */
  shift?: [number, number];
}
interface Shown extends Label { el: HTMLElement; w: number; h: number }

/** Kinds of zones have their own icon, in the view and in the scene list. */
export const zoneIcon: Record<ZoneRole, string> = { goal: 'objective', finish: 'flag', hazard: 'warn', penalty: 'warn', reward: 'plus', spawn: 'skeleton', boundary: 'frame', path: 'lines', air: 'particles' };

export class Labels {
  readonly el = h('div', { class: 'view-labels', 'aria-hidden': 'true' }); // the same facts are in the panels, or are spoken
  private groups = new Map<string, Shown[]>();

  /** Replace all labels of one kind. */
  set(group: string, labels: Label[]) {
    const old = this.groups.get(group) ?? [], next = labels.map((l, i): Shown => {
      const was = old[i];
      if (was && was.icon === l.icon) { // values that change keep their label; in this font its width depends only on how many characters it has
        if (was.text !== l.text) { was.el.lastChild!.textContent = l.text; if (was.text.length !== l.text.length) was.w = 0; }
        return Object.assign(was, { at: l.at, text: l.text, rank: l.rank, shift: l.shift });
      }
      return { ...l, w: 0, h: 0, el: h('div', { class: 'view-label', 'data-group': group }, l.icon ? icon(l.icon, 13) : null, l.text) };
    });
    for (const o of old) if (!next.includes(o)) o.el.remove();
    for (const n of next) if (!n.el.isConnected) this.el.append(n.el);
    if (next.length) this.groups.set(group, next); else this.groups.delete(group);
  }

  /** Call for every frame that is drawn. */
  place(view: { width: number; height: number }, project: (p: Vec3) => { x: number; y: number; behind: boolean; far: number }) {
    const all = [...this.groups.values()].flat(); if (!all.length) return;
    for (const l of all) if (!l.w) { l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; }
    const taken: { x: number; y: number; w: number; h: number }[] = [];
    const spots = all.map(l => { const s = project(typeof l.at === 'function' ? l.at() : l.at), [dx, dy] = l.shift ?? [0, -l.h / 2 - 8]; return { l, s, x: Math.round(s.x + dx - l.w / 2), y: Math.round(s.y + dy - l.h / 2) }; });
    for (const { l, s, x, y } of spots.sort((a, b) => b.l.rank - a.l.rank || a.s.far - b.s.far)) {
      const free = !s.behind && s.x >= 0 && s.y >= 0 && s.x <= view.width && s.y <= view.height && !taken.some(t => x < t.x + t.w + 2 && t.x < x + l.w + 2 && y < t.y + t.h + 2 && t.y < y + l.h + 2);
      l.el.style.visibility = free ? 'visible' : 'hidden';
      if (!free) continue;
      l.el.style.transform = `translate(${x}px, ${y}px)`; taken.push({ x, y, w: l.w, h: l.h });
    }
  }
}

const signed = (v: number, digits: number) => { const r = +v.toFixed(digits); return (r < 0 ? '−' : '') + Math.abs(r); };
export const meters = (v: number, digits = 3) => `${signed(v, digits)} m`;
export const degrees = (v: number) => `${signed(v, 1)}°`;
export const times = (v: number) => `×${signed(v, 3)}`;
/** Change along each axis that changed, for example "X +0.25 m". */
export const change = (d: number[], unit: string, digits = 3) => d.map((v, i) => (+v.toFixed(digits) ? `${'XYZ'[i]} ${v > 0 ? '+' : ''}${signed(v, digits)}${unit}` : '')).filter(Boolean).join('  ');
