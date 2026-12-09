// Deterministic Ringworld Flycycle Canyon Slalom & Thermal Vortex Course Generator
// (`packages/sim/src/slalom-course/`, Refs #2119).
// Wrap-safe `deltaPosS` / `fromAbsS` / `floorMod` gate threading, canyon trough seeking,
// thermal vortex swirl assignment, O'Neill Option B land-strip exclusion (`bands=6 & 3`),
// cylinder end-cap/ceiling bounds, zero unseeded randomness, zero negative zeros.
import { absS, deltaPosS, floorMod, fromAbsS, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  SLALOM_CYLINDER_CAP_MARGIN_FRAC,
  SLALOM_CYLINDER_CEILING_FRAC,
  SLALOM_DEFAULT_GATE_COUNT,
  SLALOM_DEFAULT_GATE_RADIUS_M,
  SLALOM_DEFAULT_GATE_SPACING_M,
  SLALOM_MAX_GATES,
  SLALOM_MIN_GATES,
  SLALOM_OPTION_B_MARGIN,
  type SlalomCourse,
  type SlalomCourseOptions,
  type SlalomGate,
  type SlalomGateKind,
  type SlalomHeightSampler,
  type SlalomSpec,
} from './types.ts';

const MASK64 = (1n << 64n) - 1n;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return cleanZero(lo);
  return cleanZero(v < lo ? lo : Math.min(v, hi));
}

function mix64(x: bigint): bigint {
  let z = (x + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function u01From64(h: bigint): number {
  return Number((h >> 11n) & 0x1fffffffffffffn) * (1 / 9007199254740992);
}

function specSeedBigInt(spec: SlalomSpec): bigint {
  const s = spec.seed;
  if (typeof s === 'bigint') return s & MASK64;
  if (typeof s === 'number' && Number.isFinite(s)) return BigInt(Math.trunc(s)) & MASK64;
  return 0x534c414c4f4dn;
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so both even (`bands: 6`) and odd (`bands: 3`)
 * cylinders resolve identically to `3` pairs (`3L + 3W`), matching `@arcward/sim` autopilot.
 */
export function resolveSlalomBandPairs(spec: SlalomSpec): number {
  if (spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/** Returns true when circumferential position `absSM` lies on (or within margin of) an Option B glass window strip. */
export function isAbsSInOneillWindow(
  absSM: number,
  circumferenceM: number,
  bandPairs: number,
  margin = SLALOM_OPTION_B_MARGIN,
): boolean {
  if (bandPairs <= 0 || !(circumferenceM > 0)) return false;
  const p = floorMod((absSM / circumferenceM) * bandPairs, 1);
  // Land strip is `[0, 0.5)`; glass window strip is `[0.5, 1.0)`.
  return p < margin || p > 0.5 - margin;
}

function clampAbsSIntoLandStrip(absSM: number, circumferenceM: number, bandPairs: number): number {
  if (bandPairs <= 0 || !(circumferenceM > 0)) return floorMod(absSM, circumferenceM);
  const periodM = circumferenceM / bandPairs;
  const safeLoM = SLALOM_OPTION_B_MARGIN * periodM;
  const safeHiM = (0.5 - SLALOM_OPTION_B_MARGIN) * periodM;
  const spanM = Math.max(20, safeHiM - safeLoM);
  const stripIdx = Math.floor(floorMod(absSM, circumferenceM) / periodM);
  const localM = floorMod(absSM, periodM);
  if (localM >= safeLoM && localM <= safeHiM) {
    return floorMod(stripIdx * periodM + localM, circumferenceM);
  }
  // Reflect out-of-band excursion back smoothly inside the habitable land strip [safeLoM, safeHiM].
  const excess = localM > safeHiM ? localM - safeHiM : safeLoM - localM;
  const reflected = floorMod(excess, spanM * 2);
  const clampedLocal = reflected <= spanM ? safeHiM - reflected : safeLoM + (reflected - spanM);
  return floorMod(stripIdx * periodM + clamp(clampedLocal, safeLoM, safeHiM), circumferenceM);
}

function sampleGround(
  sampler: SlalomHeightSampler | null | undefined,
  absSM: number,
  uM: number,
  circumferenceM: number,
  maxU: number,
): number {
  if (!sampler) return 0;
  const wrappedS = floorMod(absSM, circumferenceM);
  const ts0 = Math.floor(wrappedS * INV_TILE_BASE);
  const s = wrappedS - ts0 * TILE_BASE_M;
  const h = sampler(ts0, s, clamp(uM, -maxU, maxU));
  return Number.isFinite(h) ? h : 0;
}

/**
 * Generates a deterministic, wrap-safe flycycle canyon slalom & thermal vortex course starting
 * near `startPos`. Strictly excludes O'Neill Option B glass window strips (`bands=6` & `3`) and
 * stays inside cylinder end-cap & axis ceiling envelopes.
 */
export function generateSlalomCourse(
  spec: SlalomSpec,
  startPos: RingPos,
  opts: SlalomCourseOptions = {},
): SlalomCourse {
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= TILE_BASE_M
      ? spec.circumferenceM
      : 262_144;
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 100 ? spec.radiusM : 3_200;
  const W = Number.isFinite(spec.widthM) && spec.widthM > 100 ? spec.widthM : 32_000;
  const isCylinder = spec.ends === 'caps';
  const bandPairs = resolveSlalomBandPairs(spec);
  const seed = specSeedBigInt(spec);

  const gateCount = Math.round(
    clamp(opts.gateCount ?? SLALOM_DEFAULT_GATE_COUNT, SLALOM_MIN_GATES, SLALOM_MAX_GATES),
  );
  const gateSpacingM = clamp(opts.gateSpacingM ?? SLALOM_DEFAULT_GATE_SPACING_M, 80, 900);
  const baseRadiusM = clamp(opts.gateRadiusM ?? SLALOM_DEFAULT_GATE_RADIUS_M, 12, 80);
  const headingYawRad = Number.isFinite(opts.headingYawRad) ? (opts.headingYawRad as number) : 0;
  const sampler = opts.sampleHeightM ?? null;

  const maxUM = isCylinder ? W * SLALOM_CYLINDER_CAP_MARGIN_FRAC : W * 0.44;
  const ceilingM = isCylinder ? R * SLALOM_CYLINDER_CEILING_FRAC : Number.POSITIVE_INFINITY;

  const startAbsRaw = floorMod(absS(startPos), C);
  const startS = clampAbsSIntoLandStrip(startAbsRaw, C, bandPairs);
  const startU = clamp(Number.isFinite(startPos.u) ? startPos.u : 0, -maxUM * 0.85, maxUM * 0.85);

  const cosHead = Math.cos(headingYawRad);
  const sinHead = Math.sin(headingYawRad);
  const anchorCellS = BigInt(Math.floor(startS / 64) & 0x7fffffff);
  const anchorCellU = BigInt(Math.trunc(startU / 64));
  const courseHash = mix64(
    seed ^ (anchorCellS * 0x9e3779b185ebca87n) ^ (anchorCellU * 0xc2b2ae3d27d4eb4fn),
  );
  const courseId = `slalom-${(courseHash & 0xffffffffffffn).toString(16).padStart(12, '0')}`;

  // Precompute wrap-safe centerline points (`gatePositions`) before computing exact tangents & gates.
  const absSList: number[] = [];
  const uList: number[] = [];
  const hList: number[] = [];
  const groundList: number[] = [];
  const clearanceList: number[] = [];

  let curS = startS;
  let curU = startU;
  // Determine dominant travel sign along `s` in Option B land strip.
  let laneDirS = cosHead >= 0 ? 1 : -1;

  for (let i = 0; i < gateCount; i++) {
    const hGate = mix64(courseHash ^ BigInt(i * 131 + 17));
    const hAlt = mix64(courseHash ^ BigInt(i * 277 + 53));
    const hChoice = mix64(courseHash ^ BigInt(i * 419 + 89));

    const zigSign = i % 2 === 0 ? 1 : -1;
    const meanderAmp = 26 + u01From64(hGate) * 44; // 26..70 m lateral slalom carve
    const stepForwardS =
      i === 0 ? gateSpacingM * 0.65 : gateSpacingM * (0.9 + 0.2 * u01From64(hChoice));

    let candS = curS + (bandPairs > 0 ? laneDirS * stepForwardS : cosHead * stepForwardS);
    let candU =
      curU + sinHead * stepForwardS + zigSign * meanderAmp * (0.45 + 0.55 * Math.abs(cosHead));

    // When terrain sampler is available, steer slightly toward deepest canyon trough within +-48 m.
    if (sampler) {
      const hL = sampleGround(sampler, candS, candU - 42, C, maxUM);
      const hM = sampleGround(sampler, candS, candU, C, maxUM);
      const hR = sampleGround(sampler, candS, candU + 42, C, maxUM);
      if (hL < hM && hL <= hR) {
        candU -= 22;
      } else if (hR < hM && hR < hL) {
        candU += 22;
      }
    }

    candU = clamp(candU, -maxUM, maxUM);

    // Strictly keep every gate inside habitable O'Neill Option B land strips (`[0.03, 0.47]`).
    if (bandPairs > 0) {
      const periodM = C / bandPairs;
      const safeLoM = SLALOM_OPTION_B_MARGIN * periodM;
      const safeHiM = (0.5 - SLALOM_OPTION_B_MARGIN) * periodM;
      const stripIdx = Math.floor(startS / periodM);
      const stripBase = stripIdx * periodM;
      const localM = candS - stripBase;
      if (localM < safeLoM || localM > safeHiM) {
        // Rebound inside habitable land strip via smooth slalom hairpin switchback.
        laneDirS = localM > safeHiM ? -1 : 1;
        candU = clamp(candU + zigSign * 45, -maxUM, maxUM);
        candS = clampAbsSIntoLandStrip(curS + laneDirS * stepForwardS, C, bandPairs);
      } else {
        candS = clampAbsSIntoLandStrip(candS, C, bandPairs);
      }
    } else {
      candS = floorMod(candS, C);
    }

    const groundH = sampleGround(sampler, candS, candU, C, maxUM);
    const desiredAgl = 26 + u01From64(hAlt) * 44; // 26..70 m flycycle canyon skim altitude
    const floorSurface = Math.max(0, groundH);
    const maxSafeAlt = isCylinder
      ? Math.max(floorSurface + 18, ceilingM)
      : Number.POSITIVE_INFINITY;
    const altM = clamp(floorSurface + desiredAgl, floorSurface + 16, maxSafeAlt);

    absSList.push(candS);
    uList.push(candU);
    hList.push(altM);
    groundList.push(groundH);
    clearanceList.push(cleanZero(altM - floorSurface));

    curS = candS;
    curU = candU;
  }

  const startPosWrap = fromAbsS(startS, C, startU, Math.max(16, groundList[0] ?? 0));
  const gates: SlalomGate[] = [];
  let totalLengthM = 0;

  for (let i = 0; i < gateCount; i++) {
    const absSM = absSList[i] ?? 0;
    const uM = uList[i] ?? 0;
    const hM = hList[i] ?? 30;
    const gatePos = fromAbsS(absSM, C, uM, hM);

    const prevPos = i === 0 ? startPosWrap : (gates[i - 1]?.pos ?? startPosWrap);
    const dsPrev = deltaPosS(prevPos, gatePos, C);
    const duPrev = uM - prevPos.u;
    const dhPrev = hM - prevPos.h;
    const segLen = Math.hypot(dsPrev, duPrev, dhPrev);
    totalLengthM += segLen;

    // Tangent aims toward next gate (or follows approach segment on final gate).
    let dsAim = dsPrev;
    let duAim = duPrev;
    let dhAim = dhPrev;
    if (i + 1 < gateCount) {
      const nextPos = fromAbsS(absSList[i + 1] ?? absSM, C, uList[i + 1] ?? uM, hList[i + 1] ?? hM);
      dsAim = deltaPosS(gatePos, nextPos, C);
      duAim = nextPos.u - uM;
      dhAim = nextPos.h - hM;
    }

    const horizAim = Math.hypot(dsAim, duAim);
    const tangentYawRad = cleanZero(horizAim > 1e-4 ? Math.atan2(duAim, dsAim) : headingYawRad);
    const tangentPitchRad = cleanZero(
      clamp(Math.atan2(dhAim, Math.max(1, horizAim)), -HALF_PI * 0.45, HALF_PI * 0.45),
    );

    const hAttr = mix64(courseHash ^ BigInt(i * 613 + 31));
    const kind: SlalomGateKind =
      i === gateCount - 1 ? 'apex-boost' : i % 3 === 1 ? 'shear-ring' : 'chevron';
    const swirlSign = u01From64(mix64(hAttr ^ 0x517cn)) >= 0.5 ? 1 : -1;

    const vortexUpdraftMps =
      kind === 'shear-ring'
        ? 8.5 + u01From64(hAttr) * 7.5
        : kind === 'apex-boost'
          ? 6.0
          : 2.2 + u01From64(hAttr) * 2.0;
    const shearCrosswindMps =
      kind === 'shear-ring'
        ? swirlSign * (5.5 + u01From64(mix64(hAttr ^ 0xa5a5n)) * 5.0)
        : swirlSign * (1.8 + u01From64(mix64(hAttr ^ 0xa5a5n)) * 1.6);
    const boostImpulseMps = kind === 'apex-boost' ? 38 : kind === 'shear-ring' ? 22 : 12;
    const radiusM =
      kind === 'shear-ring'
        ? baseRadiusM * 1.18
        : kind === 'apex-boost'
          ? baseRadiusM * 1.25
          : baseRadiusM;

    gates.push({
      index: i,
      kind,
      pos: gatePos,
      tangentYawRad,
      tangentPitchRad,
      radiusM: cleanZero(radiusM),
      vortexUpdraftMps: cleanZero(vortexUpdraftMps),
      shearCrosswindMps: cleanZero(shearCrosswindMps),
      boostImpulseMps: cleanZero(boostImpulseMps),
      groundElevationM: cleanZero(groundList[i] ?? 0),
      clearanceAglM: cleanZero(clearanceList[i] ?? 26),
    });
  }

  // Par time assumes brisk canyon cruise at ~62 m/s across the generated arc.
  const parTimeS = cleanZero(Math.max(10, totalLengthM / 62));

  return {
    courseId,
    seed,
    ringRadiusM: cleanZero(R),
    circumferenceM: cleanZero(C),
    widthM: cleanZero(W),
    isCylinder,
    bandPairs,
    gates,
    totalLengthM: cleanZero(totalLengthM),
    parTimeS,
  };
}

/** Wraps arbitrary angle delta into `(-pi, pi]`. */
export function wrapSlalomAngleDelta(deltaRad: number): number {
  return cleanZero(floorMod(deltaRad + Math.PI, TWO_PI) - Math.PI);
}
