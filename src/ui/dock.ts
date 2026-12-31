// What the dock offers in each mode. Plain data: Toolbar.ts draws it.
import type { AppMode } from '../model/types';
import { largerScreen } from './phone';

export interface ToolInfo { icon: string; name: string; desc: string; use: string }

/** Every tool by command id. */
export const TOOLS: Record<string, ToolInfo> = {
  'tool.select': { icon: 'select', name: 'Select', desc: 'Pick objects, joints and zones.', use: 'Click to select, Shift+click to add. Double-click to fly to something; hold the second click and drag to move through the scene.' },
  'tool.boxselect': { icon: 'box', name: 'Box select', desc: 'Select everything inside a dragged rectangle.', use: 'Drag in the viewport. Shift adds to the selection. In edit mode it selects points.' },
  'tool.move': { icon: 'move', name: 'Move', desc: 'Move the selection.', use: 'Drag an arrow to move along one axis, a square for a plane; while dragging, type a distance such as 25 cm and press Enter for an exact one. With Snap on it lands on the grid, or meets the corners and faces of objects close by; hold Ctrl for the opposite.' },
  'tool.rotate': { icon: 'rotate', name: 'Rotate', desc: 'Rotate the selection.', use: 'Drag a ring; while dragging, type an angle and press Enter for an exact one. With Snap on it turns in steps of 15°; hold Ctrl for the opposite.' },
  'tool.scale': { icon: 'scale', name: 'Scale', desc: 'Resize the selection.', use: 'Drag a handle to scale one axis, the center for all; while dragging, type a factor such as 1.5 or 50% and press Enter. With Snap on, sizes land on the grid; hold Ctrl for the opposite.' },
  'tool.measure': { icon: 'measure', name: 'Measure', desc: 'Measure the distance between two points.', use: 'Click two points.' },
  'tool.points': { icon: 'points', name: 'Points', desc: 'Place loose points, building a mesh one point at a time.', use: 'Click on the drawing plane or type coordinates.' },
  'tool.lines': { icon: 'lines', name: 'Lines', desc: 'Connected points: the start of walls, paths or a skeleton.', use: 'Click points in order; click the first point to close the loop.' },
  'tool.polygon': { icon: 'polygon', name: 'Polygon', desc: 'Draw a closed outline and turn it into a face, or into a block with a height.', use: 'Click corners, then click the first point. The height is above the tools.' },
  'tool.freehand': { icon: 'freehand', name: 'Freehand', desc: 'Sketch a wall, path, region or boundary.', use: 'Drag to draw, then choose what the stroke becomes.' },
  'tool.objective': { icon: 'objective', name: 'Objective', desc: 'Mark goals, hazards, reward zones, boundaries and finish lines.', use: 'Pick a role, then drag a rectangle on the ground.' },
  'tool.joint': { icon: 'joint', name: 'Joint', desc: 'Build a body from joints and objects, any shape you like.', use: 'Click an object to give it a center-of-mass node; with a body selected, click another object to connect the two centers. Click empty space to add a bare joint.' },
  'add.cube': { icon: 'cube', name: 'Cube', desc: 'A box. Use it for floors, walls, steps and obstacles.', use: '' },
  'add.sphere': { icon: 'sphere', name: 'Sphere', desc: 'A ball.', use: '' },
  'add.cylinder': { icon: 'cylinder', name: 'Cylinder', desc: 'Pillars, wheels, posts.', use: '' },
  'add.cone': { icon: 'cone', name: 'Cone', desc: 'A cone.', use: '' },
  'add.capsule': { icon: 'capsule', name: 'Capsule', desc: 'A rounded cylinder. Good for limbs.', use: '' },
  'add.plane': { icon: 'plane', name: 'Plane', desc: 'A flat surface.', use: '' },
  'add.roundedBox': { icon: 'cube', name: 'Rounded box', desc: 'A box with soft edges.', use: '' },
  'add.ramp': { icon: 'ramp', name: 'Ramp', desc: 'A slope that goes up along X. Set its length and height in Properties.', use: '' },
  'add.curve': { icon: 'curve', name: 'Curved ramp', desc: 'A plate that bends up along X, as far as upside down. Set its bend in Properties.', use: '' },
  'add.letterN': { icon: 'letterN', name: 'Letter n', desc: 'A solid small n that stands on its two feet. Things can reach through its arch.', use: '' },
  'add.stairs': { icon: 'stairs', name: 'Stairs', desc: 'Steps that go up along X. Set their number and height in Properties.', use: '' },
  'add.gap': { icon: 'gap', name: 'Gap', desc: 'Two platforms with a gap to jump or step over.', use: '' },
  'add.terrain': { icon: 'terrain', name: 'Rough ground', desc: 'Uneven ground with bumps and hollows. Turn it for a rough slope. Set how fine it is, and which one, in Properties.', use: '' },
  'add.rock': { icon: 'rock', name: 'Rock', desc: 'An irregular stone. Make it dynamic for a loose one, and scatter copies for many different ones.', use: '' },
  'add.air': { icon: 'wind', name: 'Wind zone', desc: 'A space with its own wind, gusts and dust in place of the air around.', use: '' },
  'add.obj': { icon: 'mesh', name: 'Import model…', desc: 'Import .obj, .glb or .gltf. Each part becomes its own object.', use: '' },
  'library.open': { icon: 'folder', name: 'From library…', desc: 'Add a copy of an object or agent you kept with “Save to library…”.', use: '' },
  'add.agent': { icon: 'skeleton', name: 'New agent', desc: 'Start a new agent with a root body, then add joints with the Joint tool.', use: '' },
  'add.sensor': { icon: 'sensor', name: 'Ray sensor', desc: 'Give the current agent a way to perceive the world.', use: '' },
  'add.emitter': { icon: 'particles', name: 'Particle emitter', desc: 'Visual effects triggered by events (goal, crash, spawn…).', use: '' },
  'add.groundlight': { icon: 'light', name: 'Ground light', desc: 'Add a round glowing light on the ground that shines upwards.', use: '' },
  'add.spotlight': { icon: 'light', name: 'Spotlight', desc: 'Add a spotlight. Rotate it to aim the beam.', use: '' },
  'add.light': { icon: 'light', name: 'Bulb', desc: 'Add a light that shines in every direction.', use: '' },
  'add.camera': { icon: 'camera', name: 'Camera', desc: 'Add a camera viewpoint you can look through.', use: '' },
};

/** A tool button; a tool button with alternatives beside it; or a menu of commands (null draws a separator), which can end with a remark. */
export type DockEntry = string | { primary: string; items: string[] } | { label: string; icon: string; items: (string | null)[]; note?: string };

const SELECT: DockEntry = { primary: 'tool.select', items: ['tool.select', 'tool.boxselect'] };
const BASE: DockEntry[] = [SELECT, 'tool.move', 'tool.rotate', 'tool.scale'];
const add = (...items: (string | null)[]): DockEntry => ({ label: 'Add', icon: 'plus', items });

const SHAPES = add('add.cube', 'add.sphere', 'add.cylinder', 'add.cone', 'add.capsule', 'add.plane', 'add.roundedBox', null, 'add.ramp', 'add.curve', 'add.stairs', 'add.gap', 'add.terrain', 'add.rock', 'add.letterN', null, 'add.obj', 'library.open', null, 'add.groundlight', 'add.spotlight', 'add.light', null, 'add.camera', 'add.emitter', 'add.air');
const BODIES = add('add.agent', null, 'add.cube', 'add.sphere', 'add.cylinder', 'add.capsule', null, 'add.obj', 'library.open');

const DOCK: Record<AppMode, DockEntry[]> = {
  project: [], analyze: [],
  build: [...BASE, SHAPES,
    { label: 'Draw', icon: 'freehand', items: ['tool.points', 'tool.lines', 'tool.polygon', 'tool.freehand', null, 'tool.objective', null, 'tool.measure'] }],
  rig: [...BASE, 'tool.joint', BODIES],
  animate: BASE,
  experiment: [...BASE, add('tool.objective', 'add.air', 'add.sensor', 'add.emitter')],
  train: BASE,
};
/** On a phone, where the menus say what is missing. */
const PHONE: Partial<Record<AppMode, DockEntry[]>> = {
  build: [...BASE, SHAPES, { label: 'Draw', icon: 'freehand', items: ['tool.measure'], note: largerScreen('Drawing') }],
  rig: [...BASE, { ...(BODIES as { label: string; icon: string; items: (string | null)[] }), note: largerScreen('The Joint tool') }],
  experiment: [...BASE, { label: 'Add', icon: 'plus', items: ['add.air', 'add.sensor', 'add.emitter'], note: largerScreen('Drawing objectives') }],
};
/** Tools that the phone layout leaves out. */
export const PRECISE = ['points', 'lines', 'polygon', 'freehand', 'objective', 'joint'];

export const entryItems = (e: DockEntry): string[] => (typeof e === 'string' ? [e] : (e.items as (string | null)[]).filter((x): x is string => !!x));

/** The dock for a mode. A tool picked by shortcut that the mode does not list is added while it is active. */
export function dockFor(mode: AppMode, active: string | null, phone = false): DockEntry[] {
  const d = (phone && PHONE[mode]) || DOCK[mode];
  return active && d.length && !d.some(e => entryItems(e).includes(active)) ? [...d, active] : d;
}
