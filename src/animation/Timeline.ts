// Keyframe tracks and time ranges. Pure functions over AnimationData.
import type { AnimationData, Keyframe, Project, SceneObject, Track, Vec3 } from '../model/types';
import { uid } from '../model/defaults';

export function evaluateTrack(t: Track, frame: number): number[] | null {
  const k = t.keys;
  if (!k.length) return null;
  if (frame <= k[0].frame) return k[0].value;
  if (frame >= k[k.length - 1].frame) return k[k.length - 1].value;
  let i = 0; while (k[i + 1].frame < frame) i++;
  const a = k[i], b = k[i + 1];
  if (a.interp === 'step') return a.value;
  const u = (frame - a.frame) / (b.frame - a.frame || 1);
  return a.value.map((v, n) => v + ((b.value[n] ?? v) - v) * u);
}

export const findTrack = (anim: AnimationData, target: string) => anim.tracks.find(t => t.target === target) ?? null;

export function trackValue(anim: AnimationData, target: string, frame: number): number[] | null {
  const t = findTrack(anim, target);
  return t ? evaluateTrack(t, frame) : null;
}

export function setKey(anim: AnimationData, target: string, frame: number, value: number[], interp: Keyframe['interp'] = 'linear'): Track {
  let t = findTrack(anim, target);
  if (!t) { t = { id: uid(), target, locked: false, keys: [] }; anim.tracks.push(t); }
  if (t.locked) throw new Error('This track is locked. Unlock it to add keyframes.');
  const f = Math.round(frame), ex = t.keys.find(k => k.frame === f);
  if (ex) ex.value = [...value]; else t.keys.push({ frame: f, value: [...value], interp });
  t.keys.sort((a, b) => a.frame - b.frame);
  return t;
}

export interface KeyRef { trackId: string; frame: number }

/** The nearest frame the playhead can go to. */
export const clampFrame = (anim: AnimationData, f: number) => Math.max(anim.start, Math.min(anim.end, Math.round(f)));
/** How far something that reaches from frame `a` to `b` moves when it is asked to move by `delta`: up to the ends of the timeline. What lies beyond an end already may only come back. */
export const clampMove = (anim: AnimationData, a: number, b: number, delta: number) => Math.max(Math.min(0, anim.start - a), Math.min(Math.max(0, anim.end - b), delta));
const isRef = (refs: KeyRef[], t: Track, k: Keyframe) => refs.some(r => r.trackId === t.id && r.frame === k.frame);
/** The same for keys: they keep their distances, so the first or last one to reach an end stops them all. */
export function clampKeys(anim: AnimationData, refs: KeyRef[], delta: number): number {
  const f = anim.tracks.flatMap(t => (t.locked ? [] : t.keys.filter(k => isRef(refs, t, k)).map(k => k.frame)));
  return f.length ? clampMove(anim, Math.min(...f), Math.max(...f), delta) : 0;
}

const PLACE = { position: 'p', rotation: 'r', scale: 's' } as const;
type Place = SceneObject['transform'];
const keysOf = (anim: AnimationData, o: SceneObject, k: string) => { const t = findTrack(anim, `obj:${o.id}:${k}`); return t?.keys.length ? t : null; };
/** Where an object is seen at a frame: its keys decide, and its own values only where it has none. */
export function placeAt(anim: AnimationData, o: SceneObject, frame: number): Place {
  const at = (k: keyof typeof PLACE) => { const t = keysOf(anim, o, k); return [...(t ? evaluateTrack(t, frame)! : o.transform[PLACE[k]])] as Vec3; };
  return { p: at('position'), r: at('rotation'), s: at('scale') };
}
/** Give an object a new place. What has keys gets one at this frame, or the change would not be seen. Returns what was keyed. */
export function setPlace(anim: AnimationData, o: SceneObject, to: Partial<Place>, frame: number): string[] {
  const now = placeAt(anim, o, frame), out: string[] = [];
  for (const [k, slot] of Object.entries(PLACE)) {
    const v = to[slot]; if (!v) continue;
    if (keysOf(anim, o, k) && v.some((x, i) => Math.abs(x - now[slot][i]) > 1e-6)) { setKey(anim, `obj:${o.id}:${k}`, frame, v); out.push(k); }
    o.transform[slot] = v;
  }
  return out;
}

/** The key to select next with the keyboard: along its track, or the nearest one on the track above or below. */
export function stepKey(tracks: Track[], from: KeyRef | null, dir: 'next' | 'prev' | 'up' | 'down', frame: number): KeyRef | null {
  const full = tracks.filter(t => t.keys.length), i = full.findIndex(t => t.id === from?.trackId), at = i < 0 ? frame : from!.frame;
  const near = (t: Track): KeyRef => ({ trackId: t.id, frame: t.keys.reduce((a, b) => (Math.abs(b.frame - at) < Math.abs(a.frame - at) ? b : a)).frame });
  if (!full.length) return null;
  if (i < 0) return near(full[0]);
  if (dir === 'up' || dir === 'down') { const t = full[i + (dir === 'down' ? 1 : -1)]; return t ? near(t) : from; }
  const k = dir === 'next' ? full[i].keys.find(k => k.frame > at) : [...full[i].keys].reverse().find(k => k.frame < at);
  return k ? { trackId: full[i].id, frame: k.frame } : from;
}

export function deleteKeys(anim: AnimationData, refs: KeyRef[]) {
  for (const t of anim.tracks) if (!t.locked) t.keys = t.keys.filter(k => !refs.some(r => r.trackId === t.id && r.frame === k.frame));
  anim.tracks = anim.tracks.filter(t => t.keys.length || t.locked);
}

/** Move keys by `delta` frames, within the timeline; collisions overwrite the destination. */
export function shiftKeys(anim: AnimationData, refs: KeyRef[], delta: number): KeyRef[] {
  delta = Math.round(clampKeys(anim, refs, delta));
  return retime(anim, refs, f => f + delta);
}

/** Give keys other frames. A key that stands there already is replaced. */
function retime(anim: AnimationData, refs: KeyRef[], to: (frame: number) => number): KeyRef[] {
  const out: KeyRef[] = [];
  for (const t of anim.tracks) {
    if (t.locked) continue;
    const mine = t.keys.filter(k => isRef(refs, t, k)), dest = new Set(mine.map(k => to(k.frame)));
    if (dest.size < mine.length) throw new Error('This would put several keys of a track on one frame. Use a larger factor.');
    t.keys = t.keys.filter(k => mine.includes(k) || !dest.has(k.frame));
    for (const k of mine) { k.frame = to(k.frame); out.push({ trackId: t.id, frame: k.frame }); }
    t.keys.sort((a, b) => a.frame - b.frame);
  }
  return out;
}

/** Scale timing of keys around `pivot`. */
export function scaleKeys(anim: AnimationData, refs: KeyRef[], factor: number, pivot: number): KeyRef[] {
  const to = (f: number) => Math.round(pivot + (f - pivot) * factor), far = refs.map(r => to(r.frame)).find(f => f < anim.start || f > anim.end);
  if (far !== undefined) throw new Error(`This would put a key on frame ${far}, but the timeline goes from ${anim.start} to ${anim.end}. Use a smaller factor, or change the end of the timeline.`);
  return retime(anim, refs, to);
}

export interface Clipboard { base: number; items: { target: string; frame: number; value: number[]; interp: Keyframe['interp'] }[] }

export function copyKeys(anim: AnimationData, refs: KeyRef[]): Clipboard {
  const items: Clipboard['items'] = [];
  for (const t of anim.tracks) for (const k of t.keys) if (refs.some(r => r.trackId === t.id && r.frame === k.frame)) items.push({ target: t.target, frame: k.frame, value: [...k.value], interp: k.interp });
  return { base: Math.min(...items.map(i => i.frame)), items };
}

/** Whether what a track moves still exists. */
export function hasTarget(p: Project, target: string): boolean {
  const [kind, a, b] = target.split(':'), agent = p.agents.find(x => x.id === a);
  if (kind === 'obj' || kind === 'emitter') return p.objects.some(o => o.id === a);
  if (kind === 'joint') return !!agent?.joints.some(j => j.id === b);
  if (kind === 'sensor') return !!agent?.sensors.some(s => s.id === b);
  return kind !== 'reward' || p.rewards.some(r => r.id === a);
}

/** Paste keys from frame `at` on, or earlier when they would reach past the end. */
export function pasteKeys(anim: AnimationData, clip: Clipboard, at: number): KeyRef[] {
  const span = Math.max(...clip.items.map(i => i.frame)) - clip.base;
  if (span > anim.end - anim.start) throw new Error(`The copied keys are ${span} frames long, longer than the timeline. Change its end first.`);
  at = clampFrame(anim, Math.min(at, anim.end - span));
  return clip.items.map(i => { const t = setKey(anim, i.target, at + (i.frame - clip.base), i.value, i.interp); return { trackId: t.id, frame: at + (i.frame - clip.base) }; });
}

/** Is an item with this range assignment active at frame? Inactive ranges never activate. */
export function rangeActive(p: Project, rangeId: string | null, frame: number): boolean {
  if (!rangeId) return true;
  const r = p.animation.ranges.find(x => x.id === rangeId);
  if (!r) return true;
  return r.active && frame >= r.start && frame <= r.end;
}
/** Whether an object is there at a frame: inside its time range, and not switched off by a key. */
export const activeAt = (p: Project, o: SceneObject, frame: number) => rangeActive(p, o.rangeId, frame) && (trackValue(p.animation, `obj:${o.id}:active`, frame)?.[0] ?? 1) > 0.5;
/** The frame that a run has reached after t seconds. */
export function frameAt(an: AnimationData, t: number): number {
  const f = t * an.fps, len = an.end - an.start + 1;
  return an.loop ? an.start + (f % len) : Math.min(an.end, an.start + f);
}

/** Items associated with a range, for the range inspector. */
export function rangeMembers(p: Project, rangeId: string): string[] {
  const out: string[] = [];
  for (const o of p.objects) if (o.rangeId === rangeId) out.push(`${o.type === 'emitter' ? 'Particles' : o.type === 'zone' ? 'Objective' : 'Object'}: ${o.name}`);
  for (const a of p.agents) for (const j of a.joints) if (j.rangeId === rangeId) out.push(`Joint: ${a.name} / ${j.name}`);
  for (const r of p.rewards) if (r.rangeId === rangeId) out.push(`Rule: ${r.name}`);
  return out;
}

export function describeTarget(p: Project, target: string): string {
  const [kind, a, b, c] = target.split(':');
  if (kind === 'obj' || kind === 'emitter') return `${p.objects.find(o => o.id === a)?.name ?? '?'} · ${b}`;
  if (kind === 'joint') { const ag = p.agents.find(x => x.id === a); return `${ag?.joints.find(j => j.id === b)?.name ?? '?'} · ${c}`; }
  if (kind === 'reward') return `Rule ${p.rewards.find(r => r.id === a)?.name ?? '?'} · active`;
  if (kind === 'event') return `Event · ${a}`;
  return target;
}
