// One preset per ring class in content, for the M1 picker: the class's worked example
// from design section 01 with its most likely light scheme. A new class file is a new
// preset with no code change.

import { type LightOption, type RingClassData, ringClasses } from '@arcward/content';
import type { RingOverrides } from '@arcward/core';
import { TWO_PI } from './constants.ts';
import { quantiseCircumference } from './generate.ts';

function likeliest(rc: RingClassData): LightOption | undefined {
  let best: LightOption | undefined;
  for (const o of rc.light) {
    if (o.kind === 'squares' && !rc.starInside) continue;
    if (!best || o.weight > best.weight) best = o;
  }
  return best;
}

function presetFor(rc: RingClassData): RingOverrides {
  const p: RingOverrides = {
    ringClass: rc.id,
    // Already on the circumference grid, so the preset needs no correction.
    radiusM: quantiseCircumference(rc.reference.radiusM, rc.radiusM) / TWO_PI,
    widthM: rc.reference.widthM,
    gravityG: rc.reference.gravityG,
  };
  const l = likeliest(rc);
  if (l) p.light = l.kind;
  return Object.freeze(p);
}

export const presets: Readonly<Record<string, RingOverrides>> = Object.freeze(
  Object.fromEntries(ringClasses.map((rc) => [rc.id, presetFor(rc)])),
);
