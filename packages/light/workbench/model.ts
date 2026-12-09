// Pure physical irradiance, arch-bounce & lighting override calculations for `@arcward/light/workbench`.
// Strictly isolated inside `packages/light/workbench/` (zero edits to `packages/light/src/`).

import type { ArtificialLight, LightSample, RingOverrides, RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  ARTIFICIAL_SEGMENTS,
  type ArtificialSegmentDiagnostic,
  applyRepairedSegmentsMask,
  artificialSegmentDiagnostic,
  artificialSegmentMasks,
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
  type SpectacleKind,
  spectacleDayFraction,
} from '../src/index.ts';

export const RING_PRESET_ORDER = ['small', 'bishop', 'tuned', 'orbital', 'great'] as const;

export const SOLAR_CONSTANT_WM2 = 1361;
const ARCH_ALBEDO_REFLECTANCE = 0.28;
const DIFFUSE_SKY_FACTOR = 0.18;

export type LightChoice = 'preset' | 'artificial' | 'axis-line' | 'track-sun';

export interface WorkbenchControlState {
  readonly presetId: string;
  readonly ringName: string;
  readonly lightChoice: LightChoice;
  readonly artCondition: number;
  readonly squaresPhaseDeg: number;
  readonly sFrac: number;
  readonly uNorm: number;
  readonly repairedMask: number;
}

export interface IrradianceBreakdown {
  readonly directWm2: number;
  readonly skyDiffuseWm2: number;
  readonly archBounceWm2: number;
  readonly totalWm2: number;
  readonly oppositeSunVisible: number;
  readonly oppositeSkyLight: number;
  readonly penumbra: number;
  readonly archFactor: number;
}

const oppSampleOut: LightSample = createLightSample();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Wraps a normalized ring fraction cleanly into `[0, 1)`. */
export function wrapUnit(f: number): number {
  if (!Number.isFinite(f)) return 0;
  const w = f - Math.floor(f);
  return w >= 1 || w < 0 ? 0 : w;
}

/** Builds a resolved `RingSpec` applying interactive workbench overrides (scheme, condition, plate phase). */
export function buildWorkbenchSpec(state: WorkbenchControlState): {
  readonly spec: RingSpec;
  readonly supportsArtificial: boolean;
} {
  const safePreset = state.presetId in presets ? state.presetId : 'great';
  const safeName = state.ringName.trim() || 'amber-hollow';
  const probe = ringSpecFromName(safeName, { ...(presets[safePreset] ?? {}), light: 'artificial' });
  const supportsArtificial = probe.spec.light.kind === 'artificial';

  const base: RingOverrides = { ...(presets[safePreset] ?? {}) };
  if (supportsArtificial && state.lightChoice !== 'preset') {
    base.light = 'artificial';
  }

  let spec = ringSpecFromName(safeName, base).spec;
  if (spec.light.kind === 'artificial') {
    const cond = clamp(Number.isFinite(state.artCondition) ? state.artCondition : 1, 0, 1);
    const kind: ArtificialLight['kind'] =
      state.lightChoice === 'axis-line' || state.lightChoice === 'track-sun'
        ? state.lightChoice
        : spec.light.artificial.kind;
    spec = {
      ...spec,
      light: {
        kind: 'artificial',
        artificial: { ...spec.light.artificial, kind, condition: cond },
      },
    };
  } else if (spec.light.kind === 'squares') {
    const phaseOffsetRad =
      ((Number.isFinite(state.squaresPhaseDeg) ? state.squaresPhaseDeg : 0) * Math.PI) / 180;
    spec = {
      ...spec,
      light: {
        kind: 'squares',
        plates: {
          ...spec.light.plates,
          phase: spec.light.plates.phase + phaseOffsetRad,
        },
      },
    };
  }

  return { spec, supportsArtificial };
}

/** Computes direct, atmospheric sky diffuse, and opposite-arch reflected irradiance (`W/m²`). */
export function computeIrradianceBreakdown(
  spec: RingSpec,
  localSample: LightSample,
  sFrac: number,
  u: number,
  timeS: number,
  repairedMask = 0,
): IrradianceBreakdown {
  const lum = Number.isFinite(spec.star.luminositySun) ? Math.max(0, spec.star.luminositySun) : 1;
  const sinElev = Math.max(0, localSample.sunDirLocal[2]);
  const directWm2 = SOLAR_CONSTANT_WM2 * lum * clamp(localSample.sunVisible, 0, 1) * sinElev;

  const atmoScale = clamp(spec.atmosphere.density, 0, 1.5);
  const skyDiffuseWm2 =
    SOLAR_CONSTANT_WM2 * lum * DIFFUSE_SKY_FACTOR * clamp(localSample.skyLight, 0, 1) * atmoScale;

  // Evaluate daylight on the opposite arch (`s + C / 2`) at the exact same instant `timeS`.
  const oppS = wrapUnit(sFrac + 0.5) * spec.circumferenceM;
  lightAtInto(spec, oppS, u, timeS, oppSampleOut, repairedMask);
  const oppSinElev = Math.max(0, oppSampleOut.sunDirLocal[2]);
  const oppIrradianceFrac =
    clamp(oppSampleOut.sunVisible, 0, 1) * oppSinElev + clamp(oppSampleOut.skyLight, 0, 1) * 0.14;
  const archFactor = spec.radiusM > 0 ? clamp(spec.widthM / (2 * spec.radiusM), 0.004, 0.32) : 0.01;
  const archBounceWm2 =
    SOLAR_CONSTANT_WM2 * lum * oppIrradianceFrac * ARCH_ALBEDO_REFLECTANCE * archFactor;

  const vis = clamp(localSample.sunVisible, 0, 1);
  const penumbra = 4 * vis * (1 - vis);

  return {
    directWm2,
    skyDiffuseWm2,
    archBounceWm2,
    totalWm2: directWm2 + skyDiffuseWm2 + archBounceWm2,
    oppositeSunVisible: oppSampleOut.sunVisible,
    oppositeSkyLight: oppSampleOut.skyLight,
    penumbra,
    archFactor,
  };
}

/** Evaluates diagnostics for all 24 artificial lighting spine segments. */
export function evaluateArtificialRingDiagnostics(
  spec: RingSpec,
  timeS: number,
  repairedMask: number,
): readonly ArtificialSegmentDiagnostic[] {
  if (spec.light.kind !== 'artificial') return [];
  const art = spec.light.artificial;
  const list: ArtificialSegmentDiagnostic[] = [];
  for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
    const sNorm = (i + 0.5) / ARTIFICIAL_SEGMENTS;
    list.push(artificialSegmentDiagnostic(spec, art, timeS, sNorm, repairedMask));
  }
  return list;
}

/** Resolves counts of nominal, dim, dead, and repaired artificial segments cleanly. */
export function countArtificialSegments(
  spec: RingSpec,
  repairedMask: number,
): { readonly dead: number; readonly dim: number; readonly healthy: number } {
  if (spec.light.kind !== 'artificial') {
    return { dead: 0, dim: 0, healthy: ARTIFICIAL_SEGMENTS };
  }
  const masks = artificialSegmentMasks(spec.seed, spec.light.artificial.condition);
  applyRepairedSegmentsMask(masks, repairedMask);
  let dead = 0;
  let dim = 0;
  for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
    const bit = 1 << i;
    if ((masks.deadMask & bit) !== 0) dead++;
    else if ((masks.dimMask & bit) !== 0) dim++;
  }
  return { dead, dim, healthy: ARTIFICIAL_SEGMENTS - dead - dim };
}

/** Computes the inspection time-slider fraction (`[0, 1)`) for a target local spectacle at `sFrac`. */
export function jumpFractionForSpectacle(
  spec: RingSpec,
  target: SpectacleKind | 'noon',
  sFrac: number,
  leadS = 0,
): number {
  const localTarget = target === 'noon' ? 0.5 : spectacleDayFraction(spec, target, leadS);
  const f0 = dayFractionAt(spec, sFrac * spec.circumferenceM, 0);
  const dayS = dayLengthS(spec);
  if (!(dayS > 0)) return 0.5;
  return wrapUnit(localTarget - f0);
}

/** Returns scheme dusk duration and day length safely even for edge configs. */
export function safeTimings(spec: RingSpec): { readonly dayS: number; readonly duskS: number } {
  return {
    dayS: dayLengthS(spec),
    duskS: duskDurationS(spec),
  };
}
