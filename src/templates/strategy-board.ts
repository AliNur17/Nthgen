// A game against pieces that answer. Nothing here is scripted for the tank: its brain has two outputs, one per track. The opposing
// pieces and the tank's own ones are agents of one body; the opposing ones follow the formulas of their actions.
// What is hard: only the front of the tank takes pieces, and it turns more slowly than they close in from the side. The straight way
// to the king leads past his guards, and while the tank deals with them, the rook takes its pieces.
import type { AgentDef, PartShape, Project, Vec3 } from '../model/types';
import { newAction, newAgent, newPart, newPrimitive, newReward, newSensor } from '../model/defaults';
import { deleteFaces, primitiveMesh, removeUnused, subdivide } from '../geometry/MeshData';
import { base, J, type TemplateInfo } from './helpers';

const OWN = 'Own pieces', THEIRS = 'Opponents', TOP = 0.1; // the height of the board
const LOOKS: Record<string, [PartShape, Vec3, number][]> = { // what stands on the foot: shape, size, height of its middle
  pawn: [['cylinder', [0.2, 0.22, 0.2], 0.2], ['sphere', [0.24, 0.24, 0.24], 0.38]],
  bishop: [['cylinder', [0.2, 0.36, 0.2], 0.27], ['capsule', [0.22, 0.38, 0.22], 0.55]],
  knight: [['cylinder', [0.24, 0.22, 0.24], 0.2], ['box', [0.18, 0.36, 0.16], 0.45], ['box', [0.34, 0.15, 0.14], 0.58]],
  rook: [['cylinder', [0.26, 0.36, 0.26], 0.27], ['cylinder', [0.38, 0.16, 0.38], 0.52]],
  king: [['cylinder', [0.26, 0.5, 0.26], 0.34], ['cylinder', [0.36, 0.1, 0.36], 0.64], ['box', [0.08, 0.3, 0.08], 0.82], ['box', [0.08, 0.08, 0.24], 0.86]],
};

/** A piece: one body with a heavy foot. */
function piece(p: Project, look: string, name: string, [x, z]: [number, number], worth: number, more: Partial<AgentDef>, jitter: number, color: string): AgentDef {
  const a = Object.assign(newAgent(name, [x, TOP + 0.045, z]), { worth }, more), root = J(a, 'Foot', null, [0, 0, 0]);
  a.spawn.jitter = jitter; if (more.team === THEIRS) a.spawn.r = [0, 180, 0];
  a.parts.push(Object.assign(newPart(root.id, 'cylinder', [0.46, 0.09, 0.46], [0, 0, 0], color), { name: 'Foot', density: 2, friction: a.joins === 'still' ? 0.9 : 0 }));
  for (const [i, [shape, size, y]] of LOOKS[look].entries()) a.parts.push(Object.assign(newPart(root.id, shape, size, [look === 'knight' && size[0] > 0.3 ? 0.1 : 0, y - 0.045, 0], color), { name: ['Body', 'Head', 'Top', 'Bar'][i], density: 0.1, friction: 0.2 }));
  p.agents.push(a); return a;
}
/** What a piece that moves sees, in meters, and what it does about it. */
function moves(a: AgentDef, eyes: Record<string, string>, go: string, turn: string) {
  for (const [name, targetId] of Object.entries(eyes)) a.sensors.push(Object.assign(newSensor('targetDistance', name), { targetId, normalize: false }));
  a.sensors.push(Object.assign(newSensor('velocity', 'Speed'), { local: true, normalize: false }), Object.assign(newSensor('angularVelocity', 'Turning'), { normalize: false }));
  a.actions.push(Object.assign(newAction('moveForward', [], 'Go'), { formula: `2 * (${go} - Speed_vx)` }), Object.assign(newAction('turn', [], 'Turn'), { formula: `-4 * (${turn}) - 0.4 * Turning_y` }));
}

function tank(): AgentDef {
  const a = newAgent('Tank', [-3, TOP + 0.24, 0.5]); a.spawn.jitter = 0.4; const hull = J(a, 'Hull', null, [0, 0, 0]);
  const box = (jointId: string, name: string, size: Vec3, at: Vec3, color: string, density = 0.3) => a.parts.push(Object.assign(newPart(jointId, 'box', size, at, color), { name, density, friction: 0.3 }));
  box(hull.id, 'Hull', [0.78, 0.16, 0.38], [0, 0, 0], '#3ecf6e'); box(hull.id, 'Deck', [0.5, 0.09, 0.6], [-0.06, 0.125, 0], '#2fae5a', 0.1);
  a.parts.push(Object.assign(newPart(hull.id, 'cylinder', [0.26, 0.08, 0.26], [-0.1, 0.21, 0], '#e8f5ec'), { name: 'Hatch', density: 0.1 }));
  const ram = J(a, 'Front', hull, [0.5, 0, 0], { controlMode: 'stiff' }); box(ram.id, 'Front plate', [0.07, 0.24, 0.8], [0, 0, 0], '#f5c542', 0.2);
  const N = 4, tracks = [-1, 1].map(s => Array.from({ length: N }, (_, i) => {
    const w = J(a, `${s < 0 ? 'Left' : 'Right'} wheel ${i + 1}`, hull, [0.3 - 0.6 * i / (N - 1), -0.12, 0.28 * s], { axis: [0, 0, -1], minAngle: -180, maxAngle: 180, motorStrength: 1500, damping: 1 });
    a.parts.push(Object.assign(newPart(w.id, 'cylinder', [0.22, 0.13, 0.22], [0, 0, 0], '#4a525e'), { name: `${w.name} tire`, rotation: [90, 0, 0] as Vec3, friction: 1.6 }));
    return w.id;
  }));
  a.actions = tracks.map((ids, i) => Object.assign(newAction('jointSpeed', ids, i ? 'Right track' : 'Left track'), { scale: 2, track: true }));
  a.failure.maxTilt = 60; a.brain.hidden = [8];
  return a;
}

export const strategyBoard: TemplateInfo = {
  id: 'strategy-board', name: 'Strategy board', difficulty: 'Advanced', learns: 'To reach the opposing king with a tank that takes pieces with its front and guards its sides.',
  controls: '2 actions: left and right track speed.', firstChanges: ['Make a piece worth more', 'Change the script of a guard', 'Give the king another guard'],
  build: n => {
    const p = base(n, 'strategy-board'), a = tank(); p.agents.push(a);
    p.meta.description = 'A tank plays against pieces that answer its moves. What its yellow front touches is taken, and the king wins the game. An opponent that touches it anywhere else wins instead. Worth: pawns 1, bishop and knight 3, rooks 5, king 20. Opponents pay that when they are taken, and the tank’s own pieces cost it. What is hard: two guards wait beside the king until the tank is close, the bishop circles around him, the knight comes in from the side, and meanwhile the rook goes for the tank’s own pieces.';
    const board = newPrimitive('cube', [0, TOP / 2, 0], [8, TOP, 8]); board.name = 'Board'; board.material.color = '#d8c7a3'; board.physics.friction = 0.4;
    const dark = newPrimitive('plane', [0, TOP + 0.004, 0], [2, 1, 2]); dark.name = 'Dark squares'; dark.material.color = '#80603f'; Object.assign(dark.physics, { body: 'none', collider: 'none' });
    // a plane, subdivided three times, without every other face
    dark.mesh = subdivide(primitiveMesh(dark.primitive!), null, 3); dark.primitive = undefined;
    const m = dark.mesh; deleteFaces(m, m.F.flatMap(([a, , c], i) => ((Math.floor((m.V[a][0] + m.V[c][0]) / 2) + Math.floor((m.V[a][2] + m.V[c][2]) / 2)) % 2 ? [i] : []))); removeUnused(m);
    p.objects.push(board, dark);
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { // four blocks: far quicker to work out than one wall around everything
      const rim = newPrimitive('cube', [4.1 * x, 0.14, 4.1 * z], [x ? 0.2 : 8.4, 0.28, x ? 8 : 0.2]); rim.name = 'Rim'; rim.material.color = '#4d3a28'; rim.physics.friction = 0.1; p.objects.push(rim);
    }

    const own = { team: OWN, joins: 'still' as const }, theirs = { team: THEIRS, joins: 'formulas' as const }, ivory = '#f4efe2', red = '#b3263a';
    piece(p, 'pawn', 'Own pawn', [-2.5, -1.5], 1, own, 0.2, ivory); piece(p, 'bishop', 'Own bishop', [-3.5, -2.5], 3, own, 0.2, ivory); piece(p, 'rook', 'Own rook', [-3.5, 2.5], 5, own, 0.2, ivory);
    const king = piece(p, 'king', 'King', [2.5, 0.5], 20, theirs, 0.5, red);
    for (const s of [1, -1]) moves(piece(p, 'pawn', s > 0 ? 'Left guard' : 'Right guard', [1.5, 0.5 + s], 1, theirs, 0.3, red), { Tank: a.id }, '2 * step(1.4 - Tank_dist)', 'Tank_dirZ');
    moves(piece(p, 'knight', 'Knight', [1.5, 3.5], 3, theirs, 0.2, red), { Tank: a.id }, '1.1', 'Tank_dirZ - 0.7 * step(Tank_dist - 1.2)');
    const rook = piece(p, 'rook', 'Rook', [2.5, -2.5], 5, theirs, 0.4, red);
    moves(rook, { Prey: `team:${OWN}`, Tank: a.id }, '1.3', 'Prey_dirZ + step(Prey_dist - 9.9) * Tank_dirZ');
    moves(piece(p, 'bishop', 'Bishop', [3.5, 0.5], 3, theirs, 0.2, red), { King: king.id }, '1', 'King_dirZ - 0.8 * step(1.3 - King_dist)');
    moves(king, { Tank: a.id }, '0.5 * step(2 - Tank_dist)', '-Tank_dirZ');

    a.sensors = ([['King', king.id], ['Nearest opponent', `team:${THEIRS}`], ['Rook', rook.id]] as const).map(([name, targetId]) => Object.assign(newSensor('targetDistance', name), { targetId, range: 8 }));
    const front = a.joints[1].id, win = { ends: 'success' as const }, loss = { ends: 'failure' as const };
    p.rewards = [ // in this order: what the front touches is taken before it can harm the tank
      Object.assign(newReward('targetDistance', 2, 'Approach the king'), { targetId: king.id }),
      Object.assign(newReward('contact', 1, 'King reached'), { jointId: front, targetId: king.id, ...win }),
      Object.assign(newReward('contact', 1, 'Pieces taken'), { jointId: front, targetId: `team:${THEIRS}`, take: true }),
      Object.assign(newReward('contact', -1, 'Pieces lost'), { jointId: `team:${THEIRS}`, targetId: `team:${OWN}`, take: true }),
      Object.assign(newReward('contact', -5, 'Tank lost'), { jointId: `team:${THEIRS}`, targetId: a.id, ...loss }),
    ];
    Object.assign(p.training, { agentId: a.id, episodeSeconds: 15, randomizeSpawn: true, attempts: 5, generations: 50 }); p.settings.seed = p.training.seed = 3;
    p.settings.physicsHz = 30; p.settings.solverIterations = 1;
    p.editor.camera = { p: [-7.4, 5, 4.6], target: [-1.6, 0, 0.3] };
    return p;
  },
};
