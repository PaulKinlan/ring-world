// Deterministic ring-seeded 3D atmospheric wind-streamline & ridge-lift ribbon placement
// (`?flags=wind-ribbons`, order 303). Pure CPU packing with zero per-frame allocations,
// wrap-safe across `s = 0 / C`, strict O'Neill Option B window-strip exclusion (`bands >= 2`),
// and fast `0`-draw skips for airless, wrecked, underground, or upper-core/stratosphere altitudes.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

/** Feature flag gating 3D atmospheric wind-streamline ribbons (`?flags=wind-ribbons`). */
export const WIND_RIBBONS_FLAG = 'wind-ribbons';

/**
 * Pass order: strictly after `AtmospherePass` (300) and `ValleyMistPass` (302), before
 * `GeothermalPlumesPass` (304), `WaterfallsPass` (305), and `CloudsPass` (310).
 */
export const WIND_RIBBONS_PASS_ORDER = PASS_ORDER.atmosphere + 3; // 303

/** Maximum visible 3D wind-streamline ribbons drawn per frame in 1 single instanced draw call. */
export const WIND_RIBBONS_MAX_VISIBLE = 96;
/** Segments per spline ribbon (`12 * 6 = 72` vertices per instance). */
export const WIND_RIBBON_SEGMENTS = 12;
export const WIND_RIBBON_VERTS_PER_INSTANCE = WIND_RIBBON_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed ribbon instance. */
export const WIND_RIBBON_INSTANCE_FLOATS = 16;
export const WIND_RIBBON_INSTANCE_BYTES = WIND_RIBBON_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per frame uniform block. */
export const WIND_RIBBON_UNIFORM_FLOATS = 20;
export const WIND_RIBBON_UNIFORM_BYTES = WIND_RIBBON_UNIFORM_FLOATS * 4;
/** Grid cell spacing (m) for ring-seeded wind streamline anchors. */
export const WIND_RIBBON_CELL_M = 160;
/** Default horizontal draw radius (m). */
export const WIND_RIBBONS_DEFAULT_MAX_DIST_M = 1_350;
/** Minimum horizontal distance (m) for smooth near fade-in. */
export const WIND_RIBBONS_NEAR_FADE_M = 28;
/** Minimum atmospheric density below which no aerodynamic streamlines form. */
export const WIND_RIBBONS_MIN_DENSITY = 0.02;
/** Maximum open-ring altitude (m) above which air is too tenuous for visible streamlines. */
export const WIND_RIBBONS_OPEN_MAX_ALT_M = 12_000;
/** Maximum fraction of cylinder radius for O'Neill interior streamlines (above = calm axial core). */
export const WIND_RIBBONS_CYLINDER_MAX_R_FRAC = 0.55;
/** Maximum HDR alpha cap to keep streamlines painterly and WCAG-calm. */
export const WIND_RIBBONS_MAX_ALPHA = 0.34;
/** Hue-preserving finite HDR luminance ceiling matching `WR_HDR_CAP` in WGSL. */
export const WIND_RIBBONS_HDR_CAP = 2.4;

export type WindRibbonsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'underground'
  | 'empty'
  | 'zero-viewport';

export type WindGroundSampler = (ring: RingSpec, ts0: number, s: number, u: number) => number;

export interface WindRibbonsPackScratch {
  readonly distSq: Float32Array;
  readonly tmp: Float32Array;
  readonly order: Uint16Array;
}

export interface WindRibbonsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: WindRibbonsSkipReason;
  lastPackMs: number;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export interface WindRibbonsPackOptions {
  readonly maxDistM?: number;
  readonly windS?: number;
  readonly windU?: number;
  readonly reducedMotion?: boolean;
  readonly groundSampler?: WindGroundSampler;
}

export function createWindRibbonsPackScratch(): WindRibbonsPackScratch {
  const cap = WIND_RIBBONS_MAX_VISIBLE * 4;
  return {
    distSq: new Float32Array(cap),
    tmp: new Float32Array(cap * WIND_RIBBON_INSTANCE_FLOATS),
    order: new Uint16Array(cap),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x51a7c3d1;
}

function defaultGroundSampler(ring: RingSpec, ts0: number, s: number, u: number): number {
  return syntheticHeightAt(ring, ts0, s, u);
}

/**
 * Pure fast-skip gate ensuring zero GPU draw work on airless worlds, wrecked habitats,
 * underground caves, open-ring stratosphere, or O'Neill zero-g axial cores (`h > 0.55 * R`).
 */
export function windRibbonsSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  active = true,
): WindRibbonsSkipReason {
  if (!active) return 'inactive';
  if (!ring || !Number.isFinite(ring.circumferenceM) || !(ring.circumferenceM > 0)) {
    return 'empty';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= WIND_RIBBONS_MIN_DENSITY) return 'vacuum';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (!Number.isFinite(camH)) return 'high-altitude';
  if (camH < -20) return 'underground';
  if (isCappedCylinder(ring)) {
    const r = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3_200;
    const maxCylH = Math.max(120, r * WIND_RIBBONS_CYLINDER_MAX_R_FRAC);
    if (camH > maxCylH) return 'high-altitude';
  } else if (camH > WIND_RIBBONS_OPEN_MAX_ALT_M) {
    return 'high-altitude';
  }
  return 'ok';
}

/**
 * Resolves the prevailing Coriolis spinward wind direction `(dirS, dirU)` and speed (m/s).
 * Uses caller-supplied live wind when non-zero, otherwise derives a gentle spinward Coriolis breeze
 * scaled by ring gravity and atmospheric density so streamlines stay alive even in calm weather.
 */
export function resolveWindVector(
  ring: RingSpec,
  windS?: number,
  windU?: number,
): readonly [number, number, number] {
  const ws = typeof windS === 'number' && Number.isFinite(windS) ? windS : 0;
  const wu = typeof windU === 'number' && Number.isFinite(windU) ? windU : 0;
  const rawSpeed = Math.hypot(ws, wu);
  if (rawSpeed > 0.5) {
    return [ws / rawSpeed, wu / rawSpeed, clamp(rawSpeed, 2, 28)];
  }
  const density = clamp(ring.atmosphere?.density ?? 1, 0.1, 2.0);
  const seedPhase = hashUnit(hashU32(seedLow32(ring), 19, 73)) * 0.42 - 0.21;
  // Prevailing Coriolis trade breeze flows mostly spinward (+s) with gentle cross-ring angle.
  const dirS = Math.cos(seedPhase);
  const dirU = Math.sin(seedPhase);
  const speed = clamp(5.5 + 3.0 * Math.min(1.5, density), 3.5, 12.0);
  return [dirS, dirU, speed];
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous habitats). Matches `windowBandPairCount` for explicit even (`6` -> `3`)
 * and odd (`3` -> `3`) `bands >= 2` (capped `<= 12`), and normalizes omitted/non-finite `bands`
 * on capped trimmed lowercase `'oneill-banded-v1'` to `3` pairs (`3L+3W`).
 */
export function windRibbonsOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (
    gen === 'oneill-banded-v1' &&
    (rawBands === undefined || typeof rawBands !== 'number' || !Number.isFinite(rawBands))
  ) {
    return 3;
  }
  return 0;
}

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  return floorMod(floorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * Overflow-safe modular circumferential coordinate for any `RingPos` (`ts0`, `s`) in `[0, circM)`,
 * remaining finite even at extreme `ts0 = 1e305`.
 */
export function wrapWindRibbonsAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circM: number,
): number {
  if (
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return Number.NaN;
  }
  const tiles = circM / TILE_BASE_M;
  const tileS = floorMod(pos.ts0, tiles) * TILE_BASE_M;
  return floorMod(tileS + floorMod(pos.s, circM), circM);
}

/** Multi-tile overflow-safe O'Neill Option B glass-bay exclusion helper for any `RingPos`. */
export function isWindRibbonsPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  halfSpanS = 0,
): boolean {
  if (!ring || !pos) return false;
  const pairs = windRibbonsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  const absSM = wrapWindRibbonsAbsS(pos, circM);
  if (!Number.isFinite(absSM)) return false;
  return !isRibbonClearOfOneillWindows(
    pairs,
    circM,
    absSM,
    Number.isFinite(halfSpanS) ? Math.max(0, halfSpanS) : 0,
  );
}

function isRibbonClearOfOneillWindows(
  bandPairs: number,
  circM: number,
  centerS: number,
  halfSpanS: number,
): boolean {
  if (bandPairs <= 0) return true;
  const marginS = halfSpanS + 28;
  const s0 = centerS - marginS;
  const s1 = centerS + marginS;
  if (isWindowStripPhase(floorMod(centerS, circM) / circM, bandPairs)) return false;
  if (isWindowStripPhase(floorMod(s0, circM) / circM, bandPairs)) return false;
  if (isWindowStripPhase(floorMod(s1, circM) / circM, bandPairs)) return false;
  return true;
}

/**
 * Packs up to `WIND_RIBBONS_MAX_VISIBLE` nearest deterministic 3D wind-streamline ribbons
 * around `cam` into `out` (zero heap allocations in steady state).
 */
export function packWindRibbonsInto(
  ring: RingSpec,
  cam: RingPos,
  out: Float32Array,
  scratch: WindRibbonsPackScratch,
  opts: WindRibbonsPackOptions = {},
): number {
  if (windRibbonsSkipReason(ring, cam.h, true) !== 'ok') return 0;
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(W) ||
    !(W > 0) ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const maxOut = Math.min(
    WIND_RIBBONS_MAX_VISIBLE,
    Math.floor(out.length / WIND_RIBBON_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;

  const maxDistM = clamp(
    opts.maxDistM !== undefined && Number.isFinite(opts.maxDistM)
      ? opts.maxDistM
      : WIND_RIBBONS_DEFAULT_MAX_DIST_M,
    160,
    3_200,
  );
  const maxDistSq = maxDistM * maxDistM;
  const farFadeStartM = maxDistM * 0.65;
  const groundSampler = opts.groundSampler ?? defaultGroundSampler;
  const [baseDirS, baseDirU, baseSpeed] = resolveWindVector(ring, opts.windS, opts.windU);
  const seed32 = seedLow32(ring);
  const bandPairs = windRibbonsOneillBandPairCount(ring);
  const isCyl = isCappedCylinder(ring);
  const cylMaxAltM = isCyl
    ? Math.max(
        85,
        (Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3_200) * 0.45,
      )
    : WIND_RIBBONS_OPEN_MAX_ALT_M;

  const cellM = WIND_RIBBON_CELL_M;
  const cellsAround = Math.max(1, Math.round(C / cellM));
  const actualCellS = C / cellsAround;
  const halfW = W * 0.5;
  const marginU = Math.min(80, halfW * 0.25);

  const camAbsS = wrapWindRibbonsAbsS(cam, C);
  if (!Number.isFinite(camAbsS)) return 0;
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / cellM);
  const cellRadius = Math.min(10, Math.ceil(maxDistM / cellM) + 1);
  const maxTmp = scratch.distSq.length;

  const tmp = scratch.tmp;
  const distSqArr = scratch.distSq;
  const order = scratch.order;
  let count = 0;

  for (let dcs = -cellRadius; dcs <= cellRadius && count < maxTmp; dcs++) {
    const cs = floorMod(camCellS + dcs, cellsAround);
    for (let dcu = -cellRadius; dcu <= cellRadius && count < maxTmp; dcu++) {
      const cu = camCellU + dcu;
      const cellCenterU = (cu + 0.5) * cellM;
      if (cellCenterU < -halfW + marginU || cellCenterU > halfW - marginU) continue;

      const h0 = hashU32(cs, cu, seed32 ^ 0x4b1d9a23);
      // Sparse painterly density (~42% of 160 m cells host a streamline).
      if (hashUnit(h0) > 0.42) continue;

      const h1 = hashU32(cs, cu, seed32 ^ 0x2f6e2b11);
      const h2 = hashU32(cs, cu, seed32 ^ 0x61c88647);
      const jitterS = (hashUnit(h1) - 0.5) * actualCellS * 0.72;
      const jitterU = (hashUnit(h1 >>> 8) - 0.5) * cellM * 0.72;
      const worldS = floorMod((cs + 0.5) * actualCellS + jitterS, C);
      const worldU = cellCenterU + jitterU;
      if (worldU < -halfW + marginU || worldU > halfW - marginU) continue;

      // Length and subtle individual yaw variation around the prevailing Coriolis wind.
      const lengthM = 64 + hashUnit(h2) * 62; // 64..126 m
      const yawJitter = (hashUnit(h2 >>> 8) - 0.5) * 0.24;
      const cy = Math.cos(yawJitter);
      const sy = Math.sin(yawJitter);
      const dirS = baseDirS * cy - baseDirU * sy;
      const dirU = baseDirS * sy + baseDirU * cy;
      const halfSpanS = Math.abs(dirS) * lengthM * 0.5;

      // Strict O'Neill Option B window-strip exclusion (center + both endpoints + 28 m pad).
      if (!isRibbonClearOfOneillWindows(bandPairs, C, worldS, halfSpanS)) continue;

      const anchorTs0 = Math.floor(worldS / TILE_BASE_M);
      const anchorS = worldS - anchorTs0 * TILE_BASE_M;
      const ds = deltaAlong(cam.ts0, cam.s, anchorTs0, anchorS, C);
      const du = worldU - cam.u;
      const horizDistSq = ds * ds + du * du;
      if (horizDistSq > maxDistSq || horizDistSq < 16) continue;

      // Sample ground elevation at center, upwind, and downwind to detect coastal cliffs & ridge lift.
      const gCenter = groundSampler(ring, anchorTs0, anchorS, worldU);
      if (!Number.isFinite(gCenter)) continue;
      const probeDist = 42;
      const backWorldS = floorMod(worldS - dirS * probeDist, C);
      const backTs0 = Math.floor(backWorldS / TILE_BASE_M);
      const backS = backWorldS - backTs0 * TILE_BASE_M;
      const backU = clamp(worldU - dirU * probeDist, -halfW, halfW);
      const fwdWorldS = floorMod(worldS + dirS * probeDist, C);
      const fwdTs0 = Math.floor(fwdWorldS / TILE_BASE_M);
      const fwdS = fwdWorldS - fwdTs0 * TILE_BASE_M;
      const fwdU = clamp(worldU + dirU * probeDist, -halfW, halfW);

      const gBack = groundSampler(ring, backTs0, backS, backU);
      const gFwd = groundSampler(ring, fwdTs0, fwdS, fwdU);
      const validBack = Number.isFinite(gBack) ? gBack : gCenter;
      const validFwd = Number.isFinite(gFwd) ? gFwd : gCenter;
      const groundBase = Math.max(0, gCenter, validBack * 0.5 + validFwd * 0.5);

      // Upslope climb along the wind vector drives ridge-lift upward arching & warm sunlit tint.
      const slopeClimb = validFwd - validBack;
      const ridgeMix = smoothstep(5.0, 26.0, slopeClimb);
      const curveLiftM = ridgeMix * clamp(8.0 + slopeClimb * 0.85, 8.0, 48.0);

      // Keep ribbons smoothly distributed across both low terrain-skimming & flying altitudes.
      const altRand = hashUnit(h0 >>> 8);
      const camAgl = Math.max(0, cam.h - groundBase);
      const aglBand =
        camAgl > 90
          ? 18 + altRand * Math.min(260, camAgl * 0.85 + 60)
          : 12 + altRand * (58 + ridgeMix * 34);
      const baseH = Math.min(groundBase + aglBand, cylMaxAltM - curveLiftM - 4);
      if (baseH < groundBase + 4) continue;

      const dh = baseH - cam.h;
      const dist3dSq = horizDistSq + dh * dh;
      if (dist3dSq > maxDistSq) continue;
      const dist3d = Math.sqrt(dist3dSq);

      const nearFade = smoothstep(WIND_RIBBONS_NEAR_FADE_M, WIND_RIBBONS_NEAR_FADE_M + 48, dist3d);
      const farFade = 1 - smoothstep(farFadeStartM, maxDistM, dist3d);
      const fadeAlpha = nearFade * farFade * (0.58 + 0.42 * ridgeMix);
      if (fadeAlpha <= 0.015) continue;

      const widthM = 0.85 + hashUnit(h1 >>> 16) * 0.95 + ridgeMix * 0.45;
      const arcSwayM = (hashUnit(h2 >>> 16) - 0.5) * (10 + 10 * (1 - ridgeMix));
      const phase01 = hashUnit(h0 >>> 16);
      const speed = baseSpeed * (0.85 + 0.35 * hashUnit(h1 >>> 4)) * (1 + 0.25 * ridgeMix);
      const freqCycles = 1.0 + Math.floor(hashUnit(h2 >>> 4) * 2.0) * 0.5;

      const o = count * WIND_RIBBON_INSTANCE_FLOATS;
      tmp[o] = ds;
      tmp[o + 1] = du;
      tmp[o + 2] = baseH;
      tmp[o + 3] = lengthM;
      tmp[o + 4] = dirS;
      tmp[o + 5] = dirU;
      tmp[o + 6] = curveLiftM;
      tmp[o + 7] = arcSwayM;
      tmp[o + 8] = widthM;
      tmp[o + 9] = phase01;
      tmp[o + 10] = ridgeMix;
      tmp[o + 11] = fadeAlpha;
      tmp[o + 12] = speed;
      tmp[o + 13] = freqCycles;
      tmp[o + 14] = dist3d;
      tmp[o + 15] = 0;

      distSqArr[count] = dist3dSq;
      order[count] = count;
      count++;
    }
  }

  // Insertion-sort indices nearest-first (count <= 384, zero heap allocations).
  for (let i = 1; i < count; i++) {
    const key = order[i] as number;
    const keyD = distSqArr[key] as number;
    let j = i - 1;
    while (j >= 0 && (distSqArr[order[j] as number] as number) > keyD) {
      order[j + 1] = order[j] as number;
      j--;
    }
    order[j + 1] = key;
  }

  const kept = Math.min(count, maxOut);
  for (let i = 0; i < kept; i++) {
    const srcIdx = (order[i] as number) * WIND_RIBBON_INSTANCE_FLOATS;
    const dstIdx = i * WIND_RIBBON_INSTANCE_FLOATS;
    for (let k = 0; k < WIND_RIBBON_INSTANCE_FLOATS; k++) {
      out[dstIdx + k] = tmp[srcIdx + k] as number;
    }
  }
  return kept;
}
