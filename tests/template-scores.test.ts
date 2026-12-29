// The score of three fixed brains in every template, over two seconds. A change here means that the simulation measures or moves
// differently: old and new scores can then no longer be compared, which needs a new simulation version.
// To record new values on purpose, copy them from the message of the failed test into template-scores.json.
import { beforeAll, expect, it } from 'vitest';
import { brainShape } from '../src/agents/AgentIO';
import { initPhysics } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';
import { evaluate } from '../src/training/Episode';
import { createMLP } from '../src/training/NeuralNetwork';
import { rng } from '../src/util/math';
import scores from './template-scores.json';

beforeAll(async () => { await initPhysics(); });

it('every template scores as recorded', () => {
  const now: Record<string, number[]> = {};
  for (const t of TEMPLATES) {
    const p = t.build(t.name), a = p.agents[0]; if (!a) continue;
    p.training.episodeSeconds = 2;
    const s = brainShape(a);
    now[t.id] = [1, 2, 3].map(seed => +evaluate(p, null, createMLP(s.inputs, s.outputs, s.hidden, s.activation, rng(seed)), seed, 0).fitness.toFixed(4));
  }
  const recorded: Record<string, number[]> = scores;
  expect(Object.keys(now)).toEqual(Object.keys(recorded));
  // short runs and some room, so that another version of Node cannot fail this by a rounding difference
  const off = Object.keys(now).filter(id => now[id].some((x, i) => Math.abs(x - recorded[id][i]) > 0.02 * (1 + Math.abs(recorded[id][i]))));
  expect(off, `Scores now: ${JSON.stringify(now)}`).toEqual([]);
}, 30_000); // a busy computer needs more than the usual five seconds
