// Fields for the air: of the whole project, and of a wind zone.
import { checkField, colorField, guard, h, numField, patch, vecField } from './dom';
import { store } from '../app/Store';
import { defaultAir } from '../model/defaults';
import type { AirProps } from '../model/types';
import { DUST_REACH } from '../physics/Air';

/** The fields of one air. */
export function airFields(air: AirProps): Node[] {
  const num = (name: string, k: 'gust' | 'period' | 'turbulence' | 'scale' | 'dust', o: Parameters<typeof numField>[3]) => numField(name, air[k], v => guard(() => store.commit(name, () => { air[k] = v; })), o);
  return [
    vecField('Wind', air.wind, v => guard(() => store.commit('Wind', () => { air.wind = v; })), { step: 0.5, help: 'Where the wind blows and how fast, in meters per second along X, Y (up) and Z. 4 is a breeze, 10 a strong wind, 20 a storm. It pushes everything that moves, by its size. It passes through walls: for the shelter behind one, add a wind zone with a wind of 0 there.' }),
    num('Gusts', 'gust', { min: 0, step: 0.5, unit: 'm/s', help: 'By how much the wind swells and drops along its direction. With a wind of 8 and gusts of 3 it goes from 5 to 11. Without a wind they blow along X.' }),
    num('Gust every', 'period', { min: 0.1, step: 0.5, unit: 's', help: 'Seconds from one gust to the next, more or less.' }),
    num('Turbulence', 'turbulence', { min: 0, step: 0.25, unit: 'm/s', help: 'Eddies: irregular wind in every direction, also up and down. This is their usual strength; now and then they are twice as strong.' }),
    num('Size of eddies', 'scale', { min: 0.1, step: 0.5, unit: 'm', help: 'Places this far apart have different gusts and eddies. Small eddies shake an agent, large ones carry it along.' }),
    num('Dust', 'dust', { min: 0, max: 1, step: 0.05, help: `0 is clear, 1 is dense. Dust ends rays early (at 1 after ${DUST_REACH} m on average), blurs sensors that look at a distance, slows things a little and hides the view.` }),
    colorField('Dust color', air.color, v => guard(() => store.commit('Dust color', () => { air.color = v; }))),
  ];
}
/** The air everywhere, for the settings of the project: off, or with its fields. */
export function worldAirFields(): Node[] {
  const box = h('div');
  const draw = () => { // draws itself again when it is switched: the dialog of the project settings stays as it was opened
    const { air } = store.project.settings;
    patch(box, checkField('Wind and dust', !!air, v => {
      guard(() => store.commit(v ? 'Turn on the air' : 'Turn off the air', p => { if (v) p.settings.air = defaultAir(); else delete p.settings.air; }));
      draw();
    }, { help: 'Air that pushes and slows whatever moves, everywhere in the project. Every attempt has gusts of its own. For one place only, leave this off and add a wind zone.' }), ...(air ? airFields(air) : []));
  };
  draw();
  return [h('h3', { class: 'form-title' }, 'Air'), box];
}
