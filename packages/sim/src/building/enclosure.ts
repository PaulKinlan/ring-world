// M5 Modular Shelter Thermal Enclosure, Option B Glass-Strip Foundation Guard,
// Variable-Gravity Load Stability, and Deterministic Weathering/Repair Sim (#4710, Refs #1370).
// Pure deterministic arithmetic (zero banned `Math.*`, zero hot-path allocations).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { World } from '../core/types.ts';
import {
  BUILDING_OPTION_B_WINDOW_MARGIN,
  isBuildingSiteOnOptionBWindow,
  normaliseBuildingPosSafe,
  resolveBuildingOptionBBandPairs,
  wrapBuildingAbsS,
  wrapBuildingDeltaS,
} from './option-b.ts';
import { getBuildingInstanceBuffer, getBuildingLog } from './system.ts';
import {
  BUILDING_PART_KIND_ID,
  BUILDING_SHELTER_RADIUS_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
} from './types.ts';

export {
  BUILDING_OPTION_B_WINDOW_MARGIN,
  isBuildingSiteOnOptionBWindow,
  normaliseBuildingPosSafe,
  resolveBuildingOptionBBandPairs,
  wrapBuildingAbsS,
  wrapBuildingDeltaS,
};

/** Environmental exposure class driving deterministic structural patina / weathering. */
export type BuildingWeatherExposure = 'calm' | 'rain' | 'storm' | 'frost' | 'salt-spray';

/** Deterministic base patina accumulation rate per simulated hour by exposure regime. */
export const BUILDING_WEATHER_WEAR_PER_HOUR: Readonly<Record<BuildingWeatherExposure, number>> =
  Object.freeze({
    calm: 0.004,
    rain: 0.018,
    storm: 0.055,
    frost: 0.032,
    'salt-spray': 0.045,
  });

/** Material-specific weathering susceptibility (`lower = more weather-resistant`). */
export const BUILDING_PART_WEAR_FACTOR: Readonly<Record<BuildingPartKind, number>> = Object.freeze({
  'timber-beam': 1.0,
  'stone-wall': 0.55,
  'roof-slate': 0.65,
  'alloy-strut': 0.35,
  'shelter-beacon': 0.45,
  floor: 1,
  stair: 0.9,
  'door-frame': 0.85,
  'window-wall': 0.7,
  arch: 0.6,
  post: 1,
  fence: 1,
  railing: 0.55,
  'bridge-deck': 0.8,
  lamp: 0.45,
  'roof-ridge': 0.65,
  ramp: 0.85,
  column: 0.6,
  platform: 0.7,
  canopy: 0.95,
});

/** Valid ring-gravity clamp bounds for variable-G structural load calculations (`0.2g..2.5g`). */
export const BUILDING_MIN_GRAVITY_G = 0.2;
export const BUILDING_MAX_GRAVITY_G = 2.5;

export interface BuildingSiteSafety {
  readonly allowed: boolean;
  readonly reason: 'ok' | 'option-b-window' | 'invalid-ring';
  readonly gravityG: number;
  readonly loadFactor: number;
  readonly reinforcementRequired: boolean;
  readonly maxUnsupportedSpanM: number;
}

export interface ShelterEnclosureOptions {
  /** Horizontal evaluation radius around `probePos`, metres (defaults to `BUILDING_SHELTER_RADIUS_M`). */
  readonly radiusM?: number;
  /** Ambient wind intensity `[0, 1]` scaling thermal wind-chill stress (default `0.5`). */
  readonly windIntensity?: number;
  /** True when a local hearth / beacon fire is actively burning (default: inferred from `shelter-beacon`). */
  readonly hearthLit?: boolean;
}

export interface ShelterEnclosureSample {
  sheltered: boolean;
  enclosureFactor: number;
  windChillAttenuation: number;
  hearthWarmth: number;
  stabilityFactor: number;
  wallCount: number;
  wallQuadrants: number;
  roofCount: number;
  beaconCount: number;
  alloyStrutCount: number;
  meanPatina: number;
  gravityG: number;
}

export interface BuildingWeatheringResult {
  readonly updatedCount: number;
  readonly meanPatina: number;
  readonly maxPatina: number;
}

export interface BuildingRepairResult {
  readonly repairedCount: number;
  readonly meanPatinaAfter: number;
}

const KIND_TIMBER = BUILDING_PART_KIND_ID['timber-beam'];
const KIND_STONE = BUILDING_PART_KIND_ID['stone-wall'];
const KIND_ROOF = BUILDING_PART_KIND_ID['roof-slate'];
const KIND_ALLOY = BUILDING_PART_KIND_ID['alloy-strut'];
const KIND_BEACON = BUILDING_PART_KIND_ID['shelter-beacon'];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function safeGravityG(ring: Partial<Pick<RingSpec, 'gravityG'>> | null | undefined): number {
  const g = ring?.gravityG;
  if (typeof g !== 'number' || !Number.isFinite(g) || g <= 0) return 1.0;
  return clamp(g, BUILDING_MIN_GRAVITY_G, BUILDING_MAX_GRAVITY_G);
}

/**
 * Computes structural gravity load factor & unsupported span limits across variable ring
 * gravity (`0.2g..2.5g`). High-G rings (`> 1.35g`) flag `reinforcementRequired` (`alloy-strut`).
 */
export function evaluateBuildingSiteSafety(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> &
        Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'gravityG'>>)
    | null
    | undefined,
  pos: Readonly<RingPos>,
): BuildingSiteSafety {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return {
      allowed: false,
      reason: 'invalid-ring',
      gravityG: 1.0,
      loadFactor: 1.0,
      reinforcementRequired: false,
      maxUnsupportedSpanM: 6.0,
    };
  }
  const gravityG = safeGravityG(ring);
  const loadFactor = gravityG;
  const reinforcementRequired = gravityG > 1.35;
  const maxUnsupportedSpanM = clamp(6.0 / loadFactor, 2.4, 14.0);
  if (isBuildingSiteOnOptionBWindow(ring, pos)) {
    return {
      allowed: false,
      reason: 'option-b-window',
      gravityG,
      loadFactor,
      reinforcementRequired,
      maxUnsupportedSpanM,
    };
  }
  return {
    allowed: true,
    reason: 'ok',
    gravityG,
    loadFactor,
    reinforcementRequired,
    maxUnsupportedSpanM,
  };
}

/** Allocates one reusable `ShelterEnclosureSample` struct for zero-alloc hot-path evaluation. */
export function createShelterEnclosureSample(): ShelterEnclosureSample {
  return {
    sheltered: false,
    enclosureFactor: 0,
    windChillAttenuation: 0,
    hearthWarmth: 0,
    stabilityFactor: 1,
    wallCount: 0,
    wallQuadrants: 0,
    roofCount: 0,
    beaconCount: 0,
    alloyStrutCount: 0,
    meanPatina: 0,
    gravityG: 1.0,
  };
}

/**
 * Zero-allocation deterministic shelter thermal enclosure, windbreak & structural stability
 * solver sweeping the SoA `BuildingPartInstanceBuffer` directly around `probePos`.
 */
export function evaluateShelterEnclosureInto(
  parts: Readonly<BuildingPartInstanceBuffer>,
  ring: Pick<RingSpec, 'circumferenceM' | 'gravityG'> | null | undefined,
  probePos: Readonly<RingPos>,
  opts: ShelterEnclosureOptions | undefined,
  out: ShelterEnclosureSample,
): void {
  if (!out) return;
  const gravityG = safeGravityG(ring);
  if (
    !parts ||
    !probePos ||
    !Number.isFinite(probePos.ts0) ||
    !Number.isFinite(probePos.s) ||
    !Number.isFinite(probePos.u) ||
    !Number.isFinite(probePos.h)
  ) {
    out.sheltered = false;
    out.enclosureFactor = 0;
    out.windChillAttenuation = 0;
    out.hearthWarmth = 0;
    out.stabilityFactor = 1;
    out.wallCount = 0;
    out.wallQuadrants = 0;
    out.roofCount = 0;
    out.beaconCount = 0;
    out.alloyStrutCount = 0;
    out.meanPatina = 0;
    out.gravityG = gravityG;
    return;
  }
  const radiusM =
    opts && typeof opts.radiusM === 'number' && Number.isFinite(opts.radiusM) && opts.radiusM > 0
      ? opts.radiusM
      : BUILDING_SHELTER_RADIUS_M;
  const radiusSq = radiusM * radiusM;
  const circM = ring?.circumferenceM ?? 0;
  const rawWind = opts?.windIntensity;
  const windIntensity =
    typeof rawWind === 'number' && Number.isFinite(rawWind) ? clamp(rawWind, 0, 1) : 0.5;

  let wallCount = 0;
  let roofCount = 0;
  let beaconCount = 0;
  let alloyStrutCount = 0;
  let quadrantMask = 0;
  let contributingCount = 0;
  let patinaSum = 0;

  const count = Math.min(parts.count, parts.capacity);
  const pTs0 = probePos.ts0;
  const pS = probePos.s;
  const pU = probePos.u;
  const pH = probePos.h;

  for (let i = 0; i < count; i++) {
    const ds = wrapBuildingDeltaS(pTs0, pS, parts.ts0[i] ?? 0, parts.s[i] ?? 0, circM);
    const du = (parts.u[i] ?? 0) - pU;
    const distSq = ds * ds + du * du;
    if (distSq > radiusSq) continue;

    const dh = (parts.h[i] ?? 0) - pH;
    if (dh < -3.0 || dh > 8.0) continue;

    const kindId = parts.partKindId[i] ?? 255;
    const pat = clamp(parts.patina[i] ?? 0, 0, 1);

    if (kindId === KIND_ROOF) {
      if (dh >= 1.2) {
        roofCount++;
        contributingCount++;
        patinaSum += pat;
      }
    } else if (kindId === KIND_TIMBER || kindId === KIND_STONE || kindId === KIND_ALLOY) {
      wallCount++;
      if (kindId === KIND_ALLOY) alloyStrutCount++;
      contributingCount++;
      patinaSum += pat;
      if (ds >= 0 && Math.abs(ds) >= Math.abs(du)) quadrantMask |= 1;
      else if (ds < 0 && Math.abs(ds) >= Math.abs(du)) quadrantMask |= 2;
      else if (du >= 0) quadrantMask |= 4;
      else quadrantMask |= 8;
    } else if (kindId === KIND_BEACON) {
      beaconCount++;
      contributingCount++;
      patinaSum += pat;
    }
  }

  let wallQuadrants = 0;
  if ((quadrantMask & 1) !== 0) wallQuadrants++;
  if ((quadrantMask & 2) !== 0) wallQuadrants++;
  if ((quadrantMask & 4) !== 0) wallQuadrants++;
  if ((quadrantMask & 8) !== 0) wallQuadrants++;

  const meanPatina = contributingCount > 0 ? patinaSum / contributingCount : 0;
  const roofCoverage = clamp(roofCount / 2, 0, 1);
  const wallCoverage = clamp(wallQuadrants / 4, 0, 1) * 0.7 + clamp(wallCount / 4, 0, 1) * 0.3;
  const wearPenalty = meanPatina > 0.5 ? (meanPatina - 0.5) * 0.45 : 0;
  const anchorSeal = beaconCount > 0 ? 0.15 : 0;
  const enclosureFactor = clamp(
    roofCoverage * 0.45 + wallCoverage * 0.4 + anchorSeal - wearPenalty,
    0,
    1,
  );
  const windChillAttenuation = clamp(
    wallCoverage * 0.58 + roofCoverage * 0.42 - wearPenalty * 0.6,
    0,
    1,
  );

  const hasHearth = opts?.hearthLit !== undefined ? opts.hearthLit : beaconCount > 0;
  const draftLoss = (1 - windChillAttenuation) * windIntensity * 0.35;
  const hearthWarmth = hasHearth
    ? clamp(0.28 + enclosureFactor * 0.72 - draftLoss, 0, 1)
    : clamp(enclosureFactor * 0.42 - draftLoss * 0.5, 0, 1);

  // High-G (> 1.35g) penalizes unreinforced structures unless alloy struts are present.
  const highGExcess = Math.max(0, gravityG - 1.35);
  const strutRelief = clamp(alloyStrutCount / 2, 0, 1);
  const gravityPenalty = highGExcess * 0.32 * (1 - strutRelief * 0.75);
  const stabilityFactor = clamp(1.0 - meanPatina * 0.38 - gravityPenalty, 0.1, 1.0);

  out.sheltered = enclosureFactor >= 0.65 && roofCount >= 1 && wallQuadrants >= 2;
  out.enclosureFactor = enclosureFactor;
  out.windChillAttenuation = windChillAttenuation;
  out.hearthWarmth = hearthWarmth;
  out.stabilityFactor = stabilityFactor;
  out.wallCount = wallCount;
  out.wallQuadrants = wallQuadrants;
  out.roofCount = roofCount;
  out.beaconCount = beaconCount;
  out.alloyStrutCount = alloyStrutCount;
  out.meanPatina = meanPatina;
  out.gravityG = gravityG;
}

/**
 * Deterministically advances storm/frost/salt weathering (`patina` in `[0, 1]`) on placed
 * building parts and mirrors directly into the zero-copy SoA render buffer (`#3290`).
 */
export function advanceBuildingWeathering(
  world: World,
  exposure: BuildingWeatherExposure,
  dtHours: number,
): BuildingWeatheringResult {
  const baseRate = Object.hasOwn(BUILDING_WEATHER_WEAR_PER_HOUR, exposure)
    ? BUILDING_WEATHER_WEAR_PER_HOUR[exposure]
    : 0;
  if (!Number.isFinite(dtHours) || dtHours <= 0 || baseRate <= 0) {
    return { updatedCount: 0, meanPatina: 0, maxPatina: 0 };
  }
  const log = getBuildingLog(world);
  const records = log.parts;
  const buf = getBuildingInstanceBuffer(world);
  const gravityScale = 0.85 + safeGravityG(world.ring) * 0.15;

  const safeTick = Number.isFinite(world.tick) ? world.tick : 0;
  let patinaSum = 0;
  let maxPatina = 0;
  let updatedCount = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    const created = Number.isFinite(rec.createdTick) ? rec.createdTick : 0;
    const baseAgePatina = Math.min(1, Math.max(0, safeTick - created) / 216_000);
    const curOffset =
      typeof rec.patinaOffset === 'number' && Number.isFinite(rec.patinaOffset)
        ? rec.patinaOffset
        : 0;
    const currentPatina = clamp(baseAgePatina + curOffset, 0, 1);
    const matFactor = Object.hasOwn(BUILDING_PART_WEAR_FACTOR, rec.kind)
      ? BUILDING_PART_WEAR_FACTOR[rec.kind]
      : 1.0;
    const shelterShield = rec.enclosed ? 0.45 : 1.0;
    const delta = baseRate * dtHours * matFactor * shelterShield * gravityScale;
    const next = clamp(currentPatina + delta, 0, 1);
    if (next !== currentPatina || rec.patina !== next) {
      rec.patinaOffset = next - baseAgePatina;
      rec.patina = next;
      updatedCount++;
    }
    if (i < buf.count) {
      buf.patina[i] = rec.patina;
    }
    patinaSum += rec.patina;
    if (rec.patina > maxPatina) maxPatina = rec.patina;
  }

  return {
    updatedCount,
    meanPatina: records.length > 0 ? patinaSum / records.length : 0,
    maxPatina,
  };
}

/**
 * Salvage-repairs weathering patina (`patina -> 0`) on placed parts within `radiusM` of
 * `centerPos` (or across the whole ring when `centerPos` is omitted), syncing the SoA buffer.
 */
export function repairBuildingWeathering(
  world: World,
  centerPos?: Readonly<RingPos> | null,
  radiusM = BUILDING_SHELTER_RADIUS_M * 1.5,
  repairAmount = 1.0,
): BuildingRepairResult {
  const log = getBuildingLog(world);
  const records = log.parts;
  const buf = getBuildingInstanceBuffer(world);
  const safeRepair = clamp(Number.isFinite(repairAmount) ? repairAmount : 1.0, 0, 1);
  const safeTick = Number.isFinite(world.tick) ? world.tick : 0;
  const circM = world.ring?.circumferenceM ?? 0;
  const rSq =
    Number.isFinite(radiusM) && radiusM > 0
      ? radiusM * radiusM
      : BUILDING_SHELTER_RADIUS_M * BUILDING_SHELTER_RADIUS_M;

  let repairedCount = 0;
  let patinaSum = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    const created = Number.isFinite(rec.createdTick) ? rec.createdTick : 0;
    const baseAgePatina = Math.min(1, Math.max(0, safeTick - created) / 216_000);
    const curOffset =
      typeof rec.patinaOffset === 'number' && Number.isFinite(rec.patinaOffset)
        ? rec.patinaOffset
        : 0;
    const currentPatina = clamp(baseAgePatina + curOffset, 0, 1);
    let inRange = true;
    if (centerPos) {
      if (
        !Number.isFinite(centerPos.ts0) ||
        !Number.isFinite(centerPos.s) ||
        !Number.isFinite(centerPos.u)
      ) {
        inRange = false;
      } else {
        const ds = wrapBuildingDeltaS(centerPos.ts0, centerPos.s, rec.pos.ts0, rec.pos.s, circM);
        const du = rec.pos.u - centerPos.u;
        inRange = ds * ds + du * du <= rSq;
      }
    }
    if (inRange && currentPatina > 0 && safeRepair > 0) {
      const next = clamp(currentPatina - safeRepair, 0, 1);
      rec.patinaOffset = next - baseAgePatina;
      rec.patina = next;
      repairedCount++;
    } else {
      rec.patina = currentPatina;
    }
    if (i < buf.count) {
      buf.patina[i] = rec.patina;
    }
    patinaSum += rec.patina;
  }

  if (repairedCount > 0) {
    obs.event('building.weathering.repaired', { repairedCount });
  }

  return {
    repairedCount,
    meanPatinaAfter: records.length > 0 ? patinaSum / records.length : 0,
  };
}
