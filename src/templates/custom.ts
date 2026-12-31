import { newRange, newReward, newSensor, newZone } from '../model/defaults';
import { base, quadruped, type TemplateInfo } from './helpers';

export const customGoal: TemplateInfo = {
  id: 'custom', name: 'Custom goal task', difficulty: 'Intermediate', learns: 'To follow a drawn path to a finish zone, with a timed bonus window.',
  controls: '8 AI-controlled joints; one time range activates a bonus reward zone.', firstChanges: ['Redraw the path with the freehand tool', 'Change the bonus time range', 'Edit the reward formula'],
  build: n => {
    const p = base(n, 'custom'); const a = quadruped(); a.name = 'Crawler'; p.agents.push(a);
    const path = newZone('path', [0, 0.02, 0], 'polyline', [[0, 0, 0], [3, 0, 0], [5, 0, 1.5], [8, 0, 1.5]]); path.name = 'Route'; path.zone!.pathWidth = 1.5; path.zone!.endEpisode = true;
    const bonus = newZone('reward', [3, 0.5, 0]); bonus.name = 'Early bonus'; bonus.zone!.value = 2;
    const r = newRange('Bonus window', 0, 90, '#46a7f5'); p.animation.ranges.push(r); bonus.rangeId = r.id;
    const tgt = newSensor('targetDistance', 'Finish'); tgt.targetId = null;
    a.sensors.push(tgt);
    const fin = newZone('finish', [8, 0.5, 1.5]); fin.transform.s = [0.6, 1, 2];
    p.objects.push(path, bonus, fin);
    p.rewards = [Object.assign(newReward('pathProgress', 3, 'Path progress'), { targetId: path.id }), newReward('upright', 0.3, 'Stay upright'), Object.assign(newReward('formula', -0.2, 'Wobble'), { formula: 'abs(vy)' })];
    p.training.agentId = a.id; p.training.episodeSeconds = 12; p.settings.seed = p.training.seed = 3;
    return p;
  },
};
