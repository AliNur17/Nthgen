import { newAction, newAgent, newPart, newReward, newSensor, newZone } from '../model/defaults';
import { base, cap, J, type TemplateInfo } from './helpers';

export const reacher: TemplateInfo = {
  id: 'reacher', name: 'Reaching task', difficulty: 'Beginner', learns: 'To move a two-link arm so its hand touches the target.',
  controls: '2 AI-controlled arm joints; the base is anchored.', firstChanges: ['Move the target', 'Add a third arm segment', 'Add a time range where the target is inactive'],
  build: n => {
    const p = base(n, 'reacher');
    const a = newAgent('Arm', [0, 0.6, 0]); a.rootFixed = true;
    const root = J(a, 'Base', null, [0, 0, 0]);
    a.parts.push(Object.assign(newPart(root.id, 'cylinder', [0.3, 0.1, 0.3], [0, -0.05, 0], '#617d98'), { name: 'Base' }));
    const s = J(a, 'Shoulder', root, [0, 0, 0], { axis: [0, 1, 0], minAngle: -150, maxAngle: 150, motorStrength: 40, damping: 4 });
    cap(a, s, 0.6, 0.08, [1, 0, 0], '#46a7f5');
    const e = J(a, 'Elbow', s, [0.6, 0, 0], { axis: [0, 1, 0], minAngle: -150, maxAngle: 150, motorStrength: 30, damping: 3 });
    cap(a, e, 0.5, 0.07, [1, 0, 0], '#9fd0ff');
    const h = J(a, 'Hand', e, [1.1, 0, 0], { controlMode: 'stiff' });
    a.parts.push(Object.assign(newPart(h.id, 'sphere', [0.1, 0.1, 0.1], [0, 0, 0], '#ffcc55'), { name: 'Hand' }));
    a.actions = [newAction('jointTarget', [s.id], 'Shoulder'), newAction('jointTarget', [e.id], 'Elbow')];
    const tgt = newZone('goal', [0.3, 0.6, 0.75], 'sphere'); tgt.name = 'Target'; tgt.transform.s = [0.25, 0.25, 0.25]; tgt.zone!.body = h.id;
    a.sensors = [newSensor('jointAngle', 'Arm angles'), newSensor('jointVelocity', 'Arm speed'), Object.assign(newSensor('targetDistance', 'To target'), { jointId: h.id, targetId: tgt.id, range: 2 })];
    a.brain.hidden = [8];
    p.agents.push(a); p.objects.push(tgt);
    p.rewards = [Object.assign(newReward('targetDistance', 5, 'Hand approaches target'), { jointId: h.id, targetId: tgt.id }), newReward('completionTime', 5, 'Reach quickly')];
    p.training.agentId = a.id; p.training.episodeSeconds = 4; p.training.populationSize = 32;
    return p;
  },
};
