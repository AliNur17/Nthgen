import { newEmitter, newReward, newZone } from '../model/defaults';
import { base, car, wall, type TemplateInfo } from './helpers';

export const carNavigation: TemplateInfo = {
  id: 'car', name: 'Car navigation', difficulty: 'Beginner', learns: 'To steer a four-wheeled car to the goal using distance sensors.',
  controls: '2 actions: left and right wheel speed (tank steering).', firstChanges: ['Move the goal behind a wall', 'Add more rays', 'Add a hazard on the direct route'],
  build: n => {
    const p = base(n, 'car'); const a = car(); p.agents.push(a);
    p.objects.push(wall('Arena wall', [[-3, 0, -4], [10, 0, -4], [10, 0, 4], [-3, 0, 4]], true));
    const g = newZone('goal', [8, 0.5, 2]); p.objects.push(g);
    const em = newEmitter([8, 0.2, 2]); em.name = 'Goal confetti'; em.emitter!.preset = 'confetti'; em.emitter!.trigger = 'goal'; em.emitter!.attach = { kind: 'zone', id: g.id }; p.objects.push(em);
    p.rewards = [newReward('targetDistance', 2, 'Approach goal'), newReward('collisionCount', -1, 'Bumping walls')];
    p.training.agentId = a.id; p.training.episodeSeconds = 10;
    return p;
  },
};
