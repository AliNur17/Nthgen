import type { Vec3 } from '../model/types';
import { newEmitter, newPrimitive, newReward, newZone } from '../model/defaults';
import { base, car, wall, type TemplateInfo } from './helpers';

export const obstacles: TemplateInfo = {
  id: 'obstacles', name: 'Obstacle avoidance', difficulty: 'Intermediate', learns: 'To drive through a field of obstacles and hazards to a goal.',
  controls: '2 wheel-speed actions, 7 distance rays.', firstChanges: ['Add more obstacles', 'Animate an obstacle (kinematic + keyframes)', 'Increase the collision penalty'],
  build: n => {
    const p = base(n, 'obstacles'); const a = car('Rover'); a.sensors[0].resolution = 7; p.agents.push(a);
    p.objects.push(wall('Arena wall', [[-2, 0, -4], [16, 0, -4], [16, 0, 4], [-2, 0, 4]], true));
    const spots: Vec3[] = [[3, 0.4, 1], [4.5, 0.4, -1.5], [6.5, 0.4, 0.5], [8, 0.4, -2.2], [9.5, 0.4, 2], [11, 0.4, -0.5]];
    spots.forEach((s, i) => { const b = newPrimitive(i % 2 ? 'cylinder' : 'cube', s, [0.8, 0.8, 0.8]); b.name = `Obstacle ${i + 1}`; b.material.color = '#8a94a6'; p.objects.push(b); });
    const hz = newZone('hazard', [7.5, 0.05, 2.6]); hz.transform.s = [1.5, 0.3, 1.5]; p.objects.push(hz);
    const g = newZone('goal', [14, 0.5, 0]); g.transform.s = [1.5, 1, 6]; p.objects.push(g);
    const sp = newEmitter([0, 0, 0]); sp.name = 'Crash sparks'; sp.emitter!.preset = 'sparks'; sp.emitter!.trigger = 'collision'; p.objects.push(sp);
    p.rewards = [newReward('targetDistance', 2, 'Approach goal'), newReward('collisionCount', -2, 'Collisions'), newReward('survival', 0.1, 'Survive')];
    p.training.agentId = a.id; p.training.episodeSeconds = 14;
    return p;
  },
};
