import type { AirProps, Vec3 } from '../model/types';
import { block, droneCourse, windZone } from './drone';
import type { TemplateInfo } from './helpers';

const air = (wind: Vec3, gust: number, turbulence: number, dust: number): AirProps => ({ wind, gust, period: 3, turbulence, scale: 5, dust, color: '#c9a777' });
const STONE = '#b08a5b', WALL = '#c8ab7c';

export const sandstorm: TemplateInfo = {
  id: 'sandstorm', name: 'Drone in a sandstorm', difficulty: 'Advanced', learns: 'To fly a quadcopter through strong wind and blowing sand that blurs its sensors.',
  controls: '4 actions: the thrust of each rotor.', firstChanges: ['Make the dust thicker', 'Make the wind weaker', 'Turn off the airflow sensor'],
  build: n => { const p = droneCourse(n, 'sandstorm', air([-7, 0, 3.5], 3.5, 2, 0.4), [
    block('Dunes', 'terrain', [11, 0.6, 0], [44, 1.2, 30], '#cfa96f', { seed: 4 }),
    ...([[1.5, -3.6, 1.6, 2], [6, 4.2, 2.6, 3], [11, -4.6, 3.4, 5], [15.5, 3.9, 1.8, 7], [20, 4.6, 3, 8], [24, -3.8, 2.2, 9]] as const).map(([x, z, size, seed], i) => block(`Rock ${i + 1}`, 'rock', [x, 0.5 + size * 0.35, z], [size * 1.3, size, size], STONE, { seed })),
    block('Ruined wall', 'cube', [5, 2, -3], [4, 4, 0.5], WALL), block('Broken wall', 'cube', [8, 1.2, -3], [2, 2.4, 0.5], WALL),
    ...[-1, 1].map(s => block(`Gate pillar ${s < 0 ? 'left' : 'right'}`, 'cylinder', [13, 2.6, s * 2.1], [0.7, 5.2, 0.7], WALL)), block('Gate beam', 'cube', [13, 5.4, 0], [0.8, 0.5, 5.4], WALL),
    ...[17, 19.5].map((x, i) => block(`Column ${i + 1}`, 'cylinder', [x, 1.5 - i * 0.4, -2.6], [0.6, 3 - i * 0.8, 0.6], WALL)),
    windZone('Shelter of the ruin', 4.5, 3.5, air([-3, 0, 0], 1.5, 1, 0.25)),
    windZone('Draught from the left', 8.8, 2.4, air([-3, 0, 7.5], 3.5, 2, 0.5)),
    windZone('Draught from the right', 13, 2.4, air([-3, 0, -7.5], 3.5, 2, 0.5)),
  ]); p.settings.seed = p.training.seed = 4; return p; },
};
