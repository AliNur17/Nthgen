import { describe, expect, it } from 'vitest';
import { readTyped, typeKey, type TypedKind } from '../src/editor/typed';

const type = (keys: string[], kind: TypedKind) => keys.reduce((t, k) => typeKey(t, k, kind) ?? t, '');

describe('values typed during a drag', () => {
  it('reads lengths with units', () => {
    expect(['1.5', '25 cm', '25cm', '-0,5 m', '12"', '1 ft', '.5', '3 mm', '2.'].map(t => readTyped(t, 'translate'))).toEqual([1.5, 0.25, 0.25, -0.5, 0.3048, 0.3048, 0.5, 0.003, 2]);
  });
  it('reads angles and factors', () => {
    expect([readTyped('90', 'rotate'), readTyped('-45°', 'rotate'), readTyped('2', 'scale'), readTyped('50%', 'scale'), readTyped('1.5x', 'scale')]).toEqual([90, -45, 2, 0.5, 1.5]);
    expect(readTyped('3.14159265 rad', 'rotate')).toBeCloseTo(180, 5);
  });
  it('is no value while it is incomplete, or with a unit that means something else', () => {
    expect(['', '-', '.', '25 c', '5 kg', '1.2.3'].map(t => readTyped(t, 'translate'))).toEqual([null, null, null, null, null, null]);
    expect([readTyped('90 cm', 'rotate'), readTyped('0', 'scale'), readTyped('0%', 'scale')]).toEqual([null, null, null]);
  });
  it('takes only the keys that continue a value', () => {
    expect(type(['2', '5', ' ', 'c', 'm'], 'translate')).toBe('25 cm');
    expect(type(['g', 'x', '1', 'q', '.', '5'], 'translate')).toBe('1.5'); // letters before a number stay commands
    expect(type(['1', 'm', '5'], 'translate')).toBe('1m');
    expect(type(['5', '-'], 'translate')).toBe('-5');
    expect(type(['5', '-', '-'], 'translate')).toBe('5');
    expect(type(['1', '2', 'Backspace'], 'rotate')).toBe('1');
    expect(typeKey('', 'Backspace', 'rotate')).toBeNull();
    expect(typeKey('1', 'ArrowLeft', 'translate')).toBeNull();
  });
});
