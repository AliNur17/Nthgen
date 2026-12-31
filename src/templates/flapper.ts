import { newAction, newAgent, newPart, newReward, newSensor, newZone } from '../model/defaults';
import { mirrorName } from '../skeleton/Skeleton';
import { base, J, type TemplateInfo } from './helpers';

export const flapper: TemplateInfo = {
  id: 'flapper', name: 'Flapping agent', difficulty: 'Intermediate', learns: 'To flap two wings to climb into the air.',
  controls: '1 flap action driving both wing joints symmetrically; wings use flat-plate aerodynamics.',
  firstChanges: ['Make the wings bigger', 'Move the goal higher', 'Add a second action per wing'],
  build: n => {
    const p = base(n, 'flapper');
    const a = newAgent('Flapper', [0, 0.4, 0]);
    const root = J(a, 'Body', null, [0, 0, 0]);
    a.parts.push(Object.assign(newPart(root.id, 'box', [0.36, 0.16, 0.16], [0, 0, 0], '#b18cff'), { name: 'Body', density: 0.06 }));
    const wl = J(a, 'Wing Left', root, [0, 0.05, 0.1], { axis: [1, 0, 0], minAngle: -50, maxAngle: 50, motorStrength: 400, damping: 30 });
    a.parts.push(Object.assign(newPart(wl.id, 'box', [0.45, 0.02, 1.0], [0, 0, 0.5], '#e0d4ff'), { name: 'Wing Left', density: 0.04, aero: 5 }));
    const wr = J(a, mirrorName(wl.name), root, [0, 0.05, -0.1], { axis: [-1, 0, 0], minAngle: -50, maxAngle: 50, motorStrength: 400, damping: 30 });
    a.parts.push(Object.assign(newPart(wr.id, 'box', [0.45, 0.02, 1.0], [0, 0, -0.5], '#e0d4ff'), { name: 'Wing Right', density: 0.04, aero: 5 }));
    a.actions = [Object.assign(newAction('flap', [wl.id, wr.id], 'Flap'), {})];
    a.sensors = [newSensor('velocity', 'Velocity'), newSensor('rotation', 'Tilt'), newSensor('jointAngle', 'Wing angles'), Object.assign(newSensor('clock', 'Rhythm'), { range: 0.3 }), Object.assign(newSensor('position', 'Altitude'), { range: 5 })];
    a.brain.hidden = [8];
    p.agents.push(a);
    const g = newZone('goal', [0, 4, 0], 'sphere'); g.transform.s = [2, 2, 2]; p.objects.push(g);
    p.rewards = [newReward('targetDistance', 3, 'Climb toward goal'), Object.assign(newReward('formula', 0.5, 'Height'), { formula: 'max(0, y - 0.4)' })];
    p.training.agentId = a.id; p.training.episodeSeconds = 6; p.settings.seed = p.training.seed = 3;
    return p;
  },
};
