import { newZone } from '../model/defaults';
import { base, forwardRewards, quadruped, type TemplateInfo } from './helpers';

export const quadrupedWalker: TemplateInfo = {
  id: 'quadruped', name: 'Quadruped walker', difficulty: 'Beginner', learns: 'To walk forward on four legs without falling over.',
  controls: '8 AI-controlled hip and knee joints.', firstChanges: ['Add a wall in front of it', 'Make the legs longer', 'Raise the forward-speed reward'],
  build: n => { const p = base(n, 'quadruped'); const a = quadruped(); p.agents.push(a); p.rewards = forwardRewards(); p.training.agentId = a.id; p.settings.seed = p.training.seed = 2; const f = newZone('finish', [8, 0.5, 0]); f.transform.s = [0.5, 1, 6]; p.objects.push(f); return p; },
};
