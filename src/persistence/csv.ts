// CSV export of per-generation training stats (one row per generation, one column per reward rule).
import type { GenerationStats } from '../model/types';

export function statsCSV(stats: GenerationStats[]) {
  const rules = [...new Set(stats.flatMap(s => Object.keys(s.breakdown)))];
  const head = ['generation', 'best', 'average', 'median', 'worst', 'survival', 'completion', 'avg_duration_s', 'diversity', 'species', 'mutation_rate', 'mutation_amount', 'gen_ms', ...rules.map(r => `reward:${r}`)];
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [head.map(q).join(','), ...stats.map(s => [s.gen + 1, s.best, s.avg, s.median, s.worst, s.survival, s.completion, s.avgDuration, s.diversity, s.species, s.mutationRate, s.mutationAmount ?? '', s.ms, ...rules.map(r => s.breakdown[r] ?? 0)].join(','))].join('\n');
}
