// Axis ball: shows which way the camera looks. Drag it to orbit, click an axis to look along it.
import * as THREE from 'three';
import { h } from '../ui/dom';
import type { ViewName, Viewport } from './Viewport';

const SIZE = 100, REACH = 38, KNOB = 24; // the size of .axis-knob: large enough to hit
const AXES: { dir: [number, number, number]; view: ViewName; opposite: ViewName; label: string; color: string }[] = [
  { dir: [1, 0, 0], view: 'right', opposite: 'left', label: 'X', color: 'var(--axis-x)' }, { dir: [-1, 0, 0], view: 'left', opposite: 'right', label: '', color: 'var(--axis-x)' },
  { dir: [0, 1, 0], view: 'top', opposite: 'bottom', label: 'Y', color: 'var(--axis-y)' }, { dir: [0, -1, 0], view: 'bottom', opposite: 'top', label: '', color: 'var(--axis-y)' },
  { dir: [0, 0, 1], view: 'front', opposite: 'back', label: 'Z', color: 'var(--axis-z)' }, { dir: [0, 0, -1], view: 'back', opposite: 'front', label: '', color: 'var(--axis-z)' },
];

export class AxisBall {
  readonly el = h('div', { class: 'axis-ball', role: 'group', 'aria-label': 'View direction' });
  private knobs = AXES.map(a => {
    const name = `${a.view[0].toUpperCase()}${a.view.slice(1)} view`;
    return h('button', { class: 'axis-knob' + (a.label ? '' : ' far'), style: `--c:${a.color}`, title: `${name} (drag to orbit)`, 'aria-label': name, onclick: (e: MouseEvent) => { if (!e.detail) this.look(a); } }, a.label); // detail 0: keyboard
  });
  private arms = AXES.filter(a => a.label).map(a => h('i', { class: 'axis-arm', style: `background:${a.color}` }));
  private seen = new THREE.Quaternion(0, 0, 0, 0);

  constructor(private vp: Viewport) {
    this.el.append(...this.arms, ...this.knobs);
    let at: { x: number; y: number; moved: boolean; knob: number } | null = null;
    this.el.addEventListener('pointerdown', e => { if (e.button !== 0) return; at = { x: e.clientX, y: e.clientY, moved: false, knob: e.pointerType === 'touch' ? this.near(e) : this.knobs.indexOf(e.target as HTMLButtonElement) }; this.el.setPointerCapture(e.pointerId); });
    this.el.addEventListener('pointermove', e => {
      if (!at) return;
      const dx = e.clientX - at.x, dy = e.clientY - at.y;
      if (!at.moved && Math.hypot(dx, dy) < 4) return;
      at.moved = true; at.x = e.clientX; at.y = e.clientY; vp.orbitBy(dx, dy);
    });
    this.el.addEventListener('pointerup', () => { if (at && !at.moved && at.knob >= 0) this.look(AXES[at.knob]); at = null; });
    this.el.addEventListener('pointercancel', () => { at = null; });
    vp.onFrame.push(() => this.update());
  }
  /** The axis a finger means: the nearest one within reach. */
  private near(e: PointerEvent) {
    const far = this.knobs.map(k => { const r = k.getBoundingClientRect(); return k.style.visibility ? Infinity : Math.hypot(e.clientX - r.x - r.width / 2, e.clientY - r.y - r.height / 2); }), least = Math.min(...far);
    return least <= 24 ? far.indexOf(least) : -1;
  }
  private look(a: (typeof AXES)[number]) { this.vp.toggleView(a.view, a.opposite); }

  private update() {
    const q = this.vp.camera.quaternion;
    if (q.equals(this.seen)) return;
    this.seen.copy(q);
    const inv = q.clone().invert(), at = AXES.map(a => new THREE.Vector3(...a.dir).applyQuaternion(inv)); // camera space: x right, y up, z towards the viewer
    AXES.forEach((a, i) => {
      const v = at[i], k = this.knobs[i];
      // one behind another could only be hit by chance; pressing the near one twice looks from the other side
      k.style.visibility = at.some(o => o.z > v.z + 1e-6 && Math.hypot(o.x - v.x, o.y - v.y) * REACH < KNOB) ? 'hidden' : '';
      k.style.transform = `translate(${SIZE / 2 + v.x * REACH}px, ${SIZE / 2 - v.y * REACH}px) translate(-50%, -50%)`;
      k.style.zIndex = String(10 + Math.round(v.z * 5)); k.style.opacity = String(0.72 + v.z * 0.28);
      if (a.label) this.arms[i / 2].style.transform = `translate(${SIZE / 2}px, ${SIZE / 2}px) rotate(${Math.atan2(-v.y, v.x)}rad) scaleX(${Math.hypot(v.x, v.y) * REACH})`;
    });
  }
}
