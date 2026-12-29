// The timeline has one range for everything on it, keys are never lost by moving them, and playing ends where it says.
import { beforeEach, describe, expect, it } from 'vitest';
import { clampKeys, clampMove, copyKeys, hasTarget, pasteKeys, placeAt, scaleKeys, setKey, setPlace, shiftKeys, stepKey } from '../src/animation/Timeline';
import { newPrimitive, newProject } from '../src/model/defaults';
import type { Project, SceneObject, Vec3 } from '../src/model/types';
import { store } from '../src/app/Store';
import { templateById } from '../src/templates/templates';

let p: Project, o: SceneObject; const pos = () => p.animation.tracks.find(t => t.target.endsWith(':position'))!, frames = () => pos().keys.map(k => k.frame), key = (f: number, x: number) => setKey(p.animation, `obj:${o.id}:position`, f, [x, 0, 0]), ref = (...f: number[]) => f.map(frame => ({ trackId: pos().id, frame }));
beforeEach(() => { p = newProject('x'); o = newPrimitive('cube'); p.objects.push(o); p.animation.start = 0; p.animation.end = 120; key(0, 1); key(10, 2); key(20, 3); });

describe('moving keys', () => {
  it('stops at the ends, and keeps their distances', () => { expect(shiftKeys(p.animation, ref(10, 20), -15)).toEqual(ref(0, 10)); expect(frames()).toEqual([0, 10]); expect(pos().keys.map(k => k.value[0])).toEqual([2, 3]); shiftKeys(p.animation, ref(0, 10), 500); expect(frames()).toEqual([110, 120]); });
  it('lets what lies outside come back, but not go further', () => { pos().keys[2].frame = 150; expect(clampKeys(p.animation, ref(150), 5)).toBe(0); expect(clampKeys(p.animation, ref(150), -40)).toBe(-40); expect(clampMove(p.animation, -5, 30, -3)).toBe(0); expect(clampMove(p.animation, -5, 30, 3)).toBe(3); });
});
describe('scaling keys', () => {
  it('the key that was scaled wins', () => { scaleKeys(p.animation, ref(20), 0.5, 0); expect(frames()).toEqual([0, 10]); expect(pos().keys[1].value[0]).toBe(3); });
  it('refuses to merge the selected keys or to leave the timeline', () => { const was = structuredClone(p.animation); expect(() => scaleKeys(p.animation, ref(0, 10, 20), 0.001, 0)).toThrow(/several keys/); expect(() => scaleKeys(p.animation, ref(20), 10, 0)).toThrow(/frame 200.*0 to 120/); expect(p.animation).toEqual(was); });
});
describe('pasting keys', () => {
  it('ends within the timeline', () => { const c = copyKeys(p.animation, ref(0, 10, 20)); expect(pasteKeys(p.animation, c, 115).map(k => k.frame)).toEqual([100, 110, 120]); p.animation.end = 15; expect(() => pasteKeys(p.animation, c, 0)).toThrow(/20 frames long/); });
  it('knows whether there is still something to move', () => { const t = pos().target; expect(hasTarget(p, t)).toBe(true); p.objects = []; expect(hasTarget(p, t)).toBe(false); const q = templateById('biped').build('b'), a = q.agents[0]; expect([hasTarget(q, `joint:${a.id}:${a.joints[1].id}:angle`), hasTarget(q, `joint:${a.id}:gone:angle`), hasTarget(q, 'event:x')]).toEqual([true, false, true]); });
});
it('a new place for an animated object is a key, and is where it is seen', () => {
  expect(placeAt(p.animation, o, 15).p).toEqual([2.5, 0, 0]);
  expect(setPlace(p.animation, o, { p: [7, 0, 0], r: [0, 45, 0] }, 15)).toEqual(['position']); expect(frames()).toEqual([0, 10, 15, 20]); expect(placeAt(p.animation, o, 15)).toEqual({ p: [7, 0, 0], r: [0, 45, 0], s: [1, 1, 1] });
  expect(setPlace(p.animation, o, { p: [7, 0, 0] }, 15)).toEqual([]); // the same place again: no key
  pos().locked = true; expect(() => setPlace(p.animation, o, { p: [1, 1, 1] }, 30)).toThrow(/locked/);
});
it('keys can be stepped through along and across the tracks', () => {
  setKey(p.animation, `obj:${o.id}:rotation`, 12, [0, 0, 0] as Vec3); const [a, b] = p.animation.tracks, at = (t: typeof a, frame: number) => ({ trackId: t.id, frame });
  expect(stepKey(p.animation.tracks, null, 'next', 9)).toEqual(at(a, 10)); expect(stepKey(p.animation.tracks, at(a, 10), 'next', 0)).toEqual(at(a, 20)); expect(stepKey(p.animation.tracks, at(a, 20), 'next', 0)).toEqual(at(a, 20));
  expect(stepKey(p.animation.tracks, at(a, 20), 'down', 0)).toEqual(at(b, 12)); expect(stepKey(p.animation.tracks, at(b, 12), 'up', 0)).toEqual(at(a, 10)); expect(stepKey([], null, 'next', 0)).toBeNull();
});
it('leaving the timeline or opening a project stops it', () => {
  let told = 0; store.on('sim', () => { told++; }); store.load(p); store.setMode('animate'); store.playing = 1; store.setMode('build'); expect([store.playing, told]).toEqual([0, 1]); store.playing = 1; store.load(newProject('y')); expect([store.playing, told]).toEqual([0, 2]);
});
