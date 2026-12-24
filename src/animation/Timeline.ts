// Keyframe tracks and time ranges. Pure functions over AnimationData.
import type { AnimationData, Keyframe, Project, Track } from '../model/types';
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

export function deleteKeys(anim: AnimationData, refs: KeyRef[]) {
  for (const t of anim.tracks) if (!t.locked) t.keys = t.keys.filter(k => !refs.some(r => r.trackId === t.id && r.frame === k.frame));
  anim.tracks = anim.tracks.filter(t => t.keys.length || t.locked);
}

/** Move keys by `delta` frames; collisions overwrite the destination. */
export function shiftKeys(anim: AnimationData, refs: KeyRef[], delta: number): KeyRef[] {
  const out: KeyRef[] = [];
  for (const t of anim.tracks) {
    if (t.locked) continue;
    const mine = t.keys.filter(k => refs.some(r => r.trackId === t.id && r.frame === k.frame));
    if (!mine.length) continue;
    const dest = new Set(mine.map(k => Math.round(k.frame + delta)));
    t.keys = t.keys.filter(k => mine.includes(k) || !dest.has(k.frame));
    for (const k of mine) { k.frame = Math.round(k.frame + delta); out.push({ trackId: t.id, frame: k.frame }); }
    t.keys.sort((a, b) => a.frame - b.frame);
  }
  return out;
}

/** Scale timing of keys around `pivot`. */
export function scaleKeys(anim: AnimationData, refs: KeyRef[], factor: number, pivot: number): KeyRef[] {
  const out: KeyRef[] = [];
  for (const t of anim.tracks) {
    if (t.locked) continue;
    for (const k of t.keys) if (refs.some(r => r.trackId === t.id && r.frame === k.frame)) { k.frame = Math.round(pivot + (k.frame - pivot) * factor); out.push({ trackId: t.id, frame: k.frame }); }
    const seen = new Set<number>(); t.keys = t.keys.sort((a, b) => a.frame - b.frame).filter(k => (seen.has(k.frame) ? false : (seen.add(k.frame), true)));
  }
  return out;
}

export interface Clipboard { base: number; items: { target: string; frame: number; value: number[]; interp: Keyframe['interp'] }[] }

export function copyKeys(anim: AnimationData, refs: KeyRef[]): Clipboard {
  const items: Clipboard['items'] = [];
  for (const t of anim.tracks) for (const k of t.keys) if (refs.some(r => r.trackId === t.id && r.frame === k.frame)) items.push({ target: t.target, frame: k.frame, value: [...k.value], interp: k.interp });
  return { base: Math.min(...items.map(i => i.frame)), items };
}

export function pasteKeys(anim: AnimationData, clip: Clipboard, at: number): KeyRef[] {
  return clip.items.map(i => { const t = setKey(anim, i.target, at + (i.frame - clip.base), i.value, i.interp); return { trackId: t.id, frame: at + (i.frame - clip.base) }; });
}

/** Is an item with this range assignment active at frame? Inactive ranges never activate. */
export function rangeActive(p: Project, rangeId: string | null, frame: number): boolean {
  if (!rangeId) return true;
  const r = p.animation.ranges.find(x => x.id === rangeId);
  if (!r) return true;
  return r.active && frame >= r.start && frame <= r.end;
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
