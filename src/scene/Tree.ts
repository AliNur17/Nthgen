// Parents and children of scene objects. Whatever changes a parent goes through here, so that what stands somewhere stays there.
import type { Project, SceneObject, Vec3 } from '../model/types';
import { uid } from '../model/defaults';
import { bounds } from '../geometry/MeshData';
import { quat, v3 } from '../util/math';
import { isShown, toParent, toWorld, worldTransform, type WorldTf } from './SceneUtil';

const none: WorldTf = { p: [0, 0, 0], q: quat.id(), s: [1, 1, 1] };
const round = (v: Vec3) => v.map(x => Math.round(x * 1e5) / 1e5 + 0) as Vec3;
const byId = (p: Project, id: string | null) => (id ? p.objects.find(o => o.id === id) : undefined);

/** An object and everything inside it, parents first. */
export function branch(p: Project, top: SceneObject): SceneObject[] {
  const out = [top];
  for (let i = 0; i < out.length; i++) for (const o of p.objects) if (o.parentId === out[i].id && !out.includes(o)) out.push(o);
  return out;
}

/** The given objects without those that are inside another of them: these move, copy or join a group on their own. */
export function tops(p: Project, objs: SceneObject[]): SceneObject[] {
  const inside = (o: SceneObject | undefined, n = 0): boolean => { const up = o && byId(p, o.parentId); return !!up && n < 100 && (objs.includes(up) || inside(up, n + 1)); };
  return objs.filter(o => !inside(o));
}

/** Put an object under another parent (null: under none). It stays where it is, and so do its keys on the timeline. */
export function moveUnder(p: Project, o: SceneObject, parentId: string | null) {
  if (o.parentId === parentId) return;
  const old = byId(p, o.parentId), up = byId(p, parentId);
  if (up && branch(p, o).includes(up)) throw new Error('An object cannot be put inside itself or something it contains.');
  const from = old ? worldTransform(p, old) : none, to = up ? worldTransform(p, up) : none;
  const place = (v: Vec3) => round(toParent(to, { ...none, p: toWorld(from, v) }).p), size = (v: Vec3) => round(v.map((c, i) => (c * from.s[i]) / (to.s[i] || 1)) as Vec3);
  const straight = [from, to].every(t => Math.abs(t.q[3]) > 1 - 1e-12); // nothing is turned: keep the angles as they were typed
  const turn = (v: Vec3) => (straight ? v : round(quat.toEulerDeg(quat.mul(quat.mul(quat.inv(to.q), from.q), quat.fromEulerDeg(v)))));
  const put = { position: place, rotation: turn, scale: size }, t = o.transform;
  o.transform = { p: place(t.p), r: turn(t.r), s: size(t.s) };
  for (const [what, f] of Object.entries(put)) for (const tr of p.animation.tracks) if (tr.target === `obj:${o.id}:${what}`) for (const k of tr.keys) k.value = f(k.value as Vec3);
  o.parentId = parentId;
}

/** Before an object goes away: what is directly inside it moves up to its parent. */
export function releaseChildren(p: Project, o: SceneObject) {
  for (const c of p.objects) if (c.parentId === o.id) moveUnder(p, c, byId(p, o.parentId)?.id ?? null);
}

/** Nothing points any more at what has gone: rules and sensors have no target, zones count the root body again. */
export function forget(p: Project, gone: Set<string>) {
  const clear = <K extends string>(x: { [k in K]?: string | null }, ...ks: K[]) => { for (const k of ks) if (gone.has(x[k] ?? '')) x[k] = null; };
  for (const o of p.objects) if (o.zone) clear(o.zone, 'body');
  for (const a of p.agents) for (const x of [...a.sensors, ...a.actions]) clear(x, 'targetId');
  for (const r of p.rewards) clear(r, 'targetId', 'jointId', 'after');
}

/** Takes a rule out. What waited for it now waits for what it waited for itself. */
export function deleteRule(p: Project, id: string) {
  const after = p.rewards.find(r => r.id === id)?.after ?? null;
  p.rewards = p.rewards.filter(r => r.id !== id);
  for (const r of p.rewards) if (r.after === id) r.after = after;
}

/** Copies of an object and everything inside it, not yet added to the project. What pointed into the original points into the copy. `ids` tells which copy belongs to what. */
export function copyBranch(p: Project, top: SceneObject, ids = new Map<string, string>()): SceneObject[] {
  const all = branch(p, top), to = (id: string) => ids.get(id) ?? id; for (const o of all) ids.set(o.id, uid());
  return all.map(o => {
    const c = structuredClone(o); c.id = to(o.id); if (c.parentId) c.parentId = to(c.parentId);
    if (c.emitter?.attach.id) c.emitter.attach.id = to(c.emitter.attach.id);
    return c;
  });
}

/** The nearest place to `at` where a box of this size, standing on it, touches no object and no agent. */
export function freePlace(p: Project, at: Vec3, size: Vec3, step = 0.5): Vec3 {
  type Box = { min: Vec3; max: Vec3 };
  const taken: Box[] = p.objects.filter(o => o.type === 'mesh' && o.mesh?.V.length && isShown(p, o)).map(o => { const tf = worldTransform(p, o); return bounds(o.mesh!.V.map(v => toWorld(tf, v))); });
  for (const a of p.agents) {
    const root = a.joints.find(j => !j.parentId); if (!root || !a.visible) continue;
    const q = quat.fromEulerDeg(a.spawn.r), pts = a.joints.flatMap(j => { // each body as a ball around its node, which is enough to stay clear of it
      const c = v3.add(a.spawn.p, quat.rotate(q, v3.sub(j.position, root.position)));
      const r = Math.max(0.1, ...a.parts.filter(x => x.jointId === j.id).map(x => v3.len(x.offset) + (x.mesh?.V.length ? Math.max(...x.mesh.V.map(v3.len)) : v3.len(x.size) / 2)));
      return [v3.add(c, [r, r, r]), v3.sub(c, [r, r, r])];
    });
    taken.push(bounds(pts));
  }
  const gap = 0.05, free = (c: Vec3) => !taken.some(b => [0, 1, 2].every(i => { const lo = i === 1 ? c[1] : c[i] - size[i] / 2, hi = i === 1 ? c[1] + size[1] : c[i] + size[i] / 2; return lo < b.max[i] - (i === 1 ? 1e-6 : -gap) && hi > b.min[i] - (i === 1 ? 0 : gap); }));
  const spots: Vec3[] = [];
  for (let x = -20; x <= 20; x++) for (let z = -20; z <= 20; z++) spots.push([at[0] + x * step, at[1], at[2] + z * step]);
  return spots.sort((a, b) => v3.dist(a, at) - v3.dist(b, at)).find(free) ?? at;
}
