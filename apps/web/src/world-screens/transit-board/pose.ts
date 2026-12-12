// Pure spatial placement and pointer ray construction for transit station departures boards
// (`web-world-screen-transit-board`, #4900, design 44: Screens in the world).
// Uses Arcward's local `(s, u, h)` frame (yaw 0 -> +s, +pi/2 -> +u, pitch > 0 -> +h).
import { deltaPosS, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import type { WorldScreenPose, WorldScreenRay } from '@arcward/render';
import { type RingContext, stationsNear, type TransitStation } from '@arcward/worldgen';

/** Physical width of a station departures board, metres (readable from a few metres). */
export const TRANSIT_BOARD_WIDTH_M = 2.4;
/** Physical height of a station departures board, metres. */
export const TRANSIT_BOARD_HEIGHT_M = 1.5;
/** Height of the board centre above the station platform ground, metres (bottom ~1.4 m, top ~2.9 m). */
export const TRANSIT_BOARD_CENTER_HEIGHT_M = 2.15;
/** Lateral offset beside the station centre so the kiosk stands at the platform edge, metres. */
export const TRANSIT_BOARD_PLATFORM_OFFSET_M = 3.0;
/** Maximum distance from the player at which a station mounts a live departures board, metres. */
export const TRANSIT_BOARD_VISIBLE_RADIUS_M = 120;
/** Close reading distance at which the plain-panel fallback opens automatically when HTML-in-canvas is absent. */
export const TRANSIT_BOARD_INTERACT_RADIUS_M = 18;
/** Maximum simultaneous station boards mounted at once (leaves headroom inside MAX_WORLD_SCREENS = 8). */
export const MAX_TRANSIT_BOARDS = 4;

export interface VisibleTransitStation {
  readonly station: TransitStation;
  readonly anchorPos: RingPos;
  readonly distanceM: number;
}

export interface TransitBoardPlacement {
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [widthM: number, heightM: number];
}

export interface CanvasRectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return Boolean(
    pos &&
      Number.isFinite(pos.ts0) &&
      Number.isFinite(pos.s) &&
      Number.isFinite(pos.u) &&
      Number.isFinite(pos.h),
  );
}

/** Chooses the platform anchor (`surfacePos` or `vaultPos`) closest to `viewPos` vertically. */
export function stationAnchorPos(station: TransitStation, viewPos?: RingPos | null): RingPos {
  if (!viewPos || !isFinitePos(viewPos) || station.kind === 'surface-hub') {
    return station.surfacePos;
  }
  const dSurf = Math.abs(viewPos.h - station.surfacePos.h);
  const dVault = Math.abs(viewPos.h - station.vaultPos.h);
  return dVault < dSurf ? station.vaultPos : station.surfacePos;
}

function distance3M(spec: Pick<RingSpec, 'circumferenceM'>, a: RingPos, b: RingPos): number {
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.hypot(ds, du, dh);
}

/**
 * Finds transit stations within `maxDistanceM` of `viewPos`, nearest first, capped to `maxBoards`.
 * Returns `[]` when no station is in range ("no station, no board").
 */
export function selectVisibleStations(
  ctx: RingContext,
  viewPos: RingPos | null | undefined,
  maxDistanceM = TRANSIT_BOARD_VISIBLE_RADIUS_M,
  maxBoards = MAX_TRANSIT_BOARDS,
): VisibleTransitStation[] {
  if (
    !ctx?.spec ||
    !isFinitePos(viewPos) ||
    !Number.isFinite(maxDistanceM) ||
    !(maxDistanceM > 0) ||
    !(maxBoards > 0)
  ) {
    return [];
  }
  const candidates = stationsNear(ctx, viewPos, maxDistanceM);
  if (candidates.length === 0) return [];
  const out: VisibleTransitStation[] = [];
  for (const station of candidates) {
    const anchorPos = stationAnchorPos(station, viewPos);
    const distanceM = distance3M(ctx.spec, viewPos, anchorPos);
    if (Number.isFinite(distanceM) && distanceM <= maxDistanceM) {
      out.push({ station, anchorPos, distanceM });
    }
  }
  out.sort((a, b) => a.distanceM - b.distanceM || a.station.id.localeCompare(b.station.id));
  return out.slice(0, Math.max(0, Math.floor(maxBoards)));
}

/**
 * Places an upright departures board at the edge of `station`'s platform facing back across the
 * platform so a player standing on the platform reads the front face from a few metres away.
 */
export function computeTransitBoardPose(
  spec: Pick<RingSpec, 'circumferenceM'>,
  station: TransitStation,
  viewPos?: RingPos | null,
): TransitBoardPlacement {
  const anchor = stationAnchorPos(station, viewPos);
  // Offset inward toward the ring centreline (u = 0) so rim stations never push the kiosk outside the wall.
  const uSign = anchor.u > 0 ? -1 : 1;
  const pos = normalisePos(
    {
      ts0: anchor.ts0,
      s: anchor.s,
      u: anchor.u + uSign * TRANSIT_BOARD_PLATFORM_OFFSET_M,
      h: anchor.h + TRANSIT_BOARD_CENTER_HEIGHT_M,
    },
    spec.circumferenceM,
  );
  // Picture front faces back across the platform toward `anchor` (-u when offset +u, +u when offset -u).
  const yawRad = uSign > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
  return {
    pose: { pos, yawRad, pitchRad: 0 },
    sizeM: [TRANSIT_BOARD_WIDTH_M, TRANSIT_BOARD_HEIGHT_M],
  };
}

function normalize3(v: readonly [number, number, number]): readonly [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-8) || !Number.isFinite(len)) return [1, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Builds a survey/pointer ray in local `(s, u, h)` coordinates from canvas client coordinates,
 * matching `packages/render/src/world-screens/screens.ts` (`hitWorldScreen`).
 */
export function buildTransitBoardRay(
  viewPos: RingPos,
  look: readonly [number, number],
  fovDeg: number,
  clientX: number,
  clientY: number,
  rect: CanvasRectLike,
): WorldScreenRay {
  const yaw = Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = Number.isFinite(look[1]) ? Math.max(-1.45, Math.min(1.45, look[1])) : 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fwd: readonly [number, number, number] = [cp * cy, cp * sy, sp];
  // Facing +s (yaw=0): +u is on the viewer's right (decision 2026-12-08-render-pass-conventions).
  // Wait: let's match camera.ts & worldScreenBasis: right = [-sy, cy, 0] (at yaw=0: [0, 1, 0] = +u!).
  const right: readonly [number, number, number] = [-sy, cy, 0];
  const up: readonly [number, number, number] = [-sp * cy, -sp * sy, cp];

  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const ndcX = ((clientX - rect.left) / w) * 2 - 1;
  const ndcY = 1 - ((clientY - rect.top) / h) * 2;
  const safeFov = Number.isFinite(fovDeg) ? Math.max(20, Math.min(130, fovDeg)) : 75;
  const tanHalfY = Math.tan(((safeFov * Math.PI) / 180) * 0.5);
  const tanHalfX = tanHalfY * (w / h);

  const dx = fwd[0] + right[0] * (ndcX * tanHalfX) + up[0] * (ndcY * tanHalfY);
  const dy = fwd[1] + right[1] * (ndcX * tanHalfX) + up[1] * (ndcY * tanHalfY);
  const dz = fwd[2] + right[2] * (ndcX * tanHalfX) + up[2] * (ndcY * tanHalfY);

  return {
    origin: viewPos,
    dir: normalize3([dx, dy, dz]),
  };
}
