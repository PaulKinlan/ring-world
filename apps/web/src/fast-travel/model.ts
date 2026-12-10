// Pure deterministic Scenic Waypoint Scanner, Swoop-Warp Animator & Bookmark Store
// for `?flags=fast-travel` (#331, #2219). Zero DOM or worker side effects.
import { formatAddress, parseAddress } from '@arcward/address';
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
import { placeFromAddress, sectorOf } from '../world.ts';

export const FAST_TRAVEL_STORAGE_KEY = 'arcward.fasttravel.v1';
export const MAX_FAST_TRAVEL_STORAGE_BYTES = 131_072;
export const MAX_FAST_TRAVEL_STORED_RINGS = 64;
export const FAST_TRAVEL_SWOOP_DURATION_MS = 1_200;
export const FAST_TRAVEL_MAX_BOOKMARKS_PER_RING = 24;
export const FAST_TRAVEL_MAX_NAME_LEN = 48;
export const FAST_TRAVEL_MAX_HISTORY = 6;
export const FAST_TRAVEL_MAX_BREADCRUMB = 5;
export const FAST_TRAVEL_BEACON_EVENT = 'arcward:gear-beacon-deployed';
export const FAST_TRAVEL_RELAY_EVENT = 'arcward:transit-relay-repaired';

export type FastTravelCategoryId =
  | 'all'
  | 'habitats'
  | 'oceans-ice'
  | 'peaks-canyons'
  | 'arid-volcanic'
  | 'lush-wetlands';

export interface FastTravelCategoryMeta {
  readonly id: FastTravelCategoryId;
  readonly label: string;
}

export const FAST_TRAVEL_CATEGORIES: readonly FastTravelCategoryMeta[] = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'habitats', label: 'Habitats' },
  { id: 'oceans-ice', label: 'Oceans & Ice' },
  { id: 'peaks-canyons', label: 'Peaks & Canyons' },
  { id: 'arid-volcanic', label: 'Arid & Volcanic' },
  { id: 'lush-wetlands', label: 'Lush & Wetlands' },
]);

export interface FastTravelGeneratorMeta {
  readonly id: string;
  readonly name: string;
  readonly category: Exclude<FastTravelCategoryId, 'all'>;
}

export const FAST_TRAVEL_GENERATOR_CATALOG: readonly FastTravelGeneratorMeta[] = Object.freeze([
  { id: 'ring-v1', name: 'Classic Ringworld', category: 'habitats' },
  { id: 'oneill-habitat-v1', name: "O'Neill Cylinder", category: 'habitats' },
  { id: 'topopolis-v1', name: 'Topopolis', category: 'habitats' },
  { id: 'oneill-banded-v1', name: "O'Neill 3+3 Banded", category: 'habitats' },
  { id: 'archipelago-v1', name: 'Archipelago Sea', category: 'oceans-ice' },
  { id: 'alpine-fjord-v1', name: 'Alpine Fjords', category: 'oceans-ice' },
  { id: 'coral-atoll-v1', name: 'Coral Atolls', category: 'oceans-ice' },
  { id: 'glacial-icecap-v1', name: 'Glacial Icecap', category: 'oceans-ice' },
  { id: 'glacial-lagoons-v1', name: 'Iceberg Glacial Lagoons', category: 'oceans-ice' },
  { id: 'sea-stacks-v1', name: 'Sea Stacks', category: 'oceans-ice' },
  { id: 'bioluminescent-fjords-v1', name: 'Bioluminescent Fjords', category: 'oceans-ice' },
  { id: 'canyon-rift-v1', name: 'Canyon Rift', category: 'peaks-canyons' },
  { id: 'fist-of-god-v1', name: 'Fist-of-God Spire', category: 'peaks-canyons' },
  { id: 'karst-towers-v1', name: 'Karst Towers', category: 'peaks-canyons' },
  { id: 'mesa-buttes-v1', name: 'Mesa Buttes', category: 'peaks-canyons' },
  { id: 'basalt-columns-v1', name: 'Basalt Columns', category: 'peaks-canyons' },
  { id: 'volcanic-caldera-v1', name: 'Volcanic Calderas', category: 'arid-volcanic' },
  { id: 'desert-dunes-v1', name: 'Desert Dunes', category: 'arid-volcanic' },
  { id: 'salt-flats-v1', name: 'Salar Salt Flats', category: 'arid-volcanic' },
  { id: 'badlands-hoodoos-v1', name: 'Painted Badlands & Hoodoos', category: 'arid-volcanic' },
  { id: 'obsidian-steppes-v1', name: 'Obsidian Steppes', category: 'arid-volcanic' },
  { id: 'terraced-garden-v1', name: 'Terraced Gardens', category: 'lush-wetlands' },
  { id: 'braided-delta-v1', name: 'Braided Delta', category: 'lush-wetlands' },
  { id: 'cloud-forest-v1', name: 'Tepui Cloud Forest', category: 'lush-wetlands' },
  { id: 'limestone-cenotes-v1', name: 'Limestone Cenotes', category: 'lush-wetlands' },
  { id: 'mangrove-deltas-v1', name: 'Mangrove Deltas', category: 'lush-wetlands' },
  { id: 'redwood-calderas-v1', name: 'Redwood Calderas', category: 'lush-wetlands' },
]);

const GENERATOR_META_BY_ID = new Map<string, FastTravelGeneratorMeta>(
  FAST_TRAVEL_GENERATOR_CATALOG.map((entry) => [entry.id, entry]),
);

/** True iff `id` matches a curated generator entry in `FAST_TRAVEL_GENERATOR_CATALOG` (case-insensitive). */
export function hasCuratedFastTravelGenerator(id: string | undefined): boolean {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  return key.length > 0 && GENERATOR_META_BY_ID.has(key);
}

function titleCaseGeneratorId(id: string): string {
  const cleaned = id
    .replace(/-v\d+$/i, '')
    .split(/[-_\s]+/)
    .filter(Boolean);
  if (cleaned.length === 0) return 'Ringworld';
  return cleaned.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Resolves human-readable name & biome category for any built-in (26/26) or future (27+) generator ID. */
export function getFastTravelGeneratorMeta(id: string | undefined): FastTravelGeneratorMeta {
  const raw = typeof id === 'string' && id.trim() ? id.trim() : 'ring-v1';
  const normalized = raw.toLowerCase();
  const found = GENERATOR_META_BY_ID.get(normalized);
  if (found) return found;
  return { id: raw, name: titleCaseGeneratorId(raw), category: 'habitats' };
}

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
  | 'curated'
  | 'shelter-beacon'
  | 'transit-relay'
  | 'bookmark';

export interface GeneratorCuratedSpot {
  readonly id: string;
  readonly label: string;
  readonly tagline: string;
  readonly sFrac: number;
  readonly uFrac: number;
  readonly preferredAglM: number;
  readonly look: readonly [number, number];
  readonly preferFly?: boolean;
}

export interface ParsedWarpImport {
  readonly pose: FastTravelPose;
  readonly label: string;
  readonly source: 'query' | 'address' | 'coords';
  readonly nudgedFromWindow: boolean;
  readonly stripNumber: number;
  readonly totalLandStrips: number;
  readonly clampedCeiling: boolean;
  readonly groundH: number;
}

export type ParseFastTravelImportResult =
  | { readonly ok: true; readonly result: ParsedWarpImport }
  | { readonly ok: false; readonly error: string };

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

/**
 * Returns O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * defaulted/non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1`), or `0` on open rings
 * and explicit Option A (`bands <= 1`).
 */
export function resolveOneillBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapFastTravelAbsS(
  pos: Pick<RingPos, 'ts0' | 's'>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || tilesAround <= 0) return 0;
  const wrappedTs0 = floorMod(ts0, tilesAround);
  const wrappedS = floorMod(s, circumferenceM);
  const w = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return w === 0 ? 0 : w;
}

/**
 * True when `sAbsM` lies inside an Option B transparent window strip (`p >= 0.46` conservative margin
 * to avoid landing right on the retaining-wall glass seam). Strictly `false` on open rings & Option A.
 */
export function isWindowStripAt(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'>,
  sAbsM: number,
  margin = 0.04,
): boolean {
  const pairs = resolveOneillBandPairs(spec);
  if (
    pairs <= 0 ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(sAbsM)
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0.04;
  const f = floorMod(sAbsM, spec.circumferenceM) / spec.circumferenceM;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/** Projects any `sAbsM` onto the nearest safe interior land strip when on an Option B banded cylinder. */
export function snapToSafeLandStripS(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'>,
  sAbsM: number,
): number {
  const c =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 262_144;
  const wrapped = floorMod(Number.isFinite(sAbsM) ? sAbsM : 0, c);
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
  try {
    const h = sampleHeightM(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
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

const SHARED_FT_TEXT_ENCODER = new TextEncoder();

function exceedsFastTravelStorageBytes(raw: string): boolean {
  if (raw.length > MAX_FAST_TRAVEL_STORAGE_BYTES) return true;
  if (raw.length * 3 <= MAX_FAST_TRAVEL_STORAGE_BYTES) return false;
  return SHARED_FT_TEXT_ENCODER.encode(raw).byteLength > MAX_FAST_TRAVEL_STORAGE_BYTES;
}

function isSafeStorageRingKey(ringKey: string): boolean {
  return (
    typeof ringKey === 'string' &&
    ringKey.length > 0 &&
    ringKey.length <= 128 &&
    ringKey !== '__proto__' &&
    ringKey !== 'constructor' &&
    ringKey !== 'prototype'
  );
}

function isValidBookmark(v: unknown): v is FastTravelBookmark {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const b = v as Record<string, unknown>;
  if (
    !Object.hasOwn(b, 'id') ||
    !Object.hasOwn(b, 'name') ||
    !Object.hasOwn(b, 'ringKey') ||
    !Object.hasOwn(b, 'mode') ||
    !Object.hasOwn(b, 'savedAtMs') ||
    !Object.hasOwn(b, 'pos') ||
    !Object.hasOwn(b, 'look') ||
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
    Array.isArray(pos) ||
    !Object.hasOwn(pos, 'ts0') ||
    !Object.hasOwn(pos, 's') ||
    !Object.hasOwn(pos, 'u') ||
    !Object.hasOwn(pos, 'h') ||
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

/** Loads persisted bookmarks for `ringKey` from `storage` safely (resilient to malformed/oversized JSON). */
export function loadFastTravelBookmarks(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  ringKey: string,
): readonly FastTravelBookmark[] {
  if (!storage || !isSafeStorageRingKey(ringKey)) return [];
  try {
    const raw = storage.getItem(FAST_TRAVEL_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || exceedsFastTravelStorageBytes(raw)) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const rec = parsed as Record<string, unknown>;
    if (!Object.hasOwn(rec, ringKey)) return [];
    const list = rec[ringKey];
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
  if (!storage || !isSafeStorageRingKey(ringKey)) return false;
  try {
    const map = Object.create(null) as Record<string, FastTravelBookmark[]>;
    const existing = storage.getItem(FAST_TRAVEL_STORAGE_KEY);
    if (
      typeof existing === 'string' &&
      existing.length > 0 &&
      !exceedsFastTravelStorageBytes(existing)
    ) {
      const parsed: unknown = JSON.parse(existing);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        let keptRings = 0;
        for (const k of Object.keys(rec)) {
          if (k === ringKey || !isSafeStorageRingKey(k)) continue;
          if (keptRings >= MAX_FAST_TRAVEL_STORED_RINGS - 1) break;
          const v = rec[k];
          if (Array.isArray(v)) {
            map[k] = v.filter(isValidBookmark).slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
            keptRings++;
          }
        }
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

/** Returns total alternating Option B strips (`6` for `bands: 6`, odd `bands: 3`, or defaulted `oneill-banded-v1`), or `0`. */
export function resolveOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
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
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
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

/**
 * Builds a ceiling-safe (`<= 0.85 * R`) O'Neill Cylinder Axis Vista quick-warp shortcut.
 * Normalizes even `6` & odd `3` Option B bands (`3L+3W`) so the nadir anchor sits on Land Strip 1.
 * Returns `null` on open rings (`ends !== 'caps'`).
 */
export function buildOneillAxisVistaShortcut(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): ScenicDestination | null {
  if (spec.ends !== 'caps' || !Number.isFinite(spec.radiusM) || spec.radiusM <= 0) return null;
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 20_480,
  );
  const normOrigin = normalisePos(origin, C);
  const pairs = resolveOneillBandPairs(spec);
  const targetS = pairs > 0 ? (0.25 / pairs) * C : absS(normOrigin);
  const targetU = clampUInsideRing(spec, 0);
  const maxAltM = Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
  const basePos = posFromAbsS(targetS, targetU, 0, C);
  const groundH = safeSampleH(sampleHeightM, basePos);
  const dist = dhypot(deltaPosS(normOrigin, basePos, C), basePos.u - normOrigin.u);
  return {
    id: 'oneill-axis-vista',
    kind: 'axial-core',
    label: 'Axis Vista (0.85 R)',
    subtitle: `${maxAltM} m ceiling-safe axial overlook · ${formatDistanceM(dist)} away`,
    pos: { ...basePos, h: maxAltM },
    look: [Math.PI * 0.5, -0.14],
    mode: 'fly',
    groundH,
    distanceM: dist,
  };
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

const DEG_TO_RAD = Math.PI / 180;

/** Curated 3-spot generator destinations covering all 20+ built-in Arcward world generators. */
export const GENERATOR_CURATED_SPOTS: Readonly<Record<string, readonly GeneratorCuratedSpot[]>> =
  Object.freeze({
    'ring-v1': [
      {
        id: 'ring-arch-overlook',
        label: 'Archway Highland Overlook',
        tagline: 'Elevated ridge framing the soaring opposite ring arch',
        sFrac: 0.08,
        uFrac: 0.24,
        preferredAglM: 180,
        look: [0, -0.06],
        preferFly: true,
      },
      {
        id: 'ring-sunlit-coast',
        label: 'Sunlit Meridian Coast',
        tagline: 'Gentle coastal shelf along the central ring sea',
        sFrac: 0.36,
        uFrac: -0.18,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.6, -0.04],
      },
      {
        id: 'ring-rim-vista',
        label: 'Rim-Wall Horizon Vista',
        tagline: 'Panoramic cruise approaching the colossal rim wall',
        sFrac: 0.68,
        uFrac: 0.62,
        preferredAglM: 520,
        look: [Math.PI * 0.5, -0.08],
        preferFly: true,
      },
    ],
    'oneill-habitat-v1': [
      {
        id: 'habitat-parkland',
        label: 'Cylindrical Valley Parkland',
        tagline: 'Lush interior river valley curving gently overhead',
        sFrac: 0.12,
        uFrac: 0.08,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [Math.PI * 0.5, 0.04],
      },
      {
        id: 'habitat-endcap-overlook',
        label: 'End-Cap Horizon Ridge',
        tagline: 'Elevated ridge looking toward the axial docking hemisphere',
        sFrac: 0.44,
        uFrac: 0.42,
        preferredAglM: 220,
        look: [Math.PI * 0.5, -0.05],
        preferFly: true,
      },
      {
        id: 'habitat-lowg-axis',
        label: 'Low-G Axial Promenade',
        tagline: 'High-altitude glide beneath the central spin axis',
        sFrac: 0.76,
        uFrac: -0.14,
        preferredAglM: 1_200,
        look: [0, -0.12],
        preferFly: true,
      },
    ],
    'topopolis-v1': [
      {
        id: 'habitat-parkland',
        label: 'Cylindrical Valley Parkland',
        tagline: 'Lush interior river valley curving gently overhead',
        sFrac: 0.12,
        uFrac: 0.08,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [Math.PI * 0.5, 0.04],
      },
      {
        id: 'habitat-endcap-overlook',
        label: 'End-Cap Horizon Ridge',
        tagline: 'Elevated ridge looking toward the axial docking hemisphere',
        sFrac: 0.44,
        uFrac: 0.42,
        preferredAglM: 220,
        look: [Math.PI * 0.5, -0.05],
        preferFly: true,
      },
      {
        id: 'habitat-lowg-axis',
        label: 'Low-G Axial Promenade',
        tagline: 'High-altitude glide beneath the central spin axis',
        sFrac: 0.76,
        uFrac: -0.14,
        preferredAglM: 1_200,
        look: [0, -0.12],
        preferFly: true,
      },
    ],
    'oneill-banded-v1': [
      {
        id: 'banded-strip-one',
        label: 'Strip 1 Agricultural Valley',
        tagline: 'Habitable land strip flanked by twin solarium windows',
        sFrac: 0.25 / 3,
        uFrac: 0.12,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [Math.PI * 0.5, 0.02],
      },
      {
        id: 'banded-strip-two',
        label: 'Strip 2 Highland Promenade',
        tagline: 'Elevated land strip framing opposite strips overhead',
        sFrac: 1.25 / 3,
        uFrac: -0.22,
        preferredAglM: 260,
        look: [-Math.PI * 0.5, -0.06],
        preferFly: true,
      },
      {
        id: 'banded-strip-three',
        label: 'Strip 3 Axial Mirror Vista',
        tagline: 'High soar above Land Strip 3 toward the 45° solar mirrors',
        sFrac: 2.25 / 3,
        uFrac: 0.28,
        preferredAglM: 900,
        look: [Math.PI * 0.5, -0.1],
        preferFly: true,
      },
    ],
    'archipelago-v1': [
      {
        id: 'arch-volcanic-isle',
        label: 'Emerald Volcanic Isle',
        tagline: 'Sheltered turquoise bay beneath an island summit',
        sFrac: 0.11,
        uFrac: 0.14,
        preferredAglM: 140,
        look: [0.3, -0.08],
        preferFly: true,
      },
      {
        id: 'arch-shoal-crossing',
        label: 'Coral Shelf Crossing',
        tagline: 'Low skim above glowing shallow reef lagoons',
        sFrac: 0.42,
        uFrac: -0.26,
        preferredAglM: 90,
        look: [1.1, -0.07],
        preferFly: true,
      },
      {
        id: 'arch-chain-vista',
        label: 'Island Chain Panorama',
        tagline: 'High vista surveying a sweeping archipelago arc',
        sFrac: 0.74,
        uFrac: 0.32,
        preferredAglM: 640,
        look: [0, -0.12],
        preferFly: true,
      },
    ],
    'canyon-rift-v1': [
      {
        id: 'canyon-chasm-floor',
        label: 'Rift River Floor',
        tagline: 'Deep sandstone gorge winding between towering strata',
        sFrac: 0.14,
        uFrac: 0.04,
        preferredAglM: 90,
        look: [0, -0.04],
        preferFly: true,
      },
      {
        id: 'canyon-rim-overlook',
        label: 'Stratified Rim Overlook',
        tagline: 'High plateau brink peering down into the central chasm',
        sFrac: 0.46,
        uFrac: 0.38,
        preferredAglM: 220,
        look: [-Math.PI * 0.5, -0.14],
        preferFly: true,
      },
      {
        id: 'canyon-tributary-bend',
        label: 'Red-Wall Tributary Bend',
        tagline: 'Dramatic cliff intersection carved by ancient floods',
        sFrac: 0.79,
        uFrac: -0.28,
        preferredAglM: 340,
        look: [0.4, -0.1],
        preferFly: true,
      },
    ],
    'alpine-fjord-v1': [
      {
        id: 'fjord-sea-inlet',
        label: 'Glacial Sea-Inlet',
        tagline: 'Deep U-shaped fjord mirroring towering snow peaks',
        sFrac: 0.1,
        uFrac: 0.06,
        preferredAglM: 120,
        look: [0.2, -0.06],
        preferFly: true,
      },
      {
        id: 'fjord-hanging-tarn',
        label: 'Hanging Cirque Tarn',
        tagline: 'Alpine basin perched high above the fjord waters',
        sFrac: 0.43,
        uFrac: 0.44,
        preferredAglM: 260,
        look: [-1.2, -0.1],
        preferFly: true,
      },
      {
        id: 'fjord-summit-pass',
        label: 'Snowline Summit Pass',
        tagline: 'High soaring corridor across glaciated ridges',
        sFrac: 0.77,
        uFrac: -0.36,
        preferredAglM: 680,
        look: [0, -0.12],
        preferFly: true,
      },
    ],
    'terraced-garden-v1': [
      {
        id: 'garden-stepped-valley',
        label: 'Stepped Terrace Valley',
        tagline: 'Contoured emerald agricultural terraces and canals',
        sFrac: 0.12,
        uFrac: 0.12,
        preferredAglM: 140,
        look: [0.4, -0.08],
        preferFly: true,
      },
      {
        id: 'garden-canal-promenade',
        label: 'Grand Irrigation Canal',
        tagline: 'Geometric reflective waterways cutting across the ring',
        sFrac: 0.45,
        uFrac: -0.16,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0, -0.03],
      },
      {
        id: 'garden-amphitheatre',
        label: 'Upper Terrace Amphitheatre',
        tagline: 'High panorama over concentric cultivated hillsides',
        sFrac: 0.78,
        uFrac: 0.48,
        preferredAglM: 420,
        look: [-Math.PI * 0.5, -0.1],
        preferFly: true,
      },
    ],
    'volcanic-caldera-v1': [
      {
        id: 'caldera-crater-lake',
        label: 'Turquoise Crater Lake',
        tagline: 'Sunlit sunken caldera lagoon ringed by dark basalt cliffs',
        sFrac: 0.13,
        uFrac: 0.06,
        preferredAglM: 160,
        look: [0.5, -0.1],
        preferFly: true,
      },
      {
        id: 'caldera-basalt-rim',
        label: 'Basalt Rim Crest',
        tagline: 'High volcanic ridge overlooking twin caldera basins',
        sFrac: 0.47,
        uFrac: 0.34,
        preferredAglM: 320,
        look: [-1.1, -0.12],
        preferFly: true,
      },
      {
        id: 'caldera-geothermal-plain',
        label: 'Obsidian Outflow Plain',
        tagline: 'Sweeping lava aprons sloping toward coastal coves',
        sFrac: 0.81,
        uFrac: -0.32,
        preferredAglM: 480,
        look: [0, -0.09],
        preferFly: true,
      },
    ],
    'coral-atoll-v1': [
      {
        id: 'atoll-turquoise-lagoon',
        label: 'Turquoise Ring Lagoon',
        tagline: 'Crystal-shallow lagoon framed by white-sand cays',
        sFrac: 0.09,
        uFrac: 0.08,
        preferredAglM: 95,
        look: [0.3, -0.09],
        preferFly: true,
      },
      {
        id: 'atoll-barrier-reef',
        label: 'Sunlit Barrier Reef',
        tagline: 'Bright coral crescent bordering the deep cobalt drop-off',
        sFrac: 0.41,
        uFrac: -0.24,
        preferredAglM: 140,
        look: [1.3, -0.1],
        preferFly: true,
      },
      {
        id: 'atoll-cobalt-arc',
        label: 'Atoll Chain Panorama',
        tagline: 'High aerial view across nested turquoise reef rings',
        sFrac: 0.75,
        uFrac: 0.28,
        preferredAglM: 620,
        look: [0, -0.14],
        preferFly: true,
      },
    ],
    'desert-dunes-v1': [
      {
        id: 'dunes-star-erg',
        label: 'Golden Erg Crestline',
        tagline: 'Wind-sculpted asymmetric barchan dunes stretching to the horizon',
        sFrac: 0.11,
        uFrac: 0.14,
        preferredAglM: 110,
        look: [0.2, -0.07],
        preferFly: true,
      },
      {
        id: 'dunes-emerald-oasis',
        label: 'Sunken Emerald Oasis',
        tagline: 'Sheltered spring pool nestled among wind-carved sand basins',
        sFrac: 0.44,
        uFrac: -0.08,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0, -0.02],
      },
      {
        id: 'dunes-yardang-ridge',
        label: 'Yardang Sandstone Ridge',
        tagline: 'Elevated desert mesa catching golden-hour sand streamers',
        sFrac: 0.76,
        uFrac: 0.44,
        preferredAglM: 380,
        look: [-1.0, -0.1],
        preferFly: true,
      },
    ],
    'glacial-icecap-v1': [
      {
        id: 'icecap-nunatak-ridge',
        label: 'Granite Nunatak Overlook',
        tagline: 'Dark granite peaks piercing the luminous polar ice dome',
        sFrac: 0.12,
        uFrac: 0.26,
        preferredAglM: 240,
        look: [0.3, -0.08],
        preferFly: true,
      },
      {
        id: 'icecap-outlet-bay',
        label: 'Meltwater Outlet Fjord',
        tagline: 'Glacier tongue meeting icy coastal bay waters',
        sFrac: 0.46,
        uFrac: -0.34,
        preferredAglM: 140,
        look: [1.1, -0.09],
        preferFly: true,
      },
      {
        id: 'icecap-polar-dome',
        label: 'High Polar Ice Dome',
        tagline: 'Expansive glacial plateau ideal for diamond dust & halo arcs',
        sFrac: 0.8,
        uFrac: 0.1,
        preferredAglM: 580,
        look: [0, -0.1],
        preferFly: true,
      },
    ],
    'fist-of-god-v1': [
      {
        id: 'fog-spire-approach',
        label: 'Impact Spire Approach',
        tagline: 'Dramatic low cruise approaching the towering central mountain',
        sFrac: 0.08,
        uFrac: 0.16,
        preferredAglM: 260,
        look: [0, -0.05],
        preferFly: true,
      },
      {
        id: 'fog-ejecta-apron',
        label: 'Radial Ejecta Ridge',
        tagline: 'Sweeping highland apron radiating from the impact peak',
        sFrac: 0.42,
        uFrac: -0.28,
        preferredAglM: 420,
        look: [0.8, -0.09],
        preferFly: true,
      },
      {
        id: 'fog-summit-soar',
        label: 'High Stratospheric Vista',
        tagline: 'Soaring overview framing the colossal Fist-of-God silhouette',
        sFrac: 0.75,
        uFrac: 0.24,
        preferredAglM: 1_100,
        look: [-0.6, -0.14],
        preferFly: true,
      },
    ],
    'karst-towers-v1': [
      {
        id: 'karst-spire-corridor',
        label: 'Guilin Spire Corridor',
        tagline: 'Emerald limestone towers mirrored in winding valley rivers',
        sFrac: 0.11,
        uFrac: 0.08,
        preferredAglM: 150,
        look: [0.25, -0.06],
        preferFly: true,
      },
      {
        id: 'karst-sinkhole-basin',
        label: 'Jade Sinkhole Basin',
        tagline: 'Sheltered cenote pool framed by sheer karst silhouettes',
        sFrac: 0.45,
        uFrac: -0.22,
        preferredAglM: 180,
        look: [1.0, -0.08],
        preferFly: true,
      },
      {
        id: 'karst-mist-panorama',
        label: 'Tower Forest Panorama',
        tagline: 'High glide over misty limestone clusters and river bends',
        sFrac: 0.78,
        uFrac: 0.34,
        preferredAglM: 540,
        look: [-0.5, -0.12],
        preferFly: true,
      },
    ],
    'braided-delta-v1': [
      {
        id: 'delta-alluvial-channels',
        label: 'Sunlit Braided Channels',
        tagline: 'Interweaving shallow river threads and bright sand shoals',
        sFrac: 0.1,
        uFrac: 0.04,
        preferredAglM: 120,
        look: [0.15, -0.09],
        preferFly: true,
      },
      {
        id: 'delta-oxbow-lagoon',
        label: 'Oxbow Crescent Lagoon',
        tagline: 'Calm alluvial island flanked by curved emerald oxbows',
        sFrac: 0.43,
        uFrac: -0.26,
        preferredAglM: 140,
        look: [0.9, -0.08],
        preferFly: true,
      },
      {
        id: 'delta-estuary-vista',
        label: 'Wide Delta Panorama',
        tagline: 'High soar showcasing the entire braided watershed network',
        sFrac: 0.77,
        uFrac: 0.32,
        preferredAglM: 560,
        look: [0, -0.14],
        preferFly: true,
      },
    ],
    'mesa-buttes-v1': [
      {
        id: 'mesa-monument-valley',
        label: 'Monument Butte Valley',
        tagline: 'Iconic stratified red-rock mesas rising over crimson sands',
        sFrac: 0.12,
        uFrac: 0.1,
        preferredAglM: 170,
        look: [0.2, -0.06],
        preferFly: true,
      },
      {
        id: 'mesa-arroyo-oasis',
        label: 'Red-Sand Arroyo Oasis',
        tagline: 'Winding dry wash hiding an emerald desert spring pool',
        sFrac: 0.46,
        uFrac: -0.18,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.5, -0.03],
      },
      {
        id: 'mesa-caprock-soar',
        label: 'Caprock Tableland Vista',
        tagline: 'High cruise surveying flat-topped sandstone monoliths',
        sFrac: 0.79,
        uFrac: 0.36,
        preferredAglM: 580,
        look: [-0.7, -0.11],
        preferFly: true,
      },
    ],
    'basalt-columns-v1': [
      {
        id: 'basalt-causeway-headland',
        label: 'Causeway Basalt Headland',
        tagline: 'Stepped dark columnar cliffs above crashing emerald surf',
        sFrac: 0.11,
        uFrac: 0.18,
        preferredAglM: 140,
        look: [0.35, -0.08],
        preferFly: true,
      },
      {
        id: 'basalt-sea-stacks',
        label: 'Offshore Sea-Stack Channel',
        tagline: 'Dramatic basalt spires jutting from sheltered coastal coves',
        sFrac: 0.44,
        uFrac: -0.24,
        preferredAglM: 160,
        look: [1.1, -0.09],
        preferFly: true,
      },
      {
        id: 'basalt-coastal-vista',
        label: 'Columnar Coast Panorama',
        tagline: 'High flight along terraced headlands and ocean coves',
        sFrac: 0.77,
        uFrac: 0.38,
        preferredAglM: 520,
        look: [-0.8, -0.11],
        preferFly: true,
      },
    ],
    'salt-flats-v1': [
      {
        id: 'salar-mirror-pan',
        label: 'Uyuni Mirror Brine Pan',
        tagline: 'Glass-calm shallow turquoise salt pan reflecting the ring arch',
        sFrac: 0.12,
        uFrac: 0.04,
        preferredAglM: 90,
        look: [0, -0.05],
        preferFly: true,
      },
      {
        id: 'salar-crystalline-plain',
        label: 'Crystalline Salt Expanse',
        tagline: 'Vast luminous white mineral plain stretching to the horizon',
        sFrac: 0.45,
        uFrac: -0.16,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.4, -0.02],
      },
      {
        id: 'salar-cordillera-rim',
        label: 'Highland Cordillera Overlook',
        tagline: 'Snow-dusted border ridge framing the glowing salt basin below',
        sFrac: 0.78,
        uFrac: 0.64,
        preferredAglM: 460,
        look: [-Math.PI * 0.5, -0.12],
        preferFly: true,
      },
    ],
    'cloud-forest-v1': [
      {
        id: 'tepui-emerald-summit',
        label: 'Roraima Emerald Tabletop',
        tagline: 'Towering flat-topped tepui plateau floating above valley mist',
        sFrac: 0.13,
        uFrac: 0.16,
        preferredAglM: 220,
        look: [0.25, -0.07],
        preferFly: true,
      },
      {
        id: 'tepui-plunge-basin',
        label: 'Jungle Waterfall Basin',
        tagline: 'Misty rainforest river winding past sheer sandstone walls',
        sFrac: 0.46,
        uFrac: -0.14,
        preferredAglM: 120,
        look: [0.8, -0.06],
        preferFly: true,
      },
      {
        id: 'tepui-cloud-canopy',
        label: 'Cloud-Forest Panorama',
        tagline: 'High soaring corridor across emerald plateaus and gorges',
        sFrac: 0.79,
        uFrac: 0.34,
        preferredAglM: 640,
        look: [-0.6, -0.12],
        preferFly: true,
      },
    ],
    'badlands-hoodoos-v1': [
      {
        id: 'badlands-hoodoo-amphitheater',
        label: 'Painted Hoodoo Amphitheater',
        tagline: 'Fluted terracotta spires and layered sandstone strata',
        sFrac: 0.12,
        uFrac: 0.14,
        preferredAglM: 160,
        look: [0.3, -0.07],
        preferFly: true,
      },
      {
        id: 'badlands-ochre-arroyo',
        label: 'Ochre Arroyo Gorge',
        tagline: 'Winding red-rock canyon floor beneath towering caprock fins',
        sFrac: 0.45,
        uFrac: -0.2,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.65, -0.03],
      },
      {
        id: 'badlands-stratified-crown',
        label: 'Stratified Mesa Crown',
        tagline: 'High glide over painted badland ridges and dry washes',
        sFrac: 0.78,
        uFrac: 0.34,
        preferredAglM: 540,
        look: [-0.55, -0.12],
        preferFly: true,
      },
    ],
    'glacial-lagoons-v1': [
      {
        id: 'glacial-iceberg-bay',
        label: 'Jökulsárlón Iceberg Bay',
        tagline: 'Turquoise proglacial lagoon studded with drifting blue ice',
        sFrac: 0.11,
        uFrac: 0.08,
        preferredAglM: 130,
        look: [0.25, -0.08],
        preferFly: true,
      },
      {
        id: 'glacial-terminal-wall',
        label: 'Terminal Glacier Wall',
        tagline: 'Sheer crevassed ice front calving into cold meltwater bays',
        sFrac: 0.44,
        uFrac: -0.24,
        preferredAglM: 220,
        look: [0.95, -0.09],
        preferFly: true,
      },
      {
        id: 'glacial-moraine-vista',
        label: 'Moraine Lagoon Panorama',
        tagline: 'High overlook tracing glacial outwash plains to the sea',
        sFrac: 0.77,
        uFrac: 0.36,
        preferredAglM: 560,
        look: [-0.65, -0.12],
        preferFly: true,
      },
    ],
    'sea-stacks-v1': [
      {
        id: 'sea-stacks-chalk-pillars',
        label: 'Chalk Sea-Stack Pillars',
        tagline: 'Soaring coastal chalk spires rising from foaming surf shelves',
        sFrac: 0.14,
        uFrac: 0.1,
        preferredAglM: 140,
        look: [0.22, -0.07],
        preferFly: true,
      },
      {
        id: 'sea-stacks-tidal-arch',
        label: 'Tidal Sea-Arch Cove',
        tagline: 'Wave-carved limestone headland archway above turquoise shoals',
        sFrac: 0.48,
        uFrac: -0.18,
        preferredAglM: 95,
        look: [0.78, -0.05],
        preferFly: true,
      },
      {
        id: 'sea-stacks-headland-promenade',
        label: 'Headland Cliff Promenade',
        tagline: 'High grassy bluff sweeping across offshore stack chains',
        sFrac: 0.81,
        uFrac: 0.28,
        preferredAglM: 420,
        look: [-0.52, -0.11],
        preferFly: true,
      },
    ],
    'limestone-cenotes-v1': [
      {
        id: 'cenotes-emerald-sinkhole',
        label: 'Emerald Cenote Sinkhole',
        tagline: 'Sunlit limestone collapse shaft opening into a sapphire pool',
        sFrac: 0.16,
        uFrac: 0.12,
        preferredAglM: 150,
        look: [0.35, -0.09],
        preferFly: true,
      },
      {
        id: 'cenotes-karst-canopy-rim',
        label: 'Karst Canopy Rim',
        tagline: 'Lush jungle plateau riddled with turquoise water-filled dolines',
        sFrac: 0.51,
        uFrac: -0.22,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.6, -0.04],
      },
      {
        id: 'cenotes-basin-vista',
        label: 'Subterranean Aquifer Overlook',
        tagline: 'Panoramic ridge view linking emerald cenote rings to the coast',
        sFrac: 0.83,
        uFrac: 0.3,
        preferredAglM: 480,
        look: [-0.58, -0.12],
        preferFly: true,
      },
    ],
    'mangrove-deltas-v1': [
      {
        id: 'mangrove-estuary-maze',
        label: 'Mangrove Estuary Maze',
        tagline: 'Interlacing tidal creeks threading verdant root-arch islands',
        sFrac: 0.13,
        uFrac: 0.08,
        preferredAglM: 120,
        look: [0.28, -0.07],
        preferFly: true,
      },
      {
        id: 'mangrove-stilted-shoal',
        label: 'Tidal Shoal Sandbar',
        tagline: 'Warm brackish lagoon bordered by dense coastal mangrove flats',
        sFrac: 0.47,
        uFrac: -0.16,
        preferredAglM: 160,
        look: [0.72, -0.06],
        preferFly: true,
      },
      {
        id: 'mangrove-delta-panorama',
        label: 'Alluvial Delta Panorama',
        tagline: 'High-altitude view of emerald channels fanning into the sea',
        sFrac: 0.79,
        uFrac: 0.32,
        preferredAglM: 460,
        look: [-0.6, -0.12],
        preferFly: true,
      },
    ],
    'obsidian-steppes-v1': [
      {
        id: 'obsidian-glass-scarp',
        label: 'Obsidian Glass Escarpment',
        tagline: 'Gleaming volcanic glass ridges splitting dark basalt steppes',
        sFrac: 0.15,
        uFrac: 0.14,
        preferredAglM: 190,
        look: [0.32, -0.07],
        preferFly: true,
      },
      {
        id: 'obsidian-fissure-rift',
        label: 'Fissure Rift Corridor',
        tagline: 'Tectonic volcanic trench carving across highland lava benches',
        sFrac: 0.49,
        uFrac: -0.24,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.68, -0.03],
      },
      {
        id: 'obsidian-highland-sweep',
        label: 'Highland Steppe Sweep',
        tagline: 'Soaring panoramic arc over obsidian mesas and ash plains',
        sFrac: 0.82,
        uFrac: 0.34,
        preferredAglM: 580,
        look: [-0.55, -0.12],
        preferFly: true,
      },
    ],
    'bioluminescent-fjords-v1': [
      {
        id: 'biolum-glow-inlet',
        label: 'Luminous Fjord Inlet',
        tagline: 'Twilight tide-pool glow threading sheer glacial basalt walls',
        sFrac: 0.14,
        uFrac: 0.16,
        preferredAglM: 120,
        look: [0.35, -0.08],
        preferFly: true,
      },
      {
        id: 'biolum-hanging-bench',
        label: 'Hanging Glacial Bench',
        tagline: 'Mossy granite terrace overlooking illuminated tidal sounds',
        sFrac: 0.48,
        uFrac: -0.26,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [-0.4, -0.04],
      },
      {
        id: 'biolum-aurora-sound',
        label: 'Phosphor Sound Overlook',
        tagline: 'High sweep tracing luminous braided sea arms beneath the arch',
        sFrac: 0.81,
        uFrac: 0.32,
        preferredAglM: 540,
        look: [0.15, -0.12],
        preferFly: true,
      },
    ],
    'redwood-calderas-v1': [
      {
        id: 'redwood-canopy-rim',
        label: 'Giant Canopy Rim',
        tagline: 'Mist-draped volcanic crater rim rising above ancient redwoods',
        sFrac: 0.16,
        uFrac: 0.18,
        preferredAglM: 210,
        look: [0.28, -0.07],
        preferFly: true,
      },
      {
        id: 'redwood-fern-floor',
        label: 'Fern Basin Sanctuary',
        tagline: 'Cathedral grove floor shaded by towering timber columns',
        sFrac: 0.51,
        uFrac: -0.22,
        preferredAglM: WALK_EYE_CLEARANCE_M,
        look: [0.62, 0.04],
      },
      {
        id: 'redwood-thermal-lake',
        label: 'Caldera Mist Lake Vista',
        tagline: 'High thermal-spring panorama inside the sunken timber basin',
        sFrac: 0.84,
        uFrac: 0.3,
        preferredAglM: 620,
        look: [-0.48, -0.11],
        preferFly: true,
      },
    ],
  });

function buildCuratedSpotsForGenerator(
  genId: string,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
  includeGeneratorTag = false,
): readonly ScenicDestination[] {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const halfW = Math.max(64, (Number.isFinite(spec.widthM) ? spec.widthM : 64_000) * 0.5);
  const normOrigin = normalisePos(origin, C);
  const normalizedGenId = genId.trim().toLowerCase();
  const spots =
    (Object.hasOwn(GENERATOR_CURATED_SPOTS, normalizedGenId)
      ? GENERATOR_CURATED_SPOTS[normalizedGenId]
      : undefined) ??
    GENERATOR_CURATED_SPOTS['ring-v1'] ??
    [];
  const bandPairs = resolveOneillBandPairs(spec);
  const isCylinder = spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0;
  const cylCapM = isCylinder
    ? Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC))
    : Number.POSITIVE_INFINITY;
  const genMeta = getFastTravelGeneratorMeta(genId);

  return spots.map((spot) => {
    const rawS = floorMod(spot.sFrac * C, C);
    const safeS = bandPairs > 0 ? snapToSafeLandStripS(spec, rawS) : rawS;
    const safeU = clampUInsideRing(spec, spot.uFrac * halfW);
    const basePos = posFromAbsS(safeS, safeU, 0, C);
    const groundH = safeSampleH(sampleHeightM, basePos);
    const overWater = groundH <= 0.25;
    const mode: FastTravelMode = spot.preferFly || overWater ? 'fly' : 'walk';
    let targetH =
      mode === 'fly'
        ? Math.max(
            overWater ? FLY_WATER_CLEARANCE_M : 24,
            Math.max(0, groundH) + spot.preferredAglM,
          )
        : groundH + WALK_EYE_CLEARANCE_M;
    if (isCylinder && targetH > cylCapM) {
      targetH = cylCapM;
    }
    const dist = dhypot(deltaPosS(normOrigin, basePos, C), basePos.u - normOrigin.u);
    return {
      id: `curated-${spot.id}`,
      kind: 'curated',
      label: spot.label,
      subtitle: includeGeneratorTag
        ? `${genMeta.name} · ${spot.tagline} · ${formatDistanceM(dist)} away`
        : `${spot.tagline} · ${formatDistanceM(dist)} away`,
      pos: { ...basePos, h: targetH },
      look: [spot.look[0], clamp(spot.look[1], -1.45, 1.45)],
      mode,
      groundH,
      distanceM: dist,
    };
  });
}

/**
 * Builds 3 generator-curated quick destinations matching `spec.generator`, automatically snapping
 * circumferential positions onto habitable Land Strips on O'Neill Option B cylinders (`bands: 6`
 * & `bands: 3`) and clamping altitudes strictly `<= 0.85 * R` on closed cylinders.
 */
export function buildGeneratorCuratedDestinations(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): readonly ScenicDestination[] {
  const genId =
    typeof spec.generator === 'string' && spec.generator.trim() ? spec.generator.trim() : 'ring-v1';
  return buildCuratedSpotsForGenerator(genId, spec, origin, sampleHeightM, false);
}

/** Filters destinations by whitespace-separated case-insensitive query tokens. */
export function filterFastTravelDestinations(
  destinations: readonly ScenicDestination[],
  rawQuery: string,
): readonly ScenicDestination[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return destinations;
  return destinations.filter((dest) => {
    const hay = `${dest.label} ${dest.subtitle} ${dest.kind} ${dest.mode}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/**
 * Filters curated destinations by biome category chip (`all | habitats | oceans-ice | peaks-canyons |
 * arid-volcanic | lush-wetlands`) and search query. When `category === 'all'` and `rawQuery` is empty,
 * returns the active world's 3 curated stops; otherwise explores matching curated generators safely
 * clamped onto `spec` (Option B Land Strips & `<= 0.85 * R`).
 */
export function filterCuratedCatalogDestinations(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
  category: FastTravelCategoryId,
  rawQuery: string,
): readonly ScenicDestination[] {
  const trimmed = rawQuery.trim();
  if (category === 'all' && !trimmed) {
    return buildGeneratorCuratedDestinations(spec, origin, sampleHeightM);
  }
  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const matchingGens = FAST_TRAVEL_GENERATOR_CATALOG.filter(
    (entry) => category === 'all' || entry.category === category,
  );
  const out: ScenicDestination[] = [];
  for (const meta of matchingGens) {
    const spots = buildCuratedSpotsForGenerator(meta.id, spec, origin, sampleHeightM, true);
    const catLabel = FAST_TRAVEL_CATEGORIES.find((c) => c.id === meta.category)?.label ?? '';
    for (const dest of spots) {
      if (tokens.length === 0) {
        out.push(dest);
        continue;
      }
      const hay =
        `${dest.label} ${dest.subtitle} ${meta.id} ${meta.name} ${catLabel}`.toLowerCase();
      if (tokens.every((t) => hay.includes(t))) {
        out.push(dest);
      }
    }
  }
  return out;
}

function parseDistanceToken(raw: string): number {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return Number.NaN;
  const kmMatch = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*km$/);
  if (kmMatch?.[1]) return Number(kmMatch[1]) * 1_000;
  const mMatch = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*m?$/);
  if (mMatch?.[1]) return Number(mMatch[1]);
  return Number.NaN;
}

/**
 * Parses a pasted deep link (`?s=...&u=...&alt=...`, full URL, or canonical `/r/<ring>/<sector>/<x>,<y>`)
 * or coordinate string (`s=12000, u=-400, alt=300` or `12000, -400, 300`), applying O'Neill Option B
 * window-strip guard (`bands: 6` & `bands: 3` -> `3L+3W`) and closed-cylinder `<= 0.85 * R` altitude clamp.
 */
export function parseFastTravelImport(
  rawInput: string,
  spec: RingSpec,
  sampleHeightM: HeightSampler,
): ParseFastTravelImportResult {
  const input = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!input) {
    return { ok: false, error: 'Paste coordinates (e.g. s=12000, u=450, alt=300) or a deep link.' };
  }

  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  let sAbsM = Number.NaN;
  let uM = 0;
  let explicitAltM: number | null = null;
  let lookYawRad = 0;
  let lookPitchRad = -0.06;
  let requestedMode: FastTravelMode | null = null;
  let source: 'query' | 'address' | 'coords' = 'coords';
  let label = 'Imported Coordinates';

  // 1. Try URL / query-string form first (`https://.../?s=...&u=...` or `?s=...&u=...` or `/r/...`)
  let pathnamePart = '';
  let searchPart = '';
  if (/^https?:\/\//i.test(input)) {
    try {
      const parsedUrl = new URL(input);
      pathnamePart = parsedUrl.pathname;
      searchPart = parsedUrl.search;
    } catch {
      return { ok: false, error: 'Could not parse pasted URL. Check syntax and try again.' };
    }
  } else if (input.startsWith('/r/') || input.startsWith('/w/')) {
    const qIdx = input.indexOf('?');
    pathnamePart = qIdx >= 0 ? input.slice(0, qIdx) : input;
    searchPart = qIdx >= 0 ? input.slice(qIdx) : '';
  } else if (input.startsWith('?') || (input.includes('=') && input.includes('&'))) {
    searchPart = input.startsWith('?') ? input : `?${input}`;
  }

  // 1a. Canonical Arcward `/r/<ring>/<sector>/<x>,<y>` or `/w/...` share link
  if (pathnamePart.startsWith('/r/') || pathnamePart.startsWith('/w/')) {
    try {
      const addr = parseAddress(`${pathnamePart}${searchPart}`);
      if (
        addr &&
        !('error' in addr) &&
        (addr.sector !== undefined || addr.x !== undefined || addr.y !== undefined)
      ) {
        const placed = placeFromAddress(spec, addr);
        if (placed) {
          sAbsM = absS(placed.pos);
          uM = placed.pos.u;
          explicitAltM =
            typeof placed.altM === 'number' && Number.isFinite(placed.altM) ? placed.altM : null;
          lookYawRad = placed.look[0];
          lookPitchRad = placed.look[1];
          source = 'address';
          label = addr.sector ? `Link ${addr.sector}` : 'Imported Link';
        }
      }
    } catch {
      // Fall through to query-param parser if pathname wasn't a valid sector address.
    }
  }

  // 1b. Query-string parameters (`?s=...&u=...&alt=...`, `?ts0=...&s=...&u=...&h=...`)
  if (!Number.isFinite(sAbsM) && searchPart) {
    const params = new URLSearchParams(
      searchPart.startsWith('?') ? searchPart.slice(1) : searchPart,
    );
    const sRaw = params.get('s');
    const ts0Raw = params.get('ts0');
    const uRaw = params.get('u');
    const altRaw = params.get('alt') ?? params.get('h');
    const yawRaw = params.get('yaw');
    const pitchRaw = params.get('pitch');
    const modeRaw = params.get('mode')?.toLowerCase();

    if (sRaw !== null || ts0Raw !== null) {
      const sVal = sRaw !== null ? parseDistanceToken(sRaw) : 0;
      const ts0Val = ts0Raw !== null ? Number(ts0Raw) : 0;
      if (!Number.isFinite(sVal) || !Number.isFinite(ts0Val)) {
        return { ok: false, error: 'Invalid s or ts0 coordinate in pasted link.' };
      }
      sAbsM = ts0Raw !== null ? wrapFastTravelAbsS({ ts0: ts0Val, s: sVal }, C) : sVal;
      if (uRaw !== null) {
        const parsedU = parseDistanceToken(uRaw);
        if (!Number.isFinite(parsedU)) {
          return { ok: false, error: 'Invalid u coordinate in pasted link.' };
        }
        uM = parsedU;
      }
      if (altRaw !== null) {
        const parsedAlt = parseDistanceToken(altRaw);
        if (!Number.isFinite(parsedAlt) || parsedAlt < 0) {
          return { ok: false, error: 'Invalid alt/h altitude in pasted link.' };
        }
        explicitAltM = parsedAlt;
      }
      if (yawRaw !== null && Number.isFinite(Number(yawRaw))) {
        lookYawRad = Number(yawRaw) * DEG_TO_RAD;
      }
      if (pitchRaw !== null && Number.isFinite(Number(pitchRaw))) {
        lookPitchRad = clamp(Number(pitchRaw) * DEG_TO_RAD, -1.45, 1.45);
      }
      if (modeRaw === 'walk' || modeRaw === 'fly') {
        requestedMode = modeRaw;
      }
      source = 'query';
      label = 'Imported Link';
    }
  }

  // 2. Named coordinate text (`s=12000, u=-400, alt=300` or `s: 12km u: 450m`)
  if (!Number.isFinite(sAbsM)) {
    const namedMatches = [
      ...input.matchAll(
        /\b(ts0|s|u|alt|h|yaw|pitch)\s*[:=]\s*([+-]?(?:\d+\.?\d*|\.\d+)\s*(?:km|m)?)/gi,
      ),
    ];
    if (namedMatches.length > 0) {
      const kv = new Map<string, string>();
      for (const m of namedMatches) {
        if (m[1] && m[2]) kv.set(m[1].toLowerCase(), m[2]);
      }
      const sToken = kv.get('s');
      const ts0Token = kv.get('ts0');
      if (sToken !== undefined || ts0Token !== undefined) {
        const sVal = sToken !== undefined ? parseDistanceToken(sToken) : 0;
        const ts0Val = ts0Token !== undefined ? Number(ts0Token) : 0;
        if (Number.isFinite(sVal) && Number.isFinite(ts0Val)) {
          sAbsM = ts0Token !== undefined ? wrapFastTravelAbsS({ ts0: ts0Val, s: sVal }, C) : sVal;
          const uToken = kv.get('u');
          if (uToken !== undefined) {
            const parsedU = parseDistanceToken(uToken);
            if (!Number.isFinite(parsedU)) {
              return { ok: false, error: 'Invalid u value in pasted coordinates.' };
            }
            uM = parsedU;
          }
          const altToken = kv.get('alt') ?? kv.get('h');
          if (altToken !== undefined) {
            const parsedAlt = parseDistanceToken(altToken);
            if (!Number.isFinite(parsedAlt) || parsedAlt < 0) {
              return { ok: false, error: 'Invalid alt/h value in pasted coordinates.' };
            }
            explicitAltM = parsedAlt;
          }
          const yawToken = kv.get('yaw');
          if (yawToken !== undefined && Number.isFinite(Number(yawToken))) {
            lookYawRad = Number(yawToken) * DEG_TO_RAD;
          }
          const pitchToken = kv.get('pitch');
          if (pitchToken !== undefined && Number.isFinite(Number(pitchToken))) {
            lookPitchRad = clamp(Number(pitchToken) * DEG_TO_RAD, -1.45, 1.45);
          }
          source = 'coords';
          label = 'Imported Coords';
        }
      }
    }
  }

  // 3. Positional numeric coordinates (`12000, -400` or `12000, -400, 300`)
  if (!Number.isFinite(sAbsM)) {
    const parts = input.split(/[,\s]+/).filter(Boolean);
    if (parts.length >= 2 && parts.length <= 3) {
      const p0 = parseDistanceToken(parts[0] as string);
      const p1 = parseDistanceToken(parts[1] as string);
      const p2 = parts[2] !== undefined ? parseDistanceToken(parts[2]) : null;
      if (
        Number.isFinite(p0) &&
        Number.isFinite(p1) &&
        (p2 === null || (Number.isFinite(p2) && p2 >= 0))
      ) {
        sAbsM = p0;
        uM = p1;
        explicitAltM = p2;
        source = 'coords';
        label = 'Imported Coords';
      }
    }
  }

  if (!Number.isFinite(sAbsM)) {
    return {
      ok: false,
      error:
        'Unrecognized format. Try "?s=12000&u=450&alt=300", "s=12000, u=-400", or a /r/ share link.',
    };
  }

  const safeU = clampUInsideRing(spec, uM);
  const rawPos = posFromAbsS(sAbsM, safeU, explicitAltM ?? 0, C);
  const guarded = guardOneillWarpTarget(
    { pos: rawPos, look: [lookYawRad, lookPitchRad], mode: requestedMode ?? 'walk' },
    spec,
    sampleHeightM,
  );
  const groundH = guarded.groundH;
  const overWater = groundH <= 0.25;

  let finalMode: FastTravelMode = requestedMode ?? (overWater ? 'fly' : 'walk');
  let targetH: number;
  if (explicitAltM !== null) {
    if (source === 'address') {
      // Address `?alt=` is AGL above terrain; keep at least ground clearance.
      targetH = Math.max(groundH + WALK_EYE_CLEARANCE_M, Math.max(0, groundH) + explicitAltM);
    } else {
      targetH = Math.max(groundH + WALK_EYE_CLEARANCE_M, explicitAltM);
    }
    if (explicitAltM > 12 || targetH > groundH + 12 || overWater) {
      finalMode = 'fly';
    }
  } else {
    targetH = overWater ? FLY_WATER_CLEARANCE_M : groundH + WALK_EYE_CLEARANCE_M;
  }

  let clampedCeiling = false;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderM = Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
    if (targetH > maxCylinderM) {
      targetH = maxCylinderM;
      clampedCeiling = true;
    }
  }

  return {
    ok: true,
    result: {
      pose: {
        pos: { ...guarded.pose.pos, h: targetH },
        look: guarded.pose.look,
        mode: finalMode,
      },
      label,
      source,
      nudgedFromWindow: guarded.nudgedFromWindow,
      stripNumber: guarded.stripNumber,
      totalLandStrips: guarded.totalLandStrips,
      clampedCeiling,
      groundH,
    },
  };
}

function extractFiniteRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (
    !Object.hasOwn(p, 'ts0') ||
    !Object.hasOwn(p, 's') ||
    !Object.hasOwn(p, 'u') ||
    !Object.hasOwn(p, 'h') ||
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
}

function clampLiveDestinationTarget(
  rawPos: RingPos,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): {
  readonly pos: RingPos;
  readonly mode: FastTravelMode;
  readonly groundH: number;
  readonly distanceM: number;
  readonly nudgedFromWindow: boolean;
  readonly stripNumber: number;
  readonly totalLandStrips: number;
} {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const normOrigin = normalisePos(origin, C);
  const clampedRaw: RingPos = normalisePos(
    {
      ts0: rawPos.ts0,
      s: rawPos.s,
      u: clampUInsideRing(spec, rawPos.u),
      h: rawPos.h,
    },
    C,
  );
  const guarded = guardOneillWarpTarget(
    { pos: clampedRaw, look: [0, -0.05], mode: 'walk' },
    spec,
    sampleHeightM,
  );
  const groundH = guarded.groundH;
  const overWater = groundH <= 0.25;
  let targetH = Math.max(
    overWater ? FLY_WATER_CLEARANCE_M : groundH + WALK_EYE_CLEARANCE_M,
    guarded.pose.pos.h,
  );
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderM = Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
    if (targetH > maxCylinderM) targetH = maxCylinderM;
  }
  const mode: FastTravelMode = overWater || targetH > groundH + 12 ? 'fly' : 'walk';
  const finalPos: RingPos = { ...guarded.pose.pos, h: targetH };
  const distanceM = dhypot(deltaPosS(normOrigin, finalPos, C), finalPos.u - normOrigin.u);
  return {
    pos: finalPos,
    mode,
    groundH,
    distanceM,
    nudgedFromWindow: guarded.nudgedFromWindow,
    stripNumber: guarded.stripNumber,
    totalLandStrips: guarded.totalLandStrips,
  };
}

/**
 * Builds a live **"Jump to Shelter Beacon"** destination from an `arcward:gear-beacon-deployed`
 * event payload, enforcing O'Neill Option B (`3L+3W`) Land-Strip snapping and `<= 0.85 * R` ceiling.
 */
export function buildShelterBeaconDestination(
  detail: unknown,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): ScenicDestination | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const rawPos =
    (Object.hasOwn(d, 'pos') ? extractFiniteRingPos(d.pos) : null) ??
    (Object.hasOwn(d, 'worldPos') ? extractFiniteRingPos(d.worldPos) : null);
  if (!rawPos) return null;
  const cleanedLabel =
    Object.hasOwn(d, 'label') && typeof d.label === 'string'
      ? sanitizeBookmarkName(d.label).slice(0, 40)
      : '';
  const rawLabel = cleanedLabel.length > 0 ? cleanedLabel : 'Shelter Beacon';
  const label = /^jump to /i.test(rawLabel) ? rawLabel : `Jump to ${rawLabel}`;
  const safe = clampLiveDestinationTarget(rawPos, spec, origin, sampleHeightM);
  const stripNote =
    safe.totalLandStrips > 0
      ? safe.nudgedFromWindow
        ? ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips} (window-safe)`
        : ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips}`
      : '';
  return {
    id: 'live-shelter-beacon',
    kind: 'shelter-beacon',
    label,
    subtitle: `M5 Shelter Respawn Beacon${stripNote} · ${formatDistanceM(safe.distanceM)} away`,
    pos: safe.pos,
    look: [0, -0.05],
    mode: safe.mode,
    groundH: safe.groundH,
    distanceM: safe.distanceM,
  };
}

/**
 * Builds a live **"Jump to Online Relay"** destination from an `arcward:transit-relay-repaired`
 * event payload, ignoring `'damaged'` hubs and enforcing Option B Land-Strip & `<= 0.85 * R` safety.
 */
export function buildOnlineRelayDestination(
  detail: unknown,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): ScenicDestination | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const stage = Object.hasOwn(d, 'stage') ? d.stage : undefined;
  if (stage === 'damaged') return null;
  const rawPos =
    (Object.hasOwn(d, 'worldPos') ? extractFiniteRingPos(d.worldPos) : null) ??
    (Object.hasOwn(d, 'pos') ? extractFiniteRingPos(d.pos) : null);
  if (!rawPos) return null;
  const stationId =
    Object.hasOwn(d, 'stationId') && typeof d.stationId === 'string'
      ? sanitizeBookmarkName(d.stationId).slice(0, 32)
      : '';
  const stageLabel = stage === 'salvaged' ? 'Salvaged Relay' : 'Online Relay';
  const label = stationId ? `Jump to ${stageLabel} · ${stationId}` : `Jump to ${stageLabel}`;
  const safe = clampLiveDestinationTarget(rawPos, spec, origin, sampleHeightM);
  const stripNote =
    safe.totalLandStrips > 0
      ? safe.nudgedFromWindow
        ? ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips} (window-safe)`
        : ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips}`
      : '';
  return {
    id: stationId ? `live-relay-${stationId}` : 'live-online-relay',
    kind: 'transit-relay',
    label,
    subtitle: `M4/M5 Transit Hub (${stage === 'salvaged' ? 'Salvaged' : 'Online'})${stripNote} · ${formatDistanceM(safe.distanceM)} away`,
    pos: safe.pos,
    look: [0, -0.05],
    mode: safe.mode,
    groundH: safe.groundH,
    distanceM: safe.distanceM,
  };
}
