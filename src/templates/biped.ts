import type { AgentDef } from '../model/types';
import { newAction, newAgent, newPart, newReward, newSensor } from '../model/defaults';
import { base, cap, forwardRewards, J, type TemplateInfo } from './helpers';

function biped(): AgentDef {
  const a = newAgent('Biped', [0, 1.02, 0]);
  const root = J(a, 'Pelvis', null, [0, 0, 0]);
  a.parts.push(Object.assign(newPart(root.id, 'box', [0.28, 0.5, 0.36], [0, 0.22, 0], '#46a7f5'), { name: 'Torso', density: 0.2 }));
  for (const side of [1, -1]) {
    const nm = side > 0 ? 'Left' : 'Right', z = 0.12 * side;
    const hip = J(a, `Hip ${nm}`, root, [0, -0.04, z], { minAngle: -50, maxAngle: 60, motorStrength: 300, damping: 20 });
    cap(a, hip, 0.42, 0.09, [0, -1, 0], '#9fb3c8');
    const knee = J(a, `Knee ${nm}`, hip, [0, -0.46, z], { minAngle: -100, maxAngle: 0, motorStrength: 300, damping: 20 });
    cap(a, knee, 0.42, 0.08, [0, -1, 0], '#d9e2ec');
    const ankle = J(a, `Ankle ${nm}`, knee, [0, -0.9, z], { minAngle: -35, maxAngle: 35, motorStrength: 200, damping: 15 });
    a.parts.push(Object.assign(newPart(ankle.id, 'box', [0.24, 0.05, 0.1], [0.05, -0.08, 0], '#617d98'), { name: `Foot ${nm}`, friction: 1.2 }));
  }
  a.actions = a.joints.filter(j => j.parentId).map(j => newAction('jointTarget', [j.id], j.name));
  a.sensors = [newSensor('rotation', 'Body tilt'), newSensor('velocity', 'Body velocity'), newSensor('jointAngle', 'Joint angles'), newSensor('groundContact', 'Feet'), Object.assign(newSensor('clock', 'Rhythm'), { range: 1 })];
  a.failure = { ...a.failure, fallHeight: 0.55, maxTilt: 60 };
  a.brain.hidden = [16];
  return a;
}

export const bipedWalker: TemplateInfo = {
  id: 'biped', name: 'Biped walker', difficulty: 'Advanced', learns: 'To balance and move forward on two legs.',
  controls: '6 AI-controlled hip, knee and ankle joints.', firstChanges: ['Increase the survival reward to learn standing first', 'Lower the fall height', 'Try the NEAT algorithm'],
  build: n => { const p = base(n, 'biped'); const a = biped(); p.agents.push(a); p.rewards = [...forwardRewards(), newReward('survival', 1, 'Alive bonus')]; p.training.agentId = a.id; p.training.populationSize = 64; return p; },
};
