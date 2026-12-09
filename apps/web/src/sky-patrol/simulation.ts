// Deterministic sky-patrol traffic & soaring ring-sky fauna simulation (`?flags=sky-patrol`).
// Combines @arcward/worldgen glider species traits, @arcward/sim thermal updraft columns,
// and @arcward/light sun-vector glint reflection across great-ring seams via `deltaPosS`.
import {
  absS,
  deltaPosS,
  type Feature,
  floorMod,
  type LightSample,
  normalisePos,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';
import { ringKey } from '@arcward/ringspec';
import {
  collectThermalColumns,
  createThermalSample,
  DEFAULT_THERMAL_TUNING,
  evaluateThermalField,
  type ThermalColumn,
  type ThermalSample,
  type ThermalTuning,
} from '@arcward/sim';
import { type FaunaCatalog, type FaunaSpecies, generateFaunaCatalog } from '@arcward/worldgen';
import {
  SKY_PATROL_HORIZON_M,
  SKY_PATROL_MAX_FLYERS,
  type SkyPatrolFlyerSample,
  type SkyPatrolObserverPose,
  type SkyPatrolSnapshot,
  type SkyPatrolTelemetry,
  type SkyPatrolThermalCore,
  type SkyPatrolWingArchetype,
} from './types.ts';

/** Sector length in level-0 tiles (32 * 64 m = 2,048 m). */
const SKY_SECTOR_TILES = 32;
const SKY_SECTOR_M = SKY_SECTOR_TILES * TILE_BASE_M;
const GRAVITY_FALLBACK_MPS2 = 9.72;
const TWO_PI = Math.PI * 2;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_PATROL_CALLSIGNS = [
  'Kzin-Wing',
  'Rim-Scout',
  'Spinward Cutter',
  'Arch-Lancer',
  'Dawn-Talon',
  'Shadow-Dart',
] as const;
const DEFAULT_FLOCK_NAMES = ['Ring-Kite', 'Arch-Mantle', 'Sky-Leviathan'] as const;

export interface GliderTraitsScratch {
  archetype: SkyPatrolWingArchetype;
  label: string;
  speciesKey: string;
  wingSpanM: number;
  cruiseSpeedMps: number;
}

export interface SkyPatrolSimState {
  readonly lightSample: LightSample;
  readonly thermalSample: ThermalSample;
  readonly thermals: SkyPatrolThermalCore[];
  readonly simThermalColumns: ThermalColumn[];
  readonly scratchColumns: ThermalColumn[];
  readonly flyers: SkyPatrolFlyerSample[];
  readonly seenSectors: Set<number>;
  readonly scratchTraits: GliderTraitsScratch;
  cachedGliders: FaunaSpecies[];
  cachedRingKey: RingKey | null;
  cachedCatalog: FaunaCatalog | null;
  catalogAttempted: boolean;
  focusedId: string | null;
  focusedIndex: number;
}

export interface StepSkyPatrolInput {
  readonly spec: RingSpec;
  readonly observer: SkyPatrolObserverPose;
  readonly timeS: number;
  readonly reducedMotion?: boolean;
  readonly features?: readonly Feature[] | null;
  readonly thermalTuning?: Readonly<ThermalTuning>;
  readonly groundElevationM?: number;
}

function mix32(x: number): number {
  let h = x | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function seedToUint32(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn);
    const hi = Number((seed >> 32n) & 0xffffffffn);
    return mix32(lo ^ mix32(hi));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return mix32(Math.floor(seed));
  }
  return 0x6c8e9cf5;
}

function unitFloat(seed: number, a: number, b: number, c: number): number {
  const h = mix32(seed ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ (c | 0));
  return h / 0x100000000;
}

function isValidSpec(spec: RingSpec | null | undefined): spec is RingSpec {
  return (
    !!spec &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeNormalise(pos: RingPos, circumferenceM: number): RingPos {
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) {
    return { ts0: 0, s: 0, u: pos.u, h: pos.h };
  }
  const wrappedTs0 = floorMod(Math.floor(pos.ts0), tiles);
  const subTs0S = (pos.ts0 - Math.floor(pos.ts0)) * TILE_BASE_M;
  return normalisePos(
    {
      ts0: wrappedTs0,
      s: pos.s + subTs0S,
      u: pos.u,
      h: pos.h,
    },
    circumferenceM,
  );
}

function safeRingKey(spec: RingSpec): RingKey {
  try {
    return ringKey(spec);
  } catch {
    return `${spec.name ?? 'ring'}:fallback` as RingKey;
  }
}

function ensureCatalog(state: SkyPatrolSimState, spec: RingSpec, rk: RingKey): FaunaCatalog | null {
  if (state.cachedRingKey === rk && state.catalogAttempted) {
    return state.cachedCatalog;
  }
  state.cachedRingKey = rk;
  state.catalogAttempted = true;
  state.cachedGliders.length = 0;
  try {
    state.cachedCatalog = generateFaunaCatalog(spec);
    for (const id of state.cachedCatalog.airIds) {
      const sp = state.cachedCatalog.species[id];
      if (sp && sp.bodyPlan === 'glider') {
        state.cachedGliders.push(sp);
      }
    }
  } catch {
    state.cachedCatalog = null;
  }
  return state.cachedCatalog;
}

function pickGliderTraits(
  gliders: readonly FaunaSpecies[],
  slotSeed: number,
  sectorIdx: number,
  out: GliderTraitsScratch,
): GliderTraitsScratch {
  const roll = unitFloat(slotSeed, sectorIdx, 11, 3);
  if (roll > 0.86) {
    const matched = gliders.find((g) => g.bodyLengthM >= 4.0) ?? gliders[0];
    out.archetype = 'sky-leviathan';
    out.label = DEFAULT_FLOCK_NAMES[2];
    out.speciesKey = matched?.speciesKey ?? 'sky-leviathan';
    out.wingSpanM = 24 + unitFloat(slotSeed, sectorIdx, 12, 1) * 8;
    out.cruiseSpeedMps = 18 + unitFloat(slotSeed, sectorIdx, 12, 2) * 5;
    return out;
  }
  if (roll > 0.45) {
    const matched = gliders[Math.floor(roll * gliders.length) % Math.max(1, gliders.length)];
    out.archetype = 'arch-mantle';
    out.label = DEFAULT_FLOCK_NAMES[1];
    out.speciesKey = matched?.speciesKey ?? 'arch-mantle';
    out.wingSpanM = 9.5 + unitFloat(slotSeed, sectorIdx, 13, 1) * 4.5;
    out.cruiseSpeedMps = matched
      ? Math.max(14, Math.min(28, matched.cruiseSpeedMps * 1.15))
      : 16 + unitFloat(slotSeed, sectorIdx, 13, 2) * 6;
    return out;
  }
  const matched = gliders[0];
  out.archetype = 'ring-kite';
  out.label = DEFAULT_FLOCK_NAMES[0];
  out.speciesKey = matched?.speciesKey ?? 'ring-kite';
  out.wingSpanM = 4.2 + unitFloat(slotSeed, sectorIdx, 14, 1) * 2.8;
  out.cruiseSpeedMps = matched
    ? Math.max(12, Math.min(24, matched.cruiseSpeedMps))
    : 14 + unitFloat(slotSeed, sectorIdx, 14, 2) * 5;
  return out;
}

/**
 * Computes specular sun-glint strength `[0, 1]` from a banked wing normal, sun vector,
 * and flyer-to-observer vector. Damped under `reducedMotion` to eliminate strobe flashes.
 */
export function computeWingGlint(
  yawRad: number,
  bankRad: number,
  toObserverX: number,
  toObserverY: number,
  toObserverZ: number,
  sunDirLocal: readonly [number, number, number],
  sunVisible: number,
  distanceM: number,
  reducedMotion: boolean,
): number {
  if (
    !Number.isFinite(yawRad) ||
    !Number.isFinite(bankRad) ||
    !Number.isFinite(distanceM) ||
    !(sunVisible > 0.02)
  ) {
    return 0;
  }
  const distNorm = Math.hypot(toObserverX, toObserverY, toObserverZ);
  if (!Number.isFinite(distNorm) || distNorm <= 1e-3) return 0;

  // View vector from flyer toward observer.
  const vx = toObserverX / distNorm;
  const vy = toObserverY / distNorm;
  const vz = toObserverZ / distNorm;

  // Incoming light vector from flyer toward star (`sunDirLocal` points toward light source).
  const sunLen = Math.hypot(sunDirLocal[0], sunDirLocal[1], sunDirLocal[2]);
  if (!Number.isFinite(sunLen) || sunLen <= 1e-3) return 0;
  const lx = sunDirLocal[0] / sunLen;
  const ly = sunDirLocal[1] / sunLen;
  const lz = sunDirLocal[2] / sunLen;

  // Half-vector between view and sun rays.
  const hx = vx + lx;
  const hy = vy + ly;
  const hz = vz + lz;
  const hLen = Math.hypot(hx, hy, hz);
  if (!Number.isFinite(hLen) || hLen <= 1e-3) return 0;

  // Wing surface normal rotated around local heading (`yawRad`) by `bankRad`.
  // Right vector in ring tangent plane is (-sin(yaw), cos(yaw), 0); up is (0, 0, 1).
  const sb = Math.sin(bankRad);
  const cb = Math.cos(bankRad);
  const rx = -Math.sin(yawRad);
  const ry = Math.cos(yawRad);
  const nx = rx * sb;
  const ny = ry * sb;
  const nz = cb;

  const ndoth = Math.abs((nx * hx + ny * hy + nz * hz) / hLen);
  const specPow = reducedMotion ? 10 : 22;
  const rawSpec = Math.max(0, Math.min(1, ndoth)) ** specPow;
  const rangeAtten = 1 / (1 + (distanceM / 6_500) * (distanceM / 6_500));
  const scaled = rawSpec * Math.max(0, Math.min(1, sunVisible)) * rangeAtten;
  if (!Number.isFinite(scaled)) return 0;
  return reducedMotion ? Math.min(0.45, scaled * 0.65) : Math.min(1, scaled);
}

/** Bearing in degrees `[0, 360)` where `0° = +s (Spinward)`, `90° = +u (Port/Rim+)`. */
export function bearingFromDelta(ds: number, du: number): number {
  if (!Number.isFinite(ds) || !Number.isFinite(du) || (ds === 0 && du === 0)) return 0;
  const deg = Math.atan2(du, ds) * RAD_TO_DEG;
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod === 0 ? 0 : mod;
}

/** Allocates reusable scratch pools (`thermals`, `flyers`, `seenSectors`, `scratchTraits`, `cachedGliders`) for 20 Hz simulation ticks. */
export function createSkyPatrolSimState(): SkyPatrolSimState {
  return {
    lightSample: createLightSample(),
    thermalSample: createThermalSample(),
    thermals: [],
    simThermalColumns: [],
    scratchColumns: [],
    flyers: [],
    seenSectors: new Set<number>(),
    scratchTraits: {
      archetype: 'ring-kite',
      label: DEFAULT_FLOCK_NAMES[0],
      speciesKey: 'ring-kite',
      wingSpanM: 5,
      cruiseSpeedMps: 16,
    },
    cachedGliders: [],
    cachedRingKey: null,
    cachedCatalog: null,
    catalogAttempted: false,
    focusedId: null,
    focusedIndex: 0,
  };
}

/** Advances deterministic soaring flocks and Kzinti-inspired sky-patrol traffic around `observer`. */
export function stepSkyPatrol(
  state: SkyPatrolSimState,
  input: StepSkyPatrolInput,
): SkyPatrolSnapshot | null {
  const { spec, observer } = input;
  if (!isValidSpec(spec) || !observer || !isFinitePos(observer.pos)) {
    return null;
  }

  const timeS = Number.isFinite(input.timeS) ? input.timeS : 0;
  const reducedMotion = Boolean(input.reducedMotion);
  const rk = safeRingKey(spec);
  const obsPos = safeNormalise(observer.pos, spec.circumferenceM);
  const seedU32 = seedToUint32(spec.seed);
  const tuning = input.thermalTuning ?? DEFAULT_THERMAL_TUNING;
  const groundM =
    input.groundElevationM !== undefined && Number.isFinite(input.groundElevationM)
      ? input.groundElevationM
      : Math.max(0, obsPos.h - 2);
  const halfWidthM = Math.min(spec.widthM * 0.48, Math.max(120, spec.widthM * 0.48));
  const gravityMps2 =
    Number.isFinite(spec.gravityG) && spec.gravityG > 0
      ? spec.gravityG * 9.80665
      : GRAVITY_FALLBACK_MPS2;

  // Evaluate local sun vector and daylight fraction once per tick via `@arcward/light`.
  const obsAbsS = absS(obsPos);
  const safeObsAbsS = Number.isFinite(obsAbsS) ? obsAbsS : obsPos.ts0 * TILE_BASE_M + obsPos.s;
  lightAtInto(spec, safeObsAbsS, obsPos.u, timeS, state.lightSample);
  const daylight = dayFractionAt(spec, safeObsAbsS, timeS);

  const tilesAround = Math.max(1, spec.circumferenceM / TILE_BASE_M);
  const sectorCount = Math.max(1, Math.round(tilesAround / SKY_SECTOR_TILES));
  const obsSector = Math.floor(obsPos.ts0 / SKY_SECTOR_TILES);

  // Build thermal column list: reuse real `@arcward/sim` feature thermals when present, plus
  // deterministic ridge/terminator thermal cores across nearby sky sectors.
  state.thermals.length = 0;
  state.simThermalColumns.length = 0;
  state.scratchColumns.length = 0;
  if (input.features && input.features.length > 0) {
    try {
      collectThermalColumns(
        spec,
        null,
        obsPos,
        SKY_PATROL_HORIZON_M,
        state.scratchColumns,
        tuning,
        input.features,
      );
      for (let i = 0; i < state.scratchColumns.length && i < 8; i++) {
        const col = state.scratchColumns[i];
        if (!col) continue;
        state.simThermalColumns.push(col);
        state.thermals.push({
          id: `sim-thermal-${i}`,
          pos: col.pos,
          radiusM: col.radiusM,
          peakLiftMps: col.peakLiftMps,
          source: col.kind === 'spire' ? 'spire' : 'ridge',
        });
      }
    } catch {
      // Fall back to deterministic sky thermal cores when feature inputs are malformed.
    }
  }

  ensureCatalog(state, spec, rk);

  // Sample 5 sliding along-ring sky sectors centered on the observer (`-2..+2`, ~10.2 km span).
  const sectorRadius = Math.min(2, Math.floor((sectorCount - 1) / 2));
  const seenSectors = state.seenSectors;
  seenSectors.clear();

  for (let dc = -sectorRadius; dc <= sectorRadius; dc++) {
    const wrappedSec = floorMod(obsSector + dc, sectorCount);
    if (seenSectors.has(wrappedSec)) continue;
    seenSectors.add(wrappedSec);
    if (state.thermals.length >= 10) break;

    const anchorU = clampIntoWidth(
      (unitFloat(seedU32, wrappedSec, 1, 0) - 0.5) * Math.min(spec.widthM * 0.72, 9_000),
      halfWidthM,
    );
    const anchorS = unitFloat(seedU32, wrappedSec, 2, 0) * SKY_SECTOR_M;
    const anchorPos = safeNormalise(
      {
        ts0: wrappedSec * SKY_SECTOR_TILES,
        s: anchorS,
        u: anchorU,
        h: groundM + 260 + unitFloat(seedU32, wrappedSec, 3, 0) * 620,
      },
      spec.circumferenceM,
    );
    const isTerminatorBoost =
      state.lightSample.sunVisible > 0.05 && state.lightSample.sunVisible < 0.55;
    const peakLiftMps =
      2.2 + unitFloat(seedU32, wrappedSec, 4, 0) * 4.4 + (isTerminatorBoost ? 1.8 : 0);
    const radiusM = 340 + unitFloat(seedU32, wrappedSec, 5, 0) * 380;

    const col: ThermalColumn = {
      id: `sky-col-${wrappedSec}`,
      kind: 'spire',
      pos: anchorPos,
      radiusM,
      heightM: 2_900,
      peakLiftMps,
      conditionScale: 1,
    };
    state.simThermalColumns.push(col);
    state.thermals.push({
      id: `sky-thermal-${wrappedSec}`,
      pos: anchorPos,
      radiusM,
      peakLiftMps,
      source: isTerminatorBoost ? 'terminator' : 'ridge',
    });
  }

  state.flyers.length = 0;

  // 1) Soaring Ring-Sky Flocks circling the thermal columns (`180 m – 2,600 m` altitude).
  for (let tIdx = 0; tIdx < state.thermals.length; tIdx++) {
    if (state.flyers.length >= SKY_PATROL_MAX_FLYERS - 9) break;
    const thermal = state.thermals[tIdx];
    if (!thermal) continue;

    const thermalSeed = mix32(seedU32 ^ Math.imul(tIdx + 1, 0x27d4eb2d));
    const traits = pickGliderTraits(state.cachedGliders, thermalSeed, tIdx, state.scratchTraits);
    const memberCount = traits.archetype === 'sky-leviathan' ? 1 : 3 + (thermalSeed % 3);
    const baseOrbitRadiusM = Math.max(140, thermal.radiusM * 0.65);
    const climbDir = thermalSeed % 2 === 0 ? 1 : -1;

    for (let m = 0; m < memberCount; m++) {
      if (state.flyers.length >= SKY_PATROL_MAX_FLYERS - 9) break;
      const orbitR = baseOrbitRadiusM * (0.72 + m * 0.14);
      const speed = traits.cruiseSpeedMps * (0.92 + ((m * 37) % 17) * 0.01);
      const omega = (climbDir * speed) / orbitR;
      const motionScale = reducedMotion ? 0.35 : 1.0;
      const phase0 = unitFloat(thermalSeed, m, 7, 1) * TWO_PI;
      const theta = phase0 + timeS * omega * motionScale;

      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const altWave = Math.sin(theta * 0.5 + m) * (reducedMotion ? 8 : 26);
      const altOffset = 120 + m * 42 + altWave;
      const flyerRawPos: RingPos = {
        ts0: thermal.pos.ts0,
        s: thermal.pos.s + orbitR * cosT,
        u: clampIntoWidth(thermal.pos.u + orbitR * sinT, halfWidthM),
        h: Math.max(groundM + 150, Math.min(groundM + 2_750, thermal.pos.h + altOffset)),
      };
      const pos = safeNormalise(flyerRawPos, spec.circumferenceM);

      // Velocity tangent along circle.
      const velS = -climbDir * speed * sinT;
      const velU = climbDir * speed * cosT;
      const yawRad = Math.atan2(velU, velS);

      // Query `@arcward/sim` `evaluateThermalField` for genuine updraft lift at flyer position.
      let thermalLiftMps = thermal.peakLiftMps * 0.5;
      try {
        const aglM = Math.max(0, pos.h - groundM);
        evaluateThermalField(
          spec,
          pos,
          aglM,
          timeS,
          state.simThermalColumns,
          0,
          state.thermalSample,
          tuning,
        );
        if (Number.isFinite(state.thermalSample.liftMps)) {
          thermalLiftMps = state.thermalSample.liftMps;
        }
      } catch {
        // Keep column estimate on malformed synthetic tuning.
      }
      const velH = thermalLiftMps * 0.55;

      const rawBank = Math.atan2((speed * speed) / orbitR, gravityMps2) * climbDir;
      const flutter = reducedMotion ? 0 : Math.sin(timeS * 1.4 + m * 1.9) * 0.04;
      const bankRad = Math.max(-0.58, Math.min(0.58, rawBank + flutter));

      const ds = deltaPosS(obsPos, pos, spec.circumferenceM);
      const du = pos.u - obsPos.u;
      const dh = pos.h - obsPos.h;
      const horizDist = Math.hypot(ds, du);
      if (horizDist > SKY_PATROL_HORIZON_M) continue;
      const distanceM = Math.hypot(horizDist, dh);
      const elevationDeg = Math.atan2(dh, Math.max(1, horizDist)) * RAD_TO_DEG;
      const bearingDeg = bearingFromDelta(ds, du);

      const glintStrength = computeWingGlint(
        yawRad,
        bankRad,
        -ds,
        -du,
        -dh,
        state.lightSample.sunDirLocal,
        state.lightSample.sunVisible,
        distanceM,
        reducedMotion,
      );

      state.flyers.push({
        id: `${thermal.id}-m${m}`,
        kind: 'flock',
        archetype: traits.archetype,
        label: traits.label,
        flockId: thermal.id,
        speciesKey: traits.speciesKey,
        pos,
        velS,
        velU,
        velH,
        yawRad,
        bankRad,
        wingSpanM: traits.wingSpanM,
        glintStrength,
        thermalLiftMps,
        distanceM,
        bearingDeg,
        elevationDeg,
        isFocused: false,
      });
    }
  }

  // 2) Distant Kzinti-inspired Sky-Patrol V-echelon glider/wing flights anchored in world sectors.
  const patrolAnchorSector = floorMod(obsSector, sectorCount);
  const patrolAnchorTs0 = patrolAnchorSector * SKY_SECTOR_TILES;
  const patrolAnchorU = clampIntoWidth(
    (unitFloat(seedU32, patrolAnchorSector, 29, 0) - 0.5) * Math.min(spec.widthM * 0.35, 3_000),
    halfWidthM * 0.7,
  );
  const patrolFlightCount = 3;
  for (let f = 0; f < patrolFlightCount; f++) {
    if (state.flyers.length >= SKY_PATROL_MAX_FLYERS) break;
    const pSeed = mix32(
      seedU32 ^ Math.imul(patrolAnchorSector + 1, 0x85ebca6b) ^ Math.imul(f + 17, 0x9e3779b9),
    );
    const callsign = DEFAULT_PATROL_CALLSIGNS[f % DEFAULT_PATROL_CALLSIGNS.length] ?? 'Kzin-Wing';
    const patrolDir = f % 2 === 0 ? 1 : -1;
    const cruiseSpeedMps = 46 + (pSeed % 18);
    const loopLengthM = 5_800 + (pSeed % 1_600);
    const motionScale = reducedMotion ? 0.35 : 1.0;
    const phase = unitFloat(pSeed, f, 31, 0) + (timeS * cruiseSpeedMps * motionScale) / loopLengthM;
    const angle = phase * TWO_PI * patrolDir;

    const radiusS = 2_400 + f * 950;
    const radiusU = Math.min(halfWidthM * 0.78, 1_100 + f * 650);
    const leadS = SKY_SECTOR_M * 0.5 + Math.cos(angle) * radiusS;
    const leadU = patrolAnchorU + Math.sin(angle) * radiusU;
    const leadH = groundM + 680 + f * 390 + Math.sin(angle * 2) * (reducedMotion ? 12 : 48);

    const tangentS = -Math.sin(angle) * radiusS * patrolDir;
    const tangentU = Math.cos(angle) * radiusU * patrolDir;
    const tangentLen = Math.max(1, Math.hypot(tangentS, tangentU));
    const fwdS = tangentS / tangentLen;
    const fwdU = tangentU / tangentLen;
    const rightS = -fwdU;
    const rightU = fwdS;
    const yawRad = Math.atan2(fwdU, fwdS);
    const bankRad = Math.max(-0.52, Math.min(0.52, patrolDir * 0.28 * Math.cos(angle)));

    // Leader + 2 V-echelon wingmen.
    for (let w = 0; w < 3; w++) {
      if (state.flyers.length >= SKY_PATROL_MAX_FLYERS) break;
      const echelonBack = w === 0 ? 0 : -55;
      const echelonSide = w === 0 ? 0 : w === 1 ? -46 : 46;
      const pos = safeNormalise(
        {
          ts0: patrolAnchorTs0,
          s: leadS + fwdS * echelonBack + rightS * echelonSide,
          u: clampIntoWidth(leadU + fwdU * echelonBack + rightU * echelonSide, halfWidthM),
          h: Math.min(groundM + 2_800, leadH + (w === 0 ? 0 : 12)),
        },
        spec.circumferenceM,
      );

      const ds = deltaPosS(obsPos, pos, spec.circumferenceM);
      const du = pos.u - obsPos.u;
      const dh = pos.h - obsPos.h;
      const horizDist = Math.hypot(ds, du);
      if (horizDist > SKY_PATROL_HORIZON_M) continue;
      const distanceM = Math.hypot(horizDist, dh);
      const elevationDeg = Math.atan2(dh, Math.max(1, horizDist)) * RAD_TO_DEG;
      const bearingDeg = bearingFromDelta(ds, du);
      const archetype: SkyPatrolWingArchetype = f % 2 === 0 ? 'kzin-wing' : 'rim-cutter';
      const glintStrength = computeWingGlint(
        yawRad,
        bankRad,
        -ds,
        -du,
        -dh,
        state.lightSample.sunDirLocal,
        state.lightSample.sunVisible,
        distanceM,
        reducedMotion,
      );

      state.flyers.push({
        id: `patrol-${f}-w${w}`,
        kind: 'patrol',
        archetype,
        label: w === 0 ? callsign : `${callsign} ${w + 1}`,
        flockId: `patrol-${f}`,
        speciesKey: archetype,
        pos,
        velS: fwdS * cruiseSpeedMps,
        velU: fwdU * cruiseSpeedMps,
        velH: 0,
        yawRad,
        bankRad,
        wingSpanM: archetype === 'kzin-wing' ? 16.5 : 12.0,
        glintStrength,
        thermalLiftMps: 0,
        distanceM,
        bearingDeg,
        elevationDeg,
        isFocused: false,
      });
    }
  }

  // Sort by nearest slant range first so telemetry & SVG slots remain deterministic.
  state.flyers.sort((a, b) => a.distanceM - b.distanceM || (a.id < b.id ? -1 : 1));

  // Resolve focused flyer index stably by `focusedId` when still in horizon.
  let focusedIdx = 0;
  if (state.flyers.length > 0) {
    if (state.focusedId) {
      const idx = state.flyers.findIndex((f) => f.id === state.focusedId);
      if (idx >= 0) focusedIdx = idx;
    }
    state.focusedIndex = focusedIdx;
    const focused = state.flyers[focusedIdx];
    if (focused) {
      state.focusedId = focused.id;
      focused.isFocused = true;
    }
  } else {
    state.focusedIndex = 0;
    state.focusedId = null;
  }

  let flockCount = 0;
  let patrolCount = 0;
  let glintCount = 0;
  let maxThermalLiftMps = 0;
  for (const flyer of state.flyers) {
    if (flyer.kind === 'flock') flockCount++;
    else patrolCount++;
    if (flyer.glintStrength >= 0.35) glintCount++;
    if (flyer.thermalLiftMps > maxThermalLiftMps) {
      maxThermalLiftMps = flyer.thermalLiftMps;
    }
  }
  for (const thermal of state.thermals) {
    if (thermal.peakLiftMps > maxThermalLiftMps) {
      maxThermalLiftMps = thermal.peakLiftMps;
    }
  }

  const telemetry: SkyPatrolTelemetry = {
    activeCount: state.flyers.length,
    flockCount,
    patrolCount,
    glintCount,
    maxThermalLiftMps,
    leadSighting: state.flyers[state.focusedIndex] ?? null,
  };

  return {
    active: true,
    ringKey: rk,
    timeS,
    daylight,
    sunVisible: state.lightSample.sunVisible,
    reducedMotion,
    focusedIndex: state.focusedIndex,
    thermals: state.thermals.slice(),
    flyers: state.flyers.slice(),
    telemetry,
  };
}

/** Advances the focused sighting selection cleanly to the next tracked flyer. */
export function cycleSkyPatrolFocus(state: SkyPatrolSimState): SkyPatrolFlyerSample | null {
  if (state.flyers.length === 0) {
    state.focusedId = null;
    state.focusedIndex = 0;
    return null;
  }
  const nextIdx = (state.focusedIndex + 1) % state.flyers.length;
  state.focusedIndex = nextIdx;
  const target = state.flyers[nextIdx] ?? null;
  state.focusedId = target?.id ?? null;
  return target;
}

function clampIntoWidth(u: number, halfWidthM: number): number {
  if (!Number.isFinite(u)) return 0;
  return Math.max(-halfWidthM, Math.min(halfWidthM, u));
}
