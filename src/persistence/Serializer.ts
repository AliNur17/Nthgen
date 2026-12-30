// Project (de)serialization with schema versioning. Everything read back goes through the check in check.ts.
import type { Project, SavedRun } from '../model/types';
import { SCHEMA_VERSION } from '../model/types';
import { checkProject, checkRun } from './check';

export class ImportError extends Error {}

/** Migrations from version N to N+1. Add an entry when SCHEMA_VERSION is bumped. */
const MIGRATIONS: Record<number, (p: Record<string, unknown>) => Record<string, unknown>> = {
  // 0 → 1: pre-release files had no schemaVersion and kept rewards inside the training config.
  0: p => { const t = (p.training ?? {}) as Record<string, unknown>; return { ...p, rewards: p.rewards ?? t.rewards ?? [], schemaVersion: 1 }; },
  // 1 → 2: joint kinds (ball, slider), joint pivots and per-axis actions. Older joints are hinges pivoting at their node; normalize fills the fields.
  1: p => ({ ...p, schemaVersion: 2 }),
  // 2 → 3: only new optional fields and kinds. The number went up so that an app that does not know them says so instead of leaving them out.
  2: p => ({ ...p, schemaVersion: 3 }),
};

/** Bring a project up to date. What had to be repaired is added to `repairs`, in words. */
export function migrate(raw: unknown, repairs: string[] = []): Project {
  let p = raw as Record<string, unknown>;
  if (!raw || typeof raw !== 'object' || !['schemaVersion', 'meta', 'objects', 'agents'].some(k => k in raw)) throw new ImportError('This file is not an Nthgen Lab project.');
  let v = typeof p.schemaVersion === 'number' ? p.schemaVersion : 0;
  if (v > SCHEMA_VERSION) throw new ImportError(`The imported file uses an unsupported project version (${v}). This app supports up to version ${SCHEMA_VERSION}; update Nthgen Lab to open it.`);
  while (v < SCHEMA_VERSION) {
    const m = MIGRATIONS[v];
    if (!m) throw new ImportError(`No migration exists from project version ${v}.`);
    p = m(p); v++;
  }
  return checkProject(p, repairs);
}

/** A run read back from its own database; null when nothing in it can be used. */
export const readRun = (raw: unknown): SavedRun | null => checkRun(raw, []);

export const serialize = (p: Project) => JSON.stringify(p);
export const deserialize = (text: string, repairs?: string[]): Project => {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new ImportError('This file is not valid JSON.'); }
  return migrate(raw, repairs);
};
