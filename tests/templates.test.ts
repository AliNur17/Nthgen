// A template is only project data: the app must not know any of them.
import { expect, it } from 'vitest';
import { TEMPLATES, templateById } from '../src/templates/templates';

/** Ids that are also ordinary words of the app, and what they mean there. */
const ORDINARY: Record<string, string> = { custom: 'the action type that only hands its output to formulas' };

const files = Object.entries(import.meta.glob<string>(['../src/**/*.ts', '!../src/templates/**'], { query: '?raw', import: 'default', eager: true }));

it('no code outside src/templates refers to a template by its id or name', () => {
  const words = TEMPLATES.flatMap(t => [...(t.id in ORDINARY ? [] : [`'${t.id}'`, `"${t.id}"`, `\`${t.id}\``]), t.name]);
  const found = files.flatMap(([f, text]) => words.filter(w => text.includes(w)).map(w => `${f}: ${w}`));
  expect(files.length).toBeGreaterThan(50);
  expect(found).toEqual([]);
});
it('no code outside src/templates compares which template a project came from', () => {
  expect(files.filter(([, text]) => /\btemplate\s*(===|!==|==|!=)|(===|!==)\s*[\w.!?]*\.template\b|(switch|includes)\s*\([^)]*\.template\b/.test(text)).map(([f]) => f)).toEqual([]);
});
it('each has an id and a name of its own, and an unknown id is an error', () => {
  for (const k of ['id', 'name'] as const) expect(new Set(TEMPLATES.map(t => t[k])).size).toBe(TEMPLATES.length);
  expect(templateById(TEMPLATES[1].id)).toBe(TEMPLATES[1]);
  expect(() => templateById('nothing')).toThrow('nothing');
});
