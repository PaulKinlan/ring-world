// Pure ray-targeting, arch cylinder intersection, and safe landing math for `?flags=quick-jump` (#169).
import {
  floorMod,
  fromAbsS,
  type MaterialId,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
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
/** Conservative seam margin (fraction of one Option B pair) around recessed glass bays. */
export const QUICK_JUMP_OPTION_B_SEAM_MARGIN = 0.04;

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`,
 * capped at `12` pairs). Returns `0` on open rings and explicit Option A (`bands < 2`).
 */
export function resolveQuickJumpOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const raw = Math.floor(spec.bands);
    if (raw < 2) return 0;
    return raw % 2 === 0 ? Math.min(12, Math.floor(raw / 2)) : Math.min(12, raw);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)` avoiding `ts0` overflow. */
export function wrapQuickJumpAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const w = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

/** True when `pos` lies inside (or within seam margin of) an O'Neill Option B glass window strip. */
export function isQuickJumpPosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  margin = QUICK_JUMP_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveQuickJumpOptionBPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapQuickJumpAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

/**
 * Snaps an O'Neill Option B glass-bay arrival onto the nearest solid Land Strip center so
 * walk-mode teleports never drop players onto recessed transparent skylight bays.
 */
export function snapQuickJumpPosToLandStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: RingPos,
): RingPos {
  if (!isQuickJumpPosOnOptionBWindow(spec, pos) || !spec) return pos;
  const pairs = resolveQuickJumpOptionBPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return pos;
  const sAbs = wrapQuickJumpAbsS(pos, C);
  const scaled = (sAbs / C) * pairs;
  const pairIdx = Math.floor(scaled) % pairs;
  const pairPhase = scaled - Math.floor(scaled);
  // Nearest land-strip center: same pair center (0.25) if before 0.75, else next pair center.
  const targetPair = pairPhase >= 0.75 ? (pairIdx + 1) % pairs : pairIdx;
  const targetAbsS = ((targetPair + 0.25) / pairs) * C;
  return fromAbsS(targetAbsS, C, pos.u, pos.h);
}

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
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeFov = Number.isFinite(fovRad) ? fovRad : Math.PI / 3;
  const safeNdcX = Number.isFinite(ndcX) ? ndcX : 0;
  const safeNdcY = Number.isFinite(ndcY) ? ndcY : 0;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;

  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;

  const rx = -sy;
  const ry = cy;

  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const clampedFov = Math.min(Math.PI - 0.05, Math.max(0.05, safeFov));
  const halfH = Math.tan(clampedFov * 0.5);
  const halfW = halfH * Math.max(0.1, safeAspect);

  const dx = fx + rx * (safeNdcX * halfW) + ux * (safeNdcY * halfH);
  const dy = fy + ry * (safeNdcX * halfW) + uy * (safeNdcY * halfH);
  const dz = fz + uz * (safeNdcY * halfH);
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len) || !(len > 0)) return [fx, fy, fz];
  return [dx / len, dy / len, dz / len];
}

/** Returns true when every coordinate in `pos` is finite. */
export function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Returns true when a `RingSpec` has strictly positive finite geometric dimensions. */
export function isValidRingDimensions(spec: RingSpec | null | undefined): spec is RingSpec {
  return (
    spec != null &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
  );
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
  if (
    !isValidRingDimensions(spec) ||
    !isFiniteRingPos(pos) ||
    !Array.isArray(dir) ||
    dir.length < 3
  ) {
    return null;
  }
  const R = spec.radiusM;
  const W = spec.widthM;
  const C = spec.circumferenceM;
  const safeMinDistM = Number.isFinite(minDistM) && minDistM >= 0 ? minDistM : 1e-3;

  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(len) || len === 0) return null;
  const dx = dir[0] / len;
  const dy = dir[1] / len;
  const dz = dir[2] / len;

  const a = dx * dx + dz * dz;
  if (!Number.isFinite(a) || a <= 1e-18) return null;

  const rc = R - pos.h;
  const q = rc * dz;
  const c = pos.h * (pos.h - 2 * R);
  const disc = q * q - a * c;
  if (!Number.isFinite(disc) || disc < 0) return null;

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
  if (!Number.isFinite(tiles) || !(tiles > 0)) return null;
  // Reduce `ts0` modulo `tiles` before adding sub-tile `s / TILE_BASE_M` to keep large-`ts0` precision.
  const sNorm0 = floorMod(
    (floorMod(pos.ts0, tiles) + floorMod(pos.s / TILE_BASE_M, tiles)) / tiles,
    1,
  );

  const tryRoot = (t: number): ArchCylinderHit | null => {
    if (!Number.isFinite(t) || t <= safeMinDistM) return null;
    const uM = pos.u + t * dy;
    if (!Number.isFinite(uM) || Math.abs(uM) > halfW) return null;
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
  const raw = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM * 0.01 : 2_000;
  return Math.max(2_000, Math.min(50_000, raw));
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
  if (!isValidRingDimensions(spec) || !isFiniteRingPos(pos) || !Array.isArray(dir)) {
    return { kind: 'sky' };
  }
  const rayLen = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(rayLen) || !(rayLen > 0)) {
    return { kind: 'sky' };
  }
  const unitDir: readonly [number, number, number] = [
    dir[0] / rayLen,
    dir[1] / rayLen,
    dir[2] / rayLen,
  ];
  const safeMaxGroundM =
    Number.isFinite(maxGroundM) && maxGroundM > 0 ? maxGroundM : maxGroundJumpRangeM(spec);

  const groundHit = raycastGround(ctx, pos, unitDir, safeMaxGroundM);
  if (groundHit.hit && Number.isFinite(groundHit.distM) && isFiniteRingPos(groundHit.pos)) {
    const { sector } = sectorOf(spec, groundHit.pos);
    return {
      kind: 'ground',
      distanceM: groundHit.distM,
      pos: groundHit.pos,
      sector,
      materialId: groundHit.material,
    };
  }

  const archHit = intersectArchCylinder(spec, pos, unitDir);
  if (archHit && Number.isFinite(archHit.distanceM) && isFiniteRingPos(archHit.pos)) {
    const coarse = sampleCoarse(ctx, archHit.sNorm, archHit.uNorm);
    const landedPos: RingPos = {
      ...archHit.pos,
      h: Number.isFinite(coarse.heightM) ? coarse.heightM : 0,
    };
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
  const yaw = Number.isFinite(viewerYaw) ? viewerYaw : 0;
  const rawTargetPos = isFiniteRingPos(target.pos)
    ? target.pos
    : { ts0: 0, s: 0, u: 0, h: ARCH_ARRIVAL_ALT_M };
  const safeTargetPos =
    target.kind === 'ground' ? snapQuickJumpPosToLandStrip(spec, rawTargetPos) : rawTargetPos;
  const safeWaterM = Number.isFinite(ctx.waterLevelM) ? ctx.waterLevelM : 0;
  if (!isValidRingDimensions(spec)) {
    const pitch = target.kind === 'arch' ? ARCH_ARRIVAL_PITCH_RAD : GROUND_ARRIVAL_PITCH_RAD;
    return {
      pos: safeTargetPos,
      look: [yaw, pitch],
      mode: target.kind === 'arch' ? 'fly' : 'walk',
      exact: false,
    };
  }
  const ground = groundFor(ctx);
  const placed = resolvePlacement(ground, safeTargetPos, {
    circumferenceM: spec.circumferenceM,
    widthM: spec.widthM,
    waterLevelM: safeWaterM,
  });
  const rawBasePos = isFiniteRingPos(placed.pos) ? placed.pos : safeTargetPos;
  const basePos =
    target.kind === 'ground' ? snapQuickJumpPosToLandStrip(spec, rawBasePos) : rawBasePos;
  if (target.kind === 'arch') {
    return {
      pos: { ...basePos, h: basePos.h + ARCH_ARRIVAL_ALT_M },
      look: [yaw, ARCH_ARRIVAL_PITCH_RAD],
      mode: 'fly',
      exact: placed.exact,
    };
  }
  if (placed.mode === 'fly') {
    return {
      pos: basePos,
      look: [yaw, GROUND_ARRIVAL_PITCH_RAD],
      mode: 'fly',
      exact: placed.exact,
    };
  }
  return {
    pos: { ...basePos, h: basePos.h + EYE_HEIGHT_M },
    look: [yaw, GROUND_ARRIVAL_PITCH_RAD],
    mode: 'walk',
    exact: placed.exact,
  };
}

/** Compact distance string matching `@arcward/ui`'s m / km / million km scale. */
export function formatJumpDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM <= 0) return '0 m';
  const m = distanceM;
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
  const mat =
    Number.isFinite(target.materialId) && Object.hasOwn(MATERIAL_NAMES, target.materialId)
      ? (MATERIAL_NAMES[target.materialId] ?? `Material #${target.materialId}`)
      : Number.isFinite(target.materialId)
        ? `Material #${target.materialId}`
        : 'Terrain';
  const sector = target.sector || 'unknown-sector';
  const dist = formatJumpDistance(target.distanceM);
  if (target.kind === 'arch') {
    return `Jump across arch · ${sector} · ${mat} · ${dist}`;
  }
  return `Jump to ${sector} · ${mat} · ${dist}`;
}
