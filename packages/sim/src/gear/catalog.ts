// Deterministic survey lens and pressurized rim suit specifications for M5-C Gear (#1422).
import type { RingSpec } from '@arcward/core';
import { groundSurveyRangeM } from '../survey/survey.ts';
import type { SuitGearSpec, SuitGearTier, SurveyLensId, SurveyLensSpec } from './types.ts';

export const SURVEY_LENS_CATALOG: readonly SurveyLensSpec[] = [
  {
    id: 'standard',
    label: 'Standard Surveyor Eyepiece',
    surveyRangeFactor: 1.0,
    maxSurveyCapM: 50_000,
    scriptDecodeRangeM: 0,
    thermalRevealRangeM: 0,
    costs: [],
  },
  {
    id: 'long-range',
    label: 'Telemetric Dish Lens',
    surveyRangeFactor: 2.25,
    maxSurveyCapM: 120_000,
    scriptDecodeRangeM: 25,
    thermalRevealRangeM: 0,
    costs: [
      { itemId: 'builder-alloy', count: 1 },
      { itemId: 'resonator-shard', count: 1 },
    ],
  },
  {
    id: 'script-decoder',
    label: 'Builder Epigraph Lens',
    surveyRangeFactor: 1.5,
    maxSurveyCapM: 75_000,
    scriptDecodeRangeM: 180,
    thermalRevealRangeM: 0,
    costs: [
      { itemId: 'resonator-shard', count: 2 },
      { itemId: 'conduit-cell', count: 1 },
    ],
  },
  {
    id: 'thermal-scanner',
    label: 'Convection Bolometer Lens',
    surveyRangeFactor: 1.75,
    maxSurveyCapM: 90_000,
    scriptDecodeRangeM: 60,
    thermalRevealRangeM: 1_200,
    costs: [
      { itemId: 'resonator-shard', count: 1 },
      { itemId: 'conduit-cell', count: 2 },
    ],
  },
];

export const SUIT_GEAR_CATALOG: readonly SuitGearSpec[] = [
  {
    tier: 'none',
    label: 'Explore Field Jacket',
    pressurized: false,
    warmthProtection: 0,
    climbGripFactor: 1.0,
    fallDampingFactor: 1.0,
    costs: [],
  },
  {
    tier: 'climbing-rig',
    label: 'Rim Ascent Climbing Rig',
    pressurized: false,
    warmthProtection: 0.35,
    climbGripFactor: 1.35,
    fallDampingFactor: 0.72,
    costs: [
      { itemId: 'rope-coil', count: 1 },
      { itemId: 'insulated-wrap', count: 1 },
    ],
  },
  {
    tier: 'pressurized-rim-suit',
    label: 'Hermetic Rim Suit',
    pressurized: true,
    warmthProtection: 0.65,
    climbGripFactor: 1.5,
    fallDampingFactor: 0.55,
    costs: [
      { itemId: 'builder-alloy', count: 2 },
      { itemId: 'conduit-cell', count: 2 },
      { itemId: 'insulated-wrap', count: 1 },
    ],
  },
];

function freezeLensSpec(spec: SurveyLensSpec): SurveyLensSpec {
  return Object.freeze({
    ...spec,
    costs: Object.freeze(spec.costs.map((c) => Object.freeze({ ...c }))),
  });
}

function freezeSuitSpec(spec: SuitGearSpec): SuitGearSpec {
  return Object.freeze({
    ...spec,
    costs: Object.freeze(spec.costs.map((c) => Object.freeze({ ...c }))),
  });
}

const FROZEN_LENS_SPECS = SURVEY_LENS_CATALOG.map(freezeLensSpec);
const FROZEN_SUIT_SPECS = SUIT_GEAR_CATALOG.map(freezeSuitSpec);

const LENS_BY_ID = new Map<SurveyLensId, SurveyLensSpec>(
  FROZEN_LENS_SPECS.map((spec) => [spec.id, spec]),
);
const SUIT_BY_TIER = new Map<SuitGearTier, SuitGearSpec>(
  FROZEN_SUIT_SPECS.map((spec) => [spec.tier, spec]),
);

export function getSurveyLensSpec(id: SurveyLensId): SurveyLensSpec | undefined {
  return LENS_BY_ID.get(id);
}

export function getSuitGearSpec(tier: SuitGearTier): SuitGearSpec | undefined {
  return SUIT_BY_TIER.get(tier);
}

/** Computes effective ground survey range (metres) with the equipped lens multiplier applied. */
export function computeGearSurveyRangeM(spec: RingSpec, lensId: SurveyLensId): number {
  if (!spec || typeof spec !== 'object') return 0;
  const rawBase = groundSurveyRangeM(spec);
  const baseRange = Number.isFinite(rawBase) && rawBase > 0 ? rawBase : 0;
  const lens = getSurveyLensSpec(lensId);
  if (!lens) return baseRange;
  return Math.min(lens.maxSurveyCapM, Math.round(baseRange * lens.surveyRangeFactor));
}
