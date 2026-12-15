// Allocation-free O(1)-neighbor boid steering & terrain/water/air conforming locomotion
// within `< 400 m` of the player (docs/tasks/sim-fauna.md, design 12).
import { floorMod, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { FaunaCatalog } from '@arcward/worldgen';
import { faunaSinCos, faunaWrapAnglePi } from './det-trig.ts';
import { getFaunaHerdWasmKernel } from './herd-wasm/runtime.ts';
import { stepCreaturesTsFast, writeNormalizedTileSFast } from './steering-ts.ts';
import { type ActiveHerdBuffer, FAUNA_MAX_CREATURES, type FaunaCreatureBuffer } from './types.ts';
import { getFaunaSteeringWasmKernel } from './wasm/index.ts';
import {
  type FaunaWasmResidency,
  flushFaunaCreaturesIfResident,
  flushFaunaGroundCacheIfResident,
  flushFaunaHerdsIfResident,
  markFaunaCreaturesMutated,
  resetFaunaWasmResidency,
} from './wasm-residency.ts';

const safePlayerScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const herdSinCosScratch = new Float64Array(2);

/** Per-world staggered terrain-height cache indexed by active creature slot. */
export interface FaunaGroundCache {
  readonly groundH: Float32Array;
  readonly lastSampleS: Float32Array;
  readonly lastSampleU: Float32Array;
  readonly hasGround: Uint8Array;
}

/** Allocates a per-world ground cache once when a world enables `?flags=fauna`. */
export function createFaunaGroundCache(): FaunaGroundCache {
  return {
    groundH: new Float32Array(FAUNA_MAX_CREATURES),
    lastSampleS: new Float32Array(FAUNA_MAX_CREATURES),
    lastSampleU: new Float32Array(FAUNA_MAX_CREATURES),
    hasGround: new Uint8Array(FAUNA_MAX_CREATURES),
  };
}

/**
 * Normalises `(ts0, rawS)` into `Float64Array` `ts0Arr[idx]` and `Float32Array` `sArr[idx]` so
 * stored Float32 `s` stays strictly in `[0, TILE_BASE_M)` even when tiny negative `rawS` values
 * would otherwise round up to `64.0` in IEEE-754 float32.
 */
export function writeNormalizedTileS(
  ts0Arr: Float64Array,
  sArr: Float32Array,
  idx: number,
  ts0: number,
  rawS: number,
  tilesAround0: number,
): void {
  writeNormalizedTileSFast(ts0Arr, sArr, idx, ts0, rawS, tilesAround0);
}

export function resetSteeringGroundCache(
  cache: FaunaGroundCache,
  residency?: FaunaWasmResidency | null,
): void {
  resetFaunaWasmResidency(residency);
  cache.hasGround.fill(0);
}

/**
 * Steps active herd anchors in place using the pure-TS deterministic trig reference path
 * (`0-ULP` parity with `herd-kernel.wat:advanceHerds`).
 */
export function advanceHerdsInPlaceTs(
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  halfWidthM: number,
  tilesAround0: number,
  dtS: number,
): void {
  const hCount = herds.count;
  const boundU = Number.isFinite(halfWidthM) ? Math.max(0, halfWidthM - 8) : 1e6;
  const anchorTs0 = herds.anchorTs0;
  const anchorS = herds.anchorS;
  const anchorU = herds.anchorU;
  const headingRad = herds.headingRad;
  const fleeTimerS = herds.fleeTimerS;
  const speciesId = herds.speciesId;
  const speciesList = catalog.species;

  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const timer = fleeTimerS[hIdx] as number;
    if (timer > 0) {
      fleeTimerS[hIdx] = Math.max(0, timer - dtS);
    }
    const sp = speciesList[speciesId[hIdx] as number];
    if (!sp) continue;
    const driftSpeed = Number.isFinite(sp.cruiseSpeedMps) ? sp.cruiseSpeedMps * 0.12 : 0;
    const rawHd = headingRad[hIdx] as number;
    const hd = Number.isFinite(rawHd) ? rawHd : 0;
    faunaSinCos(hd, herdSinCosScratch);
    const sinHd = herdSinCosScratch[0] as number;
    const cosHd = herdSinCosScratch[1] as number;
    const nextAnchorS = (anchorS[hIdx] as number) + cosHd * driftSpeed * dtS;
    writeNormalizedTileSFast(
      anchorTs0,
      anchorS,
      hIdx,
      anchorTs0[hIdx] as number,
      nextAnchorS,
      tilesAround0,
    );
    const rawU = anchorU[hIdx] as number;
    const curU = Number.isFinite(rawU) ? rawU : 0;
    const nextU = curU + sinHd * driftSpeed * dtS;
    if (!Number.isFinite(nextU)) {
      anchorU[hIdx] = 0;
      headingRad[hIdx] = 0;
    } else if (nextU < -boundU || nextU > boundU) {
      headingRad[hIdx] = faunaWrapAnglePi(-hd);
      anchorU[hIdx] = nextU < -boundU ? -boundU : boundU;
    } else {
      anchorU[hIdx] = nextU;
    }
  }
}

/** Steps active herd anchors in place via the WAT/WASM kernel, falling back to pure TS cleanly. */
export function advanceHerdsInPlace(
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  halfWidthM: number,
  tilesAround0: number,
  dtS: number,
): void {
  const kernel = getFaunaHerdWasmKernel();
  if (kernel?.advanceHerds(herds, catalog, halfWidthM, tilesAround0, dtS)) {
    return;
  }
  advanceHerdsInPlaceTs(herds, catalog, halfWidthM, tilesAround0, dtS);
}

function stepCreaturesInternal(
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  playerPos: Readonly<RingPos>,
  playerSpeedMps: number,
  sunDotUp: number,
  waterLevelM: number,
  halfWidthM: number,
  circumferenceM: number,
  tilesAround0: number,
  tickSeq: number,
  dtS: number,
  ground: Ground | null,
  groundCache: FaunaGroundCache,
  useWasm: boolean,
  skipAdvanceHerds = false,
  residency?: FaunaWasmResidency | null,
): void {
  const n = buf.count;
  if (
    n <= 0 ||
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0
  ) {
    return;
  }

  const safeHalfW = Number.isFinite(halfWidthM) && halfWidthM > 0 ? halfWidthM : 1e6;
  const safeDt = Math.min(dtS, 10);
  const rawPTs0 = playerPos ? playerPos.ts0 : 0;
  let pTs0 =
    rawPTs0 >= 0 && rawPTs0 < tilesAround0
      ? rawPTs0 === 0
        ? 0
        : rawPTs0
      : Number.isFinite(rawPTs0)
        ? floorMod(rawPTs0, tilesAround0)
        : 0;
  let pRawS = playerPos && Number.isFinite(playerPos.s) ? playerPos.s : 0;
  if (pRawS < 0 || pRawS >= TILE_BASE_M) {
    const carry = Math.floor(pRawS / TILE_BASE_M);
    pRawS = floorMod(pRawS, TILE_BASE_M);
    if (Number.isFinite(carry)) pTs0 = floorMod(pTs0 + carry, tilesAround0);
  }
  safePlayerScratch.ts0 = Number.isFinite(pTs0) ? pTs0 : 0;
  safePlayerScratch.s = Number.isFinite(pRawS) ? pRawS : 0;
  safePlayerScratch.u =
    playerPos && Number.isFinite(playerPos.u)
      ? Math.max(-safeHalfW, Math.min(safeHalfW, playerPos.u))
      : 0;
  safePlayerScratch.h = playerPos && Number.isFinite(playerPos.h) ? playerPos.h : 0;

  if (!skipAdvanceHerds) {
    if (useWasm) {
      advanceHerdsInPlace(herds, catalog, safeHalfW, tilesAround0, safeDt);
    } else {
      advanceHerdsInPlaceTs(herds, catalog, safeHalfW, tilesAround0, safeDt);
    }
  }

  const maxU = Math.max(8, safeHalfW - 4);
  const safePlayerSpd = Number.isFinite(playerSpeedMps) ? playerSpeedMps : 0;
  const safeSunDot = Number.isFinite(sunDotUp) ? sunDotUp : 1;

  const kernel = useWasm ? getFaunaSteeringWasmKernel() : null;
  if (
    kernel?.stepFull(
      buf,
      herds,
      catalog,
      safePlayerScratch.ts0,
      safePlayerScratch.s,
      safePlayerScratch.u,
      safePlayerSpd,
      safeSunDot,
      waterLevelM,
      circumferenceM,
      tilesAround0,
      maxU,
      safeDt,
      dtS,
      tickSeq,
      ground,
      groundCache,
      residency,
    )
  ) {
    return;
  }

  flushFaunaCreaturesIfResident(residency);
  flushFaunaHerdsIfResident(residency);
  flushFaunaGroundCacheIfResident(residency);
  stepCreaturesTsFast(
    buf,
    herds,
    catalog,
    safePlayerScratch.ts0,
    safePlayerScratch.s,
    safePlayerScratch.u,
    safePlayerSpd,
    safeSunDot,
    waterLevelM,
    circumferenceM,
    tilesAround0,
    maxU,
    safeDt,
    dtS,
    tickSeq,
    ground,
    groundCache,
  );
  markFaunaCreaturesMutated(residency, true);
}

/**
 * Steps active creature positions, headings, gait phases, and non-combat behaviors strictly in place.
 * Uses the synchronous WAT/WASM spatial-hash flocking kernel (falling back cleanly to pure TS)
 * so full `192`-creature updates finish well below `0.4 ms/tick`.
 */
export function stepCreaturesInPlace(
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  playerPos: Readonly<RingPos>,
  playerSpeedMps: number,
  sunDotUp: number,
  waterLevelM: number,
  halfWidthM: number,
  circumferenceM: number,
  tilesAround0: number,
  tickSeq: number,
  dtS: number,
  ground: Ground | null,
  groundCache: FaunaGroundCache,
  skipAdvanceHerds = false,
  residency?: FaunaWasmResidency | null,
): void {
  stepCreaturesInternal(
    buf,
    herds,
    catalog,
    playerPos,
    playerSpeedMps,
    sunDotUp,
    waterLevelM,
    halfWidthM,
    circumferenceM,
    tilesAround0,
    tickSeq,
    dtS,
    ground,
    groundCache,
    true,
    skipAdvanceHerds,
    residency,
  );
}

/** Pure-TS reference path exported exclusively for differential & speedup verification. */
export function stepCreaturesInPlaceTs(
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  playerPos: Readonly<RingPos>,
  playerSpeedMps: number,
  sunDotUp: number,
  waterLevelM: number,
  halfWidthM: number,
  circumferenceM: number,
  tilesAround0: number,
  tickSeq: number,
  dtS: number,
  ground: Ground | null,
  groundCache: FaunaGroundCache,
  skipAdvanceHerds = false,
): void {
  stepCreaturesInternal(
    buf,
    herds,
    catalog,
    playerPos,
    playerSpeedMps,
    sunDotUp,
    waterLevelM,
    halfWidthM,
    circumferenceM,
    tilesAround0,
    tickSeq,
    dtS,
    ground,
    groundCache,
    false,
    skipAdvanceHerds,
  );
}
