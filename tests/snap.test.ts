import { describe, expect, it } from 'vitest';
import { evenScale } from '../src/util/math';

describe('evenScale: sizing by the centre handle with Snap on', () => {
  it('puts the longest side on the grid', () => { expect(2 * evenScale(2, 1.33, 0.25)).toBeCloseTo(2.75); expect(0.3 * evenScale(0.3, 1, 0.25)).toBeCloseTo(0.25); });
  it('never reaches zero or flips', () => { expect(evenScale(1, 0.01, 0.25)).toBeCloseTo(0.25); expect(evenScale(1, -3, 0.25)).toBeCloseTo(0.25); });
  it('ignores a press exactly on the centre', () => { expect(evenScale(2, Infinity, 0.25)).toBe(1); expect(evenScale(2, NaN, 0.25)).toBe(1); });
});
