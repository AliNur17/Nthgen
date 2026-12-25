import { describe, it, expect } from 'vitest';
import { nextStep } from '../src/app/guide';

const list = (...done: string[]) => Object.fromEntries(['agent', 'objective', 'preview', 'changeObject', 'reward', 'training'].map(k => [k, done.includes(k)]));

describe('getting-started hints', () => {
  it('suggest a step that belongs to the current mode', () => {
    expect(nextStep('build', list())).toBe('agent');
    expect(nextStep('build', list('agent'))).toBe('objective');
    expect(nextStep('experiment', list())).toBe('preview');
    expect(nextStep('train', list())).toBe('training');
  });
  it('lead onward when the mode is finished, never back', () => {
    expect(nextStep('build', list('agent', 'objective', 'changeObject'))).toBe('preview');
    expect(nextStep('animate', list())).toBe('preview');
    expect(nextStep('experiment', list('preview', 'reward'))).toBe('training');
    expect(nextStep('train', list('training'))).toBeNull();
  });
  it('are empty for a project without a checklist', () => { expect(nextStep('build', {})).toBeNull(); });
});
