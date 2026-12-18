// Wrap-safe RingPos geometry, band-pair normalization, and terrain height sampling (#331, #2219).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from './math.ts';
import {
  AUTOPILOT_OPTION_B_WINDOW_MARGIN,
  CRUISE_AGL_PRESETS_M,
  type CruiseAltitudePreset,
  type FlightAutopilotHeightSampler,
  type FlightAutopilotSpec,
} from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;

/**
 * Normalizes O'Neill Option B cylinder band pairs so even (`bands: 6`), odd (`bands: 3`),
 * and defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` (omitted/non-finite
 * `bands`) resolve identically to `3` pairs (`3L+3W`), capped at 12. Returns `0` on open
 * Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveAutopilotBandPairs(
  spec: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return spec.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 * Pre-wraps `pos.ts0` modulo `circumferenceM / TILE_BASE_M` so large tile indices never lose
 * sub-metre precision or overflow `f64`.
 */
export function wrapAutopilotAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tilesPerRing = circumferenceM * INV_TILE_BASE;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : pos.ts0;
  const wrappedS = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isAutopilotPosOnOptionBWindow(
  spec: FlightAutopilotSpec | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = AUTOPILOT_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!spec || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const pairs = resolveAutopilotBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : AUTOPILOT_OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapAutopilotAbsS(pos, C);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

export function wrapPosIntoScratch(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    out.ts0 = 0;
    out.s = 0;
    out.u = pos && Number.isFinite(pos.u) ? pos.u : 0;
    out.h = pos && Number.isFinite(pos.h) ? pos.h : 0;
    return out;
  }
  const tilesPerRing = circumferenceM * INV_TILE_BASE;
  if (
    pos.ts0 >= 0 &&
    pos.ts0 < tilesPerRing &&
    Number.isInteger(pos.ts0) &&
    pos.s >= 0 &&
    pos.s < TILE_BASE_M
  ) {
    out.ts0 = pos.ts0;
    out.s = pos.s;
    out.u = Number.isFinite(pos.u) ? pos.u : 0;
    out.h = Number.isFinite(pos.h) ? pos.h : 0;
    return out;
  }
  const wrappedAbsS = wrapAutopilotAbsS(pos, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS * INV_TILE_BASE);
  out.ts0 = ts0;
  out.s = wrappedAbsS - ts0 * TILE_BASE_M;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
  return out;
}

export function resolveCruisePreset(
  preset: CruiseAltitudePreset | undefined,
): CruiseAltitudePreset {
  return typeof preset === 'string' && Object.hasOwn(CRUISE_AGL_PRESETS_M, preset)
    ? preset
    : 'scenic';
}

export function sampleHeightAtAbs(
  sampler: FlightAutopilotHeightSampler | null | undefined,
  sAbsM: number,
  uM: number,
  circumferenceM: number,
  halfWidthM: number,
): number {
  if (!sampler) return 0;
  const wrappedS = floorMod(sAbsM, circumferenceM);
  const ts0 = Math.floor(wrappedS * INV_TILE_BASE);
  const s = wrappedS - ts0 * TILE_BASE_M;
  const clampedU = clamp(uM, -halfWidthM, halfWidthM);
  try {
    const h = sampler(ts0, s, clampedU);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

export interface AutopilotCorridorSample {
  h0: number;
  h30: number;
  h90: number;
  h220: number;
  weightedSurfaceH: number;
}

/**
 * Samples the 7-probe forward terrain corridor (`-60, 0, 30, 90, 150, 220, 340 m` along heading)
 * into `out` without allocating, returning raw clearance probes (`h0/h30/h90/h220`) and a
 * dyadic-weighted average ocean-clamped surface height (`weightedSurfaceH`) so bumpy scenery
 * averages out into a calm flight path while genuine ridges and cliffs remain visible ahead.
 */
export function sampleAutopilotCorridorInto(
  sampler: FlightAutopilotHeightSampler | null | undefined,
  posAbsS: number,
  posU: number,
  fwdS: number,
  fwdU: number,
  circumferenceM: number,
  halfWidthM: number,
  out: AutopilotCorridorSample,
): AutopilotCorridorSample {
  if (!sampler) {
    out.h0 = 0;
    out.h30 = 0;
    out.h90 = 0;
    out.h220 = 0;
    out.weightedSurfaceH = 0;
    return out;
  }
  const hBack60 = sampleHeightAtAbs(
    sampler,
    posAbsS - fwdS * 60,
    posU - fwdU * 60,
    circumferenceM,
    halfWidthM,
  );
  const h0 = sampleHeightAtAbs(sampler, posAbsS, posU, circumferenceM, halfWidthM);
  const h30 = sampleHeightAtAbs(
    sampler,
    posAbsS + fwdS * 30,
    posU + fwdU * 30,
    circumferenceM,
    halfWidthM,
  );
  const h90 = sampleHeightAtAbs(
    sampler,
    posAbsS + fwdS * 90,
    posU + fwdU * 90,
    circumferenceM,
    halfWidthM,
  );
  const h150 = sampleHeightAtAbs(
    sampler,
    posAbsS + fwdS * 150,
    posU + fwdU * 150,
    circumferenceM,
    halfWidthM,
  );
  const h220 = sampleHeightAtAbs(
    sampler,
    posAbsS + fwdS * 220,
    posU + fwdU * 220,
    circumferenceM,
    halfWidthM,
  );
  const h340 = sampleHeightAtAbs(
    sampler,
    posAbsS + fwdS * 340,
    posU + fwdU * 340,
    circumferenceM,
    halfWidthM,
  );

  // Exact dyadic weights summing to 32/32 = 1.0 (zero IEEE-754 representation error).
  const weightedSurfaceH =
    Math.max(0, hBack60) * 0.0625 +
    Math.max(0, h0) * 0.15625 +
    Math.max(0, h30) * 0.1875 +
    Math.max(0, h90) * 0.21875 +
    Math.max(0, h150) * 0.15625 +
    Math.max(0, h220) * 0.125 +
    Math.max(0, h340) * 0.09375;

  out.h0 = h0;
  out.h30 = h30;
  out.h90 = h90;
  out.h220 = h220;
  out.weightedSurfaceH = weightedSurfaceH;
  return out;
}
