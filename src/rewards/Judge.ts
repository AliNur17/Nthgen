// What the formulas of rules can ask about a running simulation, and when conditions and contacts are met. Only what some
// formula names is worked out.
import type { RewardRule, Vec3 } from '../model/types';
import type { Sim } from '../physics/Sim';
import { findObject, zoneGap } from '../scene/SceneUtil';
import { quat, v3, type Quat } from '../util/math';
import { compileExpr, namesIn } from './Expr';

/** The turn from one pose to the next, about the body's own axes, in radians. */
function turned(from: Quat, to: Quat): Vec3 {
  const [x, y, z, w] = quat.mul(quat.inv(from), to), s = Math.hypot(x, y, z);
  return v3.mul([x, y, z], s < 1e-12 ? 0 : (2 * Math.atan2(w < 0 ? -s : s, Math.abs(w))) / s);
}

export class Judge {
  private formulas = new Map<string, { fn: ReturnType<typeof compileExpr>; names: string[] }>();
  private since = new Map<string, number>();  // when the formula of a condition went above 0
  private before = new Map<string, number>(); // what a formula gave one step ago, for rules that pay for the change
  private startY = new Map<string, number>();
  private seen = new Map<string, Set<string>>(); // rule → what it has found touched so far
  /** The bodies whose turns are counted: in radians since the start, and since the agent last touched something. */
  private turns = new Map<string | null, { q: Quat; all: Vec3; air: Vec3 }>();
  private flies = false; private landed = 0;

  constructor(private sim: Sim) {
    for (const rr of sim.project.rewards) {
      if (!rr.enabled || (rr.type !== 'formula' && rr.type !== 'condition')) continue;
      const names = namesIn(rr.formula);
      try { this.formulas.set(rr.id, { fn: compileExpr(rr.formula), names }); } catch (e) { throw new Error(`The formula of the reward rule “${rr.name}” cannot be used. ${(e as Error).message}`); }
      if (names.includes('lift')) for (const x of sim.named(rr.targetId) ?? []) this.startY.set(x.id, sim.placeOf(x)[1]);
      if (names.some(n => /^(turn|airTurn)[XYZ]$/.test(n))) this.turns.set(rr.jointId, { q: sim.bodyQuat(rr.jointId), all: [0, 0, 0], air: [0, 0, 0] });
      this.flies ||= names.some(n => /^air/.test(n));
    }
  }

  /** Once per step, before the rules. */
  follow() {
    const down = this.flies && this.sim.standing() > 0; if (down) this.landed = this.sim.t;
    for (const [id, m] of this.turns) { const q = this.sim.bodyQuat(id), d = turned(m.q, q); m.q = q; m.all = v3.add(m.all, d); m.air = down ? [0, 0, 0] : v3.add(m.air, d); }
  }

  value(r: RewardRule): number {
    const f = this.formulas.get(r.id); if (!f) return 0;
    const vars: Record<string, number> = {};
    for (const n of f.names) { const v = this.ask(n, r); if (v !== undefined) vars[n] = v; }
    return f.fn(vars);
  }
  /** How much the value has changed since the last step in which the rule counted. */
  change(r: RewardRule): number { const v = this.value(r), b = this.before.get(r.id); this.before.set(r.id, v); return b === undefined ? 0 : v - b; }
  /** A condition has been above 0 for as long as it has to be. */
  fulfilled(r: RewardRule): boolean {
    if (!(this.value(r) > 0)) { this.since.delete(r.id); return false; }
    if (!this.since.has(r.id)) this.since.set(r.id, this.sim.t);
    const met = this.lasting(r.id) >= (r.hold ?? 0) - 1e-9; if (met) this.since.delete(r.id);
    return met;
  }
  lasting(ruleId: string) { const from = this.since.get(ruleId); return from === undefined ? 0 : this.sim.t - from; }
  /** What a contact rule finds newly touched. */
  touched(r: RewardRule): string[] {
    const now = new Set(this.sim.touching(r.jointId, r.targetId).map(c => c.on)); now.delete('ground');
    let seen = this.seen.get(r.id); if (!seen) this.seen.set(r.id, (seen = new Set()));
    for (const id of now) seen.add(id);
    return [...seen].filter(id => this.sim.begins(`touch ${r.id} ${id}`, now.has(id)));
  }
  /** The rule does not count now: it starts afresh when it does again. */
  rest(ruleId: string) {
    this.since.delete(ruleId); this.before.delete(ruleId);
    for (const id of this.seen.get(ruleId) ?? []) this.sim.begins(`touch ${ruleId} ${id}`, false);
  }
  /** The rule looks at something else from now on, which is no change of its value. */
  skip(ruleId: string) { this.before.delete(ruleId); }

  /** The value of a name in a formula. NaN for a target that is missing: then the formula gives 0, and no comparison with it holds. */
  private ask(name: string, r: RewardRule): number | undefined {
    const s = this.sim, aim = () => s.target(r.targetId, s.bodyPos(r.jointId));
    switch (name) {
      case 'x': return s.rootPos()[0] - s.spawnP[0];
      case 'y': case 'height': return s.rootPos()[1];
      case 'z': return s.rootPos()[2] - s.spawnP[2];
      case 'vx': case 'vy': case 'vz': return s.bodyVel(null)['xyz'.indexOf(name[1])];
      case 'speed': return v3.len(s.bodyVel(null));
      case 'upright': return quat.rotate(s.bodyQuat(null), [0, 1, 0])[1];
      case 'energy': return s.energy;
      case 't': return s.t;
      case 'dt': return s.dt;
      case 'dist': { const p = s.targetPoint(r.targetId); return p ? v3.dist(p, s.rootPos()) : r.type === 'condition' || s.named(r.targetId) ? NaN : 0; } // older formulas get 0
      case 'progress': return [...s.prevArc.values()][0] ?? 0;
      case 'contacts': return s.standing();
      case 'collisions': return s.collisions;
      case 'gap': {
        const a = aim(), o = a && findObject(s.project, a.id), p = s.bodyPos(r.jointId); if (!a) return NaN;
        return o?.zone ? zoneGap(o.zone, s.placed(o).tf, p) : v3.dist(s.nearestPoint(a.id, p) ?? a.p, p);
      }
      case 'touch': return +s.touches(r.jointId, r.targetId);
      case 'held': { const a = aim(); return a && new Set(s.touching(null, a.id).map(c => c.by)).size > 1 && s.touching(a.id, null).every(c => c.on === s.agent.id) ? 1 : 0; }
      case 'lift': { const a = aim(); return a ? a.p[1] - (this.startY.get(a.id) ?? a.p[1]) : NaN; }
      case 'targetHeight': return aim()?.p[1] ?? NaN;
      case 'targetSpeed': { const a = aim(); return a ? (s.bodyOf(a.id) ? v3.len(s.bodyVel(a.id)) : 0) : NaN; }
      case 'spin': return v3.len(s.bodySpin(r.jointId));
      case 'targetUpright': return s.leastUpright(r.targetId);
      case 'propellant': return s.propellantLeft();
      case 'damage': return s.damage;
      case 'air': return s.t - this.landed;
      case 'turnX': case 'turnY': case 'turnZ': case 'airTurnX': case 'airTurnY': case 'airTurnZ': {
        const m = this.turns.get(r.jointId)!; return (name[0] === 'a' ? m.air : m.all)['XYZ'.indexOf(name.at(-1)!)] / (2 * Math.PI);
      }
    }
    return undefined;
  }
}
