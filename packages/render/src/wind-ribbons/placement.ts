// Deterministic ring-seeded 3D atmospheric wind-streamline & ridge-lift ribbon placement
// (`?flags=wind-ribbons`, order 303). Pure CPU packing with zero per-frame allocations,
// wrap-safe across `s = 0 / C`, strict O'Neill Option B window-strip exclusion (`bands >= 2`),
// and fast `0`-draw skips for airless, wrecked, underground, or upper-core/stratosphere altitudes.
import { PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  getWindRibbonsWasmRuntime,
  WIND_RIBBONS_WASM_MAX_CANDIDATES,
  WIND_RIBBONS_WASM_MAX_OUT,
} from './wasm/index.ts';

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
  lastSkipReason: WindRibbonsSkipReason;
  lastPackMs: number;
  usedF16: boolean;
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

function roundPos(x: number): number {
  const f = Math.floor(x);
  return x - f >= 0.5 ? f + 1 : f;
}

function detRem(a: number, n: number): number {
  return a - Math.trunc(a / n) * n;
}

function detFloorMod(a: number, n: number): number {
  if (a >= 0 && a < n) return a;
  let r = detRem(a, n);
  if (r === 0) return 0;
  if (r < 0) {
    r += n;
    return r >= n ? 0 : r;
  }
  return r >= n ? 0 : r;
}

function detDeltaAlong(ats0: number, as: number, bts0: number, bs: number, C: number): number {
  const tiles = C / TILE_BASE_M;
  const halfTiles = tiles * 0.5;
  let dt = detRem(bts0 - ats0, tiles);
  if (dt > halfTiles) dt -= tiles;
  else if (dt < -halfTiles) dt += tiles;
  let d = detRem(dt * TILE_BASE_M + (bs - as), C);
  const halfC = C * 0.5;
  if (d > halfC) d -= C;
  else if (d <= -halfC) d += C;
  return d;
}

function detCosSmall(x: number): number {
  const x2 = x * x;
  return (
    1 +
    x2 *
      (-0.5 +
        x2 *
          (0.041666666666666664 +
            x2 *
              (-0.001388888888888889 + x2 * (2.48015873015873e-5 + x2 * -2.7557319223985894e-7))))
  );
}

function detSinSmall(x: number): number {
  const x2 = x * x;
  return (
    x *
    (1 +
      x2 *
        (-0.16666666666666666 +
          x2 *
            (0.008333333333333333 +
              x2 *
                (-0.0001984126984126984 +
                  x2 * (2.755731922398589e-6 + x2 * -2.505210838544172e-8)))))
  );
}

function detIsOneillWindowStrip(bandPairs: number, sNorm: number): boolean {
  if (bandPairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = detFloorMod(sNorm, 1);
  const p = detFloorMod(f * bandPairs, 1);
  return p >= 0.5;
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

function isRibbonClearOfOneillWindows(
  bandPairs: number,
  circM: number,
  centerS: number,
  halfSpanS: number,
): boolean {
  if (bandPairs <= 0) return true;
  if (detIsOneillWindowStrip(bandPairs, detFloorMod(centerS, circM) / circM)) return false;
  const marginS = halfSpanS + 28;
  const s0 = centerS - marginS;
  const s1 = centerS + marginS;
  if (detIsOneillWindowStrip(bandPairs, detFloorMod(s0, circM) / circM)) return false;
  if (detIsOneillWindowStrip(bandPairs, detFloorMod(s1, circM) / circM)) return false;
  return true;
}

/**
 * Pure TypeScript reference implementation of `packWindRibbonsInto`.
 * Uses identical range reduction (`detRem`/`detFloorMod`/`detDeltaAlong`/`detCosSmall`/`detSinSmall`)
 * to guarantee 0-ULP `Uint32Array` parity with `wind-ribbons-kernel.wasm` in fallback environments.
 */
export function packWindRibbonsIntoTs(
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
  const bandPairs = windowBandPairCount(ring);
  const isCyl = isCappedCylinder(ring);
  const cylMaxAltM = isCyl
    ? Math.max(
        85,
        (Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3_200) * 0.45,
      )
    : WIND_RIBBONS_OPEN_MAX_ALT_M;

  const cellM = WIND_RIBBON_CELL_M;
  const cellsAround = Math.max(1, roundPos(C / cellM));
  const actualCellS = C / cellsAround;
  const halfW = W * 0.5;
  const marginU = Math.min(80, halfW * 0.25);

  const camAbsS = detFloorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / cellM);
  const cellRadius = Math.min(10, Math.ceil(maxDistM / cellM) + 1);
  const maxTmp = scratch.distSq.length;

  const tmp = scratch.tmp;
  const distSqArr = scratch.distSq;
  const order = scratch.order;
  let count = 0;

  for (let dcs = -cellRadius; dcs <= cellRadius && count < maxTmp; dcs++) {
    const cs = detFloorMod(camCellS + dcs, cellsAround) | 0;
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
      const worldS = detFloorMod((cs + 0.5) * actualCellS + jitterS, C);
      const worldU = cellCenterU + jitterU;
      if (worldU < -halfW + marginU || worldU > halfW - marginU) continue;

      // Length and subtle individual yaw variation around the prevailing Coriolis wind.
      const lengthM = 64 + hashUnit(h2) * 62; // 64..126 m
      const yawJitter = (hashUnit(h2 >>> 8) - 0.5) * 0.24;
      const cy = detCosSmall(yawJitter);
      const sy = detSinSmall(yawJitter);
      const dirS = baseDirS * cy - baseDirU * sy;
      const dirU = baseDirS * sy + baseDirU * cy;
      const halfSpanS = Math.abs(dirS) * lengthM * 0.5;

      // Strict O'Neill Option B window-strip exclusion (center + both endpoints + 28 m pad).
      if (!isRibbonClearOfOneillWindows(bandPairs, C, worldS, halfSpanS)) continue;

      const anchorTs0 = Math.floor(worldS / TILE_BASE_M);
      const anchorS = worldS - anchorTs0 * TILE_BASE_M;
      const ds = detDeltaAlong(cam.ts0, cam.s, anchorTs0, anchorS, C);
      const du = worldU - cam.u;
      const horizDistSq = ds * ds + du * du;
      if (horizDistSq > maxDistSq || horizDistSq < 16) continue;

      // Sample ground elevation at center, upwind, and downwind to detect coastal cliffs & ridge lift.
      const gCenter = groundSampler(ring, anchorTs0, anchorS, worldU);
      if (!Number.isFinite(gCenter)) continue;
      const probeDist = 42;
      const backWorldS = detFloorMod(worldS - dirS * probeDist, C);
      const backTs0 = Math.floor(backWorldS / TILE_BASE_M);
      const backS = backWorldS - backTs0 * TILE_BASE_M;
      const backU = clamp(worldU - dirU * probeDist, -halfW, halfW);
      const fwdWorldS = detFloorMod(worldS + dirS * probeDist, C);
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

/**
 * Packs up to `WIND_RIBBONS_MAX_VISIBLE` nearest deterministic 3D wind-streamline ribbons
 * around `cam` into `out` (zero heap allocations in steady state).
 * Runs the `<= 4 KiB` zero-import WAT/WASM kernel when available and falls back seamlessly
 * to `packWindRibbonsIntoTs` otherwise.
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

  const rt = getWindRibbonsWasmRuntime();
  const candCap = Math.min(WIND_RIBBONS_WASM_MAX_CANDIDATES, scratch.distSq.length);
  if (rt === null || maxOut > WIND_RIBBONS_WASM_MAX_OUT || candCap <= 0) {
    return packWindRibbonsIntoTs(ring, cam, out, scratch, opts);
  }

  const maxDistM = clamp(
    opts.maxDistM !== undefined && Number.isFinite(opts.maxDistM)
      ? opts.maxDistM
      : WIND_RIBBONS_DEFAULT_MAX_DIST_M,
    160,
    3_200,
  );
  const farFadeStartM = maxDistM * 0.65;
  const groundSampler = opts.groundSampler ?? defaultGroundSampler;
  const [baseDirS, baseDirU, baseSpeed] = resolveWindVector(ring, opts.windS, opts.windU);
  const seed32 = seedLow32(ring);
  const bandPairs = windowBandPairCount(ring);
  const isCyl = isCappedCylinder(ring);
  const cylMaxAltM = isCyl
    ? Math.max(
        85,
        (Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3_200) * 0.45,
      )
    : WIND_RIBBONS_OPEN_MAX_ALT_M;

  const camAbsS = detFloorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const candCount = rt.exports.collectWindCandidates(
    C,
    W,
    cam.ts0,
    cam.s,
    cam.u,
    camAbsS,
    maxDistM,
    baseDirS,
    baseDirU,
    seed32,
    bandPairs,
    candCap,
  );
  if (candCount < 0) {
    return packWindRibbonsIntoTs(ring, cam, out, scratch, opts);
  }
  if (candCount === 0) return 0;

  const sampleF64 = rt.sampleF64;
  const heightsF64 = rt.heightsF64;
  for (let i = 0; i < candCount; i++) {
    const sOff = i * 9;
    const hOff = i * 3;
    const gCenter = groundSampler(
      ring,
      sampleF64[sOff] ?? 0,
      sampleF64[sOff + 1] ?? 0,
      sampleF64[sOff + 2] ?? 0,
    );
    if (!Number.isFinite(gCenter)) {
      heightsF64[hOff] = Number.NaN;
      continue;
    }
    heightsF64[hOff] = gCenter;
    heightsF64[hOff + 1] = groundSampler(
      ring,
      sampleF64[sOff + 3] ?? 0,
      sampleF64[sOff + 4] ?? 0,
      sampleF64[sOff + 5] ?? 0,
    );
    heightsF64[hOff + 2] = groundSampler(
      ring,
      sampleF64[sOff + 6] ?? 0,
      sampleF64[sOff + 7] ?? 0,
      sampleF64[sOff + 8] ?? 0,
    );
  }

  const kept = rt.exports.packWindCandidates(
    candCount,
    maxOut,
    cam.h,
    maxDistM,
    farFadeStartM,
    baseSpeed,
    cylMaxAltM,
  );

  const src = rt.outF32;
  const floatCount = kept * WIND_RIBBON_INSTANCE_FLOATS;
  for (let i = 0; i < floatCount; i++) {
    out[i] = src[i] ?? 0;
  }
  return kept;
}
