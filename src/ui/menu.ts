// One popover for every menu: dropdowns, the dock's flyouts and the right-click menu. It sits on the page body, so no
// panel can clip it, and closes on an outside press, Escape or a choice.
import { h, icon } from './dom';

type Anchor = HTMLElement | { x: number; y: number };
let open: { anchor: Anchor; back: HTMLElement; close: () => void } | null = null;
export const closeMenu = () => open?.close();

/** Show a popover at an element (again to close it) or a point. It flips to stay on screen. */
export function popover(at: Anchor, body: (Node | null)[], opts: { label: string; right?: boolean }) {
  const again = at instanceof HTMLElement && open?.anchor === at;
  closeMenu();
  if (again) return;
  const back = at instanceof HTMLElement ? at : document.activeElement as HTMLElement;
  const el = h('div', { class: 'popover', role: 'dialog', 'aria-label': opts.label, tabIndex: -1 }, body);
  document.body.append(el);
  const r = at instanceof HTMLElement ? at.getBoundingClientRect() : new DOMRect(at.x, at.y, 0, 0), w = el.offsetWidth, ht = el.offsetHeight, gap = at instanceof HTMLElement ? 6 : 2;
  const below = r.bottom + gap + ht <= innerHeight - 8;
  el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, opts.right ? r.right - w : r.left))}px`;
  el.style.top = `${Math.max(8, below ? r.bottom + gap : r.top - gap - ht)}px`;
  if (at instanceof HTMLElement) at.setAttribute('aria-expanded', 'true');
  const outside = (e: Event) => { const t = e.target as Node; if (!el.contains(t) && !(at instanceof HTMLElement && at.contains(t))) close(); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); back.focus(); return; }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || (e.target as HTMLElement).matches?.('input, select')) return;
    const items = [...el.querySelectorAll<HTMLElement>('button:not(:disabled)')], i = items.indexOf(document.activeElement as HTMLElement);
    e.preventDefault(); e.stopPropagation();
    items[(i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + items.length) % items.length]?.focus();
  };
  const close = () => {
    if (open?.close !== close) return;
    open = null; el.remove(); if (at instanceof HTMLElement) at.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true);
  };
  open = { anchor: at, back, close };
  document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key, true);
  el.focus({ preventScroll: true });
}

export function menuItem(label: string, run: () => void, o: { icon?: string; keys?: string; title?: string; disabled?: boolean; on?: boolean; danger?: boolean } = {}) {
  return h('button', { class: 'menu-item' + (o.on ? ' on' : '') + (o.danger ? ' danger' : ''), title: o.title, disabled: o.disabled, onclick: () => { const back = open?.back; closeMenu(); back?.focus(); run(); } }, // a dialog it opens returns the focus there
   
    o.icon ? icon(o.icon, 16) : null, h('span', {}, label), o.keys ? h('kbd', {}, o.keys) : null);
}
export const menuSep = () => h('div', { class: 'menu-sep', role: 'separator' });
