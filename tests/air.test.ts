// The air: wind, gusts, eddies, dust, and zones with air of their own.
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultAir, newAction, newJoint, newPart, newPrimitive, newSensor, newZone } from '../src/model/defaults';
import type { AirProps, Project, Vec3 } from '../src/model/types';
import { airField, airflow, DUST_REACH, dustNoise, pushAir, sight } from '../src/physics/Air';
import { Sim, initPhysics, type ZoneRt } from '../src/physics/Sim';
import { AirView } from '../src/editor/AirView';
import { worldTransform } from '../src/scene/SceneUtil';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { rng, v3 } from '../src/util/math';
import { cube, looseBody, play } from './scenes';

beforeAll(() => initPhysics());

const still: AirProps = { ...defaultAir(), wind: [0, 0, 0] };
const near = (a: Vec3, b: Vec3, e = 1e-6) => a.forEach((x, i) => expect(Math.abs(x - b[i])).toBeLessThan(e));
const airZone = (p: Project, at: Vec3, size: Vec3, air: Partial<AirProps>) => { const z = newZone('air', at); z.transform.s = size; z.zone!.air = { ...still, ...air }; p.objects.push(z); return z; };
const zonesOf = (p: Project): ZoneRt[] => p.objects.filter(o => o.zone).map(o => ({ o, tf: worldTransform(p, o), inside: false, touched: false, done: false }));
const fieldOf = (p: Project, seed = 1) => airField(p, zonesOf(p), seed)!;
const spread = (xs: number[]) => { const m = xs.reduce((s, x) => s + x, 0) / xs.length; return { mean: m, sd: Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length) }; };

describe('the wind', () => {
  it('swells and drops by the strength of its gusts, once in every period, along its own direction', () => {
    const { p } = looseBody(); p.settings.air = { ...still, wind: [0, 0, 8], gust: 3, period: 5 };
    const f = fieldOf(p), zs = Array.from({ length: 50000 }, (_, i) => f([0, 2, 0], i / 50).wind);
    expect(zs.every(w => w[0] === 0 && w[1] === 0)).toBe(true);
    const z = zs.map(w => w[2]), up = z.filter((x, i) => i && z[i - 1] < 8 && x >= 8).length; // in 1000 s
    expect(Math.max(...z)).toBeGreaterThan(10.8); expect(Math.max(...z)).toBeLessThanOrEqual(11);
    expect(Math.min(...z)).toBeLessThan(5.2); expect(Math.min(...z)).toBeGreaterThanOrEqual(5);
    expect(Math.abs(spread(z).mean - 8)).toBeLessThan(0.05);
    expect(up / 200).toBeGreaterThan(0.9); expect(up / 200).toBeLessThan(1.3);
  });
  it('blows in eddies whose usual strength is the turbulence, in every direction', () => {
    const { p } = looseBody(); p.settings.air = { ...still, wind: [5, 0, 0], turbulence: 2, scale: 3 };
    const r = rng(9), got = Array.from({ length: 200 }, (_, seed) => fieldOf(p, seed)).flatMap(f => Array.from({ length: 50 }, () => f([r.range(-50, 50), r.range(0, 20), r.range(-50, 50)], r.range(0, 60)).wind));
    [5, 0, 0].forEach((mean, i) => { const s = spread(got.map(w => w[i])); expect(Math.abs(s.mean - mean)).toBeLessThan(0.1); expect(Math.abs(s.sd - 2)).toBeLessThan(0.1); });
    // at one place too: it does not stand still there
    const f = fieldOf(p), here = Array.from({ length: 20000 }, (_, i) => f([1, 1, 1], i / 20).wind);
    for (const i of [0, 1, 2]) expect(Math.abs(spread(here.map(w => w[i])).sd - 2)).toBeLessThan(0.2);
  });
  it('is nearly the same close by and has nothing in common as far apart as the scale', () => {
    const { p } = looseBody(); p.settings.air = { ...still, wind: [5, 0, 0], gust: 2, turbulence: 2, scale: 6 };
    const r = rng(3), alike = (gap: number) => {
      let ab = 0, aa = 0;
      for (let seed = 0; seed < 3000; seed++) {
        const f = fieldOf(p, seed), at: Vec3 = [r.range(-20, 20), 2, r.range(-20, 20)], turn = r.range(0, 7), t = r.range(0, 60), a = f(at, t).wind, b = f([at[0] + gap * Math.cos(turn), 2, at[2] + gap * Math.sin(turn)], t).wind;
        for (const i of [0, 1, 2]) { const m = i ? 0 : 5; ab += (a[i] - m) * (b[i] - m); aa += (a[i] - m) ** 2; }
      }
      return ab / aa;
    };
    expect(alike(0.3)).toBeGreaterThan(0.95); expect(Math.abs(alike(6))).toBeLessThan(0.2);
    const f = fieldOf(p); // smooth: no jump from one step to the next
    for (let i = 0; i < 600; i++) expect(v3.dist(f([0, 2, 0], i / 60).wind, f([0, 2, 0], (i + 1) / 60).wind)).toBeLessThan(0.6);
  });
  it('is another one with another seed, and the same bit for bit with the same', () => {
    const { p, a } = looseBody([0, 3, 0]); a.parts[0].density = 0.05; p.settings.air = { ...defaultAir(), gust: 2, turbulence: 1, dust: 0.4 };
    a.sensors.push(Object.assign(newSensor('raycast'), { range: 8 }));
    const run = (seed: number) => play(p, 3, s => JSON.stringify([s.rootPos(), s.bodyVel(null), s.sensorValues]), { sim: { seed, jitter: 0 } });
    expect(run(4)).toBe(run(4)); expect(run(4)).not.toBe(run(5));
  });
});

describe('the push of the air', () => {
  const inWind = (density: number, wind: Vec3, seconds: number, rotation: Vec3 = [0, 0, 0]) => {
    const { p, a } = looseBody([0, 3, 0]); a.parts[0].density = density; a.parts[0].size = [0.4, 0.1, 0.2]; a.parts[0].rotation = rotation; p.settings.air = { ...still, wind };
    return play(p, seconds, s => ({ v: s.bodyVel(null), at: s.rootPos(), m: s.rootBody().mass() }));
  };
  it('carries a light body along until it is nearly as fast as the wind, and never faster', () => {
    for (const w of [20, 40, 150]) {
      const { v } = inWind(0.01, [w, 0, 0], 4);
      expect(v[0]).toBeGreaterThan(w * 0.85); expect(v[0]).toBeLessThanOrEqual(w); expect(Math.abs(v[1]) + Math.abs(v[2])).toBeLessThan(1e-6);
    }
  });
  it('grows with the square of the wind and with the side that is turned to it', () => {
    const dt = 1 / 60, force = (wind: Vec3, rotation?: Vec3) => { const { v, m } = inWind(20, wind, dt, rotation); return v.map(x => x * m / dt); };
    near(force([10, 0, 0]) as Vec3, [0.6 * 0.1 * 0.2 * 100, 0, 0], 0.01);
    near(force([20, 0, 0]) as Vec3, [0.6 * 0.1 * 0.2 * 400, 0, 0], 0.05);
    near(force([0, 0, 10]) as Vec3, [0, 0, 0.6 * 0.4 * 0.1 * 100], 0.02);
    near(force([10, 0, 0], [0, 90, 0]) as Vec3, [0.6 * 0.4 * 0.1 * 100, 0, 0], 0.02); // a part that lies crosswise
  });
  it('takes a loose object along, lets a heavy one sleep, and does not add up from step to step', () => {
    const { p } = looseBody([0, 1, 9], 9.81); p.settings.air = { ...still, wind: [6, 0, 0] };
    const loose = (x: number, mass: number) => { const o = newPrimitive('sphere', [0, 0.25, x], [0.5, 0.5, 0.5]); o.physics.body = 'dynamic'; o.physics.mass = mass; p.objects.push(o); return o; };
    const ball = loose(0, 0.1), rock = cube(p, [0, 0.25, 4], [0.5, 0.5, 0.5]); rock.physics.body = 'dynamic'; rock.physics.mass = 200;
    play(p, 6, s => {
      const v = s.envBodies.get(ball.id)!.linvel(), r = s.envBodies.get(rock.id)!;
      expect(v.x).toBeGreaterThan(3); expect(v.x).toBeLessThan(6);
      expect(r.isSleeping()).toBe(true); expect(Math.abs(r.translation().x)).toBeLessThan(0.01);
      expect(s.envBodies.get(ball.id)!.userForce().x).toBeLessThan(0.6 * 0.25 * 36);
    });
  });
  it('leaves parts with a plate to the plate, and counts shapes behind each other once', () => {
    const push = (more: (a: ReturnType<typeof looseBody>['a']) => void) => {
      const { p, a } = looseBody([0, 3, 0]); p.settings.air = { ...still, wind: [10, 0, 0] }; a.parts[0].density = 5; more(a);
      return play(p, 1 / 60, s => s.bodyVel(null)[0] * s.rootBody().mass() * 60);
    }, one = 0.6 * 0.04 * 100;
    expect(push(() => {})).toBeCloseTo(one, 1);
    expect(push(a => a.parts.push(newPart(a.joints[0].id, 'box', [0.2, 0.2, 0.2], [0.3, 0, 0])))).toBeCloseTo(one, 1);
    expect(push(a => a.parts.push(newPart(a.joints[0].id, 'box', [0.2, 0.2, 0.2], [0, 0, 0.3])))).toBeCloseTo(2 * one, 1);
    expect(push(a => { a.parts[0].aero = 1; })).toBeCloseTo(0, 6); // its plate lies along the wind
    expect(push(a => { a.parts[0].aero = 1; a.parts.push(newPart(a.joints[0].id, 'box', [0.2, 0.2, 0.2], [0, 0, 0.3])); })).toBeCloseTo(one, 1);
  });
  it('reaches the bodies of every agent in the world, but not what was taken out', () => {
    const { p } = looseBody([0, 3, 0]); p.settings.air = { ...still, wind: [10, 0, 0] };
    const s = new Sim(p, null, null), guest = () => { const b = s.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 5)); s.world.createCollider(RAPIER.ColliderDesc.cuboid(0.1, 0.1, 0.1), b); return b; }, there = guest(), gone = guest(); gone.setEnabled(false);
    s.others.push({ bodies: new Map([['a', there], ['b', gone]]), agent: { parts: [] } } as unknown as Sim); pushAir(s, s.air!);
    expect(there.userForce().x).toBeGreaterThan(1); expect(gone.userForce().x).toBe(0); s.dispose();
  });
  it('slows more in dust, and reaches bodies without parts', () => {
    const { p, a } = looseBody([0, 3, 0]); a.parts = []; p.settings.air = { ...still, wind: [3, 0, 0] };
    const v = (dust: number) => { p.settings.air!.dust = dust; return play(p, 0.5, s => s.bodyVel(null)[0]); };
    expect(v(0)).toBeGreaterThan(0.01); expect(v(1) / v(0)).toBeGreaterThan(1.2); expect(v(1) / v(0)).toBeLessThan(1.31);
  });
});

describe('zones with air of their own', () => {
  it('act inside only; the last in the list wins; a hidden one does nothing', () => {
    const { p } = looseBody(); p.settings.air = { ...still, wind: [6, 0, 0] };
    airZone(p, [0, 1, 0], [4, 4, 4], { wind: [0, 0, 3], dust: 0.5, color: '#112233' });
    const lee = airZone(p, [0, 1, 0], [2, 2, 2], {});
    const f = fieldOf(p);
    near(f([5, 1, 0], 0).wind, [6, 0, 0]); near(f([1.8, 1, 0], 0).wind, [0, 0, 3]); near(f([0.5, 1, 0], 0).wind, [0, 0, 0]);
    expect(f([1.8, 1, 0], 0)).toMatchObject({ dust: 0.5, color: '#112233' }); expect(f([0, 1, 0], 0).dust).toBe(0);
    near(f([2.15, 1, 0], 0).wind, [3, 0, 1.5]); near(f([0, 3.15, 0], 0).wind, [3, 0, 1.5]); // half way through the edge, 0.3 m outside
    near(f([2.31, 1, 0], 0).wind, [6, 0, 0]);
    lee.visible = false; near(fieldOf(p)([0, 1, 0], 0).wind, [0, 0, 3]);
    delete p.settings.air; near(fieldOf(p)([5, 1, 0], 0).wind, [0, 0, 0]);
  });
  it('obey their time range and the key that switches them', () => {
    const { p } = looseBody(), z = airZone(p, [0, 1, 0], [4, 4, 4], { wind: [5, 0, 0] }), an = p.animation; an.loop = false; an.end = an.fps * 10;
    an.ranges.push({ id: 'r', name: 'R', start: an.fps * 2, end: an.fps * 4, color: '#fff', active: true } as typeof an.ranges[number]); z.rangeId = 'r';
    const at = (t: number) => fieldOf(p)([0, 1, 0], t).wind[0];
    expect([at(1), at(3), at(5)]).toEqual([0, 5, 0]);
    z.rangeId = null; an.tracks.push({ id: 't', target: `obj:${z.id}:active`, locked: false, keys: [{ frame: 0, value: [1], interp: 'step' }, { frame: an.fps * 3, value: [0], interp: 'step' }] } as unknown as typeof an.tracks[number]);
    expect([at(1), at(5)]).toEqual([5, 0]);
  });
  it('give shelter: behind a wall a body stays where the wind takes others away', () => {
    const { p, a } = looseBody([0, 1, 0]); a.parts[0].density = 0.1; p.settings.air = { ...defaultAir(), wind: [10, 0, 0], gust: 3, turbulence: 1 };
    const moved = () => play(p, 2, s => v3.dist(s.rootPos(), [0, 1, 0]));
    expect(moved()).toBeGreaterThan(1);
    airZone(p, [0, 1, 0], [2, 2, 2], {}); expect(moved()).toBeLessThan(1e-6);
  });
});

describe('dust', () => {
  it('ends rays early, the denser the sooner', () => {
    const { p } = looseBody(), mean = (dust: number, range: number) => { p.settings.air = { ...still, dust }; const f = fieldOf(p), r = rng(2); let sum = 0; for (let i = 0; i < 20000; i++) sum += sight(f, [0, 1, 0], [1, 0, 0], range, 0, r); return sum / 20000; };
    expect(mean(1, 1e9)).toBeGreaterThan(DUST_REACH * 0.97); expect(mean(1, 1e9)).toBeLessThan(DUST_REACH * 1.03);
    expect(mean(0.25, 1e9) / DUST_REACH).toBeCloseTo(4, 0); expect(mean(1, 5)).toBeLessThan(5); expect(mean(0, 5)).toBe(5);
  });
  it('shortens the rays of a sensor in a run', () => {
    const { p, a } = looseBody([0, 1, 0]); a.sensors.push(Object.assign(newSensor('raycast'), { range: 8, resolution: 5, normalize: false }));
    const mean = () => { let sum = 0, n = 0; play(p, 2, () => 0, { each: s => { for (const x of s.sensorValues) sum += x, n++; } }); return sum / n; };
    expect(mean()).toBeCloseTo(8, 5); p.settings.air = { ...still, dust: 1 }; expect(mean()).toBeLessThan(6);
  });
  it('blurs what sensors see at a distance, not what a body feels of itself', () => {
    const { p } = looseBody(); p.settings.air = { ...still, dust: 0.5 }; const f = fieldOf(p);
    for (const type of ['position', 'velocity', 'targetDistance', 'objectProximity', 'relativePosition'] as const) expect(dustNoise(f, type, [0, 1, 0], 0)).toBeCloseTo(0.05);
    for (const type of ['rotation', 'jointAngle', 'groundContact', 'raycast', 'airflow'] as const) expect(dustNoise(f, type, [0, 1, 0], 0)).toBe(0);
    p.settings.air.dust = 0; expect(dustNoise(fieldOf(p), 'position', [0, 1, 0], 0)).toBe(0);
  });
});

it('the airflow of a body is the wind against its own movement, in its own axes', () => {
  const { p, a } = looseBody([0, 3, 0]); a.spawn.r = [0, 90, 0]; p.settings.air = { ...still, wind: [6, 0, 0] };
  const s = new Sim(p, null, null, { jitter: 0 });
  s.rootBody().setLinvel({ x: 2, y: 1, z: 0 }, true);
  near(airflow(s, null), [0, -1, 4], 1e-5); // its Z axis points along the wind
  s.dispose();
  delete p.settings.air; const calm = new Sim(p, null, null, { jitter: 0 }); calm.rootBody().setLinvel({ x: 2, y: 0, z: 0 }, true); near(airflow(calm, a.joints[0].id), [0, 0, -2], 1e-5); calm.dispose();
});

it('without air no number is drawn and nothing changes; clear, still air draws none either', () => {
  const scene = () => {
    const { p, a } = looseBody([0, 2, 0], 9.81), o = cube(p, [1, 3, 0], [0.3, 0.3, 0.3]); o.physics.body = 'dynamic';
    a.joints.push(newJoint('Arm', a.joints[0].id, [0.2, 0, 0])); a.actions.push(newAction('jointTarget', [a.joints[1].id]));
    a.sensors.push(newSensor('raycast'), Object.assign(newSensor('position'), { noise: 0.1 }));
    return p;
  };
  const run = (p: Project) => play(p, 1.5, s => ({ air: s.air, next: (s as unknown as { r: { at(): number } }).r.at(), end: JSON.stringify([s.rootPos(), s.sensorValues, [...s.envTransforms()]]) }), { actions: [0.5] });
  const p = scene(), before = run(p); expect(before.air).toBeNull();
  const hidden = airZone(p, [0, 1, 0], [9, 9, 9], { wind: [9, 0, 0], dust: 1 }); hidden.visible = false;
  expect(run(p)).toEqual(before);
  hidden.visible = true; hidden.transform.p = [50, 1, 0]; // air, but none that is not still where the body is
  const calm = run(p); expect(calm.air).not.toBeNull(); expect(calm.next).toBe(before.next);
});

it('is saved and loaded with the project', () => {
  const { p } = looseBody(); p.settings.air = { wind: [1, 2, 3], gust: 4, period: 5, turbulence: 6, scale: 7, dust: 0.8, color: '#123456' }; const z = airZone(p, [0, 1, 0], [2, 2, 2], { gust: 1 });
  const back = deserialize(serialize(p)); expect(back.settings.air).toEqual(p.settings.air); expect(back.objects.find(o => o.id === z.id)!.zone!.air).toEqual(z.zone!.air);
});

describe('the picture of the air', () => {
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#1b1e23'); scene.fog = new THREE.Fog('#1b1e23', 40, 120);
  const view = new AirView(scene), camera = new THREE.PerspectiveCamera(); camera.position.set(6, 4, 6);
  const look = () => { const f = scene.fog as THREE.Fog; return [f.near, f.far, f.color.getHex(), (scene.background as THREE.Color).getHex()]; };
  const draw = () => { const args = [null, scene, camera, null] as unknown as Parameters<typeof scene.onBeforeRender>; scene.onBeforeRender(...args); const seen = look(); scene.onAfterRender(...args); return seen; };
  const field = (dust: number) => { const { p } = looseBody(); p.settings.air = { ...defaultAir(), dust }; return fieldOf(p); };
  const lines = scene.children[0].children[0] as THREE.LineSegments, spots = () => Array.from(lines.geometry.attributes.position.array.slice(0, 600));

  it('is hazy in dust, only while it is drawn', () => {
    const clear = look();
    view.update(1 / 60, field(0), [0, 2, 0], 1, 20000); expect(draw()).toEqual(clear);
    view.update(1 / 60, field(0.5), [0, 2, 0], 1, 20000); const hazy = draw(); expect(hazy[1]).toBeLessThan(60); expect(hazy[3]).not.toBe(clear[3]); expect(look()).toEqual(clear);
    (scene.background as THREE.Color).set('#000000'); scene.fog!.color.set('#000000'); // another theme
    draw(); expect(look()).toEqual([40, 120, 0, 0]);
    view.update(1 / 60, null, [0, 2, 0], 1, 20000); expect(draw()).toEqual([40, 120, 0, 0]);
  });
  it('drifts with the wind, stands still when the time does, and keeps to the limit', () => {
    const air = field(0.5); view.update(0, air, [0, 2, 0], 1, 20000);
    const before = spots(); expect(view.update(0, air, [0, 2, 0], 1, 20000)).toBe(false); expect(spots()).toEqual(before);
    expect(view.update(1 / 60, air, [0, 2, 0], 1, 20000)).toBe(true); expect(spots()).not.toEqual(before);
    view.update(1 / 60, air, [0, 2, 0], 1, 100); expect(lines.geometry.drawRange.count).toBe(200);
  });
});
