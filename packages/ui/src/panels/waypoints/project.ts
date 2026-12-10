// Cylindrical float64 ring-coordinate projection for waypoint markers (design 20, task
// `ui-atlas-and-waypoints`). Matches the renderer's local camera frame (`x = +s` spinward,
// `y = +u` across / right when yaw = 0, `z = +h` up toward the ring axis) and avoids
// catastrophic cancellation on great rings (R ~ 1.53e11 m).
import { deltaPosS, floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';

/** Maximum simultaneously rendered waypoint markers (task `ui-atlas-and-waypoints`). */
export const MAX_WAYPOINTS = 16;
/** Screen-edge inset for clamped off-screen markers, in CSS px. */
export const DEFAULT_MARKER_MARGIN_PX = 34;

const TWO_PI = Math.PI * 2;
const MIN_FORWARD_M = 1e-4;
const FAST_TS0_LIMIT = 1e12;

export interface ViewPose {
  readonly pos: RingPos;
  /** Radians; 0 looks along +s, increasing yaw turns right toward +u. */
  readonly yaw: number;
  /** Radians; positive looks up toward the ring axis (+h). */
  readonly pitch: number;
  /** Vertical field of view, radians. */
  readonly fovRad: number;
}

export interface ProjectedMarker {
  /** Horizontal position in viewport CSS px (clamped inside `[margin, width - margin]` off-screen). */
  x: number;
  /** Vertical position in viewport CSS px (clamped inside `[margin, height - margin]` off-screen). */
  y: number;
  /** Straight-line chord distance from the camera to the target in metres. */
  distanceM: number;
  /** True when clamped to the viewport border (outside the frustum or behind the camera). */
  offScreen: boolean;
  /** True when the target lies at or behind the camera image plane. */
  behind: boolean;
  /** Direction angle in degrees pointing toward the target (0 = right, 90 = down, -90 = up). */
  arrowDeg: number;
}

/** Returns an explicit valid circumference, or falls back to `2 * pi * radiusM`. */
export function ringCircumferenceM(radiusM: number, circumferenceM?: number): number {
  if (circumferenceM !== undefined && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    return circumferenceM;
  }
  return Number.isFinite(radiusM) && radiusM > 0 ? TWO_PI * radiusM : 0;
}

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as unknown as Record<string, unknown>;
  return (
    Object.hasOwn(p, 'ts0') &&
    Object.hasOwn(p, 's') &&
    Object.hasOwn(p, 'u') &&
    Object.hasOwn(p, 'h') &&
    typeof p.ts0 === 'number' &&
    typeof p.s === 'number' &&
    typeof p.u === 'number' &&
    typeof p.h === 'number' &&
    Number.isFinite(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h)
  );
}

/**
 * Overflow-safe wrapped `s` delta between two `RingPos` values. Uses exact `deltaPosS` on
 * canonical quantised rings within safe float64 tile-index range, falling back cleanly when
 * `C` is non-quantised or `|ts0|` would overflow `ts0 * TILE_BASE_M`.
 */
function safeDeltaPosS(from: RingPos, to: RingPos, C: number): number {
  if (Math.abs(from.ts0) < FAST_TS0_LIMIT && Math.abs(to.ts0) < FAST_TS0_LIMIT) {
    try {
      const fast = deltaPosS(from, to, C);
      if (Number.isFinite(fast)) return fast;
    } catch {
      // Non-quantised circumference: fall back to modular tile wrap below.
    }
  }
  const tiles = C / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return Number.NaN;
  const aTile = floorMod(from.ts0, tiles);
  const bTile = floorMod(to.ts0, tiles);
  const dTile = floorMod(bTile - aTile + tiles * 0.5, tiles) - tiles * 0.5;
  const raw = dTile * TILE_BASE_M + (to.s - from.s);
  if (!Number.isFinite(raw)) return Number.NaN;
  return floorMod(raw + C * 0.5, C) - C * 0.5;
}

function safeNormalisePos(ts0: number, s: number, u: number, h: number, C: number): RingPos | null {
  if (Math.abs(ts0) < FAST_TS0_LIMIT) {
    try {
      const norm = normalisePos({ ts0, s, u, h }, C);
      if (isFiniteRingPos(norm)) return norm;
    } catch {
      // Non-quantised circumference: fall back to modular wrap below.
    }
  }
  const tiles = C / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return null;
  const baseTile = floorMod(ts0, tiles);
  const totalTiles = floorMod(baseTile + s / TILE_BASE_M, tiles);
  if (!Number.isFinite(totalTiles)) return null;
  let nextTs0 = Math.floor(totalTiles);
  let nextS = (totalTiles - nextTs0) * TILE_BASE_M;
  if (!(nextTs0 >= 0 && nextTs0 < tiles)) {
    nextTs0 = 0;
    nextS = 0;
  }
  const out: RingPos = { ts0: nextTs0, s: nextS, u, h };
  return isFiniteRingPos(out) ? out : null;
}

/**
 * Projects `target` on the ring inner surface into viewport CSS coordinates, writing into
 * `out` so the per-frame marker loop allocates nothing.
 *
 * Uses `deltaPosS` (tile-index-first wrap across `s = 0`) and the half-angle identity
 * `1 - cos(theta) = 2 * sin(theta / 2)^2` so markers on nearby ground (metres away) and on
 * the far overhead arch (hundreds of millions of km away) both stay accurate in float64.
 */
export function projectRingPosInto(
  view: ViewPose,
  target: RingPos,
  radiusM: number,
  circumferenceM: number | undefined,
  width: number,
  height: number,
  out: ProjectedMarker,
  marginPx = DEFAULT_MARKER_MARGIN_PX,
): ProjectedMarker {
  const safeW = Number.isFinite(width) && width > 1 ? width : 1;
  const safeH = Number.isFinite(height) && height > 1 ? height : 1;
  const cx = safeW * 0.5;
  const cyPx = safeH * 0.5;
  const C = ringCircumferenceM(radiusM, circumferenceM);
  if (
    !(C > 0) ||
    !view ||
    !isFiniteRingPos(view.pos) ||
    !isFiniteRingPos(target) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    out.x = cx;
    out.y = cyPx;
    out.distanceM = Number.NaN;
    out.offScreen = true;
    out.behind = true;
    out.arrowDeg = 0;
    return out;
  }
  const rEff = C / TWO_PI;
  const ds = safeDeltaPosS(view.pos, target, C);
  if (!Number.isFinite(ds)) {
    out.x = cx;
    out.y = cyPx;
    out.distanceM = Number.NaN;
    out.offScreen = true;
    out.behind = true;
    out.arrowDeg = 0;
    return out;
  }
  const theta = rEff > 0 ? ds / rEff : 0;
  const sinT = Math.sin(theta);
  const sinHalf = Math.sin(theta * 0.5);
  const rTarget = rEff - target.h;

  // Local camera-relative offset on the inner cylinder: +x spinward, +y across (+u), +z up (+h).
  const x = rTarget * sinT;
  const y = target.u - view.pos.u;
  const z = target.h - view.pos.h + 2 * rTarget * sinHalf * sinHalf;
  out.distanceM = Math.hypot(x, y, z);
  if (!Number.isFinite(out.distanceM)) {
    out.x = cx;
    out.y = cyPx;
    out.distanceM = Number.NaN;
    out.offScreen = true;
    out.behind = true;
    out.arrowDeg = 0;
    return out;
  }

  // Camera orthonormal basis matching `packages/render/src/frame/camera.ts`.
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const camF = x * (cp * cy) + y * (cp * sy) + z * sp;
  const camR = x * -sy + y * cy;
  const camU = x * (-sp * cy) + y * (-sp * sy) + z * cp;

  const aspect = safeW / safeH;
  const rawFov = Number.isFinite(view.fovRad) ? view.fovRad : 1.2;
  const clampedFov = Math.min(Math.PI - 0.05, Math.max(0.05, rawFov));
  const f = 1 / Math.tan(clampedFov * 0.5);
  const fa = f / aspect;
  const safeMarginPx = Number.isFinite(marginPx) ? marginPx : DEFAULT_MARKER_MARGIN_PX;
  const margin = Math.max(0, Math.min(safeMarginPx, cx, cyPx));
  const halfW = Math.max(0, cx - margin);
  const halfH = Math.max(0, cyPx - margin);

  const behind = camF <= MIN_FORWARD_M;
  out.behind = behind;

  if (!behind) {
    const sx = ((fa * camR) / camF) * cx + cx;
    const syPx = cyPx - ((f * camU) / camF) * cyPx;
    if (
      Number.isFinite(sx) &&
      Number.isFinite(syPx) &&
      sx >= margin &&
      sx <= safeW - margin &&
      syPx >= margin &&
      syPx <= safeH - margin
    ) {
      out.x = sx;
      out.y = syPx;
      out.offScreen = false;
      out.arrowDeg = 0;
      return out;
    }
  }

  // Clamp along the screen-space direction vector (never dividing by negative camF so markers
  // behind the viewer stay on the correct left/right and upper/lower border).
  let dx = fa * camR * cx;
  let dy = -f * camU * cyPx;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    const angle = Math.atan2(-camU, camR);
    dx = Number.isFinite(angle) ? Math.cos(angle) : 0;
    dy = Number.isFinite(angle) ? Math.sin(angle) : 1;
  }
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) {
    dx = 0;
    dy = 1;
  }
  const scaleX = halfW > 0 ? Math.abs(dx) / halfW : 0;
  const scaleY = halfH > 0 ? Math.abs(dy) / halfH : 0;
  const scale = Math.max(scaleX, scaleY);
  if (scale > 0 && Number.isFinite(scale)) {
    out.x = cx + dx / scale;
    out.y = cyPx + dy / scale;
  } else {
    out.x = cx;
    out.y = cyPx;
  }
  out.offScreen = true;
  out.arrowDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return out;
}

/** Convenience allocating wrapper over `projectRingPosInto` for tests and one-off lookups. */
export function projectRingPos(
  view: ViewPose,
  target: RingPos,
  radiusM: number,
  width: number,
  height: number,
  circumferenceM?: number,
  marginPx = DEFAULT_MARKER_MARGIN_PX,
): ProjectedMarker {
  return projectRingPosInto(
    view,
    target,
    radiusM,
    circumferenceM,
    width,
    height,
    { x: 0, y: 0, distanceM: 0, offScreen: false, behind: false, arrowDeg: 0 },
    marginPx,
  );
}

/**
 * Reconstructs a `RingPos` from the viewer's pose and a survey ray distance `distanceM` so
 * clicking Mark on a bare ground or arch survey hit sets a waypoint where the beam landed.
 */
export function estimateSurveyHitPos(
  view: Pick<ViewPose, 'pos' | 'yaw' | 'pitch'>,
  distanceM: number,
  radiusM: number,
  circumferenceM?: number,
): RingPos | null {
  if (
    !view ||
    !Number.isFinite(distanceM) ||
    distanceM < 0 ||
    !isFiniteRingPos(view.pos) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    return null;
  }
  const C = ringCircumferenceM(radiusM, circumferenceM);
  if (!(C > 0)) return null;
  const rEff = C / TWO_PI;
  const cp = Math.cos(view.pitch);
  const dx = cp * Math.cos(view.yaw);
  const dy = cp * Math.sin(view.yaw);
  const dz = Math.sin(view.pitch);

  // Near hits stay in the tangent frame (matching `groundSurveyRangeM` in `@arcward/sim`)
  // so great-ring ground marks keep exact tile-local precision.
  const tangentRangeM = Math.max(2_000, Math.min(50_000, rEff * 0.01));
  if (distanceM < tangentRangeM) {
    const s = view.pos.s + dx * distanceM;
    const u = view.pos.u + dy * distanceM;
    const h = view.pos.h + dz * distanceM;
    if (!Number.isFinite(s) || !Number.isFinite(u) || !Number.isFinite(h)) return null;
    return safeNormalisePos(view.pos.ts0, s, u, h, C);
  }

  const rc = rEff - view.pos.h;
  const xHit = distanceM * dx;
  const zFromAxis = rc - distanceM * dz;
  const phi = Math.atan2(xHit, zFromAxis);
  const rHit = Math.hypot(xHit, zFromAxis);
  if (!Number.isFinite(phi) || !Number.isFinite(rHit)) return null;
  const tiles = C / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return null;
  const wrappedTs0 = floorMod(view.pos.ts0, tiles);
  const totalTiles = floorMod(
    wrappedTs0 + view.pos.s / TILE_BASE_M + (phi / TWO_PI) * tiles,
    tiles,
  );
  if (!Number.isFinite(totalTiles)) return null;
  let ts0 = Math.floor(totalTiles);
  let s = (totalTiles - ts0) * TILE_BASE_M;
  // Guard against float64 rounding where floorMod(-eps, tiles) === tiles (#683).
  if (!(ts0 >= 0 && ts0 < tiles)) {
    ts0 = 0;
    s = 0;
  }
  const u = view.pos.u + dy * distanceM;
  const h = rEff - rHit;
  if (!Number.isFinite(u) || !Number.isFinite(h)) return null;
  return { ts0, s, u, h };
}
