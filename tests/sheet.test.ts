// Where the phone's sheet comes to rest when it is let go.
import { expect, it } from 'vitest';
import { restAt, STOPS } from '../src/ui/Sheet';

it('rests at the nearest stop, a little further on in the direction it was moved', () => {
  const [low, half, tall] = STOPS;
  expect([restAt(0.05, 1), restAt(0.12, 1), restAt(0.3, 1), restAt(0.45, 1), restAt(0.66, 1)]).toEqual([low, half, half, tall, tall]);
  expect([restAt(0.6, -1), restAt(0.35, -1), restAt(0.26, -1), restAt(0, -1)]).toEqual([half, half, low, low]);
});
