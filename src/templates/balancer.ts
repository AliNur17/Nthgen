import { newAction, newAgent, newPart, newReward, newSensor } from '../model/defaults';
import { base, J, type TemplateInfo } from './helpers';

export const balancer: TemplateInfo = {
  id: 'balancer', name: 'Balancing task', difficulty: 'Beginner', learns: 'To push a cart left and right to keep a free-swinging pole upright.',
  controls: '1 action: push the cart. The pole joint is passive.', firstChanges: ['Make the pole shorter (harder)', 'Start the pole more tilted', 'Add a boundary the cart must stay inside'],
  build: n => {
    const p = base(n, 'balancer');
    const a = newAgent('Cart-pole', [0, 0.12, 0]); a.spawn.jitter = 0.02;
    const root = J(a, 'Cart', null, [0, 0, 0]);
    a.parts.push(Object.assign(newPart(root.id, 'box', [0.6, 0.2, 0.5], [0, 0, 0], '#617d98'), { name: 'Cart', friction: 0.02, density: 0.2 }));
    const pole = J(a, 'Pole', root, [0, 0.12, 0], { controlMode: 'free', axis: [0, 0, 1], minAngle: -90, maxAngle: 90, restAngle: 4, damping: 0.5 });
    a.parts.push(Object.assign(newPart(pole.id, 'capsule', [0.06, 1.0, 0.06], [0, 0.5, 0], '#d9e2ec'), { name: 'Pole', density: 0.4 }));
    a.actions = [Object.assign(newAction('moveForward', [], 'Push cart'), { scale: 1.5 })];
    a.sensors = [newSensor('jointAngle', 'Pole angle'), newSensor('jointVelocity', 'Pole speed'), Object.assign(newSensor('position', 'Cart position'), { range: 3 }), newSensor('velocity', 'Cart velocity')];
    a.failure = { ...a.failure, maxTilt: 50, tiltJointId: pole.id };
    a.brain.hidden = [6];
    p.agents.push(a);
    p.rewards = [newReward('survival', 1, 'Keep balancing'), Object.assign(newReward('upright', 1, 'Pole upright'), { jointId: pole.id })];
    p.training.agentId = a.id; p.training.episodeSeconds = 10; p.training.populationSize = 32; p.settings.seed = p.training.seed = 4;
    return p;
  },
};
