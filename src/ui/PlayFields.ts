// Fields for scenes with several agents, teams and changing conditions, shown in the inspector.
import { h, section, checkField, selectField, textField, numField, vecField, guard } from './dom';
import { store } from '../app/Store';
import type { AgentDef, SceneObject } from '../model/types';
import { teamsOf } from '../agents/Setup';

const upd = (label: string, fn: () => void) => guard(() => store.commit(label, fn));

/** The team and the worth of an object or agent. Teams in use are offered while typing. */
function belongs(x: SceneObject | AgentDef, worth: boolean): Node[] {
  const team = textField('Team', x.team ?? '', v => upd('Team', () => { if (v.trim()) x.team = v.trim(); else delete x.team; }), { placeholder: 'None', help: 'Any name. Everything with the same name belongs together, and sensors and rules can aim at the whole team.' });
  team.querySelector('input')!.setAttribute('list', 'teams'); team.append(h('datalist', { id: 'teams' }, teamsOf(store.project).map(t => h('option', { value: t }))));
  return [team, ...(worth ? [numField('Worth', x.worth ?? 1, v => upd('Worth', () => { if (v === 1) delete x.worth; else x.worth = v; }), { step: 0.5, help: 'A contact rule pays its value times this when this is touched.' })] : [])];
}

export function objectPlayFields(o: SceneObject): Node[] {
  if (!['mesh', 'zone', 'group'].includes(o.type)) return [];
  const v = o.vary ?? {}, body = o.type === 'mesh' && o.physics.body !== 'none';
  const vary = (label: string, change: NonNullable<SceneObject['vary']>) => upd(label, () => {
    const next = { ...o.vary, ...change }; if (!next.move?.some(Boolean)) delete next.move;
    for (const k of ['turn', 'tumble', 'mass', 'friction'] as const) if (!next[k]) delete next[k];
    if (Object.keys(next).length) o.vary = next; else delete o.vary;
  });
  const share = (label: string, k: 'mass' | 'friction') => numField(`${label} ±`, (v[k] ?? 0) * 100, x => vary(`Vary ${k}`, { [k]: x / 100 }), { min: 0, max: 95, step: 5, unit: '%' });
  return [
    section('Team', belongs(o, body), { id: 'team', open: !!o.team }),
    section('Differs each attempt', [
      vecField('Move ±', v.move ?? [0, 0, 0], m => vary('Vary place', { move: m.map(Math.abs) as [number, number, number] }), { step: 0.1, help: 'At the start of an attempt it is moved by up to this many meters either way along X, Y and Z.' }),
      numField('Turn ±', v.turn ?? 0, x => vary('Vary turn', { turn: x }), { min: 0, max: 180, step: 5, unit: '°', help: 'Turned by up to this much about the vertical.' }),
      checkField('Any way up', !!v.tumble, x => vary('Vary which way up', { tumble: x }), { help: 'Turned at random about all three axes: it can start on its side or upside down.' }),
      ...(body && o.physics.body === 'dynamic' ? [share('Mass', 'mass')] : []), ...(body ? [share('Friction', 'friction')] : []),
    ], { id: 'vary', open: !!o.vary, help: 'Random differences at the start of each attempt, so that a brain learns the task and not one exact scene. In training, turn on “New conditions each generation” or give each brain several attempts.' }),
  ];
}

export function agentPlayFields(a: AgentDef): Node[] {
  return [section('With other agents', [
    selectField('Joins their runs', a.joins ?? '', [['', 'No'], ['brain', 'With its saved brain'], ['formulas', 'With its script'], ['still', 'With its default outputs']], v => upd('Join runs', () => { if (v) a.joins = v; else delete a.joins; }),
      { help: 'When another agent runs or trains, this one is in the scene too. It gets no score. The script is the set of formulas in its actions. Joints with keyframes move in every case.' }),
    ...belongs(a, true),
  ], { id: 'with others', open: !!(a.joins || a.team) })];
}
