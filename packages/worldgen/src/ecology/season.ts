// Deterministic seasonal forcing derived from RingSpec (decisions 2026-12-08-seasons-and-migrations
// and 2026-12-08-open-ring-classes). Uses @arcward/detmath only (zero host Math.sin/cos).
import type { Condition, LightKind, RingSpec } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import { ECOLOGY_Q_MAX } from './layout.ts';
import { evalSeasonForcingWasm } from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const Q16_ONE = 65_536;
const CONDITION_DAMPING: Readonly<Record<Condition, number>> = {
  pristine: 1.0,
  weathered: 0.9,
  failing: 0.65,
  wrecked: 0.45,
};

export interface SeasonCycle {
  readonly kind: LightKind;
  /** Length of one full seasonal cycle in game seconds (multiple game hours to a few game days). */
  readonly periodGameS: number;
  /** Initial phase offset in Q0.16 turns (`0..65_535`). */
  readonly phaseOffsetQ16: number;
  /** Peak seasonal temperature swing around cell baseline, °C (`>= 0`). */
  readonly tempAmplitudeC: number;
  /** Peak fractional wetness swing in Q0.16 (`0..32_768`). */
  readonly wetnessAmplitudeQ16: number;
  /** Peak fractional insolation/growth swing in Q0.16 (`0..32_768`). */
  readonly insolationAmplitudeQ16: number;
}

export interface SeasonForcing {
  stepIndex: number;
  /** Season phase in `[0, 65_535]` (`0` = spring rising, `16_384` = peak summer, `49_152` = trough winter). */
  phaseQ16: number;
  /** Temperature delta from cell baseline in tenths of °C (matches `baseTempC` fixed-point scale). */
  tempDeltaC: number;
  /** Multiplicative wetness scale in Q0.16 (`65_536` = 1.0×). */
  wetnessScaleQ16: number;
  /** Multiplicative producer growth scale in Q0.16 (`65_536` = 1.0×). */
  growthScaleQ16: number;
}

/** Allocates a reusable `SeasonForcing` scratch struct. */
export function createSeasonForcing(): SeasonForcing {
  return {
    stepIndex: 0,
    phaseQ16: 0,
    tempDeltaC: 0,
    wetnessScaleQ16: Q16_ONE,
    growthScaleQ16: Q16_ONE,
  };
}

/**
 * Derives a deterministic `SeasonCycle` from `spec.seed`, `spec.light`, and `spec.condition`.
 * Season lengths span multiple game hours to a few game days (decision `2026-12-08-seasons-and-migrations`):
 * - `orbital`: axial tilt drives crisp temperature, wetness, and insolation cycles.
 * - `squares`: slow shadow-plate duty-cycle drift produces moderate seasonal pulses.
 * - `artificial`: gentle periodic modulation scaled by ring `condition`.
 */
export function deriveSeasonCycle(spec: RingSpec): SeasonCycle {
  if (
    !spec ||
    typeof spec !== 'object' ||
    typeof spec.seed !== 'bigint' ||
    !spec.light ||
    typeof spec.light !== 'object'
  ) {
    throw new RangeError(
      'deriveSeasonCycle: spec must be a valid RingSpec with bigint seed and light',
    );
  }
  const rng = new Pcg32(deriveSeed(spec.seed, 'ecology:season'));
  const phaseOffsetQ16 = rng.nextU32() & ECOLOGY_Q_MAX;
  const kind = spec.light.kind;

  if (spec.light.kind === 'orbital') {
    const orbit = spec.light.orbit;
    const rawTilt = orbit?.tiltRad;
    const tiltNorm =
      rawTilt !== undefined && Number.isFinite(rawTilt)
        ? clamp(Math.abs(rawTilt) / 0.5, 0.25, 1.4)
        : 0.5;
    const rawDay = orbit?.dayLengthS;
    const orbitDays =
      rawDay !== undefined && Number.isFinite(rawDay) ? Math.max(1, rawDay / 86_400) : 1;
    // Span 12 game hours .. 4 game days scaled gently by orbital day length.
    const periodGameS = Math.round(
      clamp(
        43_200 * (1 + rng.nextFloat() * 3) * Math.min(2, 0.7 + 0.3 * orbitDays),
        28_800,
        345_600,
      ),
    );
    const tempAmplitudeC = Math.round(clamp(7.5 * tiltNorm + rng.range(0, 3.5), 3, 18) * 10) / 10;
    const wetnessAmplitudeQ16 = Math.round(
      clamp(0.2 * tiltNorm + rng.range(0, 0.08), 0.08, 0.38) * Q16_ONE,
    );
    const insolationAmplitudeQ16 = Math.round(
      clamp(0.28 * tiltNorm + rng.range(0, 0.1), 0.12, 0.45) * Q16_ONE,
    );
    return {
      kind,
      periodGameS,
      phaseOffsetQ16,
      tempAmplitudeC,
      wetnessAmplitudeQ16,
      insolationAmplitudeQ16,
    };
  }

  if (spec.light.kind === 'squares') {
    // Slow shadow-plate duty-cycle drift: 8..48 game hours.
    const periodGameS = Math.round(28_800 + rng.nextFloat() * 144_000);
    const rawCount = spec.light.plates?.count;
    const squareFactor =
      rawCount !== undefined && Number.isFinite(rawCount) ? clamp(rawCount / 20, 0.5, 1.3) : 1;
    const tempAmplitudeC =
      Math.round(clamp(4.0 * squareFactor + rng.range(0.5, 2.5), 2, 10) * 10) / 10;
    const wetnessAmplitudeQ16 = Math.round(clamp(0.14 + rng.range(0, 0.08), 0.06, 0.26) * Q16_ONE);
    const insolationAmplitudeQ16 = Math.round(clamp(0.2 + rng.range(0, 0.1), 0.1, 0.34) * Q16_ONE);
    return {
      kind,
      periodGameS,
      phaseOffsetQ16,
      tempAmplitudeC,
      wetnessAmplitudeQ16,
      insolationAmplitudeQ16,
    };
  }

  // Artificial illumination: gentle periodic modulation scaled by hardware & ring condition.
  const damp = Object.hasOwn(CONDITION_DAMPING, spec.condition)
    ? CONDITION_DAMPING[spec.condition]
    : 0.8;
  const rawArtCond = spec.light.artificial?.condition;
  const artCond =
    rawArtCond !== undefined && Number.isFinite(rawArtCond) ? clamp(rawArtCond, 0, 1) : 1;
  const condScale = damp * (0.4 + 0.6 * artCond);
  const periodGameS = Math.round(21_600 + rng.nextFloat() * 64_800);
  const tempAmplitudeC =
    Math.round(clamp((1.8 + rng.range(0, 1.4)) * condScale, 0.5, 4.5) * 10) / 10;
  const wetnessAmplitudeQ16 = Math.round(
    clamp((0.08 + rng.range(0, 0.05)) * condScale, 0.03, 0.16) * Q16_ONE,
  );
  const insolationAmplitudeQ16 = Math.round(
    clamp((0.12 + rng.range(0, 0.08)) * condScale, 0.04, 0.24) * Q16_ONE,
  );
  return {
    kind,
    periodGameS,
    phaseOffsetQ16,
    tempAmplitudeC,
    wetnessAmplitudeQ16,
    insolationAmplitudeQ16,
  };
}

/**
 * Evaluates deterministic seasonal forcing at `stepIndex` (`stepGameS` game seconds per step),
 * writing into `out` without allocating. Uses `@arcward/detmath` `dsin`/`dcos` only.
 */
export function evalSeasonForcing(
  cycle: Readonly<SeasonCycle>,
  stepIndex: number,
  stepGameS: number,
  out: SeasonForcing,
): SeasonForcing {
  if (!cycle || typeof cycle !== 'object') {
    throw new RangeError('evalSeasonForcing: cycle must be an object');
  }
  if (!out || typeof out !== 'object') {
    throw new RangeError('evalSeasonForcing: out must be an object');
  }
  const safeStep = Number.isFinite(stepIndex) ? stepIndex : 0;
  const cleanStep = safeStep === 0 ? 0 : safeStep;
  const safeStepS = Number.isFinite(stepGameS) && stepGameS > 0 ? stepGameS : 0;
  const period =
    Number.isFinite(cycle.periodGameS) && cycle.periodGameS > 0 ? cycle.periodGameS : 86_400;
  const rawTurns = (cleanStep * safeStepS) / period;
  const frac = Number.isFinite(rawTurns) ? rawTurns - Math.floor(rawTurns) : 0;
  const phaseOff = Number.isFinite(cycle.phaseOffsetQ16) ? Math.trunc(cycle.phaseOffsetQ16) : 0;
  const tempAmp = Number.isFinite(cycle.tempAmplitudeC) ? cycle.tempAmplitudeC : 0;
  const wetAmp = Number.isFinite(cycle.wetnessAmplitudeQ16) ? cycle.wetnessAmplitudeQ16 : 0;
  const insAmp = Number.isFinite(cycle.insolationAmplitudeQ16) ? cycle.insolationAmplitudeQ16 : 0;

  if (evalSeasonForcingWasm(cleanStep, safeStepS, period, phaseOff, tempAmp, wetAmp, insAmp, out)) {
    out.stepIndex = cleanStep;
    return out;
  }

  const phaseQ16 = (Math.round(frac * Q16_ONE) + phaseOff) & ECOLOGY_Q_MAX;
  const angle = (phaseQ16 / Q16_ONE) * TWO_PI;
  const s = dsin(angle);
  // Wetness peaks slightly lagged from temperature/insolation (cos/sin blend).
  const wetWave = 0.75 * s - 0.66 * dcos(angle);

  out.stepIndex = cleanStep;
  out.phaseQ16 = phaseQ16;
  // Tenths of °C to match Int16Array cell baseline temperature (normalise -0 -> 0 for WASM parity).
  const rawTempDelta = Math.round(tempAmp * s * 10);
  out.tempDeltaC = rawTempDelta === 0 ? 0 : rawTempDelta;
  out.wetnessScaleQ16 = Math.max(16_384, Math.min(114_688, Math.round(Q16_ONE + wetAmp * wetWave)));
  out.growthScaleQ16 = Math.max(16_384, Math.min(114_688, Math.round(Q16_ONE + insAmp * s)));
  return out;
}
