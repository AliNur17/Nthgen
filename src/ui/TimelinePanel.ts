// Bottom timeline: ruler + markers, time ranges (first-class, draggable), keyframe tracks.
import { isPhone, isTouch, largerScreen, onPhone } from './phone';
import { h, icon, btn, guard, say, toast, promptDialog, numInput, type NumOpts } from './dom';
import { menuItem, menuSep, popover } from './menu';
import { store } from '../app/Store';
import type { Command } from '../app/Commands';
import { clampFrame, clampKeys, clampMove, hasTarget, placeAt, setKey, deleteKeys, shiftKeys, scaleKeys, stepKey, copyKeys, pasteKeys, describeTarget, findTrack, type KeyRef, type Clipboard } from '../animation/Timeline';
import { LIMITS, newRange, uid } from '../model/defaults';
import { objectOf, agentOf, deleteSelection } from '../app/Ops';
import { jointById } from '../skeleton/Skeleton';
import { jointPose } from '../agents/AgentIO';
import type { SimController } from '../app/SimController';

let RULER = 34, RANGE_ROW = 22, ROW = 24; // at the normal interface size; the ruler has one line for numbers and one for markers
const setSizes = () => { const k = store.prefs.uiScale, touch = isTouch(); RULER = Math.round(34 * k); RANGE_ROW = Math.round((touch ? 34 : 22) * k); ROW = Math.round((touch ? 36 : 24) * k); };

/** Insert keyframes for whatever is selected (object transform or joint angle) at the current frame. */
export function keySelection() {
  const f = store.frame, a = store.project.animation;
  const sels = store.selection.filter(s => s.kind === 'object' || s.kind === 'joint');
  if (!sels.length) throw new Error('Select an object or a joint to insert a keyframe.');
  store.commit('Insert keyframe', () => {
    for (const s of sels) {
      if (s.kind === 'object') { const o = objectOf(s.id)!, now = placeAt(a, o, f); setKey(a, `obj:${o.id}:position`, f, now.p); setKey(a, `obj:${o.id}:rotation`, f, now.r); if (findTrack(a, `obj:${o.id}:scale`)) setKey(a, `obj:${o.id}:scale`, f, now.s); }
      else { const ag = agentOf(s.agentId)!, j = jointById(ag, s.id)!; setKey(a, `joint:${ag.id}:${j.id}:angle`, f, jointPose(store.project, ag, j, f)); }
    }
  });
  toast(`Keyframe inserted at frame ${f}.`, 'success', 1800);
}

export class TimelinePanel {
  readonly el = h('div', { class: 'timeline', role: 'region', 'aria-label': 'Timeline' });
  private canvas = h('canvas', { tabIndex: 0, role: 'application', 'aria-roledescription': 'timeline', 'aria-label': 'Keyframes. Left and Right move the playhead. Ctrl with Left or Right selects the key before or after, Up and Down go to another track. Alt with Left or Right moves the selected keys, Delete removes them.' });
  private trackList = h('div', { class: 'tl-tracks' });
  private timeEl = h('span', { class: 'tl-time' });
  private filter = h('input', { type: 'text', placeholder: 'Filter tracks', 'aria-label': 'Filter tracks' });
  private view0 = 0; private ppf = 6; private scrollY = 0;
  private selKeys: KeyRef[] = [];
  private clip: Clipboard | null = null;
  private drag: null | { kind: 'scrub' | 'keys' | 'box' | 'range-move' | 'range-l' | 'range-r' | 'marker' | 'pan'; x0: number; y0: number; f0: number; id?: string; orig?: [number, number]; moved?: number; x1?: number; y1?: number } = null;
  private collapsed = false;
  private pending = false;

  constructor(private sim: SimController) {
    setSizes(); store.on('prefs', () => { setSizes(); this.renderTracks(); this.queue(); });
    const wrap = h('div', { class: 'tl-canvas-wrap' }, this.canvas);
    this.el.append(this.bar(), h('div', { class: 'tl-body' }, this.trackList, wrap));
    let fitted = false;
    new ResizeObserver(() => { if (!fitted && wrap.clientWidth) { fitted = true; this.fit(); } else this.draw(); }).observe(wrap);
    for (const t of ['project', 'frame', 'selection', 'sim'] as const) store.on(t, () => this.queue());
    onPhone(() => { this.selKeys = []; this.renderTracks(); });
    store.on('project', () => { if (clampFrame(store.project.animation, store.frame) !== store.frame) store.setFrame(store.frame); this.pickKeys(this.selKeys); this.renderTracks(); });
    this.filter.addEventListener('input', () => { this.pickKeys(this.selKeys); this.renderTracks(); this.draw(); });
    this.canvas.addEventListener('pointerdown', e => this.down(e));
    this.canvas.addEventListener('pointermove', e => this.move(e)); this.canvas.addEventListener('pointerleave', () => { if (!this.drag) this.hover(null); });
    this.canvas.addEventListener('pointerup', e => { this.fingers.delete(e.pointerId); this.up(e); });
    this.canvas.addEventListener('pointercancel', e => { this.fingers.delete(e.pointerId); this.takeBack(); });
    this.canvas.addEventListener('dblclick', e => this.dbl(e));
    this.canvas.addEventListener('wheel', e => this.wheel(e), { passive: false });
    this.renderTracks();
  }
  private queue() { if (this.pending) return; this.pending = true; requestAnimationFrame(() => { this.pending = false; this.timeEl.textContent = this.timeText(); this.draw(); }); }
  private timeText() { const a = store.project.animation; return `${String(store.frame).padStart(4, ' ')} / ${a.end}  ${(store.frame / a.fps).toFixed(2)}s`; }

  private tracks() {
    const q = this.filter.value.toLowerCase().trim(), p = store.project;
    return p.animation.tracks.filter(t => !q || describeTarget(p, t.target).toLowerCase().includes(q));
  }

  private bar() {
    const a = () => store.project.animation;
    const num = (label: string, title: string, get: () => number, set: (v: number) => void, limits: () => NumOpts) => {
      const cell = h('span', {}), draw = () => cell.replaceChildren(numInput(title, get(), v => store.commit(title, () => set(v)), { ...limits(), int: true, title }));
      draw(); store.on('project', () => { if (!cell.contains(document.activeElement)) draw(); });
      return [h('span', { class: 'lbl' }, label), cell];
    };
    const play = (dir: number) => { if (this.sim.active) { this.sim.togglePause(); return; } this.sim.play(store.playing === dir ? 0 : dir); };
    const loopBtn = btn('', () => store.commit('Toggle loop', () => { a().loop = !a().loop; }), { icon: 'loop', iconOnly: true, title: 'Loop playback', cls: 'small' });
    store.on('project', () => loopBtn.classList.toggle('on', a().loop)); loopBtn.classList.toggle('on', a().loop);
    const collapse = btn('', () => { this.collapsed = !this.collapsed; this.el.classList.toggle('collapsed', this.collapsed); shape(); window.dispatchEvent(new Event('resize')); }, { icon: 'down', iconOnly: true, title: 'Collapse the timeline', cls: 'small' });
    const shape = () => { const t = this.collapsed ? 'Expand the timeline' : 'Collapse the timeline'; collapse.title = t; collapse.setAttribute('aria-label', t); collapse.setAttribute('aria-expanded', String(!this.collapsed)); };
    shape();
    this.timeEl.textContent = this.timeText();
    const playBtn = btn('', () => play(1), { icon: 'play', iconOnly: true, title: 'Play / pause (Space)', cls: 'small' });
    const speed = h('select', { 'aria-label': 'Playback speed', title: 'Playback speed' }, [0.25, 0.5, 1, 2, 4].map(v => h('option', { value: String(v), selected: v === 1 }, `${v}×`)));
    speed.addEventListener('change', () => { this.sim.speed = +speed.value; });
    store.on('sim', () => { playBtn.querySelector('svg')!.replaceWith(icon((this.sim.active && !this.sim.paused) || store.playing > 0 ? 'pause' : 'play')); speed.value = String(this.sim.speed); });
    const settings = h('div', { class: 'menu-fields' },
      ...num('Frame rate', 'Frames per second', () => a().fps, v => { a().fps = v; }, () => ({ min: LIMITS.fps[0], max: LIMITS.fps[1] })),
      ...num('Start', 'Start frame', () => a().start, v => { a().start = v; }, () => ({ min: Math.min(a().start, LIMITS.frame[0]), max: a().end - 1 })),
      ...num('End', 'End frame', () => a().end, v => { a().end = v; }, () => ({ min: a().start + 1, max: LIMITS.frame[1] })));
    // what does not fit moves into the menu: first the less used things, then all of the transport but Play
    const say2 = (t: string) => h('span', { class: 'lbl' }, t), extra = h('div', { class: 'menu-fields' });
    const first = () => store.setFrame(a().start), last = () => store.setFrame(a().end), range = () => this.addRange(), marker = () => this.addMarker();
    const more: HTMLButtonElement = btn('', () => popover(more, [
      ...(level > 1 ? [menuItem('Go to start', first, { icon: 'first', keys: 'Shift+←' }), menuItem('Previous keyframe', () => this.jumpKey(-1), { icon: 'prev' }), menuItem('Next keyframe', () => this.jumpKey(1), { icon: 'next' }), menuItem('Go to end', last, { icon: 'last', keys: 'Shift+→' }), menuItem('Play backward', () => play(-1), { icon: 'reverse' }), menuSep()] : []),
      ...(level ? [...(isPhone() ? [] : [menuItem('Add a time range', range, { icon: 'plus' }), menuItem('Add a marker', marker, { icon: 'flag' })]), extra, menuSep()] : []),
      settings, menuSep(), isPhone() ? h('p', { class: 'menu-stats' }, largerScreen('Editing keys')) : menuItem('Scale selected keys…', () => { this.scaleSel(); }, { title: 'Scale the timing of selected keys around the current frame' })], { label: 'Timeline settings', right: true }), { icon: 'dots', iconOnly: true, title: 'Frame rate, start, end and key scaling', cls: 'small' });
    const small = (label: string, run: () => void, ic: string, title: string, cls = '') => btn(label, run, { icon: ic, iconOnly: !label, title, cls: `small ${cls}` });
    const fit = small('', () => this.fit(), 'fit', 'Zoom to fit');
    const bar = h('div', { class: 'tl-bar' },
      collapse, small('', first, 'first', 'Go to start (Shift+←)', 'tl-2'), small('', () => this.jumpKey(-1), 'prev', 'Previous keyframe', 'tl-2'), small('', () => play(-1), 'reverse', 'Play backward', 'tl-2'),
      playBtn, small('', () => this.jumpKey(1), 'next', 'Next keyframe', 'tl-2'), small('', last, 'last', 'Go to end (Shift+→)', 'tl-2'),
      loopBtn, this.timeEl,
      h('span', { class: 'tool-sep tl-edit' }), small('Key', () => guard(keySelection), 'key', 'Insert keyframe for the selection (K)', 'tl-edit'),
      small('Range', range, 'plus', 'Add a time range starting at the current frame', 'tl-1 tl-edit'), small('Marker', marker, 'flag', 'Add a marker at the current frame', 'tl-1 tl-edit'),
      h('span', { class: 'spacer' }), fit, more);
    let level = -1;
    const arrange = () => {
      const w = bar.clientWidth / store.prefs.uiScale - (isTouch() ? 180 : 0), now = !w ? Math.max(0, level) : w < 540 ? 2 : w < 940 ? 1 : 0;
      if (now === level) return;
      level = now; bar.dataset.level = String(level);
      if (level) extra.append(say2('Filter tracks'), this.filter, say2('Speed'), speed); else { extra.replaceChildren(); fit.before(this.filter, speed); }
    };
    arrange(); new ResizeObserver(arrange).observe(bar);
    return bar;
  }

  private renderTracks() {
    const ts = this.tracks(), p = store.project, phone = isPhone();
    this.trackList.replaceChildren(
      h('div', { class: 'tl-track-row head', style: `height:${RULER}px` }, 'Time'),
      h('div', { class: 'tl-track-row head', style: `height:${RANGE_ROW}px` }, 'Ranges'),
      h('div', { style: `transform:translateY(${-this.scrollY}px)` }, ts.map(t => h('div', { class: 'tl-track-row', style: `height:${ROW}px` },
        h('span', { class: 'name', title: describeTarget(p, t.target) }, describeTarget(p, t.target)),
        ...(phone ? [] : [h('button', { class: 'node-btn on', title: t.locked ? 'Unlock track' : 'Lock track', 'aria-label': t.locked ? 'Unlock track' : 'Lock track', onclick: () => store.commit(t.locked ? 'Unlock track' : 'Lock track', () => { t.locked = !t.locked; }) }, icon(t.locked ? 'lock' : 'unlock', 12)),
        h('button', { class: 'node-btn on', title: 'Delete track', 'aria-label': 'Delete track', onclick: () => guard(() => { if (t.locked) throw new Error('This track is locked. Unlock it first.'); store.commit('Delete track', pr => { pr.animation.tracks = pr.animation.tracks.filter(x => x !== t); }); }) }, icon('trash', 12))])))),
      ...(ts.length ? [] : [h('div', { class: 'tl-track-row', style: 'color:var(--text-2);height:auto;line-height:1.45;white-space:normal;padding:6px' }, store.project.animation.tracks.length ? 'No tracks match the filter.' : phone ? 'No keyframes yet.' : 'No keyframes yet. Select an object or joint and press K (or Key) to animate it.')]),
      ...(phone ? [h('div', { class: 'tl-track-row', style: 'color:var(--text-2);height:auto;line-height:1.45;white-space:normal;padding:6px' }, largerScreen('Editing keys'))] : []),
    );
  }

  // ---------------- geometry ----------------
  private fx(f: number) { return (f - this.view0) * this.ppf; }
  private xf(x: number) { return x / this.ppf + this.view0; }
  private trackAt(y: number) { const i = Math.floor((y - RULER - RANGE_ROW + this.scrollY) / ROW); return this.tracks()[i] ?? null; }
  private keysInBox(x0: number, y0: number, x1: number, y1: number): KeyRef[] {
    const [ax, bx, ay, by] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
    const out: KeyRef[] = [];
    this.tracks().forEach((t, i) => {
      const cy = RULER + RANGE_ROW + i * ROW + ROW / 2 - this.scrollY;
      if (cy < ay - 5 || cy > by + 5) return;
      for (const k of t.keys) { const x = this.fx(k.frame); if (x >= ax - 4 && x <= bx + 4) out.push({ trackId: t.id, frame: k.frame }); }
    });
    return out;
  }
  private hitKey(x: number, y: number): KeyRef | null {
    const t = this.trackAt(y); if (!t || y < RULER + RANGE_ROW) return null;
    const off = (k: { frame: number }) => Math.abs(this.fx(k.frame) - x), k = t.keys.reduce<(typeof t.keys)[number] | null>((a, b) => (off(b) <= this.reach && (!a || off(b) < off(a)) ? b : a), null);
    return k ? { trackId: t.id, frame: k.frame } : null;
  }
  private hitRange(x: number) {
    for (const r of [...store.project.animation.ranges].reverse()) {
      const a = this.fx(r.start), b = this.fx(r.end), end = Math.max(4, Math.min(this.reach - 1, (b - a) / 4)); // the middle stays free to move it
      if (Math.abs(x - a) <= end) return { r, part: 'range-l' as const };
      if (Math.abs(x - b) <= end) return { r, part: 'range-r' as const };
      if (x > a && x < b) return { r, part: 'range-move' as const };
    }
    return null;
  }
  private hitMarker(x: number) { return store.project.animation.markers.find(m => Math.abs(this.fx(m.frame) - x) <= this.reach) ?? null; }
  /** Select these keys: only those that exist and are shown, each once. */
  private pickKeys(refs: KeyRef[]) { this.selKeys = refs.length ? this.tracks().flatMap(t => t.keys.filter(k => refs.some(r => r.trackId === t.id && r.frame === k.frame)).map(k => ({ trackId: t.id, frame: k.frame }))) : []; }
  /** The selected keys that may be changed. Says so when a locked track holds some back. */
  private freeKeys(): KeyRef[] {
    const free = this.selKeys.filter(k => !this.isLocked(k.trackId));
    if (free.length < this.selKeys.length) toast(free.length ? 'Keys on locked tracks were left as they are.' : 'This track is locked. Unlock it first.', 'warn');
    return free;
  }
  private isLocked(trackId: string) { return !!store.project.animation.tracks.find(t => t.id === trackId)?.locked; }
  private isSel(trackId: string, frame: number) { return this.selKeys.some(k => k.trackId === trackId && k.frame === frame); }

  // ---------------- input ----------------
  /** How far beside a key, a marker or the end of a range a press still counts. */
  private reach = 5;
  /** Where the fingers are. A second one takes back what the first began: two move and stretch the time. */
  private fingers = new Map<number, [x: number, y: number]>();
  private pinch([a, b]: [number, number][], [c, d]: [number, number][]) {
    const left = this.canvas.getBoundingClientRect().left, f = this.xf((a[0] + b[0]) / 2 - left);
    this.stretch((this.ppf * Math.max(24, Math.abs(d[0] - c[0]))) / Math.max(24, Math.abs(b[0] - a[0])));
    this.view0 = f - ((c[0] + d[0]) / 2 - left) / this.ppf; this.scroll((a[1] + b[1] - c[1] - d[1]) / 2); this.draw();
  }
  private stretch(ppf: number) { this.ppf = Math.max(Math.min(0.5, this.fitting()), Math.min(60, ppf)); }
  private scroll(by: number) { const y = Math.max(0, Math.min(Math.max(0, this.tracks().length * ROW - (this.canvas.clientHeight - RULER - RANGE_ROW)), this.scrollY + by)); if (y !== this.scrollY) { this.scrollY = y; this.renderTracks(); } }
  /** Markers and ranges move while they are dragged: put this one where it was. */
  private putBack(d: NonNullable<typeof this.drag>) {
    const a = store.project.animation, m = d.kind === 'marker' && a.markers.find(m => m.id === d.id), r = d.orig && a.ranges.find(r => r.id === d.id);
    if (m) m.frame = d.f0; if (r) [r.start, r.end] = d.orig!;
  }
  private takeBack() { if (this.drag) { this.putBack(this.drag); store.emit('selection'); } this.drag = null; this.draw(); }
  private pos(e: MouseEvent) { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  private down(e: PointerEvent) {
    this.canvas.focus();
    if (e.button > 1) return; // the right button drags nothing
    this.reach = e.pointerType === 'touch' ? 18 : 5;
    if (e.pointerType === 'touch') { this.fingers.set(e.pointerId, [e.clientX, e.clientY]); if (this.fingers.size > 1) { this.canvas.setPointerCapture(e.pointerId); this.takeBack(); return; } }
    const { x, y } = this.pos(e), f = Math.round(this.xf(x));
    this.canvas.setPointerCapture(e.pointerId);
    if (e.button === 1) { this.drag = { kind: 'pan', x0: x, y0: y, f0: this.view0 }; return; }
    if (y < RULER || isPhone()) {
      const m = isPhone() ? null : this.hitMarker(x);
      if (m && !e.shiftKey) { this.selKeys = []; store.select({ kind: 'marker', id: m.id }); this.drag = { kind: 'marker', x0: x, y0: y, f0: m.frame, id: m.id, moved: 0 }; return; }
      this.drag = { kind: 'scrub', x0: x, y0: y, f0: f }; store.setFrame(f); return;
    }
    if (y < RULER + RANGE_ROW) {
      const hit = this.hitRange(x);
      if (hit) { this.selKeys = []; store.select({ kind: 'range', id: hit.r.id }); this.drag = { kind: hit.part, x0: x, y0: y, f0: f, id: hit.r.id, orig: [hit.r.start, hit.r.end], moved: 0 }; }
      return;
    }
    const k = this.hitKey(x, y);
    if (k) {
      if (store.active?.kind === 'marker' || store.active?.kind === 'range') store.select(null); // Delete means the keys from here on
      if (e.shiftKey || e.ctrlKey) { this.selKeys = this.isSel(k.trackId, k.frame) ? this.selKeys.filter(s => !(s.trackId === k.trackId && s.frame === k.frame)) : [...this.selKeys, k]; }
      else if (!this.isSel(k.trackId, k.frame)) this.selKeys = [k];
      this.drag = { kind: 'keys', x0: x, y0: y, f0: f, id: k.trackId, moved: 0 };
    } else {
      if (!e.shiftKey) this.selKeys = [];
      this.drag = { kind: 'box', x0: x, y0: y, f0: f, x1: x, y1: y };
    }
    this.draw();
  }
  private move(e: PointerEvent) {
    if (this.fingers.has(e.pointerId)) { const was = [...this.fingers.values()]; this.fingers.set(e.pointerId, [e.clientX, e.clientY]); if (was.length > 1) { this.pinch(was, [...this.fingers.values()]); return; } }
    const d = this.drag; if (!d) { this.hover(e); return; }
    const { x, y } = this.pos(e), f = Math.round(this.xf(x)), df = f - d.f0;
    const a = store.project.animation;
    if (d.kind === 'scrub') store.setFrame(f);
    else if (d.kind === 'pan') { this.view0 = d.f0 - (x - d.x0) / this.ppf; this.draw(); }
    else if (d.kind === 'box') { d.x1 = x; d.y1 = y; this.draw(); }
    else if (d.kind === 'keys') {
      const by = Math.round((x - d.x0) / this.ppf); d.moved = clampKeys(a, this.selKeys, by);
      if (by && this.isLocked(d.id!)) { this.drag = null; toast('This track is locked. Unlock it first.', 'warn'); }
      this.draw();
    }
    else if (d.kind === 'marker') { const m = a.markers.find(m => m.id === d.id)!; d.moved = 1; m.frame = d.f0 + clampMove(a, d.f0, d.f0, Math.round((x - d.x0) / this.ppf)); this.draw(); }
    else if (d.id) {
      const r = a.ranges.find(r => r.id === d.id)!, [s0, e0] = d.orig!; d.moved = 1;
      if (d.kind === 'range-move') { const by = clampMove(a, s0, e0, df); r.start = s0 + by; r.end = e0 + by; }
      if (d.kind === 'range-l') r.start = Math.min(e0 - 1, s0 + clampMove(a, s0, s0, df));
      if (d.kind === 'range-r') r.end = Math.max(s0 + 1, e0 + clampMove(a, e0, e0, df));
      this.draw();
    }
  }
  private up(e: PointerEvent) {
    const d = this.drag; this.drag = null;
    if (!d) return;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    const a = store.project.animation;
    if (d.kind === 'box') { this.pickKeys([...this.selKeys, ...this.keysInBox(d.x0, d.y0, d.x1!, d.y1!)]); if (Math.abs(d.x1! - d.x0) < 3 && Math.abs(d.y1! - d.y0) < 3) store.setFrame(d.f0); this.draw(); }
    else if (d.kind === 'keys' && d.moved) this.moveKeys('Move keyframes', d.moved);
    else if ((d.kind === 'marker' || d.kind.startsWith('range')) && d.moved) {
      // live-dragged in place: commit a snapshot of the final state as one undo step
      const final = structuredClone(d.kind === 'marker' ? a.markers.find(m => m.id === d.id) : a.ranges.find(r => r.id === d.id));
      this.putBack(d);
      store.commit(d.kind === 'marker' ? 'Move marker' : 'Edit time range', pr => { if (d.kind === 'marker') Object.assign(pr.animation.markers.find(m => m.id === d.id)!, final); else Object.assign(pr.animation.ranges.find(r => r.id === d.id)!, final); });
    }
  }
  private moveKeys(label: string, delta: number) { const free = this.freeKeys(); if (free.length) guard(() => store.commit(label, pr => { this.selKeys = shiftKeys(pr.animation, free, delta); })); }
  /** What the pointer is on: a marker, a range or a key. */
  private over = '';
  private isOver(kind: 'marker' | 'range' | 'key', id: string, frame = 0) { return this.over === `${kind}|${id}|${frame}`; }
  private hover(e: PointerEvent | null) {
    const { x, y } = e ? this.pos(e) : { x: -1, y: -1 }, m = y >= 0 && y < RULER ? this.hitMarker(x) : null, r = y >= RULER && y < RULER + RANGE_ROW ? this.hitRange(x)?.r : null, k = y >= 0 ? this.hitKey(x, y) : null;
    const now = m ? `marker|${m.id}|0` : r ? `range|${r.id}|0` : k ? `key|${k.trackId}|${k.frame}` : '';
    if (now !== this.over) { this.over = now; this.draw(); }
    let c = 'default';
    if (y < RULER) c = this.hitMarker(x) ? 'grab' : 'col-resize';
    else if (y < RULER + RANGE_ROW) { const h = this.hitRange(x); c = h ? (h.part === 'range-move' ? 'grab' : 'ew-resize') : 'default'; }
    else if (this.hitKey(x, y)) c = 'pointer';
    this.canvas.style.cursor = c;
  }
  private async dbl(e: MouseEvent) {
    if (isPhone()) return;
    const { x, y } = this.pos(e);
    if (y < RULER) { const m = this.hitMarker(x); if (m) { const n = await promptDialog('Rename marker', 'Name', m.name); if (n) store.commit('Rename marker', () => { m.name = n; }); } else this.addMarker(Math.round(this.xf(x))); }
    else if (y < RULER + RANGE_ROW) { const h = this.hitRange(x); if (h) { const n = await promptDialog('Rename time range', 'Name', h.r.name); if (n) store.commit('Rename range', () => { h.r.name = n; }); } else this.addRange(Math.round(this.xf(x))); }
  }
  private wheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const { x } = this.pos(e), f = this.xf(x);
      this.stretch(this.ppf * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
      this.view0 = f - x / this.ppf;
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.view0 += (e.deltaX || e.deltaY) / this.ppf;
    else this.scroll(e.deltaY);
    this.draw();
  }
  /** The timeline's own keys: they act on keyframes, markers and ranges, and the scene never hears them while the timeline has the focus. */
  commands(): Command[] {
    const own = (id: string, label: string, keys: string, run: () => void, enabled: () => boolean): Command => ({ id: 'keys.' + id, label, group: 'Timeline', keys, run, enabled: () => store.mode === 'animate' && !isPhone() && enabled(), where: 'timeline' });
    const some = () => this.selKeys.length > 0, flag = () => store.active?.kind === 'marker' || store.active?.kind === 'range', copied = () => copyKeys(store.project.animation, this.selKeys);
    const paste = (label: string, c: Clipboard) => {
      const items = c.items.filter(i => hasTarget(store.project, i.target)), left = c.items.length - items.length;
      if (!items.length) throw new Error('What these keys belong to is no longer in the project, so there is nowhere to paste them.');
      store.commit(label, pr => { this.selKeys = pasteKeys(pr.animation, { ...c, items }, store.frame); });
      if (left) toast(`${left} of the copied keys left out: what they belong to is no longer in the project.`, 'warn');
    };
    const step = (dir: Parameters<typeof stepKey>[2]) => {
      const ts = this.tracks(), k = stepKey(ts, this.selKeys.at(-1) ?? null, dir, store.frame), row = ts.findIndex(t => t.id === k?.trackId), t = ts[row]; if (!k) return;
      if (flag()) store.select(null); // Delete means the keys from here on
      this.selKeys = [k];
      const x = this.fx(k.frame), W = this.canvas.clientWidth, room = this.canvas.clientHeight - RULER - RANGE_ROW; if (x < 4 || x > W - 4) this.view0 = k.frame - W / 2 / this.ppf;
      const y = Math.max(0, Math.min(row * ROW, Math.max((row + 1) * ROW - room, this.scrollY))); if (y !== this.scrollY) { this.scrollY = y; this.renderTracks(); }
      say(`${describeTarget(store.project, t.target)}, key ${t.keys.findIndex(x => x.frame === k.frame) + 1} of ${t.keys.length}, frame ${k.frame}`); this.draw();
    };
    return [
      own('delete', 'Delete keyframes, marker or time range', 'Delete / Backspace / X', () => { if (!some()) { deleteSelection(); return; } const free = this.freeKeys(); if (free.length) store.commit('Delete keyframes', pr => { deleteKeys(pr.animation, free); }); }, () => some() || flag()),
      own('copy', 'Copy keyframes', 'Ctrl+C', () => { this.clip = copied(); toast(`Copied ${this.selKeys.length} keyframe(s).`, 'info', 1500); }, some),
      own('paste', 'Paste keyframes', 'Ctrl+V', () => paste('Paste keyframes', this.clip!), () => !!this.clip),
      own('duplicate', 'Duplicate keyframes', 'Ctrl+D', () => paste('Duplicate keyframes', copied()), some),
      own('selectAll', 'Select all keyframes', 'Ctrl+A', () => { this.selKeys = this.tracks().flatMap(t => t.keys.map(k => ({ trackId: t.id, frame: k.frame }))); this.draw(); }, () => true),
      own('next', 'Select the next keyframe', 'Ctrl+ArrowRight', () => step('next'), () => true),
      own('prev', 'Select the previous keyframe', 'Ctrl+ArrowLeft', () => step('prev'), () => true),
      own('down', 'Select a keyframe on the next track', 'ArrowDown', () => step('down'), () => true),
      own('up', 'Select a keyframe on the previous track', 'ArrowUp', () => step('up'), () => true),
      own('back', 'Move keyframes one frame back', 'Alt+ArrowLeft', () => this.moveKeys('Nudge keyframes', -1), some),
      own('forth', 'Move keyframes one frame forth', 'Alt+ArrowRight', () => this.moveKeys('Nudge keyframes', 1), some),
    ];
  }

  // ---------------- actions ----------------
  private jumpKey(dir: number) {
    const frames = [...new Set(store.project.animation.tracks.flatMap(t => t.keys.map(k => k.frame)))].sort((a, b) => a - b);
    const f = dir > 0 ? frames.find(x => x > store.frame) : [...frames].reverse().find(x => x < store.frame);
    if (f !== undefined) store.setFrame(f);
  }
  private addRange(at = store.frame) {
    const a = store.project.animation;
    const len = Math.max(10, Math.round(a.fps)), s0 = Math.max(a.start, Math.min(at, a.end - len));
    const r = newRange(`Range ${a.ranges.length + 1}`, s0, Math.min(a.end, s0 + len), ['#4c9aff', '#3ecf6e', '#e8c547', '#b18cff', '#e24d8b'][a.ranges.length % 5]);
    store.commit('Add time range', pr => { pr.animation.ranges.push(r); });
    store.select({ kind: 'range', id: r.id });
  }
  private addMarker(at = store.frame) {
    const m = { id: uid(), name: `Marker ${store.project.animation.markers.length + 1}`, frame: clampFrame(store.project.animation, at) };
    store.commit('Add marker', pr => { pr.animation.markers.push(m); });
    store.select({ kind: 'marker', id: m.id });
  }
  private async scaleSel() {
    if (!this.selKeys.length) { toast('Select keyframes first (click or drag a box in the timeline).', 'info'); return; }
    const v = await promptDialog('Scale keyframe timing', `Factor (pivot = frame ${store.frame})`, '1.5');
    if (v === null) return;
    const k = parseFloat(v);
    guard(() => { if (!(k > 0)) throw new Error('The scale factor must be a positive number.'); const free = this.freeKeys(); if (free.length) store.commit('Scale keyframes', pr => { this.selKeys = scaleKeys(pr.animation, free, k, store.frame); }); });
  }
  /** Pixels per frame that show the whole timeline. */
  private fitting() { const a = store.project.animation; return ((this.canvas.clientWidth || 600) - 20) / Math.max(1, a.end - a.start); }
  private fit() { const a = store.project.animation; this.ppf = this.fitting(); this.view0 = a.start - 10 / this.ppf; this.draw(); }

  // ---------------- drawing ----------------
  draw() {
    const c = this.canvas, W = c.clientWidth, H = c.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== W * dpr || c.height !== H * dpr) { c.width = W * dpr; c.height = H * dpr; }
    const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const a = store.project.animation, css = getComputedStyle(document.body);
    const col = (v: string) => css.getPropertyValue(v).trim() || '#888';
    g.fillStyle = col('--bg-1'); g.fillRect(0, 0, W, H);
    // out-of-range shading
    g.fillStyle = 'rgba(0,0,0,.25)';
    g.fillRect(0, 0, Math.max(0, this.fx(a.start)), H); g.fillRect(this.fx(a.end), 0, W, H);
    // ruler ticks
    const wide = Math.max(1, (52 * store.prefs.uiScale) / this.ppf), ten = 10 ** Math.floor(Math.log10(wide)), step = [1, 2, 5, 10].map(k => k * ten).find(s => s >= wide)!; // 1, 2, 5, 10, 20, 50 and so on
    g.font = `${12 * store.prefs.uiScale}px ${col('--mono')}`; g.textBaseline = 'middle';
    g.strokeStyle = col('--line'); g.fillStyle = col('--text-2');
    const first = Math.floor(this.view0 / step) * step; let taken = -Infinity; // up to where the last number reaches
    for (let f = first; this.fx(f) < W; f += step) {
      const x = Math.round(this.fx(f)) + 0.5;
      g.beginPath(); g.moveTo(x, 2); g.lineTo(x, RULER * 0.45); g.moveTo(x, RULER); g.lineTo(x, H); g.stroke();
      const label = String(f), tw = g.measureText(label).width, at = x + 3 + tw > W ? x - 4 - tw : x + 4; if (at < taken + 4) continue;
      g.fillText(label, at, RULER * 0.26); taken = at + tw;
    }
    g.strokeStyle = col('--line'); g.beginPath(); g.moveTo(0, RULER + 0.5); g.lineTo(W, RULER + 0.5); g.moveTo(0, RULER + RANGE_ROW + 0.5); g.lineTo(W, RULER + RANGE_ROW + 0.5); g.stroke();
    // ranges
    for (const r of a.ranges) {
      const x0 = this.fx(r.start), x1 = this.fx(r.end), sel = store.isSelected('range', r.id), hov = this.isOver('range', r.id);
      g.globalAlpha = (r.active ? 0.28 : 0.1) + (hov ? 0.18 : 0); g.fillStyle = r.color; g.fillRect(x0, RULER + 2, x1 - x0, RANGE_ROW - 4);
      g.globalAlpha = 0.07; g.fillRect(x0, RULER + RANGE_ROW, x1 - x0, H);
      g.globalAlpha = 1; g.strokeStyle = sel ? col('--select') : r.color; g.lineWidth = sel ? 2 : 1;
      if (!r.active) g.setLineDash([4, 3]); // switched off: dashed, and it says so
      g.strokeRect(x0 + 0.5, RULER + 2.5, x1 - x0 - 1, RANGE_ROW - 5); g.lineWidth = 1; g.setLineDash([]);
      g.fillStyle = r.color; g.fillRect(x0, RULER + 2, 3, RANGE_ROW - 4); g.fillRect(x1 - 3, RULER + 2, 3, RANGE_ROW - 4);
      g.fillStyle = col('--text-0'); g.save(); g.beginPath(); g.rect(x0 + 5, RULER, Math.max(0, x1 - x0 - 10), RANGE_ROW); g.clip(); g.fillText(r.active ? r.name : `${r.name} (off)`, x0 + 6, RULER + RANGE_ROW / 2); g.restore();
    }
    // keyframe rows
    g.save(); g.beginPath(); g.rect(0, RULER + RANGE_ROW, W, H); g.clip();
    const ts = this.tracks(), d = this.drag;
    ts.forEach((t, i) => {
      const y = RULER + RANGE_ROW + i * ROW - this.scrollY;
      g.strokeStyle = col('--bg-2'); g.beginPath(); g.moveTo(0, y + ROW + 0.5); g.lineTo(W, y + ROW + 0.5); g.stroke();
      if (t.keys.length > 1) { g.strokeStyle = col('--line-strong'); g.beginPath(); g.moveTo(this.fx(t.keys[0].frame), y + ROW / 2); g.lineTo(this.fx(t.keys[t.keys.length - 1].frame), y + ROW / 2); g.stroke(); }
      for (const k of t.keys) {
        const sel = this.isSel(t.id, k.frame), off = sel && !t.locked && d?.kind === 'keys' ? (d.moved ?? 0) : 0;
        const x = this.fx(k.frame + off), cy = y + ROW / 2;
        g.fillStyle = sel ? col('--select') : t.locked ? '#5d6472' : t.target.startsWith('joint:') ? col('--ctl-timeline') : col('--text-1');
        const hov = this.isOver('key', t.id, k.frame), R = sel || hov ? 6 : 5;
        g.beginPath(); g.moveTo(x, cy - R); g.lineTo(x + R, cy); g.lineTo(x, cy + R); g.lineTo(x - R, cy); g.closePath(); g.fill();
        if (sel || hov) { g.strokeStyle = col(sel ? '--text-0' : '--hover'); g.lineWidth = sel ? 1.5 : 1; g.stroke(); g.lineWidth = 1; }
        if (k.interp === 'step') { g.strokeStyle = col('--bg-1'); g.strokeRect(x - 1.5, cy - 1.5, 3, 3); }
      }
    });
    g.restore();
    // markers, on the lower line of the ruler; a long name stops before the next marker
    const row = RULER * 0.72, marks = [...a.markers].sort((p, q) => p.frame - q.frame);
    marks.forEach((m, i) => {
      const x = this.fx(m.frame), sel = store.isSelected('marker', m.id), next = marks.slice(i + 1).find(n => n.frame > m.frame), end = Math.min(W, next ? this.fx(next.frame) - 8 : W), tw = g.measureText(m.name).width;
      g.fillStyle = sel ? col('--select') : col('--warn');
      g.beginPath(); g.moveTo(x - 5, row - 5); g.lineTo(x + 5, row - 5); g.lineTo(x, row + 5); g.closePath(); g.fill();
      if (sel || this.isOver('marker', m.id)) { g.strokeStyle = col(sel ? '--text-0' : '--hover'); g.stroke(); }
      g.strokeStyle = 'rgba(232,197,71,.35)'; g.beginPath(); g.moveTo(x + 0.5, row + 5); g.lineTo(x + 0.5, H); g.stroke();
      const left = !next && x + 9 + tw > W && x - 9 - tw > 0; // the last one may write to its left
      g.save(); g.beginPath(); g.rect(left ? 0 : x + 8, RULER * 0.45, left ? x - 8 : Math.max(0, end - x - 8), RULER * 0.55); g.clip();
      g.fillStyle = col('--text-1'); g.fillText(m.name, left ? x - 9 - tw : x + 9, row); g.restore();
    });
    // box select
    if (d?.kind === 'box') { g.strokeStyle = col('--select'); g.setLineDash([3, 3]); g.strokeRect(Math.min(d.x0, d.x1!), Math.min(d.y0, d.y1!), Math.abs(d.x1! - d.x0), Math.abs(d.y1! - d.y0)); g.setLineDash([]); }
    // playhead
    const px = Math.round(this.fx(this.sim.primary ? this.sim.primary.frame() : store.frame)) + 0.5;
    g.strokeStyle = col('--accent'); g.lineWidth = 1.5; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke(); g.lineWidth = 1;
    g.fillStyle = col('--accent'); g.fillRect(px - 4, 0, 8, 6);
  }
}

