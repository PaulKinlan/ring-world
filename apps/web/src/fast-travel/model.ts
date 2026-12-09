// Pure deterministic Scenic Waypoint Scanner, Swoop-Warp Animator & Bookmark Store
// for `?flags=fast-travel` (#331, #2219). Zero DOM or worker side effects.
import { formatAddress } from '@arcward/address';
import {
  absS,
  deltaPosS,
  floorMod,
  normalisePos,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { clamp, dcos, dhypot, dsin } from '@arcward/detmath';
import { sectorOf } from '../world.ts';

export const FAST_TRAVEL_STORAGE_KEY = 'arcward.fasttravel.v1';
export const FAST_TRAVEL_SWOOP_DURATION_MS = 1_200;
export const FAST_TRAVEL_MAX_BOOKMARKS_PER_RING = 24;
export const FAST_TRAVEL_MAX_NAME_LEN = 48;
export const FAST_TRAVEL_MAX_HISTORY = 6;

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const WALK_EYE_CLEARANCE_M = 1.85;
const FLY_WATER_CLEARANCE_M = 48;
const ARC_GROUND_CLEARANCE_M = 14;
const SPINWARD_HOP_M = 25_000;
const CYLINDER_ARRIVAL_MAX_ALT_FRAC = 0.85;

export type FastTravelMode = 'walk' | 'fly';

export type ArrivalProfileId = 'walk' | 'low-cruise' | 'high-soar' | 'vista';

export interface ArrivalProfileMeta {
  readonly id: ArrivalProfileId;
  readonly label: string;
  readonly aglM: number;
  readonly mode: FastTravelMode;
}

export const FAST_TRAVEL_ARRIVAL_PROFILES: readonly ArrivalProfileMeta[] = Object.freeze([
  { id: 'walk', label: 'Ground Walk', aglM: WALK_EYE_CLEARANCE_M, mode: 'walk' },
  { id: 'low-cruise', label: 'Low Cruise 180 m', aglM: 180, mode: 'fly' },
  { id: 'high-soar', label: 'High Soar 750 m', aglM: 750, mode: 'fly' },
  { id: 'vista', label: 'Vista 1,800 m', aglM: 1_800, mode: 'fly' },
]);

export interface FastTravelHistoryEntry {
  readonly id: string;
  readonly label: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
  readonly visitedAtMs: number;
}

export interface OneillWarpGuardResult {
  readonly pose: FastTravelPose;
  readonly nudgedFromWindow: boolean;
  readonly stripNumber: number;
  readonly totalLandStrips: number;
  readonly groundH: number;
}

export type ScenicDestinationKind =
  | 'coastline'
  | 'peak'
  | 'valley'
  | 'spinward-hop'
  | 'axial-core'
  | 'opposite-strip'
  | 'land-strip'
  | 'bookmark';

export interface FastTravelPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
}

export interface ScenicDestination {
  readonly id: string;
  readonly kind: ScenicDestinationKind;
  readonly label: string;
  readonly subtitle: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
  readonly groundH: number;
  readonly distanceM: number;
}

export interface FastTravelBookmark {
  readonly id: string;
  readonly name: string;
  readonly ringKey: string;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: FastTravelMode;
  readonly savedAtMs: number;
}

export type HeightSampler = (ts0: number, s: number, u: number) => number;

export interface FastTravelKeyEvent {
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly code: string;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

/**
 * Collision-free hotkey guard: strictly unmodified-except-Alt+Shift `Alt+Shift+2` (`Digit2`),
 * rejecting bare `2`, `Shift+2`, `repeat`, `defaultPrevented`, and IME (`isComposing` / `keyCode === 229`).
 */
export function shouldToggleFastTravelKey(e: FastTravelKeyEvent | null | undefined): boolean {
  if (!e || typeof e !== 'object') return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  return e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'Digit2';
}

/** Returns O'Neill Option B land/window pair count (`3` for `bands: 6`), or `0` on open rings / Option A. */
export function resolveOneillBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when `sAbsM` lies inside an Option B transparent window strip (`p >= 0.46` conservative margin
 * to avoid landing right on the retaining-wall glass seam). Strictly `false` on open rings & Option A.
 */
export function isWindowStripAt(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'>,
  sAbsM: number,
  margin = 0.04,
): boolean {
  const pairs = resolveOneillBandPairs(spec);
  if (pairs <= 0 || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  const f = floorMod(sAbsM, spec.circumferenceM) / spec.circumferenceM;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - margin || p < margin;
}

/** Projects any `sAbsM` onto the nearest safe interior land strip when on an Option B banded cylinder. */
export function snapToSafeLandStripS(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'>,
  sAbsM: number,
): number {
  const c = spec.circumferenceM;
  const wrapped = floorMod(sAbsM, c);
  const pairs = resolveOneillBandPairs(spec);
  if (pairs <= 0) return wrapped;
  const f = wrapped / c;
  const scaled = f * pairs;
  const pairIdx = Math.floor(scaled);
  const phase = scaled - pairIdx;
  if (phase >= 0.06 && phase <= 0.44) return wrapped;
  // Snap cleanly to the nearest land-strip center (`pairIdx + 0.25` or `(pairIdx + 1) + 0.25`).
  const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
  return floorMod(((targetPair + 0.25) / pairs) * c, c);
}

/** Constructs a canonical normalised `RingPos` from unwrapped circumferential distance `sAbsM`. */
export function posFromAbsS(
  sAbsM: number,
  uM: number,
  hM: number,
  circumferenceM: number,
): RingPos {
  const wrapped = floorMod(Number.isFinite(sAbsM) ? sAbsM : 0, circumferenceM);
  const ts0 = Math.floor(wrapped * INV_TILE_BASE);
  const s = wrapped - ts0 * TILE_BASE_M;
  return normalisePos({ ts0, s, u: uM, h: hM }, circumferenceM);
}

function clampUInsideRing(spec: Pick<RingSpec, 'widthM'>, uM: number): number {
  const halfW = Math.max(64, (Number.isFinite(spec.widthM) ? spec.widthM : 64_000) * 0.5);
  const margin = Math.min(halfW * 0.08, 1_200);
  return clamp(Number.isFinite(uM) ? uM : 0, -(halfW - margin), halfW - margin);
}

function safeSampleH(sampleHeightM: HeightSampler, pos: RingPos): number {
  const h = sampleHeightM(pos.ts0, pos.s, pos.u);
  return Number.isFinite(h) ? h : 0;
}

function headingBetween(ds: number, du: number): number {
  if (Math.abs(ds) < 1e-4 && Math.abs(du) < 1e-4) return 0;
  // Arcward camera yaw: 0 = +s (spinward), +pi/2 = +u (axial/north).
  const r = dhypot(ds, du);
  const c = clamp(ds / r, -1, 1);
  const angle = Math.acos(c);
  return du >= 0 ? angle : -angle;
}

/** Formats metres cleanly as `450 m` or `25.0 km`. */
export function formatDistanceM(distanceM: number): string {
  const d = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  if (d >= 10_000) return `${(d / 1_000).toFixed(0)} km`;
  if (d >= 1_000) return `${(d / 1_000).toFixed(1)} km`;
  return `${Math.round(d)} m`;
}

/**
 * Deterministically scans around `origin` for scenic nearby destinations (Coastline, High Alpine Peak,
 * Deep Valley/Canyon, Spinward Express Hop, plus O'Neill Cylinder Zero-G Axial Core & Opposite Land Strip).
 */
export function scanScenicDestinations(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): readonly ScenicDestination[] {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const normOrigin = normalisePos(origin, C);
  const originAbsS = absS(normOrigin);
  const originU = clampUInsideRing(spec, normOrigin.u);
  const isCylinder = spec.ends === 'caps';
  const bandPairs = resolveOneillBandPairs(spec);

  // Scan radius tailored cleanly to cylinder vs open Ringworld scale.
  const maxScanR = isCylinder ? Math.min(C * 0.22, spec.widthM * 0.28, 6_400) : 9_600;
  const radii = [
    maxScanR * 0.08,
    maxScanR * 0.18,
    maxScanR * 0.34,
    maxScanR * 0.56,
    maxScanR * 0.82,
    maxScanR,
  ];
  const spokes = 12;

  let bestPeak: { pos: RingPos; h: number; dist: number; ds: number; du: number } | null = null;
  let bestValley: { pos: RingPos; h: number; dist: number; ds: number; du: number } | null = null;
  let bestCoast: {
    pos: RingPos;
    h: number;
    dist: number;
    waterDs: number;
    waterDu: number;
  } | null = null;

  for (let ri = 0; ri < radii.length; ri++) {
    const rad = radii[ri] as number;
    for (let si = 0; si < spokes; si++) {
      const ang = (si / spokes) * TWO_PI + ri * 0.27;
      const ds = dcos(ang) * rad;
      const du = dsin(ang) * rad;
      const candS = originAbsS + ds;
      if (bandPairs > 0 && isWindowStripAt(spec, candS)) continue;
      const candU = clampUInsideRing(spec, originU + du);
      const candPos = posFromAbsS(candS, candU, 0, C);
      const h = safeSampleH(sampleHeightM, candPos);
      const dist = dhypot(deltaPosS(normOrigin, candPos, C), candU - originU);

      if (h > 2.5) {
        if (!bestPeak || h > bestPeak.h) {
          bestPeak = { pos: candPos, h, dist, ds, du };
        }
        if (dist >= maxScanR * 0.07 && (!bestValley || h < bestValley.h)) {
          bestValley = { pos: candPos, h, dist, ds, du };
        }
      }

      if (h >= 1.5 && h <= 24 && (!bestCoast || dist < bestCoast.dist)) {
        // Confirm adjacent water within 180 m along outward/inward step so it's a real shoreline.
        const stepM = 180;
        const probes: ReadonlyArray<readonly [number, number]> = [
          [stepM, 0],
          [-stepM, 0],
          [0, stepM],
          [0, -stepM],
        ];
        for (const [pds, pdu] of probes) {
          const wPos = posFromAbsS(candS + pds, clampUInsideRing(spec, candU + pdu), 0, C);
          if (safeSampleH(sampleHeightM, wPos) <= 0.25) {
            bestCoast = { pos: candPos, h, dist, waterDs: pds, waterDu: pdu };
            break;
          }
        }
      }
    }
  }

  const out: ScenicDestination[] = [];

  if (bestCoast) {
    out.push({
      id: 'scenic-coastline',
      kind: 'coastline',
      label: 'Nearest Coastline',
      subtitle: `${Math.round(bestCoast.h)} m shore · ${formatDistanceM(bestCoast.dist)} away`,
      pos: { ...bestCoast.pos, h: bestCoast.h + WALK_EYE_CLEARANCE_M },
      look: [headingBetween(bestCoast.waterDs, bestCoast.waterDu), -0.04],
      mode: 'walk',
      groundH: bestCoast.h,
      distanceM: bestCoast.dist,
    });
  }

  if (bestPeak) {
    out.push({
      id: 'scenic-peak',
      kind: 'peak',
      label: 'High Alpine Peak',
      subtitle: `${Math.round(bestPeak.h)} m summit · ${formatDistanceM(bestPeak.dist)} away`,
      pos: { ...bestPeak.pos, h: bestPeak.h + WALK_EYE_CLEARANCE_M + 0.4 },
      look: [headingBetween(-bestPeak.ds, -bestPeak.du), -0.1],
      mode: 'walk',
      groundH: bestPeak.h,
      distanceM: bestPeak.dist,
    });
  }

  if (bestValley && (!bestPeak || Math.abs(bestPeak.h - bestValley.h) > 8)) {
    out.push({
      id: 'scenic-valley',
      kind: 'valley',
      label: 'Deep Valley Floor',
      subtitle: `${Math.round(bestValley.h)} m basin · ${formatDistanceM(bestValley.dist)} away`,
      pos: { ...bestValley.pos, h: bestValley.h + WALK_EYE_CLEARANCE_M },
      look: [headingBetween(bestValley.ds, bestValley.du), 0.06],
      mode: 'walk',
      groundH: bestValley.h,
      distanceM: bestValley.dist,
    });
  }

  // Express Spinward Hop (+25 km on open rings, or +25% C snapped to land strip on compact cylinders).
  const rawHopM = isCylinder
    ? Math.min(SPINWARD_HOP_M, C * 0.25)
    : Math.min(SPINWARD_HOP_M, C * 0.4);
  const hopAbsS = snapToSafeLandStripS(spec, originAbsS + rawHopM);
  const hopPosBase = posFromAbsS(hopAbsS, originU, 0, C);
  const hopH = safeSampleH(sampleHeightM, hopPosBase);
  const hopOverWater = hopH <= 0.5;
  const hopDist = Math.abs(deltaPosS(normOrigin, hopPosBase, C));
  out.push({
    id: 'scenic-spinward-hop',
    kind: 'spinward-hop',
    label: `Spinward +${formatDistanceM(hopDist)} Hop`,
    subtitle: hopOverWater
      ? `Open-water flyover · ${FLY_WATER_CLEARANCE_M} m alt`
      : `Express transit · ${Math.round(hopH)} m elev`,
    pos: {
      ...hopPosBase,
      h: hopOverWater ? FLY_WATER_CLEARANCE_M : hopH + WALK_EYE_CLEARANCE_M,
    },
    look: [0, hopOverWater ? -0.08 : 0.02],
    mode: hopOverWater ? 'fly' : 'walk',
    groundH: hopH,
    distanceM: hopDist,
  });

  // O'Neill Cylinder Signature Destinations (`ends === 'caps'`).
  if (isCylinder) {
    const r = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 3_200;
    const axisH = Math.max(120, Math.round(r * 0.88));
    const axisS = snapToSafeLandStripS(spec, originAbsS);
    const axisPos = posFromAbsS(axisS, 0, axisH, C);
    const axisDist = dhypot(
      dhypot(deltaPosS(normOrigin, axisPos, C), -originU),
      axisH - normOrigin.h,
    );
    out.push({
      id: 'scenic-axial-core',
      kind: 'axial-core',
      label: 'Zero-G Axial Core',
      subtitle: `${axisH} m alt (~0.12 g) · axial flyover`,
      pos: axisPos,
      look: [Math.PI / 2, 0.04],
      mode: 'fly',
      groundH: safeSampleH(sampleHeightM, axisPos),
      distanceM: axisDist,
    });

    // Opposite Land Strip: on Option B (`bands >= 2`), pick the center of the next land strip
    // (~120° around on 3+3 Island Three) so we NEVER land on window glass; on Option A, +180°.
    let oppAbsS: number;
    if (bandPairs > 0) {
      const curPair = Math.floor((floorMod(originAbsS, C) / C) * bandPairs);
      const nextPair = (curPair + Math.max(1, Math.floor(bandPairs / 2))) % bandPairs;
      oppAbsS = ((nextPair + 0.25) / bandPairs) * C;
    } else {
      oppAbsS = floorMod(originAbsS + C * 0.5, C);
    }
    const oppBase = posFromAbsS(oppAbsS, originU, 0, C);
    const oppH = safeSampleH(sampleHeightM, oppBase);
    const oppWater = oppH <= 0.5;
    const oppDist = Math.abs(deltaPosS(normOrigin, oppBase, C));
    out.push({
      id: 'scenic-opposite-strip',
      kind: 'opposite-strip',
      label: bandPairs > 0 ? 'Opposite Land Strip' : 'Opposite Cylinder Wall (+180°)',
      subtitle: oppWater
        ? `${formatDistanceM(oppDist)} across · water skim`
        : `${formatDistanceM(oppDist)} across · ${Math.round(oppH)} m elev`,
      pos: {
        ...oppBase,
        h: oppWater ? FLY_WATER_CLEARANCE_M : oppH + WALK_EYE_CLEARANCE_M,
      },
      look: [Math.PI / 2, 0.08],
      mode: oppWater ? 'fly' : 'walk',
      groundH: oppH,
      distanceM: oppDist,
    });
  }

  return out;
}

function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  if (x < 0.5) return 4 * x * x * x;
  const k = -2 * x + 2;
  return 1 - k * k * k * 0.5;
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  return floorMod(toRad - fromRad + Math.PI, TWO_PI) - Math.PI;
}

/**
 * Computes the intermediate cinematic swoop-warp pose at normalised progress `t01 ∈ [0, 1]`.
 * - Wrap-safe shortest-arc circumferential interpolation around `spec.circumferenceM`.
 * - Smooth parabolic arc rising above terrain (`>= groundAtArcM + 14 m`) while staying safely
 *   below `0.92 * R` inside closed O'Neill cylinders.
 * - Snaps directly to `to` when `t01 >= 1` or `reducedMotion === true`.
 */
export function computeSwoopPose(
  from: FastTravelPose,
  to: FastTravelPose,
  t01: number,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends'>,
  groundAtArcM: number,
  reducedMotion = false,
): FastTravelPose {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  if (reducedMotion || t01 >= 1) {
    return {
      pos: normalisePos(to.pos, C),
      look: [to.look[0], clamp(to.look[1], -1.45, 1.45)],
      mode: to.mode,
    };
  }
  if (t01 <= 0) {
    return {
      pos: normalisePos(from.pos, C),
      look: [from.look[0], clamp(from.look[1], -1.45, 1.45)],
      mode: 'fly',
    };
  }

  const e = easeInOutCubic(t01);
  const fNorm = normalisePos(from.pos, C);
  const tNorm = normalisePos(to.pos, C);
  const ds = deltaPosS(fNorm, tNorm, C);
  const du = tNorm.u - fNorm.u;
  const dist = dhypot(ds, du);

  const curS = absS(fNorm) + ds * e;
  const curU = clampUInsideRing(spec, fNorm.u + du * e);
  const baseH = fNorm.h + (tNorm.h - fNorm.h) * e;
  const arcLift = clamp(dist * 0.12, 30, 850) * (4 * e * (1 - e));
  let curH = Math.max(
    baseH + arcLift,
    (Number.isFinite(groundAtArcM) ? groundAtArcM : 0) + ARC_GROUND_CLEARANCE_M,
  );
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    curH = Math.min(curH, spec.radiusM * 0.92);
  }

  const yaw = from.look[0] + shortestAngleDelta(from.look[0], to.look[0]) * e;
  const pitch = clamp(from.look[1] + (to.look[1] - from.look[1]) * e, -1.45, 1.45);

  return {
    pos: posFromAbsS(curS, curU, curH, C),
    look: [yaw, pitch],
    mode: 'fly',
  };
}

/** Sanitizes a user bookmark label into safe trimmed plain text. */
export function sanitizeBookmarkName(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? ' ' : raw[i];
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, FAST_TRAVEL_MAX_NAME_LEN);
}

function isValidBookmark(v: unknown): v is FastTravelBookmark {
  if (!v || typeof v !== 'object') return false;
  const b = v as Record<string, unknown>;
  if (
    typeof b.id !== 'string' ||
    b.id.length === 0 ||
    typeof b.name !== 'string' ||
    b.name.length === 0 ||
    typeof b.ringKey !== 'string' ||
    b.ringKey.length === 0 ||
    (b.mode !== 'walk' && b.mode !== 'fly') ||
    typeof b.savedAtMs !== 'number' ||
    !Number.isFinite(b.savedAtMs)
  ) {
    return false;
  }
  const pos = b.pos as Record<string, unknown> | undefined;
  if (
    !pos ||
    typeof pos !== 'object' ||
    typeof pos.ts0 !== 'number' ||
    !Number.isFinite(pos.ts0) ||
    typeof pos.s !== 'number' ||
    !Number.isFinite(pos.s) ||
    typeof pos.u !== 'number' ||
    !Number.isFinite(pos.u) ||
    typeof pos.h !== 'number' ||
    !Number.isFinite(pos.h)
  ) {
    return false;
  }
  const look = b.look;
  if (
    !Array.isArray(look) ||
    look.length !== 2 ||
    typeof look[0] !== 'number' ||
    !Number.isFinite(look[0]) ||
    typeof look[1] !== 'number' ||
    !Number.isFinite(look[1])
  ) {
    return false;
  }
  return true;
}

/** Loads persisted bookmarks for `ringKey` from `storage` safely (resilient to malformed JSON). */
export function loadFastTravelBookmarks(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  ringKey: string,
): readonly FastTravelBookmark[] {
  if (!storage || !ringKey) return [];
  try {
    const raw = storage.getItem(FAST_TRAVEL_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const list = (parsed as Record<string, unknown>)[ringKey];
    if (!Array.isArray(list)) return [];
    return list.filter(isValidBookmark).slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
  } catch {
    return [];
  }
}

/** Saves `bookmarks` for `ringKey` without clobbering other rings stored in `arcward.fasttravel.v1`. */
export function saveFastTravelBookmarks(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  ringKey: string,
  bookmarks: readonly FastTravelBookmark[],
): boolean {
  if (!storage || !ringKey) return false;
  try {
    let map: Record<string, FastTravelBookmark[]> = {};
    const existing = storage.getItem(FAST_TRAVEL_STORAGE_KEY);
    if (existing) {
      const parsed: unknown = JSON.parse(existing);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        map = { ...(parsed as Record<string, FastTravelBookmark[]>) };
      }
    }
    map[ringKey] = bookmarks.slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
    storage.setItem(FAST_TRAVEL_STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

/** Adds a new bookmark at `pose` for `ringKey` and returns the updated capped list. */
export function addFastTravelBookmark(
  existing: readonly FastTravelBookmark[],
  ringKey: string,
  rawName: string,
  pose: FastTravelPose,
  circumferenceM: number,
  nowMs: number,
): readonly FastTravelBookmark[] {
  const name = sanitizeBookmarkName(rawName) || `Spot ${existing.length + 1}`;
  const id = `bm-${Math.trunc(nowMs).toString(36)}-${existing.length}`;
  const entry: FastTravelBookmark = {
    id,
    name,
    ringKey,
    pos: normalisePos(pose.pos, Math.max(TILE_BASE_M, circumferenceM)),
    look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
    mode: pose.mode,
    savedAtMs: nowMs,
  };
  return [entry, ...existing].slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
}

/** Removes bookmark `id` cleanly from `existing`. */
export function removeFastTravelBookmark(
  existing: readonly FastTravelBookmark[],
  id: string,
): readonly FastTravelBookmark[] {
  return existing.filter((b) => b.id !== id);
}

export interface BookmarkShareUrlOptions {
  readonly overrides?: RingOverrides;
  readonly flags?: readonly string[];
  readonly gen?: string;
}

/** Returns total alternating Option B strips (`6` for both `bands: 6` and odd `bands: 3` -> `3L+3W`), or `0`. */
export function resolveOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  return resolveOneillBandPairs(spec) * 2;
}

/** Looks up metadata for a Fast Travel arrival altitude profile. */
export function getArrivalProfile(id: ArrivalProfileId): ArrivalProfileMeta {
  for (const p of FAST_TRAVEL_ARRIVAL_PROFILES) {
    if (p.id === id) return p;
  }
  return FAST_TRAVEL_ARRIVAL_PROFILES[0] as ArrivalProfileMeta;
}

/**
 * Applies the selected Arrival Altitude Profile (`Ground Walk`, `Low Cruise 180 m`,
 * `High Soar 750 m`, or `Vista 1,800 m`) to a destination pose, clamping safely above terrain/water
 * and below `0.85 * R` inside closed O'Neill cylinders.
 */
export function applyArrivalProfile(
  pose: FastTravelPose,
  profileId: ArrivalProfileId,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends'>,
  groundH: number,
  preserveSpecialMode = false,
): FastTravelPose {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const safeGround = Number.isFinite(groundH) ? groundH : 0;
  const normPos = normalisePos(pose.pos, C);
  const profile = getArrivalProfile(profileId);

  if (profile.id === 'walk') {
    if (preserveSpecialMode && pose.mode === 'fly' && normPos.h > safeGround + 24) {
      return {
        pos: normPos,
        look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
        mode: 'fly',
      };
    }
    if (safeGround <= 0.25) {
      return {
        pos: { ...normPos, h: Math.max(normPos.h, FLY_WATER_CLEARANCE_M) },
        look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
        mode: 'fly',
      };
    }
    return {
      pos: { ...normPos, h: safeGround + WALK_EYE_CLEARANCE_M },
      look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
      mode: 'walk',
    };
  }

  let targetH = Math.max(0, safeGround) + profile.aglM;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    targetH = Math.min(targetH, Math.max(36, spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
  }
  return {
    pos: { ...normPos, h: targetH },
    look: [pose.look[0], clamp(Math.min(pose.look[1], -0.06), -1.45, 1.45)],
    mode: 'fly',
  };
}

/**
 * Guards a warp target on O'Neill Option B banded cylinders (`ends === 'caps'`, `bands >= 2`,
 * handling both even `6` and odd `3` -> `3L+3W` strips): if the target lands inside a glass window
 * strip, nudges it cleanly onto the nearest habitable Land Strip center and resamples ground height.
 */
export function guardOneillWarpTarget(
  target: FastTravelPose,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands'>,
  sampleHeightM: HeightSampler,
): OneillWarpGuardResult {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const normPos = normalisePos(target.pos, C);
  const pairs = resolveOneillBandPairs(spec);
  if (pairs <= 0) {
    return {
      pose: {
        pos: normPos,
        look: [target.look[0], clamp(target.look[1], -1.45, 1.45)],
        mode: target.mode,
      },
      nudgedFromWindow: false,
      stripNumber: 0,
      totalLandStrips: 0,
      groundH: safeSampleH(sampleHeightM, normPos),
    };
  }

  const sAbs = absS(normPos);
  const inWindow = isWindowStripAt(spec, sAbs);
  const safeS = inWindow ? snapToSafeLandStripS(spec, sAbs) : sAbs;
  const safePos = inWindow ? posFromAbsS(safeS, normPos.u, normPos.h, C) : normPos;
  const groundH = safeSampleH(sampleHeightM, safePos);
  const stripIdx = Math.floor((floorMod(safeS, C) / C) * pairs) % pairs;

  return {
    pose: {
      pos: safePos,
      look: [target.look[0], clamp(target.look[1], -1.45, 1.45)],
      mode: target.mode,
    },
    nudgedFromWindow: inWindow,
    stripNumber: stripIdx + 1,
    totalLandStrips: pairs,
    groundH,
  };
}

/**
 * Builds 1-click **Land Strip 1 / 2 / 3 ...** shortcuts for closed O'Neill Option B cylinders
 * (`ends === 'caps'`, `bands >= 2`). Returns an empty array on open rings & Option A cylinders.
 */
export function buildOneillLandStripShortcuts(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): readonly ScenicDestination[] {
  const pairs = resolveOneillBandPairs(spec);
  if (pairs <= 0) return [];
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 20_480,
  );
  const normOrigin = normalisePos(origin, C);
  const originU = clampUInsideRing(spec, normOrigin.u);
  const count = Math.min(pairs, 6);
  const out: ScenicDestination[] = [];

  for (let i = 0; i < count; i++) {
    const centerS = ((i + 0.25) / pairs) * C;
    const basePos = posFromAbsS(centerS, originU * 0.5, 0, C);
    const groundH = safeSampleH(sampleHeightM, basePos);
    const overWater = groundH <= 0.25;
    const dist = dhypot(deltaPosS(normOrigin, basePos, C), basePos.u - normOrigin.u);
    out.push({
      id: `oneill-land-strip-${i + 1}`,
      kind: 'land-strip',
      label: `Land Strip ${i + 1}/${pairs}`,
      subtitle: overWater
        ? `${formatDistanceM(dist)} away · water flyover`
        : `${Math.round(groundH)} m elev · ${formatDistanceM(dist)} away`,
      pos: {
        ...basePos,
        h: overWater ? FLY_WATER_CLEARANCE_M : groundH + WALK_EYE_CLEARANCE_M,
      },
      look: [Math.PI * 0.5, -0.04],
      mode: overWater ? 'fly' : 'walk',
      groundH,
      distanceM: dist,
    });
  }
  return out;
}

/** Prepends a departure stop onto session warp history, deduping near-identical stops and capping at 6. */
export function pushWarpHistory(
  existing: readonly FastTravelHistoryEntry[],
  label: string,
  pose: FastTravelPose,
  circumferenceM: number,
  nowMs: number,
): readonly FastTravelHistoryEntry[] {
  const C = Math.max(TILE_BASE_M, Number.isFinite(circumferenceM) ? circumferenceM : 262_144);
  const normPos = normalisePos(pose.pos, C);
  const top = existing[0];
  if (top) {
    const d = dhypot(
      dhypot(deltaPosS(top.pos, normPos, C), top.pos.u - normPos.u),
      top.pos.h - normPos.h,
    );
    if (d < 5 && top.mode === pose.mode) return existing;
  }
  const safeLabel = sanitizeBookmarkName(label) || 'Previous Spot';
  const entry: FastTravelHistoryEntry = {
    id: `hist-${Math.trunc(nowMs).toString(36)}-${existing.length}`,
    label: safeLabel,
    pos: normPos,
    look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
    mode: pose.mode,
    visitedAtMs: nowMs,
  };
  return [entry, ...existing].slice(0, FAST_TRAVEL_MAX_HISTORY);
}

const RAD_TO_DEG = 180 / Math.PI;

function roundKm(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1_000) / 1_000 : 0;
}

/**
 * Builds a canonical `@arcward/address` shareable link (`/r/<ring>/<sector>/<x>,<y>` or
 * `/w/<ring>/<sector>/<x>,<y>`) that round-trips cleanly through `parseAddress` & `placeFromAddress`.
 */
export function buildBookmarkShareUrl(
  pathname: string,
  ringName: string,
  bookmark: Pick<FastTravelBookmark, 'pos' | 'mode'> & {
    readonly look?: readonly [number, number];
  },
  specOrCircumference: RingSpec | number,
  options?: BookmarkShareUrlOptions,
): string {
  const shared = pathname.startsWith('/w/');
  const safeRing = ringName.replace(/[^a-zA-Z0-9_-]/g, '') || 'amber-hollow';
  const spec: RingSpec =
    typeof specOrCircumference === 'number'
      ? ({
          name: safeRing,
          circumferenceM: Math.max(
            TILE_BASE_M,
            Number.isFinite(specOrCircumference) ? specOrCircumference : 262_144,
          ),
          widthM: 64_000,
          ringClass: 'bishop',
          radiusM: 1_000_000,
        } as RingSpec)
      : specOrCircumference;

  const normPos = normalisePos(bookmark.pos, Math.max(TILE_BASE_M, spec.circumferenceM));
  const sec = sectorOf(spec, normPos);

  const overrides: RingOverrides = options?.overrides
    ? { ...options.overrides }
    : spec.ringClass && spec.ringClass !== 'great'
      ? { ringClass: spec.ringClass }
      : {};
  const flags = options?.flags ? [...options.flags] : [];

  const addr: WorldAddress = {
    ring: safeRing,
    shared,
    sector: sec.sector,
    x: roundKm(sec.x),
    y: roundKm(sec.y),
    overrides,
    flags,
  };

  if (bookmark.mode === 'fly' && Number.isFinite(normPos.h) && normPos.h > 0) {
    addr.alt = Math.round(normPos.h);
  }
  if (
    Array.isArray(bookmark.look) &&
    bookmark.look.length >= 2 &&
    Number.isFinite(bookmark.look[0]) &&
    Number.isFinite(bookmark.look[1])
  ) {
    addr.look = [
      floorMod(bookmark.look[0] * RAD_TO_DEG, 360),
      clamp(bookmark.look[1] * RAD_TO_DEG, -90, 90),
    ];
  }
  if (options?.gen) {
    addr.gen = options.gen;
  }

  return formatAddress(addr);
}
