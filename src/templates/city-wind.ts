import type { AirProps, Vec3 } from '../model/types';
import { block, droneCourse, windZone } from './drone';
import type { TemplateInfo } from './helpers';

const air = (wind: Vec3, gust: number, turbulence: number): AirProps => ({ wind, gust, period: 4, turbulence, scale: 5, dust: 0, color: '#c9a777' });
/** Houses along the street: middle, width, height, color. The gaps between them are side streets. */
const LEFT: [number, number, number, string][] = [[-1.5, 5, 5, '#8793a6'], [4.5, 5, 9, '#5f6d84'], [12.5, 6, 6.5, '#a08f80'], [20.5, 7, 8, '#77879c']];
const RIGHT: typeof LEFT = [[-0.5, 7, 4.2, '#a08f80'], [8, 5, 7, '#77879c'], [16, 6, 10, '#5f6d84'], [23, 4, 5.5, '#8793a6']];
const FRONT = 2.7, DEEP = 4;

function house(name: string, side: number, [x, wide, high, color]: typeof LEFT[number]) {
  const wall = block(name, 'cube', [x, high / 2, side * (FRONT + DEEP / 2)], [wide, high, DEEP], color);
  const floors = Array.from({ length: Math.floor((high - 1.2) / 1.5) }, (_, i) => block(`Windows ${i + 1}`, 'cube', [0, 1.7 + i * 1.5 - high / 2, -side * DEEP / 2], [wide - 0.8, 0.6, 0.06], '#dfe9f5', { decor: true }));
  for (const f of floors) f.parentId = wall.id;
  return [wall, ...floors];
}

export const cityWind: TemplateInfo = {
  id: 'city-wind', name: 'Drone in city wind', difficulty: 'Advanced', learns: 'To keep a quadcopter on its course between buildings while gusts push it.',
  controls: '4 rotor thrusts, one for each motor.', firstChanges: ['Make the gusts stronger', 'Move a wind zone to another place', 'Give the brain a hidden layer'],
  build: n => droneCourse(n, 'city-wind', air([-5, 0, 1.5], 3, 1.2), [
    block('Street', 'plane', [11, 0.01, 0], [36, 0, 2 * FRONT], '#3b4048', { decor: true }),
    ...LEFT.flatMap((h, i) => house(`Left house ${i + 1}`, -1, h)), ...RIGHT.flatMap((h, i) => house(`Right house ${i + 1}`, 1, h)),
    windZone('Shelter of the tall house', 4.5, 3.5, air([-1, 0, 0], 0.5, 0.4)),
    windZone('Side street from the left', 8.2, 2.4, air([0, 0, 6], 3, 1.2)),
    windZone('Side street from the right', 11.8, 2.4, air([0, 0, -6], 3, 1.2)),
  ]),
};
