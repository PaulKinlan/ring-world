// Exact float64 ray-to-ring-cylinder intersection and sector lookup for the survey pointer (20, 01).
//
// Works in the camera's local orthonormal frame (x = +s spinward, y = +u across, z = +h up
// toward the ring axis), avoiding catastrophic cancellation on great rings (R ~ 1.53e11 m)
// by writing c = h * (h - 2R) and using Vieta's formula for the positive root (21 rule 5).
import { encodeSector, SECTOR_I_LIMIT, SECTOR_J_LIMIT } from '@arcward/address';
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { sectorSizeM } from '@arcward/ringspec';

const TWO_PI = Math.PI * 2;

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

/**
 * Unit view direction in the local `(s, u, h)` frame from `(yaw, pitch)` in radians.
 * Convention matches `@arcward/core` and `@arcward/sim`: yaw 0 = +s, +pi/2 = +u; pitch up positive.
 * Non-finite angles fall back safely to `[1, 0, 0]`.
 */
export function viewDirection(yaw: number, pitch: number): [number, number, number] {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return [1, 0, 0];
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
}

/**
 * Overflow-safe normalised position `[0, 1)` along the ring, reducing `pos.ts0` modulo
 * `circumferenceM / TILE_BASE_M` before scaling so extreme `ts0` values never overflow float64.
 */
export function sNormAtPos(pos: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const ts0Mod = Number.isFinite(pos.ts0) ? floorMod(pos.ts0, tiles) : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = floorMod((ts0Mod + s / TILE_BASE_M) / tiles, 1);
  if (!Number.isFinite(raw)) return 0;
  return raw >= 1 ? 0 : raw;
}

/** Overflow-safe wrapped ring coordinate in `[0, circumferenceM)`. */
export function wrappedAbsS(pos: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  return sNormAtPos(pos, circumferenceM) * circumferenceM;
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
  if (disc < 0) return null;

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
  const sNorm0 = sNormAtPos(pos, C);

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
 * Computes the sector grid coordinates `(i, j)` at `(absSM, uM)` using the accepted sector grid
 * geometry (`docs/decisions/2026-12-08-sector-grid-geometry.md`, matching `apps/web/src/world.ts`).
 */
export function sectorCoordsAt(
  spec: RingSpec,
  absSM: number,
  uM: number,
): { i: number; j: number } {
  if (
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return { i: 0, j: 0 };
  }
  const size = sectorSizeM(spec);
  if (!Number.isFinite(size) || size <= 0) return { i: 0, j: 0 };
  const alongCount = Math.min(Math.ceil(spec.circumferenceM / size), SECTOR_I_LIMIT);
  const maxAbsJ = Math.min(
    Math.max(0, Math.ceil(spec.widthM / (2 * size) + 0.5) - 1),
    SECTOR_J_LIMIT - 1,
  );
  const safeAbsS = Number.isFinite(absSM) ? absSM : 0;
  const safeU = Number.isFinite(uM) ? uM : 0;
  const along = floorMod(safeAbsS, spec.circumferenceM);
  const u = Math.min(Math.max(safeU, -spec.widthM * 0.5), spec.widthM * 0.5);
  const i = Math.min(Math.floor(along / size), alongCount - 1);
  const j = Math.min(Math.max(Math.floor(u / size + 0.5), -maxAbsJ), maxAbsJ);
  return { i: i === 0 ? 0 : i, j: j === 0 ? 0 : j };
}

/**
 * Encodes the sector name at `(absSM, uM)` using the accepted sector grid geometry
 * (`docs/decisions/2026-12-08-sector-grid-geometry.md`, matching `apps/web/src/world.ts`).
 */
export function sectorNameAt(spec: RingSpec, absSM: number, uM: number): string {
  const { i, j } = sectorCoordsAt(spec, absSM, uM);
  return encodeSector(i, j);
}
