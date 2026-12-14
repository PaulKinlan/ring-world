// Pure M5 Modular Shelter Enclosure, Hearth Warmth & O'Neill Option B Glass Placement Guard
// (`?flags=building`, Wave M5 — pairs with `?flags=survival` and `@arcward/audio` `shelter-hearth`).
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { BuildingPartRecord, EnclosedShelterStatus } from './types.ts';

/** CustomEvent carrying live modular shelter enclosure (`0..1`), dominant material & hearth warmth. */
export const BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';

export const BUILDING_ENCLOSURE_RADIUS_M = 14;
const OPTION_B_GLASS_MARGIN_FRAC = 0.015;

export type BuildingEnclosureMaterial = 'stone' | 'timber' | 'composite';

export interface BuildingPlacementValidation {
  readonly valid: boolean;
  readonly onOptionBWindow: boolean;
  readonly reason: string;
}

export interface BuildingEnclosureDetail {
  readonly active: boolean;
  readonly ringKey: string;
  readonly sheltered: boolean;
  readonly enclosure: number;
  readonly hearthWarmth: number;
  readonly hasBeacon: boolean;
  readonly material: BuildingEnclosureMaterial;
  readonly wallCount: number;
  readonly roofCount: number;
  readonly nearbyParts: number;
  readonly distanceToShelterM: number;
  readonly onOptionBWindow: boolean;
}

export interface BuildingOptionBStripInfo {
  readonly optionBPairs: number;
  readonly landStripIndex: number;
  readonly onOptionBWindow: boolean;
  readonly anchorLabel: string;
}

const DEFAULT_OPTION_B_STRIP_COUNT = 6;
const MAX_OPTION_B_STRIP_COUNT = 24;

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)` avoiding `ts0 * TILE_BASE_M` overflow. */
export function wrapBuildingAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circumferenceM: number): number {
  if (!pos || typeof pos !== 'object' || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = absS({ ts0, s, u: 0, h: 0 });
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || tilesAround <= 0) return 0;
  const w = floorMod(
    floorMod(ts0, tilesAround) * TILE_BASE_M + floorMod(s, circumferenceM),
    circumferenceM,
  );
  return w === 0 ? 0 : w;
}

/**
 * Normalizes O'Neill Option B alternating strip count (`6` strips = 3L+3W for even `bands: 6`,
 * odd `bands: 3`, or defaulted/omitted/non-finite `bands` on trimmed case-insensitive
 * `generator === 'oneill-banded-v1'`, capped at `24` strips).
 * Returns `0` for open Ringworlds and solid Option A cylinders (`bands < 2`).
 */
export function resolveBuildingOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const raw = Math.floor(spec.bands);
    if (raw < 2) return 0;
    const strips = raw % 2 === 0 ? raw : raw * 2;
    return Math.min(MAX_OPTION_B_STRIP_COUNT, strips);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? DEFAULT_OPTION_B_STRIP_COUNT : 0;
}

/** Normalizes O'Neill Option B land/window pair count (`3` for `3L+3W`, `0` for open rings / Option A). */
export function resolveBuildingOptionBPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  const strips = resolveBuildingOptionBStripCount(spec);
  return strips >= 2 ? Math.floor(strips / 2) : 0;
}

/**
 * Classifies `pos` across O'Neill Option B `3L+3W` strips using multi-tile `absS(pos)` + `floorMod`.
 */
export function classifyBuildingOptionBStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): BuildingOptionBStripInfo {
  const pairs = resolveBuildingOptionBPairCount(spec);
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (pairs <= 0 || circ <= 0 || !pos) {
    return {
      optionBPairs: pairs,
      landStripIndex: 0,
      onOptionBWindow: false,
      anchorLabel:
        spec?.ends === 'caps' && pairs === 0 ? "O'Neill Option A · Full Hull" : 'Open Ring Terrain',
    };
  }
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return {
      optionBPairs: pairs,
      landStripIndex: 1,
      onOptionBWindow: false,
      anchorLabel: `O'Neill ${pairs}L+${pairs}W · Land Strip 1/${pairs}`,
    };
  }
  const wrapped = wrapBuildingAbsS(pos, circ);
  const scaled = (wrapped / circ) * pairs;
  const pairIdx = Math.floor(scaled) % pairs;
  const onWindow = isBuildingPosOnOptionBWindow(spec, pos);
  const landStripIndex = pairIdx + 1;
  return {
    optionBPairs: pairs,
    landStripIndex,
    onOptionBWindow: onWindow,
    anchorLabel: onWindow
      ? `Glass Bay Protected (${pairs}L+${pairs}W) · Move to Land Strip ${landStripIndex}/${pairs}`
      : `O'Neill ${pairs}L+${pairs}W · Land Strip ${landStripIndex}/${pairs} Anchored`,
  };
}

/**
 * True when `pos` falls inside (or within a 1.5% edge margin of) an O'Neill Option B
 * transparent glass window strip. Always `false` for open Ringworlds and solid Option A cylinders.
 */
export function isBuildingPosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  const stripCount = resolveBuildingOptionBStripCount(spec);
  if (stripCount < 2 || !pos) return false;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (circ <= 0) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const phase = (wrapBuildingAbsS(pos, circ) / circ) * stripCount;
  const idx = Math.floor(phase) % stripCount;
  if (idx % 2 === 1) return true;
  // Guard strip seams so foundations don't overhang into recessed -8 m glass strips.
  const localFrac = phase - Math.floor(phase);
  return localFrac < OPTION_B_GLASS_MARGIN_FRAC || localFrac > 1 - OPTION_B_GLASS_MARGIN_FRAC;
}

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h)
  );
}

/** Validates whether a modular shelter part may be placed at `pos` under current ring capacity & habitat rules. */
export function validateBuildingPlacement(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  currentCount: number,
  maxParts: number,
): BuildingPlacementValidation {
  if (
    !spec ||
    typeof spec !== 'object' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return { valid: false, onOptionBWindow: false, reason: 'No ring loaded' };
  }
  const safeMax = Number.isFinite(maxParts) ? Math.max(0, maxParts) : 0;
  const safeCount = Number.isFinite(currentCount) ? currentCount : safeMax;
  if (safeMax <= 0 || safeCount >= safeMax) {
    return { valid: false, onOptionBWindow: false, reason: 'Ring structure limit reached' };
  }
  if (pos && isBuildingPosOnOptionBWindow(spec, pos)) {
    return {
      valid: false,
      onOptionBWindow: true,
      reason: "O'Neill glass window strip — move onto a solid Land Strip to build",
    };
  }
  return { valid: true, onOptionBWindow: false, reason: 'Ready to place' };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, 1);
}

/**
 * Evaluates local modular shelter enclosure (`0..1`), dominant structural material (`stone | timber | composite`),
 * and hearth warmth (`0..1`) around `playerPos` (or shelter center fallback) for M5 survival & `shelter-hearth` audio.
 */
export function evaluateBuildingEnclosure(
  parts: readonly BuildingPartRecord[],
  shelter: EnclosedShelterStatus,
  spec: RingSpec | null | undefined,
  ringKey: string,
  playerPos?: RingPos | null,
  active = true,
): BuildingEnclosureDetail {
  const safeParts = Array.isArray(parts) ? parts : [];
  const safeRingKey = typeof ringKey === 'string' ? ringKey : '';
  const safePlayerPos = isFiniteRingPos(playerPos) ? playerPos : null;
  const safeShelterCenter = isFiniteRingPos(shelter?.shelterCenter) ? shelter.shelterCenter : null;
  const onOptionBWindow = Boolean(
    safePlayerPos && isBuildingPosOnOptionBWindow(spec, safePlayerPos),
  );
  if (
    !active ||
    !spec ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    safeParts.length === 0
  ) {
    return {
      active: Boolean(active && spec),
      ringKey: safeRingKey,
      sheltered: false,
      enclosure: 0,
      hearthWarmth: 0,
      hasBeacon: false,
      material: 'stone',
      wallCount: 0,
      roofCount: 0,
      nearbyParts: 0,
      distanceToShelterM: 0,
      onOptionBWindow,
    };
  }

  const C = spec.circumferenceM;
  let firstValidPartPos: RingPos | null = null;
  for (let i = 0; i < safeParts.length; i++) {
    const candidate = safeParts[i]?.pos;
    if (isFiniteRingPos(candidate)) {
      firstValidPartPos = candidate;
      break;
    }
  }
  const refPos = safePlayerPos ?? safeShelterCenter ?? firstValidPartPos;
  if (!refPos) {
    return {
      active: true,
      ringKey: safeRingKey,
      sheltered: false,
      enclosure: 0,
      hearthWarmth: 0,
      hasBeacon: false,
      material: 'stone',
      wallCount: 0,
      roofCount: 0,
      nearbyParts: 0,
      distanceToShelterM: 0,
      onOptionBWindow,
    };
  }

  let wallCount = 0;
  let roofCount = 0;
  let timberCount = 0;
  let stoneCount = 0;
  let compositeCount = 0;
  let hasBeacon = false;
  let nearbyParts = 0;

  for (let i = 0; i < safeParts.length; i++) {
    const p = safeParts[i];
    if (!p || !isFiniteRingPos(p.pos)) continue;
    const ds = deltaPosS(refPos, p.pos, C);
    const du = p.pos.u - refPos.u;
    const d = Math.hypot(ds, du);
    if (!Number.isFinite(d) || d > BUILDING_ENCLOSURE_RADIUS_M) continue;
    nearbyParts += 1;
    if (p.kind === 'stone-wall') {
      wallCount += 1;
      stoneCount += 1;
    } else if (p.kind === 'roof-slate') {
      roofCount += 1;
      stoneCount += 1;
    } else if (p.kind === 'timber-beam') {
      timberCount += 1;
    } else if (p.kind === 'shelter-beacon') {
      hasBeacon = true;
      compositeCount += 1;
    } else {
      compositeCount += 1;
    }
  }

  const wallTerm = Math.min(1, wallCount / 4);
  const roofTerm = Math.min(1, roofCount / 1);
  const beaconTerm = hasBeacon ? 1 : 0;
  const rawEnclosure = onOptionBWindow
    ? 0
    : clamp01(wallTerm * 0.55 + roofTerm * 0.35 + beaconTerm * 0.1);
  const sheltered =
    !onOptionBWindow && wallCount >= 3 && roofCount >= 1 && (hasBeacon || wallCount >= 4);
  const enclosure = sheltered
    ? Math.max(0.85, Math.round(rawEnclosure * 1000) / 1000)
    : Math.round(rawEnclosure * 1000) / 1000;

  let material: BuildingEnclosureMaterial = 'stone';
  if (timberCount > stoneCount && timberCount >= compositeCount) {
    material = 'timber';
  } else if (compositeCount > stoneCount && compositeCount > timberCount) {
    material = 'composite';
  }

  const hearthWarmth = onOptionBWindow
    ? 0
    : clamp01(
        Math.round(((hasBeacon ? 0.65 : 0) + (sheltered ? 0.35 : enclosure * 0.25)) * 1000) / 1000,
      );

  let distanceToShelterM = 0;
  if (safePlayerPos && safeShelterCenter) {
    const ds = deltaPosS(safePlayerPos, safeShelterCenter, C);
    const du = safePlayerPos.u - safeShelterCenter.u;
    const d = Math.hypot(ds, du);
    distanceToShelterM = Number.isFinite(d) ? Math.round(d * 10) / 10 : 0;
  }

  return {
    active: true,
    ringKey: safeRingKey,
    sheltered,
    enclosure,
    hearthWarmth,
    hasBeacon,
    material,
    wallCount,
    roofCount,
    nearbyParts,
    distanceToShelterM,
    onOptionBWindow,
  };
}

const SHELTER_GROUP_RADIUS_M = 14;

/** Finds the strongest local enclosed shelter cluster across placed building parts. */
export function computeEnclosedShelter(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
): EnclosedShelterStatus {
  if (parts.length === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    };
  }

  let best: EnclosedShelterStatus | null = null;
  let bestHasBeacon = false;
  let evaluatedAny = false;

  const evalAnchor = (anchor: RingPos): void => {
    evaluatedAny = true;
    let wallCount = 0;
    let roofCount = 0;
    let hasBeacon = false;
    let maxR = 0;
    for (let j = 0; j < parts.length; j++) {
      const q = parts[j];
      if (!q) continue;
      const ds = deltaPosS(anchor, q.pos, circumferenceM);
      const du = q.pos.u - anchor.u;
      const d = Math.hypot(ds, du);
      if (d > SHELTER_GROUP_RADIUS_M) continue;
      if (d > maxR) maxR = d;
      if (q.kind === 'stone-wall') wallCount++;
      else if (q.kind === 'roof-slate') roofCount++;
      else if (q.kind === 'shelter-beacon') hasBeacon = true;
    }
    const sheltered = wallCount >= 3 && roofCount >= 1 && (hasBeacon || wallCount >= 4);
    const candidate: EnclosedShelterStatus = {
      sheltered,
      shelterCenter: sheltered ? anchor : null,
      radiusM: Math.round(maxR * 10) / 10,
      wallCount,
      roofCount,
    };
    if (!best) {
      best = candidate;
      bestHasBeacon = hasBeacon;
      return;
    }
    if (candidate.sheltered !== best.sheltered) {
      if (candidate.sheltered) {
        best = candidate;
        bestHasBeacon = hasBeacon;
      }
      return;
    }
    if (hasBeacon !== bestHasBeacon) {
      if (hasBeacon) {
        best = candidate;
        bestHasBeacon = hasBeacon;
      }
      return;
    }
    const score = candidate.wallCount + candidate.roofCount;
    const bestScore = best.wallCount + best.roofCount;
    if (score > bestScore || (score === bestScore && candidate.wallCount > best.wallCount)) {
      best = candidate;
      bestHasBeacon = hasBeacon;
    }
  };

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.kind === 'shelter-beacon' || p.kind === 'roof-slate' || p.kind === 'stone-wall') {
      evalAnchor(p.pos);
    }
  }
  if (!evaluatedAny && parts[0]) {
    evalAnchor(parts[0].pos);
  }
  return (
    best ?? {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    }
  );
}
