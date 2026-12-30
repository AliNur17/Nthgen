import { base, type TemplateInfo } from './helpers';

export const blank: TemplateInfo = {
  id: 'blank', name: 'Blank project', difficulty: 'Beginner', learns: 'Nothing yet: an empty, lit scene with a ground plane.',
  controls: 'Everything is up to you.', firstChanges: ['Add a skeleton in Rig mode', 'Add a goal with the objective tool, and a reward for getting nearer to it', 'Add sensors and actions in Experiment mode'],
  build: n => base(n, 'blank'),
};
