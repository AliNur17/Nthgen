// Draws the air around what the view follows: haze, and grains that drift with the wind.
import type * as THREE from 'three';
import type { AirField } from '../physics/Air';
import type { Vec3 } from '../model/types';

export class AirView {
  constructor(_scene: THREE.Scene) {}
  setHeight(_pixels: number) {}
  /** Returns whether there is anything to move. `air` null: still, clear air, as in the editor. */
  update(_dt: number, _air: AirField | null, _around: Vec3, _t: number): boolean { return false; }
}
