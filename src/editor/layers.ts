// Which marks the 3D view draws over the scene. Each mode starts with the ones that help there; the View menu turns
// any of them on or off, and that choice is kept for the mode it was made in.
import type { AppMode } from '../model/types';

/** 'auto': only where it says something about what is selected, under the pointer or open in a panel. */
export type Layer = boolean | 'auto';
const BASE = {
  grid: true as Layer, axes: true as Layer,
  edges: 'auto' as Layer, // auto: in the Solid view
  skeleton: 'auto' as Layer, limits: 'auto' as Layer, collision: false as Layer, sensors: 'auto' as Layer, rewards: 'auto' as Layer, particles: true as Layer, paths: true as Layer, names: true as Layer,
};
export type LayerId = keyof typeof BASE;
export type Layers = Record<LayerId, Layer>;

const REPLAY: Partial<Layers> = { axes: false, skeleton: false, limits: false, sensors: false, rewards: false }; // for watching bodies move
const MODES: Partial<Record<AppMode, Partial<Layers>>> = {
  rig: { skeleton: true }, animate: { skeleton: true }, experiment: { sensors: true, rewards: true }, train: REPLAY, analyze: REPLAY,
};

export type OwnLayers = Partial<Record<AppMode, Partial<Record<LayerId, boolean>>>>;
export function layersFor(mode: AppMode, own: OwnLayers): Layers {
  const out: Layers = { ...BASE, ...MODES[mode] }, mine: unknown = own[mode];
  if (mine && typeof mine === 'object') for (const [k, v] of Object.entries(mine)) if (k in out && typeof v === 'boolean') out[k as LayerId] = v; // stored: may be damaged
  return out;
}
/** Whether to draw one mark; `about` says that it belongs to what is selected, under the pointer or open. */
export const shows = (l: Layer, about: boolean) => l === true || (l === 'auto' && about);
