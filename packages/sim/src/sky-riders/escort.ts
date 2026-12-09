// Deterministic simulation brain for Larry Niven's Ringworld Feline Sky-Rider Patrol Encounters
// & Adaptive Wingman Escort (`patrol -> greet -> escort -> race -> disperse`).
// Zero Math.random, zero Date.now, zero raw performance.now(), zero per-tick allocations in `*Into`.
import { deltaPosS, floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { heightAt, type RingContext, ringContext } from '@arcward/worldgen';
import {
  SKY_RIDER_CYLINDER_CEILING_FRAC,
  SKY_RIDER_DISENGAGE_RADIUS_M,
  SKY_RIDER_DISPERSE_DURATION_S,
  SKY_RIDER_ENGAGE_RADIUS_M,
  SKY_RIDER_ESCORT_MAX_LAT_M,
  SKY_RIDER_ESCORT_MIN_LAT_M,
  SKY_RIDER_GREET_DURATION_S,
  SKY_RIDER_MAX_ACTIVE,
  SKY_RIDER_MAX_BANK_RAD,
  SKY_RIDER_MAX_DT_S,
  SKY_RIDER_MIN_AIR_DENSITY,
  SKY_RIDER_MIN_CLEARANCE_M,
  SKY_RIDER_MIN_PLAYER_AGL_M,
  SKY_RIDER_POS_STRIDE_F64,
  SKY_RIDER_POSE_STRIDE_F32,
  SKY_RIDER_RACE_EXIT_SPEED_MPS,
  SKY_RIDER_RACE_SPEED_MPS,
  SKY_RIDER_REDUCED_MOTION_MAX_BANK_RAD,
  SKY_RIDER_ROLE_DISPERSE,
  SKY_RIDER_ROLE_ESCORT_LEFT,
  SKY_RIDER_ROLE_ESCORT_RIGHT,
  SKY_RIDER_ROLE_GREET,
  SKY_RIDER_ROLE_PATROL,
  SKY_RIDER_ROLE_RACE,
  SKY_RIDER_SQUAD_MAX,
  SKY_RIDER_SQUAD_MIN,
  SKY_RIDER_SUPERSONIC_SHED_MPS,
  type SkyRiderEncounterBrain,
  type SkyRiderEncounterInput,
  type SkyRiderEncounterOutput,
  type SkyRiderGroundSampler,
  type SkyRiderSlot,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const PATROL_CELL_M = 2_400;
const MAX_WINDOW_BAND_PAIRS = 12;
const LAND_STRIP_INSET_M = 30;
const WING_ROCK_HZ = 1.4;
const CHOIR_MAX_DIST_M = 650;

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function safeFinite(v: number | undefined, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return cleanZero(fallback);
  return cleanZero(v);
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return cleanZero(lo);
  return cleanZero(Math.min(Math.max(v, lo), hi));
}

function wrapAngleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  return cleanZero(d);
}

/** Local mirror of `packages/render/src/sky/oneill.ts` `windowBandPairCount` (Layer-5 safe). */
export function skyRiderWindowBandPairCount(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const n = Math.floor(raw);
  if (n < 2) return 0;
  const pairs = n % 2 === 0 ? n / 2 : n;
  return Math.min(MAX_WINDOW_BAND_PAIRS, Math.max(1, pairs));
}

/**
 * Pure float64 Option B strip-phase predicate matching `packages/render/src/sky/oneill.ts`:
 * `p = (fract(sNorm) * pairs) % 1` -> `p < 0.5` Land (`false`), `p >= 0.5` Window (`true`).
 */
export function isSkyRiderWindowStrip(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
  sNorm: number,
): boolean {
  const pairs = skyRiderWindowBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5;
}

/** Returns true when `ring` can sustain atmospheric Sky-Rider patrols (non-wrecked, air >= 0.05). */
export function isSkyRiderHabitatEligible(
  ring: Readonly<RingSpec> | null | undefined,
  airDensityOverride?: number,
): boolean {
  if (!ring) return false;
  if (!Number.isFinite(ring.circumferenceM) || !(ring.circumferenceM > 0)) return false;
  if (!Number.isFinite(ring.radiusM) || !(ring.radiusM > 0)) return false;
  if (!Number.isFinite(ring.widthM) || !(ring.widthM > 0)) return false;
  if (ring.condition === 'wrecked') return false;
  const baseAir = safeFinite(ring.atmosphere?.density, 0);
  if (baseAir <= SKY_RIDER_MIN_AIR_DENSITY) return false;
  if (airDensityOverride !== undefined) {
    if (!Number.isFinite(airDensityOverride) || airDensityOverride <= SKY_RIDER_MIN_AIR_DENSITY) {
      return false;
    }
  }
  return true;
}

/** SplitMix32-style pure deterministic uint32 mixer (zero Math.random). */
function mixU32(a: number, b: number, salt: number): number {
  let h = (Math.imul(a | 0, 0x9e37_79b1) ^ Math.imul(b | 0, 0x85eb_ca77) ^ (salt | 0)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb_352d);
  h = Math.imul(h ^ (h >>> 15), 0x846c_a68b);
  return (h ^ (h >>> 16)) >>> 0;
}

function hashUnit(seedLo: number, seedHi: number, key: number, salt: number): number {
  const m = mixU32(seedLo ^ key, seedHi ^ Math.imul(key, 0x27d4_eb2d), salt);
  return m / 4_294_967_296;
}

function ringSeedLo(seed: unknown): number {
  if (typeof seed === 'bigint') {
    return Number(seed & 0xffff_ffffn) | 0;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.trunc(seed) | 0;
  }
  if (typeof seed === 'string') {
    let h1 = 0x811c_9dc5;
    for (let i = 0; i < seed.length; i++) {
      h1 = Math.imul(h1 ^ seed.charCodeAt(i), 0x0100_0193);
    }
    return h1 | 0;
  }
  return 0x1234_5678;
}

function ringSeedHi(seed: unknown): number {
  if (typeof seed === 'bigint') {
    return Number((seed >> 32n) & 0xffff_ffffn) | 0;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.trunc(seed / 4_294_967_296) | 0;
  }
  if (typeof seed === 'string') {
    let h2 = 0x9e37_79b9;
    for (let i = 0; i < seed.length; i++) {
      h2 = Math.imul(h2 ^ (seed.charCodeAt(i) + i), 0x85eb_ca6b);
    }
    return h2 | 0;
  }
  return 0x9abc_def0 | 0;
}

function fastMod(a: number, n: number): number {
  const r = a % n;
  return r < 0 ? r + n : r === 0 ? 0 : r;
}

function sNormOfPos(ts0: number, s: number, circumferenceM: number): number {
  const tiles = circumferenceM / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return 0;
  return fastMod(ts0 / tiles + s / circumferenceM, 1);
}

function addRingPosS(
  baseTs0: number,
  baseS: number,
  ds: number,
  circumferenceM: number,
  out: { ts0: number; s: number },
): void {
  const tiles = circumferenceM / TILE_BASE_M;
  const totalS = baseS + ds;
  const carry = Math.floor(totalS / TILE_BASE_M);
  const remS = totalS - carry * TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tiles) && tiles > 0 ? fastMod(baseTs0 + carry, tiles) : baseTs0 + carry;
  out.ts0 = cleanZero(wrappedTs0);
  out.s = cleanZero(remS);
}

function setPosFromSNorm(
  sNorm: number,
  circumferenceM: number,
  out: { ts0: number; s: number },
): void {
  const tiles = circumferenceM / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) {
    out.ts0 = 0;
    out.s = 0;
    return;
  }
  const f = floorMod(sNorm, 1);
  const exactTiles = f * tiles;
  const tInt = floorMod(Math.floor(exactTiles), tiles);
  out.ts0 = cleanZero(tInt);
  out.s = cleanZero((exactTiles - Math.floor(exactTiles)) * TILE_BASE_M);
}

function deltaPosSFast(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  circumferenceM: number,
  tilesPerRing: number,
  scratchA: { ts0: number; s: number; u: number; h: number },
  scratchB: { ts0: number; s: number; u: number; h: number },
): number {
  let dt = bTs0 - aTs0;
  const halfTiles = tilesPerRing * 0.5;
  if (dt > halfTiles) dt -= tilesPerRing;
  else if (dt < -halfTiles) dt += tilesPerRing;
  if (dt >= -halfTiles && dt <= halfTiles) {
    const raw = dt * TILE_BASE_M + (bS - aS);
    const halfC = circumferenceM * 0.5;
    if (raw > -halfC && raw <= halfC) {
      return raw === 0 ? 0 : raw;
    }
  }
  scratchA.ts0 = aTs0;
  scratchA.s = aS;
  scratchB.ts0 = bTs0;
  scratchB.s = bS;
  return deltaPosS(scratchA, scratchB, circumferenceM);
}

/** Clamps any Option B window-strip coordinate back onto the adjacent habitable land strip edge. */
function clampOffWindowStrip(
  pairs: number,
  pos: { ts0: number; s: number },
  circumferenceM: number,
): boolean {
  if (pairs <= 0) return false;
  const sNorm = sNormOfPos(pos.ts0, pos.s, circumferenceM);
  const pairPos = sNorm * pairs;
  const pairIdx = Math.floor(pairPos);
  const p = pairPos - pairIdx;
  if (p < 0.5) return false;

  const pairLenM = circumferenceM / pairs;
  const insetFrac = Math.min(LAND_STRIP_INSET_M / Math.max(1, pairLenM), 0.08);
  const clampedNorm =
    p < 0.75
      ? (pairIdx + 0.5 - insetFrac) / pairs
      : (floorMod(pairIdx + 1, pairs) + insetFrac) / pairs;
  setPosFromSNorm(clampedNorm, circumferenceM, pos);
  return true;
}

function makeEmptySlot(): SkyRiderSlot {
  return {
    active: false,
    id: 0,
    squadId: -1,
    memberIndex: 0,
    squadSize: 0,
    cellIndex: -1,
    ts0: 0,
    s: 0,
    u: 0,
    h: 0,
    anchorTs0: 0,
    anchorS: 0,
    anchorU: 0,
    cruiseAglM: 70,
    cruiseSpeedMps: 48,
    patrolRadiusM: 220,
    patrolPhaseRad: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    yawRad: 0,
    pitchRad: 0,
    bankRad: 0,
    wingRockRad: 0,
    roleCode: SKY_RIDER_ROLE_PATROL,
  };
}

/** Allocates a reusable `SkyRiderEncounterBrain` (zero per-tick allocations once created). */
export function createSkyRiderEncounterBrain(): SkyRiderEncounterBrain {
  const slots: SkyRiderSlot[] = [];
  for (let i = 0; i < SKY_RIDER_MAX_ACTIVE; i++) {
    slots.push(makeEmptySlot());
  }
  return {
    encounterState: 'dormant',
    engagedSquadId: -1,
    stateElapsedS: 0,
    totalTimeS: 0,
    seededCellCenter: -1,
    seededRingSeedLo: 0,
    seededRingSeedHi: 0,
    seededCircM: 0,
    activeCount: 0,
    slots,
    cachedRing: null,
    cachedRingCtx: null,
    scratchStep: { ts0: 0, s: 0 },
    scratchPosA: { ts0: 0, s: 0, u: 0, h: 0 },
    scratchPosB: { ts0: 0, s: 0, u: 0, h: 0 },
    scratchPosC: { ts0: 0, s: 0, u: 0, h: 0 },
    scratchCells: new Float64Array(3),
    scratchRelDs: new Float64Array(SKY_RIDER_MAX_ACTIVE),
    cachedSeed: undefined,
  };
}

/** Resets the Sky-Rider encounter brain cleanly in place. */
export function resetSkyRiderEncounterBrain(brain: SkyRiderEncounterBrain): void {
  brain.encounterState = 'dormant';
  brain.engagedSquadId = -1;
  brain.stateElapsedS = 0;
  brain.totalTimeS = 0;
  brain.seededCellCenter = -1;
  brain.seededRingSeedLo = 0;
  brain.seededRingSeedHi = 0;
  brain.seededCircM = 0;
  brain.cachedSeed = undefined;
  brain.activeCount = 0;
  for (let i = 0; i < brain.slots.length; i++) {
    const slot = brain.slots[i];
    if (slot) slot.active = false;
  }
}

/** Allocates a reusable `SkyRiderEncounterOutput` with fixed-capacity typed pose buffers. */
export function createSkyRiderEncounterOutput(): SkyRiderEncounterOutput {
  return {
    encounterState: 'dormant',
    activeRiderCount: 0,
    escortCount: 0,
    nearestRiderDistM: Number.POSITIVE_INFINITY,
    closingSpeedMps: 0,
    riderAzimuthPan: 0,
    wingRockIntensity: 0,
    harmonicChoirIntensity: 0,
    squadId: -1,
    riderPosF64: new Float64Array(SKY_RIDER_MAX_ACTIVE * SKY_RIDER_POS_STRIDE_F64),
    riderPoseF32: new Float32Array(SKY_RIDER_MAX_ACTIVE * SKY_RIDER_POSE_STRIDE_F32),
    riderIds: new Int32Array(SKY_RIDER_MAX_ACTIVE),
  };
}

function getRingCtx(brain: SkyRiderEncounterBrain, ring: Readonly<RingSpec>): RingContext {
  if (brain.cachedRing === ring && brain.cachedRingCtx !== null) {
    return brain.cachedRingCtx as RingContext;
  }
  const ctx = ringContext(ring as RingSpec);
  brain.cachedRing = ring;
  brain.cachedRingCtx = ctx;
  return ctx;
}

function sampleSupportSurfaceM(
  brain: SkyRiderEncounterBrain,
  ring: Readonly<RingSpec>,
  ts0: number,
  s: number,
  u: number,
  customSampler?: SkyRiderGroundSampler,
): number {
  let rawH = 0;
  if (typeof customSampler === 'function') {
    try {
      rawH = customSampler(ring, ts0, s, u);
    } catch {
      rawH = 0;
    }
  } else {
    try {
      rawH = heightAt(getRingCtx(brain, ring), ts0, s, u);
    } catch {
      rawH = 0;
    }
  }
  if (!Number.isFinite(rawH)) return 0;
  return cleanZero(Math.max(0, rawH));
}

function computeMaxHeightM(ring: Readonly<RingSpec>): number {
  return Math.max(SKY_RIDER_MIN_CLEARANCE_M + 20, ring.radiusM * SKY_RIDER_CYLINDER_CEILING_FRAC);
}

function computeMinHeightM(surfaceH: number, maxH: number): number {
  return Math.min(maxH, surfaceH + SKY_RIDER_MIN_CLEARANCE_M);
}

function lateralLimitM(ring: Readonly<RingSpec>): number {
  const frac = ring.ends === 'caps' ? 0.38 : 0.45;
  return Math.max(50, ring.widthM * frac);
}

function seedRegionalPatrols(
  brain: SkyRiderEncounterBrain,
  ring: Readonly<RingSpec>,
  playerSNorm: number,
  playerU: number,
  customSampler?: SkyRiderGroundSampler,
): void {
  const C = ring.circumferenceM;
  const cellsAround = Math.max(1, Math.round(C / PATROL_CELL_M));
  const centerCell = floorMod(Math.floor(playerSNorm * cellsAround), cellsAround);
  const seedLo = ringSeedLo(ring.seed);
  const seedHi = ringSeedHi(ring.seed);
  const maxH = computeMaxHeightM(ring);

  brain.seededCellCenter = centerCell;
  brain.seededRingSeedLo = seedLo;
  brain.seededRingSeedHi = seedHi;
  brain.seededCircM = C;
  brain.cachedSeed = ring.seed;

  const uLim = lateralLimitM(ring);
  const bandPairs = skyRiderWindowBandPairCount(ring);
  const seen = brain.scratchCells;
  let seenCount = 0;
  let writeIdx = 0;

  for (let i = 0; i < brain.slots.length; i++) {
    const slot = brain.slots[i];
    if (slot) slot.active = false;
  }

  for (let dc = -1; dc <= 1; dc++) {
    if (writeIdx >= SKY_RIDER_MAX_ACTIVE) break;
    const cellIdx = floorMod(centerCell + dc, cellsAround);
    let duplicate = false;
    for (let j = 0; j < seenCount; j++) {
      if (seen[j] === cellIdx) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;
    seen[seenCount] = cellIdx;
    seenCount += 1;

    // Deterministic corridor anchor inside cell (skip Option B window strips strictly).
    const cellFrac = 0.25 + 0.5 * hashUnit(seedLo, seedHi, cellIdx, 0x101);
    const anchorSNorm = floorMod((cellIdx + cellFrac) / cellsAround, 1);
    if (isSkyRiderWindowStrip(ring, anchorSNorm)) continue;

    setPosFromSNorm(anchorSNorm, C, brain.scratchStep);
    const anchorTs0 = brain.scratchStep.ts0;
    const anchorS = brain.scratchStep.s;

    // Anchor laterally near player's regional corridor band, clamped inside safe rim/end-cap limits.
    const uSpread = Math.min(uLim * 0.5, 420);
    const uJitter = (hashUnit(seedLo, seedHi, cellIdx, 0x203) * 2 - 1) * uSpread;
    const anchorU = clamp(playerU + uJitter, -uLim, uLim);

    const squadSpan = SKY_RIDER_SQUAD_MAX - SKY_RIDER_SQUAD_MIN + 1;
    const squadSize = SKY_RIDER_SQUAD_MIN + (mixU32(seedLo ^ cellIdx, seedHi, 0x307) % squadSpan);
    const squadId = (mixU32(seedLo, seedHi ^ cellIdx, 0x409) & 0x7fff_ffff) | 1;
    const cruiseSpeedMps = 44 + hashUnit(seedLo, seedHi, cellIdx, 0x50b) * 16;
    const patrolRadiusM = 140 + hashUnit(seedLo, seedHi, cellIdx, 0x60d) * 140;
    const basePhase = hashUnit(seedLo, seedHi, cellIdx, 0x70f) * TWO_PI;
    const baseCruiseAglM = 58 + hashUnit(seedLo, seedHi, cellIdx, 0x811) * 62;

    for (let m = 0; m < squadSize && writeIdx < SKY_RIDER_MAX_ACTIVE; m++) {
      const slot = brain.slots[writeIdx];
      if (!slot) break;
      const side = m % 2 === 0 ? -1 : 1;
      const rank = Math.floor(m / 2) + 1;
      const offsetS = -(rank * 22);
      const offsetU = side * (16 + (rank - 1) * 12);

      addRingPosS(anchorTs0, anchorS, offsetS, C, brain.scratchStep);
      clampOffWindowStrip(bandPairs, brain.scratchStep, C);

      const uPos = clamp(anchorU + offsetU, -uLim, uLim);
      const surfaceH = sampleSupportSurfaceM(
        brain,
        ring,
        brain.scratchStep.ts0,
        brain.scratchStep.s,
        uPos,
        customSampler,
      );
      const minH = computeMinHeightM(surfaceH, maxH);
      const targetH = clamp(surfaceH + baseCruiseAglM + rank * 6, minH, maxH);

      slot.active = true;
      slot.id = (mixU32(squadId, m + 1, 0x913) & 0x7fff_ffff) | 1;
      slot.squadId = squadId;
      slot.memberIndex = m;
      slot.squadSize = squadSize;
      slot.cellIndex = cellIdx;
      slot.ts0 = brain.scratchStep.ts0;
      slot.s = brain.scratchStep.s;
      slot.u = uPos;
      slot.h = targetH;
      slot.anchorTs0 = anchorTs0;
      slot.anchorS = anchorS;
      slot.anchorU = anchorU;
      slot.cruiseAglM = baseCruiseAglM + rank * 6;
      slot.cruiseSpeedMps = cruiseSpeedMps;
      slot.patrolRadiusM = patrolRadiusM;
      slot.patrolPhaseRad = basePhase;
      slot.velS = cruiseSpeedMps;
      slot.velU = 0;
      slot.velH = 0;
      slot.yawRad = 0;
      slot.pitchRad = 0;
      slot.bankRad = 0;
      slot.wingRockRad = 0;
      slot.roleCode = SKY_RIDER_ROLE_PATROL;
      writeIdx += 1;
    }
  }

  brain.activeCount = writeIdx;
}

function writeDormantOutput(out: SkyRiderEncounterOutput): SkyRiderEncounterOutput {
  out.encounterState = 'dormant';
  out.activeRiderCount = 0;
  out.escortCount = 0;
  out.nearestRiderDistM = Number.POSITIVE_INFINITY;
  out.closingSpeedMps = 0;
  out.riderAzimuthPan = 0;
  out.wingRockIntensity = 0;
  out.harmonicChoirIntensity = 0;
  out.squadId = -1;
  return out;
}

/**
 * Advances deterministic Ringworld Feline Sky-Rider patrols and interactive wingman escort
 * state machine in place into `out` with zero per-tick heap allocations.
 */
export function stepSkyRiderEncountersInto(
  brain: SkyRiderEncounterBrain,
  input: SkyRiderEncounterInput,
  dtS: number,
  out: SkyRiderEncounterOutput,
): SkyRiderEncounterOutput {
  const ring = input?.ring;
  if (!isSkyRiderHabitatEligible(ring, input?.playerAirDensity)) {
    brain.encounterState = 'dormant';
    brain.engagedSquadId = -1;
    brain.activeCount = 0;
    return writeDormantOutput(out);
  }

  const C = ring.circumferenceM;
  const tilesPerRing = C / TILE_BASE_M;
  const dt = clamp(safeFinite(dtS, 0), 0, SKY_RIDER_MAX_DT_S);
  const rawPos = input.playerPos;
  const pTs0 =
    Number.isFinite(rawPos?.ts0) && tilesPerRing > 0 ? floorMod(rawPos.ts0, tilesPerRing) : 0;
  const pS = safeFinite(rawPos?.s, 0);
  const pU = safeFinite(rawPos?.u, 0);
  const pH = safeFinite(rawPos?.h, 0);
  const pVelS = safeFinite(input.playerVelS, 0);
  const pVelU = safeFinite(input.playerVelU, 0);
  const pVelH = safeFinite(input.playerVelH, 0);
  const pYaw = safeFinite(input.playerYawRad, 0);
  const reducedMotion = Boolean(input.reducedMotion);
  const maxBank = reducedMotion ? SKY_RIDER_REDUCED_MOTION_MAX_BANK_RAD : SKY_RIDER_MAX_BANK_RAD;

  const playerPos = brain.scratchPosA;
  playerPos.ts0 = pTs0;
  playerPos.s = pS;
  playerPos.u = pU;
  playerPos.h = pH;

  const playerSNorm = sNormOfPos(pTs0, pS, C);
  const playerSpeedMps = Math.sqrt(pVelS * pVelS + pVelU * pVelU + pVelH * pVelH);
  const playerOnWindowStrip = isSkyRiderWindowStrip(ring, playerSNorm);
  const isAirbornePilotMode =
    input.pilotMode === 'flycycle' || input.pilotMode === 'ship' || input.pilotMode === 'fly';
  const lowAglGrounded =
    input.playerAglM !== undefined &&
    Number.isFinite(input.playerAglM) &&
    input.playerAglM < SKY_RIDER_MIN_PLAYER_AGL_M;
  const canEngagePlayer =
    isAirbornePilotMode &&
    !input.playerUnderground &&
    !input.playerGrounded &&
    !lowAglGrounded &&
    !playerOnWindowStrip &&
    playerSpeedMps < SKY_RIDER_SUPERSONIC_SHED_MPS;

  // 1. Seed or refresh regional patrol squads when dormant or patrolling across new corridor cells.
  const cellsAround = Math.max(1, Math.round(C / PATROL_CELL_M));
  const centerCell = floorMod(Math.floor(playerSNorm * cellsAround), cellsAround);
  const maxH = computeMaxHeightM(ring);
  let ringChanged = brain.seededCircM !== C;
  if (!ringChanged && brain.cachedSeed !== ring.seed) {
    ringChanged =
      brain.seededRingSeedLo !== ringSeedLo(ring.seed) ||
      brain.seededRingSeedHi !== ringSeedHi(ring.seed);
  }

  let wrappedCellDist = 0;
  if (brain.seededCellCenter >= 0 && cellsAround > 1) {
    const rawDiff = Math.abs(centerCell - brain.seededCellCenter);
    wrappedCellDist = Math.min(rawDiff, cellsAround - rawDiff);
  }

  if (ringChanged || brain.encounterState === 'dormant') {
    brain.encounterState = 'patrol';
    brain.engagedSquadId = -1;
    brain.stateElapsedS = 0;
    seedRegionalPatrols(brain, ring, playerSNorm, pU, input.groundSampler);
  } else if (
    brain.encounterState === 'patrol' &&
    (brain.activeCount === 0 || wrappedCellDist >= 2)
  ) {
    seedRegionalPatrols(brain, ring, playerSNorm, pU, input.groundSampler);
  }

  if (brain.activeCount === 0) {
    brain.encounterState = 'patrol';
    out.encounterState = 'patrol';
    out.activeRiderCount = 0;
    out.escortCount = 0;
    out.nearestRiderDistM = Number.POSITIVE_INFINITY;
    out.closingSpeedMps = 0;
    out.riderAzimuthPan = 0;
    out.wingRockIntensity = 0;
    out.harmonicChoirIntensity = 0;
    out.squadId = -1;
    return out;
  }

  if (dt > 0) {
    brain.totalTimeS = cleanZero(brain.totalTimeS + dt);
    brain.stateElapsedS = cleanZero(brain.stateElapsedS + dt);
  }

  // 2. Measure closest squad distance for state transitions (and cache per-rider deltaPosS).
  let closestOverallDist = Number.POSITIVE_INFINITY;
  let closestSquadId = -1;
  let engagedMinDist = Number.POSITIVE_INFINITY;

  const riderPos = brain.scratchPosB;
  const relDsBuf = brain.scratchRelDs;
  const bandPairs = skyRiderWindowBandPairCount(ring);
  for (let i = 0; i < brain.activeCount; i++) {
    const slot = brain.slots[i];
    if (!slot?.active) continue;
    const ds = deltaPosSFast(pTs0, pS, slot.ts0, slot.s, C, tilesPerRing, playerPos, riderPos);
    relDsBuf[i] = ds;
    const du = slot.u - pU;
    const dh = slot.h - pH;
    const dist = Math.sqrt(ds * ds + du * du + dh * dh);
    if (dist < closestOverallDist) {
      closestOverallDist = dist;
      closestSquadId = slot.squadId;
    }
    if (slot.squadId === brain.engagedSquadId && dist < engagedMinDist) {
      engagedMinDist = dist;
    }
  }

  // 3. Encounter state machine transitions (`patrol -> greet -> escort -> race -> disperse`).
  if (brain.encounterState === 'patrol') {
    if (canEngagePlayer && closestSquadId > 0 && closestOverallDist < SKY_RIDER_ENGAGE_RADIUS_M) {
      brain.encounterState = 'greet';
      brain.engagedSquadId = closestSquadId;
      brain.stateElapsedS = 0;
    }
  } else if (brain.encounterState === 'greet') {
    if (!canEngagePlayer || engagedMinDist > SKY_RIDER_DISENGAGE_RADIUS_M) {
      brain.encounterState = 'disperse';
      brain.stateElapsedS = 0;
    } else if (brain.stateElapsedS >= SKY_RIDER_GREET_DURATION_S) {
      brain.encounterState = playerSpeedMps >= SKY_RIDER_RACE_SPEED_MPS ? 'race' : 'escort';
      brain.stateElapsedS = 0;
    }
  } else if (brain.encounterState === 'escort') {
    if (!canEngagePlayer || engagedMinDist > SKY_RIDER_DISENGAGE_RADIUS_M) {
      brain.encounterState = 'disperse';
      brain.stateElapsedS = 0;
    } else if (playerSpeedMps >= SKY_RIDER_RACE_SPEED_MPS) {
      brain.encounterState = 'race';
      brain.stateElapsedS = 0;
    }
  } else if (brain.encounterState === 'race') {
    if (!canEngagePlayer || engagedMinDist > SKY_RIDER_DISENGAGE_RADIUS_M + 200) {
      brain.encounterState = 'disperse';
      brain.stateElapsedS = 0;
    } else if (playerSpeedMps < SKY_RIDER_RACE_EXIT_SPEED_MPS) {
      brain.encounterState = 'escort';
      brain.stateElapsedS = 0;
    }
  } else if (brain.encounterState === 'disperse') {
    if (brain.stateElapsedS >= SKY_RIDER_DISPERSE_DURATION_S) {
      brain.encounterState = 'patrol';
      brain.engagedSquadId = -1;
      brain.stateElapsedS = 0;
      if (centerCell !== brain.seededCellCenter) {
        seedRegionalPatrols(brain, ring, playerSNorm, pU, input.groundSampler);
      }
    }
  }

  // 4. Advance rider kinematics with smooth steering, terrain clearance, cylinder ceiling & Option B avoidance.
  const fwdS = Math.cos(pYaw);
  const fwdU = Math.sin(pYaw);
  const rightS = -fwdU;
  const rightU = fwdS;
  const uLim = lateralLimitM(ring);
  const velBlend = dt > 0 ? 1 - Math.exp(-5.5 * dt) : 0;
  const bankBlend = dt > 0 ? 1 - Math.exp(-7.0 * dt) : 0;

  let escortCount = 0;
  let wingRockIntensity = 0;

  for (let i = 0; i < brain.activeCount; i++) {
    const slot = brain.slots[i];
    if (!slot?.active) continue;

    const isEngaged =
      brain.engagedSquadId > 0 &&
      slot.squadId === brain.engagedSquadId &&
      brain.encounterState !== 'patrol';
    const side = slot.memberIndex % 2 === 0 ? -1 : 1;
    const rank = Math.floor(slot.memberIndex / 2) + 1;

    let desVelS = slot.velS;
    let desVelU = slot.velU;
    let desVelH = 0;
    let targetWingRock = 0;
    const surfaceH = sampleSupportSurfaceM(
      brain,
      ring,
      slot.ts0,
      slot.s,
      slot.u,
      input.groundSampler,
    );
    const preMinH = computeMinHeightM(surfaceH, maxH);

    if (!isEngaged) {
      // Corridor figure-8 / loiter patrol around deterministic anchor.
      slot.roleCode = SKY_RIDER_ROLE_PATROL;
      const omega = slot.cruiseSpeedMps / Math.max(80, slot.patrolRadiusM);
      const theta = slot.patrolPhaseRad + brain.totalTimeS * omega;
      const formOffS = -(rank * 22);
      const formOffU = side * (16 + (rank - 1) * 12);
      const orbitS = Math.cos(theta) * slot.patrolRadiusM + formOffS;
      const orbitU = Math.sin(theta * 2) * (slot.patrolRadiusM * 0.42) + formOffU;

      addRingPosS(slot.anchorTs0, slot.anchorS, orbitS, C, brain.scratchStep);
      const errS = deltaPosSFast(
        slot.ts0,
        slot.s,
        brain.scratchStep.ts0,
        brain.scratchStep.s,
        C,
        tilesPerRing,
        brain.scratchPosC,
        riderPos,
      );
      const targetU = clamp(slot.anchorU + orbitU, -uLim, uLim);
      const errU = targetU - slot.u;
      const targetH = clamp(surfaceH + slot.cruiseAglM, preMinH, maxH);

      desVelS = clamp(errS * 1.4, -slot.cruiseSpeedMps * 1.35, slot.cruiseSpeedMps * 1.35);
      desVelU = clamp(errU * 1.4, -slot.cruiseSpeedMps * 1.35, slot.cruiseSpeedMps * 1.35);
      const horiz = Math.sqrt(desVelS * desVelS + desVelU * desVelU);
      if (horiz > 1e-3) {
        const scale = slot.cruiseSpeedMps / horiz;
        desVelS *= scale;
        desVelU *= scale;
      }
      desVelH = clamp((targetH - slot.h) * 1.8, -22, 22);
    } else if (brain.encounterState === 'greet') {
      slot.roleCode = SKY_RIDER_ROLE_GREET;
      escortCount += 1;
      const latM =
        side *
        clamp(
          SKY_RIDER_ESCORT_MIN_LAT_M + (rank - 1) * 11,
          SKY_RIDER_ESCORT_MIN_LAT_M,
          SKY_RIDER_ESCORT_MAX_LAT_M,
        );
      const aftM = -(28 + rank * 16);
      const targetDs = aftM * fwdS + latM * rightS;
      const targetDu = aftM * fwdU + latM * rightU;

      const relDs = relDsBuf[i] as number;
      const relDu = slot.u - pU;
      const errS = targetDs - relDs;
      const errU = targetDu - relDu;
      const targetH = clamp(pH + 10 + rank * 4, preMinH, maxH);

      desVelS = pVelS + clamp(errS * 1.8, -90, 90);
      desVelU = pVelU + clamp(errU * 1.8, -90, 90);
      desVelH = pVelH + clamp((targetH - slot.h) * 2.0, -28, 28);

      const waveEnv = Math.sin(
        clamp(brain.stateElapsedS / SKY_RIDER_GREET_DURATION_S, 0, 1) * Math.PI,
      );
      const rockAmp = reducedMotion ? 0.08 : 0.34;
      targetWingRock = Math.sin(brain.stateElapsedS * TWO_PI * WING_ROCK_HZ) * rockAmp * waveEnv;
      wingRockIntensity = Math.max(wingRockIntensity, waveEnv);
    } else if (brain.encounterState === 'escort' || brain.encounterState === 'race') {
      const isRace = brain.encounterState === 'race';
      slot.roleCode = isRace
        ? SKY_RIDER_ROLE_RACE
        : side < 0
          ? SKY_RIDER_ROLE_ESCORT_LEFT
          : SKY_RIDER_ROLE_ESCORT_RIGHT;
      escortCount += 1;

      const latBase = isRace ? 20 : SKY_RIDER_ESCORT_MIN_LAT_M;
      const latStep = isRace ? 9 : 11;
      const latM =
        side *
        clamp(
          latBase + (rank - 1) * latStep,
          SKY_RIDER_ESCORT_MIN_LAT_M,
          SKY_RIDER_ESCORT_MAX_LAT_M,
        );
      const aftM = isRace ? -(10 + rank * 10) : -(18 + rank * 14);
      const vertOff = isRace ? 2 + (rank - 1) * 3 : 4 + (rank - 1) * 4;

      const targetDs = aftM * fwdS + latM * rightS;
      const targetDu = aftM * fwdU + latM * rightU;

      const relDs = relDsBuf[i] as number;
      const relDu = slot.u - pU;
      const errS = targetDs - relDs;
      const errU = targetDu - relDu;
      const targetH = clamp(pH + vertOff, preMinH, maxH);

      const catchupCap = isRace ? 180 : 120;
      desVelS = pVelS + clamp(errS * 2.6, -catchupCap, catchupCap);
      desVelU = pVelU + clamp(errU * 2.6, -catchupCap, catchupCap);
      desVelH = pVelH + clamp((targetH - slot.h) * 2.4, -36, 36);
    } else {
      // Coordinated peel-off disperse break away from player's wing lines.
      slot.roleCode = SKY_RIDER_ROLE_DISPERSE;
      const breakSpeed = Math.max(70, Math.min(140, playerSpeedMps * 0.55 + 55));
      desVelS = fwdS * (breakSpeed * 0.45) + rightS * (side * breakSpeed * 0.88);
      desVelU = fwdU * (breakSpeed * 0.45) + rightU * (side * breakSpeed * 0.88);
      desVelH = 14 + rank * 3;
    }

    if (dt > 0) {
      const prevYaw = slot.yawRad;
      slot.velS = cleanZero(slot.velS + (desVelS - slot.velS) * velBlend);
      slot.velU = cleanZero(slot.velU + (desVelU - slot.velU) * velBlend);
      slot.velH = cleanZero(slot.velH + (desVelH - slot.velH) * velBlend);

      const stepDs = slot.velS * dt;
      const stepDu = slot.velU * dt;
      addRingPosS(slot.ts0, slot.s, stepDs, C, brain.scratchStep);
      const hitWindow = clampOffWindowStrip(bandPairs, brain.scratchStep, C);
      slot.ts0 = brain.scratchStep.ts0;
      slot.s = brain.scratchStep.s;
      if (hitWindow) {
        slot.velS = 0;
      }

      slot.u = clamp(slot.u + stepDu, -uLim, uLim);

      const postSurfaceH =
        hitWindow || Math.abs(stepDs) > 8 || Math.abs(stepDu) > 8
          ? sampleSupportSurfaceM(brain, ring, slot.ts0, slot.s, slot.u, input.groundSampler)
          : surfaceH;
      const minH = computeMinHeightM(postSurfaceH, maxH);
      const nextH = slot.h + slot.velH * dt;
      slot.h = clamp(nextH, minH, maxH);
      if (slot.h === minH && slot.velH < 0) slot.velH = 0;
      if (slot.h === maxH && slot.velH > 0) slot.velH = 0;

      const horizSpeed = Math.sqrt(slot.velS * slot.velS + slot.velU * slot.velU);
      if (horizSpeed > 0.5) {
        slot.yawRad = cleanZero(Math.atan2(slot.velU, slot.velS));
        slot.pitchRad = clamp(Math.atan2(slot.velH, horizSpeed), -0.65, 0.65);
      } else {
        slot.pitchRad = 0;
      }

      const yawRate = wrapAngleDiff(slot.yawRad, prevYaw) / Math.max(1e-4, dt);
      const targetBank = clamp(yawRate * 0.45 + targetWingRock, -maxBank, maxBank);
      slot.bankRad = cleanZero(slot.bankRad + (targetBank - slot.bankRad) * bankBlend);
      slot.wingRockRad = cleanZero(targetWingRock);

      if (!hitWindow) {
        const approxRel = (relDsBuf[i] as number) + stepDs;
        if (Math.abs(approxRel) < C * 0.45) {
          relDsBuf[i] = approxRel;
        } else {
          riderPos.ts0 = slot.ts0;
          riderPos.s = slot.s;
          relDsBuf[i] = deltaPosS(playerPos, riderPos, C);
        }
      } else {
        riderPos.ts0 = slot.ts0;
        riderPos.s = slot.s;
        relDsBuf[i] = deltaPosS(playerPos, riderPos, C);
      }
    }
  }

  // 5. Pack fixed-capacity output buffers and compute nearest-rider audio/render telemetry.
  let nearestDist = Number.POSITIVE_INFINITY;
  let closingSpeedMps = 0;
  let azimuthPan = 0;
  let activeOutCount = 0;
  let primarySquadId = brain.engagedSquadId;

  for (let i = 0; i < brain.activeCount; i++) {
    const slot = brain.slots[i];
    if (!slot?.active) continue;

    const pIdx = activeOutCount * SKY_RIDER_POS_STRIDE_F64;
    out.riderPosF64[pIdx] = slot.ts0;
    out.riderPosF64[pIdx + 1] = slot.s;
    out.riderPosF64[pIdx + 2] = slot.u;
    out.riderPosF64[pIdx + 3] = slot.h;

    const vIdx = activeOutCount * SKY_RIDER_POSE_STRIDE_F32;
    out.riderPoseF32[vIdx] = slot.velS;
    out.riderPoseF32[vIdx + 1] = slot.velU;
    out.riderPoseF32[vIdx + 2] = slot.velH;
    out.riderPoseF32[vIdx + 3] = slot.yawRad;
    out.riderPoseF32[vIdx + 4] = slot.pitchRad;
    out.riderPoseF32[vIdx + 5] = slot.bankRad;
    out.riderPoseF32[vIdx + 6] = slot.wingRockRad;
    out.riderPoseF32[vIdx + 7] = slot.roleCode;

    out.riderIds[activeOutCount] = slot.id;
    activeOutCount += 1;

    const relDs = relDsBuf[i] as number;
    const relDu = slot.u - pU;
    const relDh = slot.h - pH;
    const dist = Math.sqrt(relDs * relDs + relDu * relDu + relDh * relDh);
    if (dist < nearestDist) {
      nearestDist = dist;
      if (primarySquadId < 0) primarySquadId = slot.squadId;
      if (dist > 1e-4) {
        // Positive closingSpeedMps when rider velocity relative to player points toward player.
        closingSpeedMps = cleanZero(
          -(
            (slot.velS - pVelS) * relDs +
            (slot.velU - pVelU) * relDu +
            (slot.velH - pVelH) * relDh
          ) / dist,
        );
      } else {
        closingSpeedMps = 0;
      }
      const horizDist = Math.sqrt(relDs * relDs + relDu * relDu);
      azimuthPan =
        horizDist > 1e-3 ? clamp((relDs * rightS + relDu * rightU) / horizDist, -1, 1) : 0;
    }
  }

  const proxGain =
    Number.isFinite(nearestDist) && nearestDist < CHOIR_MAX_DIST_M
      ? clamp(1 - nearestDist / CHOIR_MAX_DIST_M, 0, 1)
      : 0;
  const formationBoost =
    brain.encounterState === 'race'
      ? 0.35
      : brain.encounterState === 'escort'
        ? 0.25
        : brain.encounterState === 'greet'
          ? 0.2
          : 0;
  const harmonicChoirIntensity = proxGain > 0 ? clamp(proxGain * 0.72 + formationBoost, 0, 1) : 0;

  out.encounterState = brain.encounterState;
  out.activeRiderCount = activeOutCount;
  out.escortCount = escortCount;
  out.nearestRiderDistM = Number.isFinite(nearestDist)
    ? cleanZero(nearestDist)
    : Number.POSITIVE_INFINITY;
  out.closingSpeedMps = closingSpeedMps;
  out.riderAzimuthPan = azimuthPan;
  out.wingRockIntensity = cleanZero(wingRockIntensity);
  out.harmonicChoirIntensity = harmonicChoirIntensity;
  out.squadId = primarySquadId;
  return out;
}

/** Convenience wrapper allocating a fresh `SkyRiderEncounterOutput`. */
export function stepSkyRiderEncounters(
  brain: SkyRiderEncounterBrain,
  input: SkyRiderEncounterInput,
  dtS: number,
): SkyRiderEncounterOutput {
  return stepSkyRiderEncountersInto(brain, input, dtS, createSkyRiderEncounterOutput());
}
