// Exact float64 ray-to-ring-cylinder intersection and sector lookup for the survey pointer (20, 01).
//
// Works in the camera's local orthonormal frame (x = +s spinward, y = +u across, z = +h up
// toward the ring axis), avoiding catastrophic cancellation on great rings (R ~ 1.53e11 m)
// by writing c = h * (h - 2R) and using Vieta's formula for the positive root (21 rule 5).
import { encodeSector, SECTOR_I_LIMIT, SECTOR_J_LIMIT } from '@arcward/address';
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { sectorSizeM } from '@arcward/ringspec';
import { ARCH_WASM_MAX_BATCH, getArchWasmRuntime } from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const CODY_WAITE_ANGLE_LIMIT = 1e9;

export interface ArchHit {
  /** Straight-line distance from the camera to the hit point on the ring inner surface, metres. */
  distanceM: number;
  /** Normalised position round the ring in [0, 1). */
  sNorm: number;
  /** Normalised position across the ring in [-1, 1] (-1 at -W/2 rim, +1 at +W/2 rim). */
  uNorm: number;
  /** Absolute distance along the ring in [0, circumferenceM), metres. */
  absSM: number;
  /** Across-ring coordinate in [-widthM/2, widthM/2], metres. */
  uM: number;
  /** Angular offset round the ring from the camera in (-pi, pi], radians. */
  phiRad: number;
}

export interface ViewDirectionBatchOutput {
  readonly dirX: Float64Array;
  readonly dirY: Float64Array;
  readonly dirZ: Float64Array;
}

export interface ArchRayBatchInput {
  readonly ts0: ArrayLike<number>;
  readonly s: ArrayLike<number>;
  readonly u: ArrayLike<number>;
  readonly h: ArrayLike<number>;
  readonly dirX: ArrayLike<number>;
  readonly dirY: ArrayLike<number>;
  readonly dirZ: ArrayLike<number>;
}

export interface ArchRayBatchOutput {
  readonly distanceM: Float64Array;
  readonly sNorm: Float64Array;
  readonly uNorm: Float64Array;
  readonly absSM: Float64Array;
  readonly uM: Float64Array;
  readonly phiRad: Float64Array;
  readonly hit: Uint8Array;
  readonly sectorI?: Int32Array;
  readonly sectorJ?: Int32Array;
}

/**
 * Pure-TS reference for `viewDirection(yaw, pitch)`.
 */
export function viewDirectionTs(yaw: number, pitch: number): [number, number, number] {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return [1, 0, 0];
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
}

/**
 * Unit view direction in the local `(s, u, h)` frame from `(yaw, pitch)` in radians.
 * Convention matches `@arcward/core` and `@arcward/sim`: yaw 0 = +s, +pi/2 = +u; pitch up positive.
 */
export function viewDirection(yaw: number, pitch: number): [number, number, number] {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return [1, 0, 0];
  if (Math.abs(yaw) < CODY_WAITE_ANGLE_LIMIT && Math.abs(pitch) < CODY_WAITE_ANGLE_LIMIT) {
    const rt = getArchWasmRuntime();
    if (rt) {
      rt.exports.viewDirection(yaw, pitch);
      return [rt.out0[0] ?? 1, rt.out1[0] ?? 0, rt.out2[0] ?? 0];
    }
  }
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
}

/**
 * Computes unit view directions for `count` `(yaw, pitch)` pairs into caller-provided typed arrays.
 */
export function viewDirectionBatch(
  yaws: ArrayLike<number>,
  pitches: ArrayLike<number>,
  count: number,
  out: ViewDirectionBatchOutput,
): number {
  const n = Math.min(Math.max(0, count | 0), yaws.length, pitches.length);
  if (n <= 0) return 0;
  const rt = getArchWasmRuntime();
  if (rt) {
    const { exports, in0, in1, out0, out1, out2 } = rt;
    for (let base = 0; base < n; base += ARCH_WASM_MAX_BATCH) {
      const chunk = Math.min(ARCH_WASM_MAX_BATCH, n - base);
      let allInCodyWaiteRange = true;
      for (let i = 0; i < chunk; i++) {
        const yaw = yaws[base + i] ?? Number.NaN;
        const pitch = pitches[base + i] ?? Number.NaN;
        if (
          (Number.isFinite(yaw) && Math.abs(yaw) >= CODY_WAITE_ANGLE_LIMIT) ||
          (Number.isFinite(pitch) && Math.abs(pitch) >= CODY_WAITE_ANGLE_LIMIT)
        ) {
          allInCodyWaiteRange = false;
        }
        in0[i] = yaw;
        in1[i] = pitch;
      }
      if (allInCodyWaiteRange) {
        exports.viewDirectionBatch(chunk);
        out.dirX.set(out0.subarray(0, chunk), base);
        out.dirY.set(out1.subarray(0, chunk), base);
        out.dirZ.set(out2.subarray(0, chunk), base);
      } else {
        for (let i = 0; i < chunk; i++) {
          const [dx, dy, dz] = viewDirectionTs(in0[i] ?? Number.NaN, in1[i] ?? Number.NaN);
          out.dirX[base + i] = dx;
          out.dirY[base + i] = dy;
          out.dirZ[base + i] = dz;
        }
      }
    }
    return n;
  }

  for (let i = 0; i < n; i++) {
    const [dx, dy, dz] = viewDirectionTs(yaws[i] ?? Number.NaN, pitches[i] ?? Number.NaN);
    out.dirX[i] = dx;
    out.dirY[i] = dy;
    out.dirZ[i] = dz;
  }
  return n;
}

/**
 * Pure-TS reference for `intersectRingArch`.
 */
export function intersectRingArchTs(
  spec: RingSpec,
  pos: RingPos,
  dir: readonly [number, number, number],
  minDistM = 1e-3,
): ArchHit | null {
  if (!spec || typeof spec !== 'object' || !pos || typeof pos !== 'object' || !dir) {
    return null;
  }
  const R = spec.radiusM;
  const W = spec.widthM;
  const C = spec.circumferenceM;
  if (
    !Number.isFinite(R) ||
    !Number.isFinite(W) ||
    !Number.isFinite(C) ||
    R <= 0 ||
    W <= 0 ||
    C <= 0 ||
    !Number.isFinite(minDistM)
  ) {
    return null;
  }
  if (
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return null;
  }

  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(len) || len === 0) return null;
  const dx = dir[0] / len;
  const dy = dir[1] / len;
  const dz = dir[2] / len;

  // Cylinder in (x, z) has centre (0, r_c) with r_c = R - h and radius R:
  //   (t*dx)^2 + (t*dz - r_c)^2 = R^2
  //   a*t^2 - 2*q*t + c = 0
  // where a = dx^2 + dz^2, q = r_c * dz, c = r_c^2 - R^2 = h * (h - 2*R).
  const a = dx * dx + dz * dz;
  if (a <= 1e-18) return null;

  const h = pos.h;
  const rc = R - h;
  const q = rc * dz;
  const c = h * (h - 2 * R);
  const disc = q * q - a * c;
  if (!Number.isFinite(disc) || disc < 0) return null;

  const s = Math.sqrt(disc);
  // Cancellation-free quadratic roots ordered tNear <= tFar.
  let tNear: number;
  let tFar: number;
  if (q >= 0) {
    const sum = q + s;
    tFar = sum > 0 ? sum / a : 0;
    tNear = sum > 0 ? c / sum : 0;
  } else {
    const diff = q - s;
    tNear = diff < 0 ? diff / a : 0;
    tFar = diff < 0 ? c / diff : 0;
  }

  const halfW = W * 0.5;
  const tiles = C / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return null;
  const rawNorm0 = (pos.ts0 + pos.s / TILE_BASE_M) / tiles;
  const sNorm0 = Number.isFinite(rawNorm0)
    ? floorMod(rawNorm0, 1)
    : floorMod((floorMod(pos.ts0, tiles) + floorMod(pos.s, C) / TILE_BASE_M) / tiles, 1);
  if (!Number.isFinite(sNorm0)) return null;

  const tryRoot = (t: number): ArchHit | null => {
    if (!Number.isFinite(t) || t <= minDistM) return null;
    const uM = pos.u + t * dy;
    if (!Number.isFinite(uM) || Math.abs(uM) > halfW) return null;
    const xHit = t * dx;
    const zFromAxis = rc - t * dz;
    const phiRad = Math.atan2(xHit, zFromAxis);
    const rawSNorm = floorMod(sNorm0 + phiRad / TWO_PI, 1);
    const sNorm = rawSNorm >= 1 ? 0 : rawSNorm;
    if (!Number.isFinite(sNorm)) return null;
    return {
      distanceM: t,
      sNorm,
      uNorm: uM / halfW,
      absSM: sNorm * C,
      uM,
      phiRad,
    };
  };

  return tryRoot(tNear) ?? tryRoot(tFar);
}

/**
 * Intersects a ray from `pos` in local `(s, u, h)` direction `dir` with the ring's inner
 * cylinder (`radiusM`, band `u in [-widthM/2, widthM/2]`).
 *
 * Returns the nearest positive hit on the cylinder band, or `null` if the ray misses into
 * open space. For a point at angular offset `phi` on the arch from `h = 0`, elevation is
 * `phi / 2` and `distanceM === 2 * radiusM * sin(|phi| / 2)` (design 01).
 */
export function intersectRingArch(
  spec: RingSpec,
  pos: RingPos,
  dir: readonly [number, number, number],
  minDistM = 1e-3,
): ArchHit | null {
  if (!spec || typeof spec !== 'object' || !pos || typeof pos !== 'object' || !dir) {
    return null;
  }
  const rt = getArchWasmRuntime();
  if (rt) {
    const hit = rt.exports.intersectRingArch(
      spec.radiusM,
      spec.widthM,
      spec.circumferenceM,
      pos.ts0,
      pos.s,
      pos.u,
      pos.h,
      dir[0],
      dir[1],
      dir[2],
      minDistM,
    );
    if (!hit) return null;
    return {
      distanceM: rt.out0[0] ?? 0,
      sNorm: rt.out1[0] ?? 0,
      uNorm: rt.out2[0] ?? 0,
      absSM: rt.out3[0] ?? 0,
      uM: rt.out4[0] ?? 0,
      phiRad: rt.out5[0] ?? 0,
    };
  }
  return intersectRingArchTs(spec, pos, dir, minDistM);
}

function resolveSectorBounds(spec: RingSpec): {
  size: number;
  alongCount: number;
  maxAbsJ: number;
} | null {
  if (
    !spec ||
    typeof spec !== 'object' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return null;
  }
  const size = sectorSizeM(spec);
  if (!Number.isFinite(size) || size <= 0) return null;
  const alongCount = Math.max(1, Math.min(Math.ceil(spec.circumferenceM / size), SECTOR_I_LIMIT));
  const maxAbsJ = Math.min(
    Math.max(0, Math.ceil(spec.widthM / (2 * size) + 0.5) - 1),
    SECTOR_J_LIMIT - 1,
  );
  return { size, alongCount, maxAbsJ };
}

/**
 * Evaluates a batch of `(pos, dir)` rays against the ring's inner cylinder in chunks up to 512.
 * Returns the number of rays that hit the ring arch.
 */
export function intersectRingArchBatch(
  spec: RingSpec,
  rays: ArchRayBatchInput,
  count: number,
  out: ArchRayBatchOutput,
  minDistM = 1e-3,
): number {
  const n = Math.min(
    Math.max(0, count | 0),
    rays.ts0.length,
    rays.s.length,
    rays.u.length,
    rays.h.length,
    rays.dirX.length,
    rays.dirY.length,
    rays.dirZ.length,
  );
  if (n <= 0) return 0;
  if (!spec || typeof spec !== 'object') {
    out.hit.fill(0, 0, n);
    return 0;
  }

  const sectorBounds = out.sectorI && out.sectorJ ? resolveSectorBounds(spec) : null;
  const halfW = spec.widthM * 0.5;
  const rt = getArchWasmRuntime();
  if (rt) {
    const {
      exports,
      in0,
      in1,
      in2,
      in3,
      in4,
      in5,
      in6,
      out0,
      out1,
      out2,
      out3,
      out4,
      out5,
      outHit,
    } = rt;
    let totalHits = 0;
    for (let base = 0; base < n; base += ARCH_WASM_MAX_BATCH) {
      const chunk = Math.min(ARCH_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        const idx = base + i;
        in0[i] = rays.dirX[idx] ?? Number.NaN;
        in1[i] = rays.dirY[idx] ?? Number.NaN;
        in2[i] = rays.dirZ[idx] ?? Number.NaN;
        in3[i] = rays.ts0[idx] ?? Number.NaN;
        in4[i] = rays.s[idx] ?? Number.NaN;
        in5[i] = rays.u[idx] ?? Number.NaN;
        in6[i] = rays.h[idx] ?? Number.NaN;
      }
      totalHits += exports.intersectRingArchBatch(
        chunk,
        spec.radiusM,
        spec.widthM,
        spec.circumferenceM,
        minDistM,
      );
      out.distanceM.set(out0.subarray(0, chunk), base);
      out.sNorm.set(out1.subarray(0, chunk), base);
      out.uNorm.set(out2.subarray(0, chunk), base);
      out.absSM.set(out3.subarray(0, chunk), base);
      out.uM.set(out4.subarray(0, chunk), base);
      out.phiRad.set(out5.subarray(0, chunk), base);
      out.hit.set(outHit.subarray(0, chunk), base);
      if (sectorBounds && out.sectorI && out.sectorJ) {
        for (let i = 0; i < chunk; i++) {
          const idx = base + i;
          if (!outHit[i]) continue;
          const along = out3[i] ?? 0;
          const clampedAlong = along >= spec.circumferenceM ? 0 : along;
          const uClamped = Math.min(Math.max(out4[i] ?? 0, -halfW), halfW);
          const si = Math.max(
            0,
            Math.min(Math.floor(clampedAlong / sectorBounds.size), sectorBounds.alongCount - 1),
          );
          const sj = Math.min(
            Math.max(Math.floor(uClamped / sectorBounds.size + 0.5), -sectorBounds.maxAbsJ),
            sectorBounds.maxAbsJ,
          );
          out.sectorI[idx] = si;
          out.sectorJ[idx] = sj;
        }
      }
    }
    return totalHits;
  }

  let totalHits = 0;
  const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const dirScratch: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    posScratch.ts0 = rays.ts0[i] ?? Number.NaN;
    posScratch.s = rays.s[i] ?? Number.NaN;
    posScratch.u = rays.u[i] ?? Number.NaN;
    posScratch.h = rays.h[i] ?? Number.NaN;
    dirScratch[0] = rays.dirX[i] ?? Number.NaN;
    dirScratch[1] = rays.dirY[i] ?? Number.NaN;
    dirScratch[2] = rays.dirZ[i] ?? Number.NaN;
    const hit = intersectRingArchTs(spec, posScratch, dirScratch, minDistM);
    if (!hit) {
      out.hit[i] = 0;
      continue;
    }
    out.hit[i] = 1;
    out.distanceM[i] = hit.distanceM;
    out.sNorm[i] = hit.sNorm;
    out.uNorm[i] = hit.uNorm;
    out.absSM[i] = hit.absSM;
    out.uM[i] = hit.uM;
    out.phiRad[i] = hit.phiRad;
    if (sectorBounds && out.sectorI && out.sectorJ) {
      const { i: si, j: sj } = sectorCoordsAtTs(spec, hit.absSM, hit.uM);
      out.sectorI[i] = si;
      out.sectorJ[i] = sj;
    }
    totalHits++;
  }
  return totalHits;
}

/**
 * Single-pass camera arch-ray sweep across `count` `(yaw, pitch)` pairs from a fixed `pos`.
 * Computes `viewDirection -> intersectRingArch` (and sector `(i, j)` if `out.sectorI && out.sectorJ`
 * are provided) inside linear memory. Returns the number of hits.
 */
export function sweepArchYawPitchBatch(
  spec: RingSpec,
  pos: RingPos,
  yaws: ArrayLike<number>,
  pitches: ArrayLike<number>,
  count: number,
  out: ArchRayBatchOutput,
  minDistM = 1e-3,
): number {
  const n = Math.min(Math.max(0, count | 0), yaws.length, pitches.length);
  if (n <= 0) return 0;
  if (!spec || typeof spec !== 'object' || !pos || typeof pos !== 'object') {
    out.hit.fill(0, 0, n);
    return 0;
  }

  const sectorBounds = out.sectorI && out.sectorJ ? resolveSectorBounds(spec) : null;
  const rt = getArchWasmRuntime();
  if (rt) {
    const { exports, in0, in1, out0, out1, out2, out3, out4, out5, outI, outJ, outHit } = rt;
    let totalHits = 0;
    const sSize = sectorBounds ? sectorBounds.size : 0;
    const alongCount = sectorBounds ? sectorBounds.alongCount : 1;
    const maxAbsJ = sectorBounds ? sectorBounds.maxAbsJ : 0;
    for (let base = 0; base < n; base += ARCH_WASM_MAX_BATCH) {
      const chunk = Math.min(ARCH_WASM_MAX_BATCH, n - base);
      let allInCodyWaiteRange = true;
      for (let i = 0; i < chunk; i++) {
        const yaw = yaws[base + i] ?? Number.NaN;
        const pitch = pitches[base + i] ?? Number.NaN;
        if (
          (Number.isFinite(yaw) && Math.abs(yaw) >= CODY_WAITE_ANGLE_LIMIT) ||
          (Number.isFinite(pitch) && Math.abs(pitch) >= CODY_WAITE_ANGLE_LIMIT)
        ) {
          allInCodyWaiteRange = false;
        }
        in0[i] = yaw;
        in1[i] = pitch;
      }
      if (allInCodyWaiteRange) {
        totalHits += exports.sweepArchYawPitchBatch(
          chunk,
          spec.radiusM,
          spec.widthM,
          spec.circumferenceM,
          pos.ts0,
          pos.s,
          pos.u,
          pos.h,
          minDistM,
          sSize,
          alongCount,
          maxAbsJ,
        );
        out.distanceM.set(out0.subarray(0, chunk), base);
        out.sNorm.set(out1.subarray(0, chunk), base);
        out.uNorm.set(out2.subarray(0, chunk), base);
        out.absSM.set(out3.subarray(0, chunk), base);
        out.uM.set(out4.subarray(0, chunk), base);
        out.phiRad.set(out5.subarray(0, chunk), base);
        out.hit.set(outHit.subarray(0, chunk), base);
        if (sectorBounds && out.sectorI && out.sectorJ) {
          out.sectorI.set(outI.subarray(0, chunk), base);
          out.sectorJ.set(outJ.subarray(0, chunk), base);
        }
      } else {
        for (let i = 0; i < chunk; i++) {
          const idx = base + i;
          const dir = viewDirectionTs(in0[i] ?? Number.NaN, in1[i] ?? Number.NaN);
          const hit = intersectRingArchTs(spec, pos, dir, minDistM);
          if (!hit) {
            out.hit[idx] = 0;
            continue;
          }
          out.hit[idx] = 1;
          out.distanceM[idx] = hit.distanceM;
          out.sNorm[idx] = hit.sNorm;
          out.uNorm[idx] = hit.uNorm;
          out.absSM[idx] = hit.absSM;
          out.uM[idx] = hit.uM;
          out.phiRad[idx] = hit.phiRad;
          if (sectorBounds && out.sectorI && out.sectorJ) {
            const { i: si, j: sj } = sectorCoordsAtTs(spec, hit.absSM, hit.uM);
            out.sectorI[idx] = si;
            out.sectorJ[idx] = sj;
          }
          totalHits++;
        }
      }
    }
    return totalHits;
  }

  let totalHits = 0;
  for (let i = 0; i < n; i++) {
    const dir = viewDirectionTs(yaws[i] ?? Number.NaN, pitches[i] ?? Number.NaN);
    const hit = intersectRingArchTs(spec, pos, dir, minDistM);
    if (!hit) {
      out.hit[i] = 0;
      continue;
    }
    out.hit[i] = 1;
    out.distanceM[i] = hit.distanceM;
    out.sNorm[i] = hit.sNorm;
    out.uNorm[i] = hit.uNorm;
    out.absSM[i] = hit.absSM;
    out.uM[i] = hit.uM;
    out.phiRad[i] = hit.phiRad;
    if (sectorBounds && out.sectorI && out.sectorJ) {
      const { i: si, j: sj } = sectorCoordsAtTs(spec, hit.absSM, hit.uM);
      out.sectorI[i] = si;
      out.sectorJ[i] = sj;
    }
    totalHits++;
  }
  return totalHits;
}

/**
 * Pure-TS reference for `sectorCoordsAt`.
 */
export function sectorCoordsAtTs(
  spec: RingSpec,
  absSM: number,
  uM: number,
): { i: number; j: number } {
  const bounds = resolveSectorBounds(spec);
  if (!bounds) return { i: 0, j: 0 };
  const safeAbsS = Number.isFinite(absSM) ? absSM : 0;
  const safeU = Number.isFinite(uM) ? uM : 0;
  const along = floorMod(safeAbsS, spec.circumferenceM);
  const u = Math.min(Math.max(safeU, -spec.widthM * 0.5), spec.widthM * 0.5);
  const i = Math.max(0, Math.min(Math.floor(along / bounds.size), bounds.alongCount - 1));
  const j = Math.min(Math.max(Math.floor(u / bounds.size + 0.5), -bounds.maxAbsJ), bounds.maxAbsJ);
  return { i: i === 0 ? 0 : i, j: j === 0 ? 0 : j };
}

/**
 * Computes the sector grid coordinates `(i, j)` at `(absSM, uM)` using the accepted sector grid
 * geometry (`docs/decisions/2026-12-08-sector-grid-geometry.md`, matching `apps/web/src/world.ts`).
 */
export function sectorCoordsAt(
  spec: RingSpec,
  absSM: number,
  uM: number,
): { i: number; j: number } {
  return sectorCoordsAtTs(spec, absSM, uM);
}

/**
 * Encodes the sector name at `(absSM, uM)` using the accepted sector grid geometry
 * (`docs/decisions/2026-12-08-sector-grid-geometry.md`, matching `apps/web/src/world.ts`).
 */
export function sectorNameAt(spec: RingSpec, absSM: number, uM: number): string {
  const { i, j } = sectorCoordsAt(spec, absSM, uM);
  return encodeSector(i, j);
}
