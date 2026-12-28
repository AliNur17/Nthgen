import { describe, it, expect } from 'vitest';
import { GroundTrail } from '../src/editor/threeUtil';

describe('GroundTrail', () => {
  it('keeps the whole path, from the origin on, over a long distance', () => {
    const t = new GroundTrail(0xffffff, 1), n = 5000;
    for (let i = 0; i < n; i++) t.extend(i * 0.1, -i * 0.05);
    const p = t.geometry.getAttribute('position');
    expect(t.geometry.drawRange.count).toBe(n);
    for (const i of [0, 511, 512, 1000, n - 1]) { expect(p.getX(i)).toBeCloseTo(i * 0.1, 3); expect(p.getZ(i)).toBeCloseTo(-i * 0.05, 3); }
  });
  it('is not hidden when its start leaves the view', () => expect(new GroundTrail(0, 1).frustumCulled).toBe(false));
  it('skips tiny movements', () => {
    const t = new GroundTrail(0, 1);
    t.extend(0, 0); t.extend(0.01, 0); t.extend(0.05, 0);
    expect(t.geometry.drawRange.count).toBe(2);
  });
});
