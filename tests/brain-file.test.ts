import { beforeAll, expect, it } from 'vitest';
import { brainShape } from '../src/agents/AgentIO';
import { brainText, readBrain, unlike } from '../src/persistence/BrainFile';
import { deserialize, serialize } from '../src/persistence/Serializer';
import { initPhysics, SIMULATION } from '../src/physics/Sim';
import { TEMPLATES } from '../src/templates/templates';
import { evaluate } from '../src/training/Episode';
import { createMLP, Innovations, mutateAddConnection, mutateAddNode } from '../src/training/NeuralNetwork';
import { rng } from '../src/util/math';

beforeAll(async () => { await initPhysics(); });
const make = (id: string) => { const p = TEMPLATES.find(t => t.id === id)!.build('P'), a = p.agents[0], sh = brainShape(a), r = rng(5), inn = new Innovations(); p.training.episodeSeconds = 2; const g = createMLP(sh.inputs, sh.outputs, sh.hidden, sh.activation, r, inn); for (let i = 0; i < 4; i++) { mutateAddNode(g, r, inn); mutateAddConnection(g, r, inn); } return { p, a, g }; };

it('a brain scores exactly the same after it went through a file', () => {
  for (const id of ['quadruped', 'reacher']) {
    const { p, a, g } = make(id), f = readBrain(brainText(g, { name: 'Walker 7', agent: a.name, simulation: SIMULATION, score: 1.5 }));
    expect(f).toMatchObject({ name: 'Walker 7', agent: a.name, simulation: SIMULATION, score: 1.5 }); expect(f.inputs).toEqual(brainShape(a).inputs); expect(f.brain).toEqual(g);
    expect(evaluate(p, a.id, f.brain, 77, 0).fitness).toBe(evaluate(p, a.id, g, 77, 0).fitness);
    a.savedBrain = { ...f.brain, simulation: f.simulation, name: f.name }; expect(deserialize(serialize(p)).agents[0].savedBrain).toEqual(a.savedBrain); // its name stays with the project
  }
});

it('the exported data of a run works too, and says which version it learned in', () => {
  const { g } = make('reacher'); expect(readBrain(JSON.stringify({ name: 'Run 3', champion: g, simulation: 2 }))).toMatchObject({ name: 'Run 3 champion', simulation: 2 }); expect(readBrain(JSON.stringify({ name: 'Old', champion: g })).simulation).toBe(1);
});

it('other files are refused in plain words', () => {
  const { p, g } = make('reacher');
  expect(() => readBrain('{')).toThrow(/could not be read/); expect(() => readBrain('null')).toThrow(/not a brain file/); expect(() => readBrain('{"a":1}')).toThrow(/not a brain file/); expect(() => readBrain(serialize(p))).toThrow(/whole project/);
  const text = brainText(g, { name: 'x', agent: '', simulation: 2 }); expect(() => readBrain(text.replace('"version": 1', '"version": 9'))).toThrow(/newer version/);
  const broken = JSON.parse(text); broken.brain.conns[0].from = 9999; expect(() => readBrain(JSON.stringify(broken))).toThrow(/damaged/); broken.brain = { ...g, nodes: g.nodes.map(n => ({ ...n, label: 3 })) }; expect(() => readBrain(JSON.stringify(broken))).toThrow(/damaged/);
});

it('names what is different between a brain and an agent', () => {
  const { g } = make('reacher'), f = readBrain(brainText(g, { name: 'x', agent: '', simulation: 2 }));
  expect(unlike(f, f.inputs, f.outputs)).toBe(''); expect(unlike(f, f.inputs.slice(1), [...f.outputs, 'Tail'])).toBe(`The agent lacks the inputs “${f.inputs[0]}”. The brain does not know the outputs “Tail”.`);
});
