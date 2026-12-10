// Deterministic nocturnal bioluminescent shoreline & shallow-reef phosphorescence placement
// (`?flags=sea-phosphor`, order 309 = PASS_ORDER.atmosphere + 9).
// Wrap-safe 48 m coastal shelf grid (`~480 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, local shoreline-tangent alignment, steep-free coastal shelf check
// (`-14 m <= h <= +2.5 m`), strict O'Neill Option B glass window-strip exclusion (`bands >= 2`,
// even & odd band counts), and strict `0`-draw skips in bright daylight (`sunElev >= 0.08 rad`),
// airless, wrecked, high-altitude (`> 1400 m`), or non-shoreline terrain.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createSeaPhosphorWasmViews,
  isSeaPhosphorTsFallbackForced,
  SEA_PHOSPHOR_MAX_CANDIDATES,
  SEA_PHOSPHOR_STATIC_F32_STRIDE,
  type SeaPhosphorWasmViews,
} from './wasm/runtime.ts';

/** Feature flag gating nocturnal bioluminescent shoreline & shallow-reef phosphorescence. */
export const SEA_PHOSPHOR_FLAG = 'sea-phosphor';

/** Pass order (309): right after meadow-fireflies (308), right before clouds (310). */
export const SEA_PHOSPHOR_PASS_ORDER = PASS_ORDER.atmosphere + 9;

/** Maximum concurrent instanced bioluminescent ribbons/blooms in 1 single draw call. */
export const SEA_PHOSPHOR_MAX_INSTANCES = 160;

/** Quality-tier instance caps (`low` / `medium` / `high`). */
export const SEA_PHOSPHOR_CAPS = {
  low: 72,
  medium: 120,
  high: SEA_PHOSPHOR_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const SEA_PHOSPHOR_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const SEA_PHOSPHOR_INSTANCE_BYTES = SEA_PHOSPHOR_INSTANCE_FLOATS * 4;

/** Wrap-safe coastal shelf probe cell size (metres). */
export const SEA_PHOSPHOR_CELL_M = 48;

/** Half-width of local cell window around camera (`±10` cells = `~480 m` radius). */
export const SEA_PHOSPHOR_CELL_RADIUS = 10;

/** Maximum horizontal radius from camera for visible shoreline phosphorescence (metres). */
export const SEA_PHOSPHOR_MAX_RADIUS_M = 480;

/** Shallow coastal shoreline & reef shelf signed elevation band (metres relative to sea level). */
export const SEA_PHOSPHOR_MIN_BED_M = -14.0;
export const SEA_PHOSPHOR_MAX_BED_M = 2.5;

/** Maximum local bed/shore slope magnitude (rise/run) accepted for steep-free coastal shelf. */
export const SEA_PHOSPHOR_MAX_SLOPE = 0.65;

/** Maximum solar elevation (radians) above which bright daylight fast-skips with 0 draws. */
export const SEA_PHOSPHOR_MAX_SUN_ELEV_RAD = 0.08;

/** Camera altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const SEA_PHOSPHOR_MAX_ALT_M = 1400;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const SEA_PHOSPHOR_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const SEA_PHOSPHOR_FROZEN_TIME_S = 24.6;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type SeaPhosphorSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'daylight'
  | 'high-altitude'
  | 'no-shoreline';

export interface SeaPhosphorPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastNightGain: number;
  lastSkippedReason: SeaPhosphorSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed bathymetry/elevation sampler `(ring, absS, u) -> signedHeightM`. */
export type SeaPhosphorHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default signed bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultSeaPhosphorHeightSampler(ring: RingSpec, absS: number, u: number): number {
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const sOff = absS - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOff, u, 0);
}

const MASK64 = (1n << 64n) - 1n;

function mix64(x: bigint): bigint {
  let z = (x + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function u01(h: bigint): number {
  return Number((h >> 11n) & 0x1fffffffffffffn) / 9007199254740992;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v < 0) return 0;
  if (v > 1) return 1;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function floorModWasm(a: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(m) || m === 0) return Number.NaN;
  const r = a - Math.trunc(a / m) * m;
  if (r === 0) return 0;
  if (r < 0) {
    const w = r + m;
    return w >= m ? 0 : w;
  }
  return r >= m ? r - m : r;
}

function isWindowStripRaw(pairs: number, sNorm: number): boolean {
  const f = floorModWasm(sNorm, 1);
  const p = floorModWasm(f * pairs, 1);
  return p >= 0.5;
}

function isInOneillWindowRaw(circ: number, bandPairs: number, absSM: number): boolean {
  if (bandPairs <= 0) return false;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / bandPairs;
  const sNorm = floorModWasm(absSM, circ) / circ;
  return (
    isWindowStripRaw(bandPairs, sNorm) ||
    isWindowStripRaw(bandPairs, floorModWasm(sNorm - margin, 1)) ||
    isWindowStripRaw(bandPairs, floorModWasm(sNorm + margin, 1))
  );
}

function storeFallbackTangTs(views: SeaPhosphorWasmViews, theta: number): void {
  const kf = Math.floor(theta * 0.6366197723675814 + 0.5);
  const q = Math.trunc(kf) & 3;
  const r =
    theta - kf * 1.5707963267341256 - kf * 6.077100506303966e-11 - kf * 2.0222662487959506e-21;
  const r2 = r * r;

  const s =
    r *
    (1.0 +
      r2 *
        (-0.16666666666666666 +
          r2 *
            (0.008333333333333333 +
              r2 *
                (-0.0001984126984126984 +
                  r2 *
                    (0.0000027557319223985893 +
                      r2 *
                        (-2.505210838544172e-8 +
                          r2 * (1.6059043836821613e-10 + r2 * -7.647163731819816e-13)))))));
  const c =
    1.0 +
    r2 *
      (-0.5 +
        r2 *
          (0.041666666666666664 +
            r2 *
              (-0.001388888888888889 +
                r2 *
                  (0.0000248015873015873 +
                    r2 *
                      (-2.755731922398589e-7 +
                        r2 * (2.08767569878681e-9 + r2 * -1.1470745597729725e-11))))));

  if (q === 0) {
    views.cfgF64[6] = c;
    views.cfgF64[7] = s;
  } else if (q === 1) {
    views.cfgF64[6] = -s;
    views.cfgF64[7] = c;
  } else if (q === 2) {
    views.cfgF64[6] = -c;
    views.cfgF64[7] = -s;
  } else {
    views.cfgF64[6] = s;
    views.cfgF64[7] = -c;
  }
}

function emitPhosphorAnchorTs(
  views: SeaPhosphorWasmViews,
  count: number,
  sh: bigint,
  sh2: bigint,
  absS: number,
  u: number,
  hPatch: number,
  tangS: number,
  tangU: number,
): void {
  const sh3 = mix64(sh2 ^ 0xbf58476d1ce4e5b9n);
  const kind = hPatch >= -3.8 ? 0 : 1;
  const shallowPeak = 1.0 - smoothstep(0.5, SEA_PHOSPHOR_MAX_BED_M, hPatch) * 0.45;
  const deepFade = smoothstep(SEA_PHOSPHOR_MIN_BED_M, -4.0, hPatch);
  const shoreFade = 1.0 - smoothstep(0.8, SEA_PHOSPHOR_MAX_BED_M, hPatch);
  const shelfWeight = clamp01(Math.max(0.28, shallowPeak * deepFade * shoreFade));

  const rLen = u01(sh3);
  const rWid = u01(mix64(sh3 ^ 0x7777n));
  const lengthM = kind === 0 ? 22.0 + rLen * 24.0 : 20.0 + rLen * 18.0;
  const widthM = kind === 0 ? 7.5 + rWid * 6.5 : 14.0 + rWid * 12.0;

  views.anchorAbsS[count] = absS;
  views.anchorU[count] = u;

  const sOff = count * SEA_PHOSPHOR_STATIC_F32_STRIDE;
  const staticF32 = views.anchorStaticF32;
  staticF32[sOff + 0] = Math.max(0.12, hPatch + 0.14);
  staticF32[sOff + 1] = lengthM;
  staticF32[sOff + 2] = tangS;
  staticF32[sOff + 3] = tangU;
  staticF32[sOff + 4] = widthM;
  staticF32[sOff + 5] = u01(mix64(sh2 ^ 0x3333n));
  staticF32[sOff + 6] = kind;
  staticF32[sOff + 7] = u01(mix64(sh ^ 0x5555n));
  staticF32[sOff + 8] = shelfWeight;
}

function prepSeaPhosphorCellsTs(views: SeaPhosphorWasmViews): number {
  const camCellS = views.cfgI32[0] ?? 0;
  const camCellU = views.cfgI32[1] ?? 0;
  const totalCellsS = views.cfgI32[2] ?? 0;
  const bandPairs = views.cfgI32[3] ?? 0;
  const cellRadius = views.cfgI32[4] ?? 0;
  if (totalCellsS <= 0 || cellRadius < 0 || cellRadius > 10) return 0;

  const cellSizeM = views.cfgF64[0] ?? 0;
  const circ = views.cfgF64[1] ?? 0;
  const maxU = views.cfgF64[3] ?? 0;
  if (
    !Number.isFinite(cellSizeM) ||
    cellSizeM <= 0 ||
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(maxU) ||
    maxU < 0
  ) {
    return 0;
  }

  const seedKey = views.cfgU64[0] ?? 0n;
  let candCount = 0;

  for (let ringDist = 0; ringDist <= cellRadius; ringDist++) {
    for (let duCell = -ringDist; duCell <= ringDist; duCell++) {
      for (let dsCell = -ringDist; dsCell <= ringDist; dsCell++) {
        const absDs = dsCell >= 0 ? dsCell : -dsCell;
        const absDu = duCell >= 0 ? duCell : -duCell;
        if (Math.max(absDs, absDu) !== ringDist) continue;

        let cellS = (camCellS + dsCell) % totalCellsS;
        if (cellS < 0) cellS += totalCellsS;
        const cellU = camCellU + duCell;
        const centerU = (cellU + 0.5) * cellSizeM;
        if (Math.abs(centerU) > maxU) continue;
        const centerS = floorModWasm((cellS + 0.5) * cellSizeM, circ);
        if (bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, centerS)) continue;
        if (candCount >= SEA_PHOSPHOR_MAX_CANDIDATES) continue;

        const baseHash = mix64(
          seedKey ^
            (BigInt(cellS) * 0x9e3779b185ebca87n) ^
            (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
        );

        const sh0 = mix64(baseHash ^ 0x2545f4914f6cdd1dn);
        const sh0_2 = mix64(sh0 ^ 0x94d049bb133111ebn);
        const absS0 = floorModWasm(centerS + (u01(sh0) - 0.5) * cellSizeM * 0.72, circ);
        const u0 = centerU + (u01(sh0_2) - 0.5) * cellSizeM * 0.72;
        let s0Valid = Math.abs(u0) <= maxU ? 1 : 0;
        if (s0Valid !== 0 && bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, absS0)) {
          s0Valid = 0;
        }

        const sh1 = mix64(baseHash ^ 0x4a8be9229ed9ba3an);
        let s1Valid = u01(sh1) <= 0.62 ? 1 : 0;
        let absS1 = 0;
        let u1 = 0;
        if (s1Valid !== 0) {
          const sh1_2 = mix64(sh1 ^ 0x94d049bb133111ebn);
          absS1 = floorModWasm(centerS + (u01(sh1) - 0.5) * cellSizeM * 0.72, circ);
          u1 = centerU + (u01(sh1_2) - 0.5) * cellSizeM * 0.72;
          s1Valid = Math.abs(u1) <= maxU ? 1 : 0;
          if (s1Valid !== 0 && bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, absS1)) {
            s1Valid = 0;
          }
        }

        views.candBaseHash[candCount] = baseHash;
        views.candCenterS[candCount] = centerS;
        views.candCenterU[candCount] = centerU;
        views.candS0AbsS[candCount] = absS0;
        views.candS0U[candCount] = u0;
        views.candS1AbsS[candCount] = absS1;
        views.candS1U[candCount] = u1;
        views.candS0Valid[candCount] = s0Valid;
        views.candS1Valid[candCount] = s1Valid;
        candCount++;
      }
    }
  }

  return candCount;
}

function evalSeaPhosphorCell0Ts(
  views: SeaPhosphorWasmViews,
  candIdx: number,
  hCenter: number,
  hSp: number,
  hSm: number,
  hUp: number,
  hUm: number,
  count: number,
): number {
  const maxInstances = views.cfgI32[5] ?? 0;
  if (
    candIdx < 0 ||
    candIdx >= SEA_PHOSPHOR_MAX_CANDIDATES ||
    count < 0 ||
    count >= maxInstances ||
    maxInstances <= 0 ||
    maxInstances > SEA_PHOSPHOR_MAX_INSTANCES
  ) {
    return -1;
  }
  if (
    !Number.isFinite(hCenter) ||
    hCenter < SEA_PHOSPHOR_MIN_BED_M ||
    hCenter > SEA_PHOSPHOR_MAX_BED_M ||
    !Number.isFinite(hSp) ||
    !Number.isFinite(hSm) ||
    !Number.isFinite(hUp) ||
    !Number.isFinite(hUm)
  ) {
    return -1;
  }
  const probeStepM = views.cfgF64[4] ?? 0;
  if (!Number.isFinite(probeStepM) || probeStepM <= 0) return -1;

  const gradS = (hSp - hSm) / (2.0 * probeStepM);
  const gradU = (hUp - hUm) / (2.0 * probeStepM);
  const slope = Math.sqrt(gradS * gradS + gradU * gradU);
  if (slope > SEA_PHOSPHOR_MAX_SLOPE) return -1;

  const baseHash = views.candBaseHash[candIdx] ?? 0n;
  let tangS: number;
  let tangU: number;
  if (slope > 0.012) {
    tangS = -gradU / slope;
    tangU = gradS / slope;
    views.cfgF64[6] = tangS;
    views.cfgF64[7] = tangU;
  } else {
    storeFallbackTangTs(views, u01(mix64(baseHash ^ 0x1111n)) * Math.PI * 2.0);
    tangS = views.cfgF64[6] ?? 1;
    tangU = views.cfgF64[7] ?? 0;
  }

  if (views.candS0Valid[candIdx] === 0) return count;

  const sh0 = mix64(baseHash ^ 0x2545f4914f6cdd1dn);
  const sh0_2 = mix64(sh0 ^ 0x94d049bb133111ebn);
  emitPhosphorAnchorTs(
    views,
    count,
    sh0,
    sh0_2,
    views.candS0AbsS[candIdx] ?? 0,
    views.candS0U[candIdx] ?? 0,
    hCenter,
    tangS,
    tangU,
  );
  return count + 1;
}

function evalSeaPhosphorCell1Ts(
  views: SeaPhosphorWasmViews,
  candIdx: number,
  hPatch1: number,
  count: number,
): number {
  const maxInstances = views.cfgI32[5] ?? 0;
  if (
    candIdx < 0 ||
    candIdx >= SEA_PHOSPHOR_MAX_CANDIDATES ||
    maxInstances <= 0 ||
    maxInstances > SEA_PHOSPHOR_MAX_INSTANCES ||
    count < 0 ||
    count >= maxInstances
  ) {
    return count;
  }
  if (views.candS1Valid[candIdx] === 0) return count;
  if (
    !Number.isFinite(hPatch1) ||
    hPatch1 < SEA_PHOSPHOR_MIN_BED_M ||
    hPatch1 > SEA_PHOSPHOR_MAX_BED_M
  ) {
    return count;
  }

  const baseHash = views.candBaseHash[candIdx] ?? 0n;
  const sh1 = mix64(baseHash ^ 0x4a8be9229ed9ba3an);
  const sh1_2 = mix64(sh1 ^ 0x94d049bb133111ebn);
  emitPhosphorAnchorTs(
    views,
    count,
    sh1,
    sh1_2,
    views.candS1AbsS[candIdx] ?? 0,
    views.candS1U[candIdx] ?? 0,
    hPatch1,
    views.cfgF64[6] ?? 1,
    views.cfgF64[7] ?? 0,
  );
  return count + 1;
}

function packSeaPhosphorInstancesTs(
  views: SeaPhosphorWasmViews,
  anchorCount: number,
  cappedMax: number,
  wrappedCamS: number,
  camU: number,
  circ: number,
  altLift: number,
): number {
  if (
    anchorCount <= 0 ||
    anchorCount > SEA_PHOSPHOR_MAX_INSTANCES ||
    cappedMax <= 0 ||
    cappedMax > SEA_PHOSPHOR_MAX_INSTANCES ||
    !Number.isFinite(wrappedCamS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(altLift)
  ) {
    return 0;
  }

  const out = views.packed;
  const anchorAbsS = views.anchorAbsS;
  const anchorU = views.anchorU;
  const staticF32 = views.anchorStaticF32;
  const halfC = 0.5 * circ;
  const maxR2 = SEA_PHOSPHOR_MAX_RADIUS_M * SEA_PHOSPHOR_MAX_RADIUS_M;
  const fadeStart = SEA_PHOSPHOR_MAX_RADIUS_M * 0.62;
  const fadeSpan = SEA_PHOSPHOR_MAX_RADIUS_M - fadeStart;

  let visible = 0;
  for (let i = 0; i < anchorCount && visible < cappedMax; i++) {
    let ds = floorModWasm((anchorAbsS[i] ?? 0) - wrappedCamS, circ);
    if (ds > halfC) ds -= circ;
    if (ds === 0) ds = 0;

    const du = (anchorU[i] ?? 0) - camU;
    const d2 = ds * ds + du * du;
    if (d2 > maxR2) continue;

    const dist = Math.sqrt(d2);
    const t = clamp01((dist - fadeStart) / fadeSpan);
    const distFade = 1.0 - t * t * (3.0 - 2.0 * t);
    if (distFade <= 0.005) continue;

    const sOff = i * SEA_PHOSPHOR_STATIC_F32_STRIDE;
    const oOff = visible * SEA_PHOSPHOR_INSTANCE_FLOATS;
    out[oOff + 0] = ds;
    out[oOff + 1] = du;
    out[oOff + 2] = (staticF32[sOff + 0] ?? 0) + altLift;
    out[oOff + 3] = staticF32[sOff + 1] ?? 0;
    out[oOff + 4] = staticF32[sOff + 2] ?? 0;
    out[oOff + 5] = staticF32[sOff + 3] ?? 0;
    out[oOff + 6] = staticF32[sOff + 4] ?? 0;
    out[oOff + 7] = staticF32[sOff + 5] ?? 0;
    out[oOff + 8] = staticF32[sOff + 6] ?? 0;
    out[oOff + 9] = staticF32[sOff + 7] ?? 0;
    out[oOff + 10] = staticF32[sOff + 8] ?? 0;
    out[oOff + 11] = distFade;

    visible++;
  }

  return visible;
}

function syncPhosphorAnchors(scratch: SeaPhosphorScratch, count: number): void {
  const { anchorAbsS, anchorU, anchorStaticF32 } = scratch.wasmViews;
  for (let i = 0; i < count; i++) {
    const dst = scratch.anchors[i];
    if (!dst) break;
    const sOff = i * SEA_PHOSPHOR_STATIC_F32_STRIDE;
    dst.absS = anchorAbsS[i] ?? 0;
    dst.u = anchorU[i] ?? 0;
    dst.h = anchorStaticF32[sOff + 0] ?? 0.12;
    dst.lengthM = anchorStaticF32[sOff + 1] ?? 22;
    dst.tangS = anchorStaticF32[sOff + 2] ?? 1;
    dst.tangU = anchorStaticF32[sOff + 3] ?? 0;
    dst.widthM = anchorStaticF32[sOff + 4] ?? 7.5;
    dst.phase = anchorStaticF32[sOff + 5] ?? 0;
    dst.kind = anchorStaticF32[sOff + 6] ?? 0;
    dst.hueTint = anchorStaticF32[sOff + 7] ?? 0.5;
    dst.shelfWeight = anchorStaticF32[sOff + 8] ?? 0.28;
  }
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps' && bands >= 2`).
 */
export function isSeaPhosphorInOneillWindow(ring: RingSpec, absSM: number): boolean {
  if (windowBandPairCount(ring) <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / windowBandPairCount(ring);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}

/**
 * Computes nocturnal bioluminescence intensity in `[0, 1]` from solar elevation (radians) and
 * sun visibility `[0, 1]`. Strictly `0` in bright daylight (`sunElevRad >= 0.08 && sunVisible > 0.05`),
 * ramping smoothly through dusk (`0.08 -> -0.06 rad`) to full luminous glow under twilight,
 * night, eclipse, and archlight.
 */
export function computePhosphorNightGain(sunElevRad: number, sunVisible: number): number {
  if (!Number.isFinite(sunElevRad) || !Number.isFinite(sunVisible)) return 0;
  const vis = clamp01(sunVisible);
  if (vis <= 0.05) {
    // Eclipsed / ring-shadowed night sky: full bioluminescent visibility.
    return 1.0;
  }
  if (sunElevRad >= SEA_PHOSPHOR_MAX_SUN_ELEV_RAD) {
    return 0;
  }
  // Smooth ramp as sun drops from +0.08 rad (golden dusk) through horizon to -0.06 rad (night).
  const twilightRamp = 1.0 - smoothstep(-0.06, SEA_PHOSPHOR_MAX_SUN_ELEV_RAD, sunElevRad);
  const eclipseLift = (1.0 - vis) * 0.45;
  return clamp01(twilightRamp + eclipseLift * (1.0 - twilightRamp));
}

/**
 * Fast-skip gate evaluated before any GPU buffer writes or render-pass setup.
 */
export function seaPhosphorSkipReason(
  ring: RingSpec,
  camH: number,
  sunElevRad: number,
  sunVisible: number,
  enabled: boolean,
): SeaPhosphorSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (ring.atmosphere.density <= SEA_PHOSPHOR_MIN_AIR_DENSITY) return 'airless';
  if (!Number.isFinite(camH) || camH > SEA_PHOSPHOR_MAX_ALT_M) return 'high-altitude';
  if (ring.oceanFraction <= 0.005) return 'no-shoreline';
  if (computePhosphorNightGain(sunElevRad, sunVisible) <= 0.001) return 'daylight';
  return 'none';
}

interface CachedPhosphorAnchor {
  absS: number;
  u: number;
  /** Surface elevation just above sea level (metres) to avoid z-fighting with water. */
  h: number;
  /** Length along local shoreline tangent (metres). */
  lengthM: number;
  /** Width perpendicular to shoreline (metres). */
  widthM: number;
  /** Shoreline tangent direction `(cosTheta, sinTheta)` in local `(s, u)` plane. */
  tangS: number;
  tangU: number;
  /** Deterministic phase `[0, 1)`. */
  phase: number;
  /** `0` = shoreline surf-line ribbon (`h in [-4.5, +2.5]`), `1` = shallow-reef tidal bloom (`h in [-14, -3]`). */
  kind: number;
  /** Color/intensity tint `[0, 1]` (cyan-electric blue -> aquamarine-teal). */
  hueTint: number;
  /** Shelf depth weight `(0, 1]` peaking cleanly along the breaking shoreline & shallow reef. */
  shelfWeight: number;
}

export interface PackSeaPhosphorResult {
  visibleCount: number;
  cacheHit: boolean;
}

export interface SeaPhosphorScratch {
  readonly packed: Float32Array;
  readonly anchors: CachedPhosphorAnchor[];
  readonly wasmViews: SeaPhosphorWasmViews;
  readonly result: PackSeaPhosphorResult;
  anchorCount: number;
  cacheValid: boolean;
  cacheRingSeed: bigint;
  cacheCircumferenceM: number;
  cacheHalfWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheCellS: number;
  cacheCellU: number;
  cacheSampler: SeaPhosphorHeightSampler | null;
  cacheMaxInstances: number;
}

export function createSeaPhosphorScratch(): SeaPhosphorScratch {
  const wasmViews = createSeaPhosphorWasmViews();
  const anchors: CachedPhosphorAnchor[] = [];
  for (let i = 0; i < SEA_PHOSPHOR_MAX_INSTANCES; i++) {
    anchors.push({
      absS: 0,
      u: 0,
      h: 0.1,
      lengthM: 28,
      widthM: 12,
      tangS: 1,
      tangU: 0,
      phase: 0,
      kind: 0,
      hueTint: 0.5,
      shelfWeight: 1,
    });
  }
  return {
    packed: wasmViews.packed,
    anchors,
    wasmViews,
    result: { visibleCount: 0, cacheHit: false },
    anchorCount: 0,
    cacheValid: false,
    cacheRingSeed: 0n,
    cacheCircumferenceM: 0,
    cacheHalfWidthM: 0,
    cacheEnds: '',
    cacheBands: 0,
    cacheCellS: 0,
    cacheCellU: 0,
    cacheSampler: null,
    cacheMaxInstances: 0,
  };
}

function rebuildPhosphorCache(
  ring: RingSpec,
  camCellS: number,
  camCellU: number,
  totalCellsS: number,
  halfWidthM: number,
  maxInstances: number,
  heightSampler: SeaPhosphorHeightSampler,
  scratch: SeaPhosphorScratch,
): void {
  const C = ring.circumferenceM;
  const views = scratch.wasmViews;
  const useWasm = !isSeaPhosphorTsFallbackForced() && views.wasmEnabled && views.exports !== null;
  let count = 0;

  if (maxInstances > 0) {
    const seedKey = BigInt.asUintN(64, ring.seed) ^ 0x5ea9_05f0_b101_0077n;
    const maxU = Math.max(0, halfWidthM - SEA_PHOSPHOR_CELL_M * 0.75);
    const probeStepM = 12.0;

    views.cfgI32[0] = camCellS;
    views.cfgI32[1] = camCellU;
    views.cfgI32[2] = totalCellsS;
    views.cfgI32[3] = windowBandPairCount(ring);
    views.cfgI32[4] = SEA_PHOSPHOR_CELL_RADIUS;
    views.cfgI32[5] = maxInstances;

    views.cfgF64[0] = SEA_PHOSPHOR_CELL_M;
    views.cfgF64[1] = C;
    views.cfgF64[2] = halfWidthM;
    views.cfgF64[3] = maxU;
    views.cfgF64[4] = probeStepM;
    views.cfgU64[0] = seedKey;

    const exports = views.exports;
    const candCount =
      useWasm && exports ? exports.prepSeaPhosphorCells() : prepSeaPhosphorCellsTs(views);
    const candCenterS = views.candCenterS;
    const candCenterU = views.candCenterU;
    const candS1AbsS = views.candS1AbsS;
    const candS1U = views.candS1U;
    const candS1Valid = views.candS1Valid;

    for (let c = 0; c < candCount && count < maxInstances; c++) {
      const centerS = candCenterS[c] ?? 0;
      const centerU = candCenterU[c] ?? 0;
      const hCenter = heightSampler(ring, centerS, centerU);
      if (
        !Number.isFinite(hCenter) ||
        hCenter < SEA_PHOSPHOR_MIN_BED_M ||
        hCenter > SEA_PHOSPHOR_MAX_BED_M
      ) {
        continue;
      }

      const hSp = heightSampler(ring, floorModWasm(centerS + probeStepM, C), centerU);
      const hSm = heightSampler(ring, floorModWasm(centerS - probeStepM, C), centerU);
      const hUp = heightSampler(ring, centerS, centerU + probeStepM);
      const hUm = heightSampler(ring, centerS, centerU - probeStepM);

      const nextCount =
        useWasm && exports
          ? exports.evalSeaPhosphorCell0(c, hCenter, hSp, hSm, hUp, hUm, count)
          : evalSeaPhosphorCell0Ts(views, c, hCenter, hSp, hSm, hUp, hUm, count);
      if (nextCount < 0) continue;
      count = nextCount;

      if (hCenter >= -4.2 && count < maxInstances && candS1Valid[c] === 1) {
        const hPatch1 = heightSampler(ring, candS1AbsS[c] ?? 0, candS1U[c] ?? 0);
        count =
          useWasm && exports
            ? exports.evalSeaPhosphorCell1(c, hPatch1, count)
            : evalSeaPhosphorCell1Ts(views, c, hPatch1, count);
      }
    }
  }

  syncPhosphorAnchors(scratch, count);
  scratch.anchorCount = count;
  scratch.cacheValid = true;
  scratch.cacheRingSeed = ring.seed;
  scratch.cacheCircumferenceM = C;
  scratch.cacheHalfWidthM = halfWidthM;
  scratch.cacheEnds = ring.ends ?? '';
  scratch.cacheBands = ring.bands ?? 0;
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
}

/**
 * Packs visible nocturnal bioluminescent shoreline & shallow-reef instances into `scratch.packed`
 * with zero per-frame heap allocations (`0` height probes on warm frames).
 *
 * Instance layout (3 × vec4<f32> = 48 B):
 * - `v0 = [dsM, duM, hM, lengthM]`
 * - `v1 = [tangS, tangU, widthM, phase]`
 * - `v2 = [kind, hueTint, shelfWeight, distFade]`
 */
export function packSeaPhosphorInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camH: number,
  maxInstances: number,
  heightSampler: SeaPhosphorHeightSampler,
  scratch: SeaPhosphorScratch,
): PackSeaPhosphorResult {
  const C = ring.circumferenceM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(camH)
  ) {
    scratch.result.visibleCount = 0;
    scratch.result.cacheHit = false;
    return scratch.result;
  }

  const totalCellsS = Math.max(1, Math.floor(C / SEA_PHOSPHOR_CELL_M));
  const wrappedCamS = floorModWasm(camAbsS, C);
  const camCellS = floorModWasm(Math.floor(wrappedCamS / SEA_PHOSPHOR_CELL_M), totalCellsS);
  const camCellU = Math.floor(camU / SEA_PHOSPHOR_CELL_M);
  const finiteMax = Number.isFinite(maxInstances) ? maxInstances : 0;
  const cappedMax = Math.max(0, Math.min(SEA_PHOSPHOR_MAX_INSTANCES, Math.floor(finiteMax)));
  const halfWidthM = ring.widthM * 0.5;
  const ends = ring.ends ?? '';
  const bands = ring.bands ?? 0;

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheRingSeed === ring.seed &&
    scratch.cacheCircumferenceM === C &&
    scratch.cacheHalfWidthM === halfWidthM &&
    scratch.cacheEnds === ends &&
    scratch.cacheBands === bands &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU &&
    scratch.cacheSampler === heightSampler &&
    scratch.cacheMaxInstances === cappedMax;

  if (!cacheHit) {
    rebuildPhosphorCache(
      ring,
      camCellS,
      camCellU,
      totalCellsS,
      halfWidthM,
      cappedMax,
      heightSampler,
      scratch,
    );
  }

  // Subtle altitude-aware lift prevents reversed-Z depth quantization flicker when viewed from high altitude.
  const altLift = Math.min(0.45, Math.max(0, camH - 30) * 0.0005);
  const views = scratch.wasmViews;
  const useWasm = !isSeaPhosphorTsFallbackForced() && views.wasmEnabled && views.exports !== null;
  const visible =
    useWasm && views.exports
      ? views.exports.packSeaPhosphorInstances(
          scratch.anchorCount,
          cappedMax,
          wrappedCamS,
          camU,
          C,
          altLift,
        )
      : packSeaPhosphorInstancesTs(
          views,
          scratch.anchorCount,
          cappedMax,
          wrappedCamS,
          camU,
          C,
          altLift,
        );

  scratch.result.visibleCount = visible;
  scratch.result.cacheHit = cacheHit;
  return scratch.result;
}
