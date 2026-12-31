// Starter experiments, in the order in which Home and the New experiment dialog show them. Each is a file of its own that
// builds a complete, trainable project: only data, in the format of a saved project, and nothing the editor could not make.
import { balancer } from './balancer';
import { bipedWalker } from './biped';
import { blank } from './blank';
import { carNavigation } from './car';
import { cityWind } from './city-wind';
import { customGoal } from './custom';
import { flapper } from './flapper';
import type { TemplateInfo } from './helpers';
import { obstacles } from './obstacles';
import { letterArm } from './letter-arm';
import { quadrupedWalker } from './quadruped';
import { roadsterLoop } from './roadster-loop';
import { reacher } from './reacher';
import { roughClimb } from './rough-climb';
import { sandstorm } from './sandstorm';
import { strategyBoard } from './strategy-board';

export type { TemplateInfo };

export const TEMPLATES: TemplateInfo[] = [
  blank,
  letterArm,
  roughClimb,
  strategyBoard,
  cityWind, sandstorm,
  roadsterLoop,
  quadrupedWalker, bipedWalker, flapper, carNavigation, reacher, balancer, obstacles, customGoal,
];

/** What someone who opens the app for the first time gets. */
export const SAMPLE = quadrupedWalker;

export function templateById(id: string): TemplateInfo {
  const t = TEMPLATES.find(x => x.id === id);
  if (!t) throw new Error(`There is no template “${id}”.`);
  return t;
}
