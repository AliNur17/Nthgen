// The game of the strategy board: what wins, what loses, what the pieces are worth, and that it takes more than driving at the king.
import { beforeAll, describe, expect, it } from 'vitest';
import { setupIssues } from '../src/agents/Setup';
import { initPhysics, Sim } from '../src/physics/Sim';
import type { AgentDef, Project } from '../src/model/types';
import { strategyBoard } from '../src/templates/strategy-board';
import { spawnJitter } from '../src/training/Episode';

beforeAll(async () => { await initPhysics(); });

const clamp = (x: number) => Math.max(-1, Math.min(1, x)), named = (p: Project, name: string) => p.agents.find(a => a.name === name)!;
/** Both tracks for a target in a direction seen from the tank: x ahead, z to the right. */
const towards = (x: number, z: number) => { const turn = x < 0 ? Math.sign(z || 1) : clamp(2.5 * z), ahead = Math.max(0, x) ** 2; return [clamp(ahead + turn), clamp(ahead - turn)]; };
type Driver = (sensors: number[]) => number[];
const still: Driver = () => [0, 0], ahead: Driver = () => [1, 1], straight: Driver = s => towards(s[1], s[2]), careful: Driver = s => (s[3] < 1.8 / 8 ? towards(s[4], s[5]) : s[6] < 1 ? towards(s[7], s[8]) : straight(s)); // who is close, then the rook, then the king

function game(p: Project, drive: Driver, seed: number, jitter = spawnJitter(p.agents[0], p.training)) {
  const s = new Sim(p, null, null, { seed, jitter });
  try { while (!s.done) { s.manualActions = drive(s.sensorValues); s.step(); } return { won: s.success, how: s.outcome, pays: s.breakdown, gone: [...s.gone].map(id => p.agents.find(a => a.id === id)!.name) }; } finally { s.dispose(); }
}
const games = (drive: Driver, n: number) => { const p = strategyBoard.build('Board'); return Array.from({ length: n }, (_, i) => game(p, drive, 1000 + 7 * i)); };
/** The board with only some of the pieces, which stand still, and everything exactly at its place. */
function only(...names: string[]) {
  const p = strategyBoard.build('Board'); p.agents = p.agents.filter((a, i) => !i || names.includes(a.name)); p.training.episodeSeconds = 2;
  for (const a of p.agents) { a.spawn.jitter = 0; if (a !== p.agents[0]) a.joins = 'still'; }
  return p;
}
const at = (a: AgentDef, p: Project, ahead: number, right: number) => { const [x, , z] = p.agents[0].spawn.p; a.spawn.p = [x + ahead, a.spawn.p[1], z + right]; };

describe('the strategy board', () => {
  it('is ready to train, with the tank first and nothing to warn about', () => {
    const p = strategyBoard.build('Board'); expect(p.training).toMatchObject({ agentId: p.agents[0].id, randomizeSpawn: true }); expect(p.training.generations).toBeGreaterThan(0);
    expect(setupIssues(p, p.agents[0], 'train')).toEqual([]);
  });

  it('is won when the front touches the king, and lost when he touches the tank anywhere else', () => {
    for (const [forward, right, how, pays] of [[0.9, 0, 'King reached', 20], [0, 0.75, 'Tank lost', -5], [0, -0.75, 'Tank lost', -5], [-0.75, 0, 'Tank lost', -5]] as const) {
      const p = only('King'), drive: Driver = forward > 0 ? ahead : forward < 0 ? () => [-1, -1] : () => [0, 0], king = named(p, 'King'); at(king, p, forward, right);
      if (right) { king.joins = 'formulas'; king.actions[0].formula = '0.4'; king.spawn.r = [0, right > 0 ? 90 : -90, 0]; king.actions[1].formula = '0'; }
      const r = game(p, drive, 1, 0); expect([forward, right, r.how, r.won]).toEqual([forward, right, how, pays > 0]); expect(r.pays[how]).toBe(pays);
    }
  });

  it('pays the worth of what the front takes, and costs the worth of what the others take', () => {
    for (const [name, worth] of [['Left guard', 1], ['Knight', 3], ['Bishop', 3], ['Rook', 5]] as const) {
      const p = only(name, 'King'); at(named(p, name), p, 1, 0); const r = game(p, ahead, 1, 0);
      expect(r.gone).toEqual([name]); expect(r.pays['Pieces taken']).toBe(worth); expect(r.how).toBe('Timed out');
    }
    const p = only('Rook', 'Own pawn', 'Own bishop', 'Own rook', 'King'); named(p, 'Rook').joins = 'formulas'; p.training.episodeSeconds = 16;
    const r = game(p, still, 1, 0); expect(r.gone.slice(0, 3)).toEqual(['Own pawn', 'Own bishop', 'Own rook']); expect(r.pays['Pieces lost']).toBe(-9);
  });

  it('begins in another way each time, and the same way with the same seed', () => {
    const p = strategyBoard.build('Board'), start = (seed: number) => { const s = new Sim(p, null, null, { seed, jitter: 0.4 }), l = [s, ...s.others].map(x => x.rootPos()); s.dispose(); return l; };
    const a = start(1), b = start(2); expect(start(1)).toEqual(a); a.forEach((x, i) => expect(Math.hypot(x[0] - b[i][0], x[2] - b[i][2])).toBeGreaterThan(0.01));
  });

  it('is not won by standing still, and hardly by driving at the king, but by facing who comes near and stopping the rook', () => {
    const won = (d: Driver, n = 12) => games(d, n).filter(r => r.won).length;
    expect(won(still, 4)).toBe(0); expect(won(straight)).toBeLessThanOrEqual(5); expect(won(careful)).toBeGreaterThanOrEqual(9);
  }, 60000);
});
