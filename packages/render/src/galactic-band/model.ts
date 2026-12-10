// Pure CPU orientation, fast-skip gates, and uniform packing for Galactic Dust-Lane (`?flags=galactic-band`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  GALACTIC_BAND_MAX_DAY_SUN_VIS,
  GALACTIC_BAND_MAX_HDR,
  GALACTIC_BAND_VACUUM_DENSITY,
  type GalacticBandDebugOverride,
  type GalacticOrientation,
} from './types.ts';

const TWO_PI = 2 * Math.PI;

/**
 * Overflow-safe wrapped along-ring coordinate in `[0, circM)` for `GalacticBandPass`.
 * Uses the exact `ts0 * TILE_BASE_M + s` fast path when finite and falls back to modular
 * `TILE_BASE_M` reduction so extreme tile indices (e.g. `ts0 = 1e305`) stay finite without
 * collapsing to `0`.
 */
export function wrapGalacticBandAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  const tilePart =
    Number.isFinite(tilesPerCirc) && tilesPerCirc > 0
      ? floorMod(ts0, tilesPerCirc) * TILE_BASE_M
      : floorMod(ts0, circM) * floorMod(TILE_BASE_M, circM);
  const wrapped = floorMod(tilePart + floorMod(s, circM), circM);
  return wrapped === 0 ? 0 : wrapped;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepGB(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function mixSeed64(seed: bigint, salt: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ salt) * 0xbf58476d1ce4e5b9n);
  return Number(mixed & 0xffffffn) / 0x1000000;
}

/**
 * Deterministically builds an oblique right-handed orthonormal galactic basis `(galX, galY, galN)`
 * and nebula accent `hueMix` from `ring.seed`, giving every world its own sky orientation.
 */
export function galacticBandOrientationFromSeed(seed: bigint): GalacticOrientation {
  const az = mixSeed64(seed, 0x9e3779b97f4a7c15n) * TWO_PI;
  // Oblique inclination in [28°, 72°] so the galactic plane always arcs dramatically across the sky.
  const inc = (28 + mixSeed64(seed, 0x94d049bb133111ebn) * 44) * (Math.PI / 180);
  const roll = mixSeed64(seed, 0xd6e8feb86659fd93n) * TWO_PI;
  const hueMix = mixSeed64(seed, 0xa0761d6478bd642fn);

  const ca = Math.cos(az);
  const sa = Math.sin(az);
  const ci = Math.cos(inc);
  const si = Math.sin(inc);
  // Galactic north pole normal `galN`.
  const nx = si * ca;
  const ny = si * sa;
  const nz = ci;

  // Initial tangent `u` orthogonal to `galN` (using z-up reference since inc <= 72° => |nz| >= 0.30).
  const ux0 = -sa;
  const uy0 = ca;
  const uz0 = 0;
  // Second tangent `v = galN x u`.
  const vx0 = ny * uz0 - nz * uy0;
  const vy0 = nz * ux0 - nx * uz0;
  const vz0 = nx * uy0 - ny * ux0;

  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const gx = ux0 * cr + vx0 * sr;
  const gy = uy0 * cr + vy0 * sr;
  const gz = uz0 * cr + vz0 * sr;

  // Enforce right-handed `galY = galN x galX`.
  const yx = ny * gz - nz * gy;
  const yy = nz * gx - nx * gz;
  const yz = nx * gy - ny * gx;

  return {
    galX: [gx, gy, gz],
    galY: [yx, yy, yz],
    galN: [nx, ny, nz],
    hueMix,
  };
}

/**
 * Returns `true` when `GalacticBandPass` must fast-skip with `0` GPU draws:
 * - continuous-land Option A O'Neill cylinders (`ends === 'caps'` with `bands <= 1`)
 * - bright daylight (`sunVis > 0.28`) on open atmospheric rings (`density > 0.02`)
 * Always active on airless/space rings (`density <= 0.02`), and at night, twilight, and eclipse totality.
 */
export function shouldSkipGalacticBand(
  ring:
    | (Pick<RingSpec, 'atmosphere' | 'ends' | 'bands'> & {
        readonly generator?: RingSpec['generator'];
      })
    | null
    | undefined,
  sunVis: number,
  override?: GalacticBandDebugOverride | null,
): boolean {
  if (!ring) return true;
  if (override?.visibility !== undefined && Number.isFinite(override.visibility)) {
    return override.visibility <= 1e-4;
  }
  const capped = isCappedCylinder(ring);
  const pairs = windowBandPairCount(ring);
  if (capped && pairs <= 0) return true;
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= GALACTIC_BAND_VACUUM_DENSITY) return false;
  if (!Number.isFinite(sunVis) || sunVis > GALACTIC_BAND_MAX_DAY_SUN_VIS) return true;
  return false;
}

/** Smooth deep-space galactic visibility in `[0, 1]`. */
export function computeGalacticBandVisibility(
  ring: Pick<RingSpec, 'atmosphere' | 'ends' | 'bands'> & {
    readonly generator?: RingSpec['generator'];
  },
  sunVis: number,
  skyLight: number,
): number {
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= GALACTIC_BAND_VACUUM_DENSITY) return 1;
  if (!Number.isFinite(sunVis) || sunVis > GALACTIC_BAND_MAX_DAY_SUN_VIS) return 0;
  const darkGate = 1 - smoothstepGB(0.01, GALACTIC_BAND_MAX_DAY_SUN_VIS, Math.max(0, sunVis));
  const skyDim = 0.52 + 0.48 * (1 - clamp01(finiteOr(skyLight, 0)));
  return clamp01(darkGate * skyDim);
}

export interface GalacticBandUniformInput {
  readonly orientation: GalacticOrientation;
  readonly visibility: number;
  readonly inertialAngleRad: number;
  readonly animTimeS: number;
  readonly reducedMotion: boolean;
  readonly rc: number;
  readonly u0Norm: number;
  readonly halfWOverR: number;
  readonly rOverHalfW: number;
  readonly cCyl: number;
  readonly isCapped: boolean;
  readonly bandPairs: number;
  readonly camSNorm: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly fovRad: number;
  readonly atmosDensity: number;
}

/** Packs 7 x vec4<f32> (112 bytes) into `out` with zero allocations and full non-finite sanitization. */
export function packGalacticBandUniforms(out: Float32Array, p: GalacticBandUniformInput): void {
  const o = p.orientation;
  const angle = Number.isFinite(p.inertialAngleRad) ? floorMod(p.inertialAngleRad, TWO_PI) : 0;
  const wrappedTime = p.reducedMotion
    ? 0
    : Number.isFinite(p.animTimeS)
      ? floorMod(p.animTimeS, 3_600)
      : 0;
  const safeW = Math.max(1, finiteOr(p.widthPx, 1280));
  const safeH = Math.max(1, finiteOr(p.heightPx, 720));
  const safeFov = Math.max(0.2, Math.min(2.6, finiteOr(p.fovRad, 1.1)));
  const pixAngApprox = (2 * Math.tan(safeFov * 0.5)) / safeH;
  const airFade = clamp01(finiteOr(p.atmosDensity, 0) / 1.0);
  const camSNorm = floorMod(finiteOr(p.camSNorm, 0), 1);

  // galX: xyz, visibility
  out[0] = finiteOr(o.galX[0], 1);
  out[1] = finiteOr(o.galX[1], 0);
  out[2] = finiteOr(o.galX[2], 0);
  out[3] = clamp01(finiteOr(p.visibility, 0));
  // galY: xyz, maxHdr
  out[4] = finiteOr(o.galY[0], 0);
  out[5] = finiteOr(o.galY[1], 1);
  out[6] = finiteOr(o.galY[2], 0);
  out[7] = GALACTIC_BAND_MAX_HDR;
  // galN: xyz, hueMix
  out[8] = finiteOr(o.galN[0], 0);
  out[9] = finiteOr(o.galN[1], 0);
  out[10] = finiteOr(o.galN[2], 1);
  out[11] = clamp01(finiteOr(o.hueMix, 0.5));
  // rot0: cosInertial, sinInertial, wrappedAnimTimeS, reducedMotion
  out[12] = Math.cos(angle);
  out[13] = Math.sin(angle);
  out[14] = wrappedTime === 0 ? 0 : wrappedTime;
  out[15] = p.reducedMotion ? 1 : 0;
  // arch0: rc, u0Norm, halfWOverR, rOverHalfW
  out[16] = finiteOr(p.rc, 1);
  out[17] = finiteOr(p.u0Norm, 0);
  out[18] = Math.max(1e-6, finiteOr(p.halfWOverR, 0.01));
  out[19] = finiteOr(p.rOverHalfW, 100);
  // arch1: cCyl, isCapped, bandPairs, camSNorm
  out[20] = finiteOr(p.cCyl, 0);
  out[21] = p.isCapped ? 1 : 0;
  out[22] = Math.max(0, finiteOr(p.bandPairs, 0));
  out[23] = camSNorm === 0 ? 0 : camSNorm;
  // view0: invWidth, invHeight, pixAngApprox, airFade
  out[24] = 1 / safeW;
  out[25] = 1 / safeH;
  out[26] = Math.max(1e-5, pixAngApprox);
  out[27] = airFade;
}

/**
 * Pure-TS mirror of `gbOpenSpaceMask` in `galactic-band.wgsl` for unit testing Option B
 * O'Neill cylinder end-cap occlusion and open Ringworld arch masking.
 */
export function evaluateGalacticOpenSpaceMask(
  dir: readonly [number, number, number],
  arch: {
    readonly rc: number;
    readonly u0Norm: number;
    readonly halfWOverR: number;
    readonly rOverHalfW: number;
    readonly cCyl: number;
    readonly isCapped: boolean;
    readonly bandPairs: number;
    readonly camSNorm: number;
  },
): number {
  const [dx, dy, dz] = dir;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    return 0.0;
  }
  const rc = finiteOr(arch.rc, 1);
  const u0Norm = finiteOr(arch.u0Norm, 0);
  const halfWOverR = Math.max(1e-6, finiteOr(arch.halfWOverR, 0.01));
  const rOverHalfW = finiteOr(arch.rOverHalfW, 100);
  const cCyl = finiteOr(arch.cCyl, 0);
  const bandPairs = Math.max(0, finiteOr(arch.bandPairs, 0));
  const camSNorm = floorMod(finiteOr(arch.camSNorm, 0), 1);

  const a = dx * dx + dz * dz;
  const b = rc * dz;
  const disc = b * b + a * cCyl;
  if (!(a > 1e-12)) {
    if (arch.isCapped && Math.abs(u0Norm) <= 1.0 && cCyl >= 0.0) {
      return 0.0;
    }
    return 1.0;
  }
  if (!(disc >= 0.0)) {
    return 1.0;
  }

  const sq = Math.sqrt(disc);
  let tRing = -1.0;
  if (cCyl >= 0.0) {
    tRing = b >= 0.0 ? (b + sq) / a : cCyl / Math.max(sq - b, 1e-30);
  } else if (b > 0.0) {
    tRing = -cCyl / Math.max(b + sq, 1e-30);
  }
  if (!(tRing > 0.0)) {
    return 1.0;
  }

  if (arch.isCapped && Math.abs(dy) > 1e-9 && Math.abs(u0Norm) <= 1.0) {
    const outSign = dy > 0.0 ? 1.0 : -1.0;
    const tCap = ((outSign - u0Norm) * halfWOverR) / dy;
    if (tCap >= 0.0 && tCap < tRing) {
      return 0.0;
    }
  }

  const uHit = u0Norm + tRing * dy * rOverHalfW;
  if (Math.abs(uHit) > 1.0) {
    return 1.0;
  }
  if (arch.isCapped && bandPairs >= 0.5) {
    const qx = tRing * dx;
    const qz = tRing * dz - rc;
    const phi = Math.atan2(qx, -qz);
    const sNorm = floorMod(camSNorm + phi / TWO_PI, 1);
    const phase = floorMod(sNorm * bandPairs, 1);
    return smoothstepGB(0.49, 0.52, phase) * (1.0 - smoothstepGB(0.97, 0.995, phase));
  }
  return smoothstepGB(0.96, 1.03, Math.abs(uHit));
}
