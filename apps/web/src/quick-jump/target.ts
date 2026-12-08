// Pure ray-targeting, arch cylinder intersection, and safe landing math for `?flags=quick-jump` (#169).
import { floorMod, type MaterialId, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { EYE_HEIGHT_M, resolvePlacement } from '@arcward/sim';
import { groundFor, type RingContext, raycastGround, sampleCoarse } from '@arcward/worldgen';
import { sectorOf } from '../world.ts';

const TWO_PI = Math.PI * 2;

/** Default altitude above safe ground when arriving via an arch jump, metres (#169). */
export const ARCH_ARRIVAL_ALT_M = 80;
/** Gentle downward viewing pitch on arch arrival so the vista opens wide, radians (~-10°). */
export const ARCH_ARRIVAL_PITCH_RAD = -0.18;
/** Slight downward viewing pitch on ground jump arrival, radians (~-5°). */
export const GROUND_ARRIVAL_PITCH_RAD = -0.08;

const MATERIAL_NAMES: Readonly<Record<number, string>> = {
  0: 'Water',
  1: 'Sand',
  2: 'Grass',
  3: 'Rock',
  4: 'Snow',
  5: 'Foundation',
};

export type QuickJumpTarget =
  | {
      readonly kind: 'ground' | 'arch';
      readonly distanceM: number;
      readonly pos: RingPos;
      readonly sector: string;
      readonly materialId: MaterialId;
    }
  | { readonly kind: 'sky' };

export interface QuickJumpLanding {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: 'walk' | 'fly';
  readonly exact: boolean;
}

export interface ArchCylinderHit {
  readonly distanceM: number;
  readonly pos: RingPos;
  readonly phiRad: number;
  readonly sNorm: number;
  readonly uNorm: number;
}

/**
 * Computes a unit ray direction in the local `(s, u, h)` camera frame from camera orientation
 * `(yaw, pitch)`, vertical field of view `fovRad`, aspect ratio `width / height`, and
 * normalised device coordinates `ndcX ∈ [-1, 1]` (left→right), `ndcY ∈ [-1, 1]` (bottom→top).
 *
 * Matches the orthonormal camera basis of `packages/render/src/frame/camera.ts`:
 * `yaw = 0` looks along `+s` (spinward), `+pi/2` looks along `+u` (across), `+pitch` up (`+h`).
 */
export function pointerRayDir(
  yaw: number,
  pitch: number,
  fovRad: number,
  ndcX: number,
  ndcY: number,
  aspect: number,
): [number, number, number] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;

  const rx = -sy;
  const ry = cy;

  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const clampedFov = Math.min(Math.PI - 0.05, Math.max(0.05, fovRad));
  const halfH = Math.tan(clampedFov * 0.5);
  const halfW = halfH * Math.max(0.1, aspect);

  const dx = fx + rx * (ndcX * halfW) + ux * (ndcY * halfH);
  const dy = fy + ry * (ndcX * halfW) + uy * (ndcY * halfH);
  const dz = fz + uz * (ndcY * halfH);
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 0)) return [fx, fy, fz];
  return [dx / len, dy / len, dz / len];
}

/**
 * Cancellation-free float64 ray-to-ring-cylinder intersection (matching `packages/sim/src/survey/arch.ts`).
 * Returns the nearest positive hit inside the ring band `|u| <= widthM / 2`, or `null` if the
 * ray escapes into open space.
 */
export function intersectArchCylinder(
  spec: RingSpec,
  pos: RingPos,
  dir: readonly [number, number, number],
  minDistM = 1e-3,
): ArchCylinderHit | null {
  const R = spec.radiusM;
  const W = spec.widthM;
  const C = spec.circumferenceM;
  if (!(R > 0) || !(W > 0) || !(C > 0)) return null;

  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(len) || len === 0) return null;
  const dx = dir[0] / len;
  const dy = dir[1] / len;
  const dz = dir[2] / len;

  const a = dx * dx + dz * dz;
  if (a <= 1e-18) return null;

  const rc = R - pos.h;
  const q = rc * dz;
  const c = pos.h * (pos.h - 2 * R);
  const disc = q * q - a * c;
  if (disc < 0) return null;

  const s = Math.sqrt(disc);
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
  const sNorm0 = floorMod((pos.ts0 + pos.s / TILE_BASE_M) / tiles, 1);

  const tryRoot = (t: number): ArchCylinderHit | null => {
    if (!Number.isFinite(t) || t <= minDistM) return null;
    const uM = pos.u + t * dy;
    if (Math.abs(uM) > halfW) return null;
    const xHit = t * dx;
    const zFromAxis = rc - t * dz;
    const phiRad = Math.atan2(xHit, zFromAxis);
    const rawSNorm = floorMod(sNorm0 + phiRad / TWO_PI, 1);
    const sNorm = rawSNorm >= 1 ? 0 : rawSNorm;
    const totalTiles = floorMod(sNorm * tiles, tiles);
    const ts0 = Math.floor(totalTiles);
    return {
      distanceM: t,
      phiRad,
      sNorm,
      uNorm: uM / halfW,
      pos: {
        ts0,
        s: (totalTiles - ts0) * TILE_BASE_M,
        u: uM,
        h: 0,
      },
    };
  };

  return tryRoot(tNear) ?? tryRoot(tFar);
}

/** Ground raycast reach matching the tangent frame where terrain height-march is accurate. */
export function maxGroundJumpRangeM(spec: RingSpec): number {
  return Math.max(2_000, Math.min(50_000, spec.radiusM * 0.01));
}

/**
 * Resolves a world-space aim ray into a ground terrain hit, a far overhead arch hit, or open sky.
 */
export function resolveQuickJumpTarget(
  spec: RingSpec,
  ctx: RingContext,
  pos: RingPos,
  dir: readonly [number, number, number],
  maxGroundM = maxGroundJumpRangeM(spec),
): QuickJumpTarget {
  const groundHit = raycastGround(ctx, pos, dir, maxGroundM);
  if (groundHit.hit) {
    const { sector } = sectorOf(spec, groundHit.pos);
    return {
      kind: 'ground',
      distanceM: groundHit.distM,
      pos: groundHit.pos,
      sector,
      materialId: groundHit.material,
    };
  }

  const archHit = intersectArchCylinder(spec, pos, dir);
  if (archHit) {
    const coarse = sampleCoarse(ctx, archHit.sNorm, archHit.uNorm);
    const landedPos: RingPos = { ...archHit.pos, h: coarse.heightM };
    const { sector } = sectorOf(spec, landedPos);
    return {
      kind: 'arch',
      distanceM: archHit.distanceM,
      pos: landedPos,
      sector,
      materialId: coarse.material,
    };
  }

  return { kind: 'sky' };
}

/**
 * Turns a resolved ground or arch target into a safe teleport pose via `@arcward/sim`'s
 * `resolvePlacement` so arrivals never land underground, underwater, or inside a cliff.
 */
export function planQuickJumpLanding(
  spec: RingSpec,
  ctx: RingContext,
  target: Extract<QuickJumpTarget, { kind: 'ground' | 'arch' }>,
  viewerYaw: number,
): QuickJumpLanding {
  const ground = groundFor(ctx);
  const placed = resolvePlacement(ground, target.pos, {
    circumferenceM: spec.circumferenceM,
    widthM: spec.widthM,
    waterLevelM: ctx.waterLevelM,
  });
  const yaw = Number.isFinite(viewerYaw) ? viewerYaw : 0;
  if (target.kind === 'arch') {
    return {
      pos: { ...placed.pos, h: placed.pos.h + ARCH_ARRIVAL_ALT_M },
      look: [yaw, ARCH_ARRIVAL_PITCH_RAD],
      mode: 'fly',
      exact: placed.exact,
    };
  }
  if (placed.mode === 'fly') {
    return {
      pos: placed.pos,
      look: [yaw, GROUND_ARRIVAL_PITCH_RAD],
      mode: 'fly',
      exact: placed.exact,
    };
  }
  return {
    pos: { ...placed.pos, h: placed.pos.h + EYE_HEIGHT_M },
    look: [yaw, GROUND_ARRIVAL_PITCH_RAD],
    mode: 'walk',
    exact: placed.exact,
  };
}

/** Compact distance string matching `@arcward/ui`'s m / km / million km scale. */
export function formatJumpDistance(distanceM: number): string {
  const m = Math.max(0, distanceM);
  if (m < 1_000) return `${Math.round(m)} m`;
  if (m < 1_000_000_000) {
    const km = m / 1_000;
    const text =
      km < 100 ? km.toFixed(1).replace(/\.0$/, '') : Math.round(km).toLocaleString('en-US');
    return `${text} km`;
  }
  const mkm = m / 1_000_000_000;
  const text =
    mkm < 100 ? mkm.toFixed(1).replace(/\.0$/, '') : Math.round(mkm).toLocaleString('en-US');
  return `${text} million km`;
}

/** Human-readable HUD badge for the quick-jump reticle. */
export function formatQuickJumpBadge(target: QuickJumpTarget): string {
  if (target.kind === 'sky') {
    return 'Open sky — aim at terrain or the overhead arch';
  }
  const mat = MATERIAL_NAMES[target.materialId] ?? `Material #${target.materialId}`;
  const dist = formatJumpDistance(target.distanceM);
  if (target.kind === 'arch') {
    return `Jump across arch · ${target.sector} · ${mat} · ${dist}`;
  }
  return `Jump to ${target.sector} · ${mat} · ${dist}`;
}
