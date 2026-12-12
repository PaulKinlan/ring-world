// One preset per ring class in content, for the M1 picker: the class's worked example
// from design section 01 with its most likely light scheme. A new class file is a new
// preset with no code change.

import { type LightOption, type RingClassData, ringClasses } from '@arcward/content';
import { CYLINDER_CIRC_QUANTUM_M, type RingOverrides } from '@arcward/core';
import { CYLINDER_RADIUS_RANGE_M, TWO_PI } from './constants.ts';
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

const CLOSED_CYLINDER_PRESET = Object.freeze<RingOverrides>({
  ringClass: 'bishop',
  ends: 'caps',
  bands: 1,
  generator: 'oneill-habitat-v1',
  radiusM:
    quantiseCircumference(3_259.5, CYLINDER_RADIUS_RANGE_M, CYLINDER_CIRC_QUANTUM_M) / TWO_PI,
  widthM: 32_000,
  gravityG: 1,
  light: 'artificial',
  oceanFraction: 0.25,
});

const BANDED_CYLINDER_PRESET = Object.freeze<RingOverrides>({
  ringClass: 'bishop',
  ends: 'caps',
  bands: 6,
  generator: 'oneill-banded-v1',
  radiusM:
    quantiseCircumference(3_259.5, CYLINDER_RADIUS_RANGE_M, CYLINDER_CIRC_QUANTUM_M) / TWO_PI,
  widthM: 32_000,
  gravityG: 1,
  light: 'artificial',
  oceanFraction: 0.25,
});

const DEEP_CYLINDER_PRESET = Object.freeze<RingOverrides>({
  ringClass: 'bishop',
  ends: 'caps',
  bands: 1,
  generator: 'oneill-habitat-v1',
  radiusM:
    quantiseCircumference(7_822.8, CYLINDER_RADIUS_RANGE_M, CYLINDER_CIRC_QUANTUM_M) / TWO_PI,
  widthM: 50_000,
  gravityG: 0.7,
  light: 'artificial',
  oceanFraction: 0.35,
});

const TOPOPOLIS_PRESET = Object.freeze<RingOverrides>({
  ringClass: 'bishop',
  ends: 'caps',
  bands: 1,
  generator: 'topopolis-v1',
  radiusM:
    quantiseCircumference(88_658.22, CYLINDER_RADIUS_RANGE_M, CYLINDER_CIRC_QUANTUM_M) / TWO_PI,
  widthM: 500_000,
  gravityG: 0.86,
  light: 'artificial',
  oceanFraction: 0.2,
});

/**
 * Closed O'Neill cylinder presets (design 36, #2219, #4855):
 * - `closedCylinder`: Option A continuous-land 32 km cylinder (~6.52 km diameter × 32 km length, C = 20,480 m = 5 × 4,096 m, 1 g).
 * - `bandedCylinder`: Option B 32 km cylinder with 6 alternating 60° strips (3 land + 3 window, `bands: 6`, `oneill-banded-v1`).
 * - `deepCylinder`: 50 km enclosed cylinder (~15.65 km diameter × 50 km length, C = 49,152 m = 12 × 4,096 m, 0.7 g).
 * - `topopolis`: Long four-river topopolis section (~177 km diameter × 500 km length, 0.86 g, `topopolis-v1`).
 * Legacy keys (`islandThree`, `islandThreeBanded`, `rama`, `heavensRiver`) remain as non-enumerable
 * aliases so `Object.keys`/`Object.entries` yields only the 4 canonical presets while existing links
 * and callers stay compatible (decision 0008).
 */
export type CylinderPresetMap = Readonly<
  Record<
    | 'closedCylinder'
    | 'bandedCylinder'
    | 'deepCylinder'
    | 'topopolis'
    | 'islandThree'
    | 'islandThreeBanded'
    | 'rama'
    | 'heavensRiver',
    RingOverrides
  >
>;

const rawCylinderPresets: Record<string, RingOverrides> = {
  closedCylinder: CLOSED_CYLINDER_PRESET,
  bandedCylinder: BANDED_CYLINDER_PRESET,
  deepCylinder: DEEP_CYLINDER_PRESET,
  topopolis: TOPOPOLIS_PRESET,
};

Object.defineProperties(rawCylinderPresets, {
  islandThree: { value: CLOSED_CYLINDER_PRESET },
  islandThreeBanded: { value: BANDED_CYLINDER_PRESET },
  rama: { value: DEEP_CYLINDER_PRESET },
  heavensRiver: { value: TOPOPOLIS_PRESET },
});

export const cylinderPresets: CylinderPresetMap = Object.freeze(
  rawCylinderPresets as CylinderPresetMap,
);
