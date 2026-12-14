// Deterministic zero-object-allocation herd & flock placement in 512 m × 512 m cells
// (`placeFaunaCell`, docs/tasks/worldgen-fauna.md).
import type { Condition } from '@arcward/core';
import { floorMod } from '@arcward/core';
import { clamp, dcos } from '@arcward/detmath';
import { hash2, hash3, seed32, toUnit } from '@arcward/rng';
import { climateInto, createClimateSample } from '../climate/climate.ts';
import type { RingContext } from '../context/ring-context.ts';
import { ECOLOGY_ROLE_ID, type EcologyGrid, sampleEcologyInto } from '../ecology/index.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { groundAndWaterAt, heightAt } from '../terrain/layers.ts';
import {
  type CarveSet,
  carveInSet,
  carvePoint,
  clearCarveSet,
  createCarveSet,
  gatherRegion,
  type WaterInfo,
} from '../water/carve/valley.ts';
import {
  isFaunaPosInOneillWindow,
  oneillFaunaBandPairCount,
  resolveFaunaProfileForSpec,
} from './profiles.ts';
import {
  FAUNA_CELL_CAP,
  FAUNA_CELL_SIZE_M,
  type FaunaCatalog,
  type FaunaSpecies,
  type HerdTile,
} from './types.ts';
import {
  acquireFaunaWasmRuntime,
  compactFaunaWasmPoints,
  FAUNA_WASM_MAX_POINTS,
  fillFaunaWasmCenter,
  fillFaunaWasmSlopePair,
  runFaunaWasmBaseBatch,
} from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const SUB_GRID = 4;
const SUB_SIZE_M = FAUNA_CELL_SIZE_M / SUB_GRID; // 128 m
const SUB_MARGIN_M = 4;
const SUB_SPAN_M = SUB_SIZE_M - 2 * SUB_MARGIN_M; // 120 m
const TILES_PER_FAUNA_CELL = FAUNA_CELL_SIZE_M / 64; // 8 level-0 tiles
const MIN_SEA_DEPTH_M = 0.5;
const MAX_STANDABLE_SLOPE = 1.25;
const SLIDE_PROBE_M = 2;

const EMPTY_F64 = new Float64Array(0);
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U16 = new Uint16Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U32 = new Uint32Array(0);

// Module-level reusable scratch buffers (zero inner-loop allocations).
const scratchClimate = createClimateSample();
const scratchWater: WaterInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };
const scratchS = new Float64Array(FAUNA_CELL_CAP);
const scratchU = new Float64Array(FAUNA_CELL_CAP);
const scratchH = new Float32Array(FAUNA_CELL_CAP);
const scratchSpeciesId = new Uint16Array(FAUNA_CELL_CAP);
const scratchCount = new Uint8Array(FAUNA_CELL_CAP);
const scratchHeading = new Float32Array(FAUNA_CELL_CAP);
const scratchSeed = new Uint32Array(FAUNA_CELL_CAP);
let scratchEcology = new Float32Array(64);
let scratchWeights = new Float64Array(64);
const candH0 = new Uint32Array(FAUNA_CELL_CAP);
const candH1 = new Uint32Array(FAUNA_CELL_CAP);
const candH2 = new Uint32Array(FAUNA_CELL_CAP);
const candUOcc = new Float64Array(FAUNA_CELL_CAP);
const candS = new Float64Array(FAUNA_CELL_CAP);
const candU = new Float64Array(FAUNA_CELL_CAP);
const candGroundH = new Float64Array(FAUNA_CELL_CAP);
const candIsDeepSea = new Uint8Array(FAUNA_CELL_CAP);
const candIsDryLand = new Uint8Array(FAUNA_CELL_CAP);
const candSlopeSlot = new Int8Array(FAUNA_CELL_CAP);
const batchNormTs0 = new Float64Array(FAUNA_WASM_MAX_POINTS);
const batchNormS = new Float64Array(FAUNA_WASM_MAX_POINTS);
const faunaCarveSet: CarveSet = createCarveSet();

// Cache mapping `(EcologyGrid, FaunaCatalog)` -> species index lookup (`>=0` direct slot, `-1` role fallback, `-2` construct).
const ecologySlotCache = new WeakMap<EcologyGrid, WeakMap<FaunaCatalog, Int16Array>>();

function getEcologySlotMap(ecology: EcologyGrid, catalog: FaunaCatalog): Int16Array {
  let byCat = ecologySlotCache.get(ecology);
  if (!byCat) {
    byCat = new WeakMap();
    ecologySlotCache.set(ecology, byCat);
  }
  let slots = byCat.get(catalog);
  if (slots) return slots;

  slots = new Int16Array(catalog.species.length);
  const slotById = ecology.foodWeb.slotById;
  for (let i = 0; i < catalog.species.length; i++) {
    const sp = catalog.species[i] as FaunaSpecies;
    if (sp.bodyPlan === 'construct') {
      slots[i] = -2;
      continue;
    }
    const found = sp.ecologySpeciesId !== null ? slotById.get(sp.ecologySpeciesId) : undefined;
    slots[i] = found !== undefined ? found : -1;
  }
  byCat.set(catalog, slots);
  return slots;
}

function isValidFaunaRingContext(ctx: RingContext): boolean {
  return (
    Number.isFinite(ctx.tilesAround0) &&
    ctx.tilesAround0 > 0 &&
    Number.isFinite(ctx.invTilesAround0) &&
    ctx.invTilesAround0 > 0 &&
    Number.isFinite(ctx.halfWidthM) &&
    ctx.halfWidthM > 0 &&
    Number.isFinite(ctx.invHalfWidthM) &&
    ctx.invHalfWidthM > 0 &&
    Number.isFinite(ctx.waterLevelM)
  );
}

function constructWeightForCondition(condition: Condition): number {
  switch (condition) {
    case 'pristine':
      return 0.45;
    case 'weathered':
      return 0.3;
    case 'failing':
      return 0.22;
    case 'wrecked':
      return 0.16;
    default:
      return 0.3;
  }
}

function computePoolWeight(
  pool: readonly number[],
  weights: Float64Array,
  speciesCount: number,
): number {
  let sum = 0;
  for (let i = 0; i < pool.length; i++) {
    const idx = pool[i] as number;
    if (idx < 0 || idx >= speciesCount) continue;
    const w = weights[idx] as number;
    if (Number.isFinite(w) && w > 0) sum += w;
  }
  return sum;
}

function pickFromPools(
  u: number,
  poolA: readonly number[],
  scaleA: number,
  poolB: readonly number[],
  scaleB: number,
  poolC: readonly number[],
  scaleC: number,
  weights: Float64Array,
  speciesCount: number,
  total: number,
): number {
  if (!(total > 0)) return -1;
  let target = u * total;
  let lastValid = -1;
  if (scaleA > 0) {
    for (let i = 0; i < poolA.length; i++) {
      const idx = poolA[i] as number;
      if (idx < 0 || idx >= speciesCount) continue;
      const w = (weights[idx] as number) * scaleA;
      if (Number.isFinite(w) && w > 0) {
        lastValid = idx;
        if (target <= w) return idx;
        target -= w;
      }
    }
  }
  if (scaleB > 0) {
    for (let i = 0; i < poolB.length; i++) {
      const idx = poolB[i] as number;
      if (idx < 0 || idx >= speciesCount) continue;
      const w = (weights[idx] as number) * scaleB;
      if (Number.isFinite(w) && w > 0) {
        lastValid = idx;
        if (target <= w) return idx;
        target -= w;
      }
    }
  }
  if (scaleC > 0) {
    for (let i = 0; i < poolC.length; i++) {
      const idx = poolC[i] as number;
      if (idx < 0 || idx >= speciesCount) continue;
      const w = (weights[idx] as number) * scaleC;
      if (Number.isFinite(w) && w > 0) {
        lastValid = idx;
        if (target <= w) return idx;
        target -= w;
      }
    }
  }
  return lastValid;
}

function emptyTile(ringKey: RingContext['ringKey'], cellS: number, cellU: number): HerdTile {
  return {
    ringKey,
    cellS,
    cellU,
    herdCount: 0,
    s: EMPTY_F64,
    u: EMPTY_F64,
    h: EMPTY_F32,
    speciesId: EMPTY_U16,
    count: EMPTY_U8,
    headingRad: EMPTY_F32,
    seed: EMPTY_U32,
  };
}

/**
 * Places deterministic herd and flock spawn anchors for one `512 m × 512 m` cell `(cellS, cellU)`.
 * Wraps `cellS` seamlessly round great rings (`9.6e11 m`), enforces strict terrain/water/air
 * habitat invariants, and scales species presence by optional `EcologyGrid` abundance & `seasonPhase`.
 */
export function placeFaunaCell(
  ctx: RingContext,
  catalog: FaunaCatalog,
  cellS: number,
  cellU: number,
  seasonPhase: number,
  ecology?: EcologyGrid,
): HerdTile {
  if (!Number.isFinite(cellS) || !Number.isFinite(cellU)) {
    throw new RangeError(`placeFaunaCell: cellS=${cellS} cellU=${cellU} must be finite`);
  }

  const cU = Math.floor(cellU);
  if (!isValidFaunaRingContext(ctx)) {
    return emptyTile(ctx.ringKey, 0, cU);
  }

  const cellsAround = Math.max(1, Math.round(ctx.tilesAround0 / TILES_PER_FAUNA_CELL));
  const wrapCellS = floorMod(Math.floor(cellS), cellsAround);
  const cellOriginU = cU * FAUNA_CELL_SIZE_M;

  if (cellOriginU + FAUNA_CELL_SIZE_M <= -ctx.halfWidthM || cellOriginU >= ctx.halfWidthM) {
    return emptyTile(ctx.ringKey, wrapCellS, cU);
  }

  const speciesCount = catalog.species.length;
  if (speciesCount === 0) {
    return emptyTile(ctx.ringKey, wrapCellS, cU);
  }

  const safePhase = Number.isFinite(seasonPhase) ? floorMod(seasonPhase, 1) : 0;
  const ts0Base = wrapCellS * TILES_PER_FAUNA_CELL;
  const sNormCenter = Math.min(0.999999999, (ts0Base + 4) * ctx.invTilesAround0);
  const uCenterClamped = clamp(
    cellOriginU + FAUNA_CELL_SIZE_M * 0.5,
    -ctx.halfWidthM,
    ctx.halfWidthM,
  );
  const uNormCenter = clamp(uCenterClamped * ctx.invHalfWidthM, -1, 1);

  climateInto(ctx, sNormCenter, uNormCenter, scratchClimate);
  const normTemp = Number.isFinite(scratchClimate.tempC)
    ? clamp((scratchClimate.tempC + 20) / 55, 0, 1)
    : 0.5;
  const normMoist = Number.isFinite(scratchClimate.wetness)
    ? clamp(scratchClimate.wetness, 0, 1)
    : 0.5;

  if (scratchWeights.length < speciesCount) {
    scratchWeights = new Float64Array(speciesCount);
  }

  let meanConsumerEco = 1;
  let ecoSlotMap: Int16Array | null = null;
  if (ecology && ecology.layout.cols > 0 && ecology.layout.rows > 0) {
    const ecoCount = ecology.layout.speciesCount;
    if (scratchEcology.length < ecoCount) {
      scratchEcology = new Float32Array(ecoCount);
    }
    sampleEcologyInto(ecology, sNormCenter, uNormCenter, scratchEcology);
    ecoSlotMap = getEcologySlotMap(ecology, catalog);

    let sumNonProd = 0;
    let cntNonProd = 0;
    const roles = ecology.foodWeb.roleIds;
    for (let i = 0; i < ecoCount; i++) {
      const r = roles[i] as number;
      if (r !== ECOLOGY_ROLE_ID.producer && r !== ECOLOGY_ROLE_ID.decomposer) {
        const ecoVal = scratchEcology[i] as number;
        if (Number.isFinite(ecoVal) && ecoVal > 0) {
          sumNonProd += ecoVal;
        }
        cntNonProd++;
      }
    }
    meanConsumerEco = cntNonProd > 0 ? sumNonProd / cntNonProd : 0;
  }

  const constructW = constructWeightForCondition(catalog.condition);
  for (let i = 0; i < speciesCount; i++) {
    const sp = catalog.species[i] as FaunaSpecies;
    if (sp.bodyPlan === 'construct') {
      scratchWeights[i] = constructW;
      continue;
    }
    const prefTemp = Number.isFinite(sp.preferredTemp) ? sp.preferredTemp : 0.5;
    const prefMoist = Number.isFinite(sp.preferredMoisture) ? sp.preferredMoisture : 0.5;
    const seasonPeak = Number.isFinite(sp.seasonPeak) ? sp.seasonPeak : 0;
    const tempDiff = normTemp - prefTemp;
    const moistDiff = normMoist - prefMoist;
    const cliFit = Math.max(
      0.12,
      1 - 0.65 * Math.sqrt(tempDiff * tempDiff + moistDiff * moistDiff),
    );
    const seasonMod = 0.72 + 0.28 * dcos(TWO_PI * (safePhase - seasonPeak));

    let ecoMod = 1;
    if (ecology && ecoSlotMap) {
      const slot = ecoSlotMap[i] as number;
      if (slot >= 0 && slot < ecology.layout.speciesCount) {
        const rawEco = scratchEcology[slot] as number;
        ecoMod = Number.isFinite(rawEco) && rawEco > 0 ? rawEco * 2.2 : 0;
      } else if (slot === -1) {
        ecoMod = meanConsumerEco * 2.0;
      }
    }
    const rawW = cliFit * seasonMod * ecoMod;
    scratchWeights[i] = Number.isFinite(rawW) && rawW > 0 ? rawW : 0;
  }

  const landSum = computePoolWeight(catalog.landIds, scratchWeights, speciesCount);
  const seaSum = computePoolWeight(catalog.seaIds, scratchWeights, speciesCount);
  const airSum = computePoolWeight(catalog.airIds, scratchWeights, speciesCount);
  const constructSum = computePoolWeight(catalog.constructIds, scratchWeights, speciesCount);

  // Fold 64-bit integer cellS cleanly into two uint32 words so great-ring seams never alias.
  const cellLo = wrapCellS >>> 0;
  const cellHi = Math.floor(wrapCellS / 0x1_0000_0000) >>> 0;
  const ringSalt = seed32(catalog.seed);
  const cellSeed = hash3(ringSalt, cellLo, cellHi, cU | 0);
  const migrationAngle = TWO_PI * safePhase - Math.PI;
  const rimSafeMargin = 4;

  let candCount = 0;

  for (let gy = 0; gy < SUB_GRID; gy++) {
    for (let gx = 0; gx < SUB_GRID; gx++) {
      const h0 = hash2(cellSeed, gx, gy);
      const uOcc = toUnit(h0);
      if (uOcc >= 0.78) continue;

      const h1 = hash2(cellSeed ^ 0x85eb_ca6b, gx + 17, gy + 31);
      const h2 = hash2(cellSeed ^ 0xc2b2_ae3d, gx + 53, gy + 79);
      const localS = gx * SUB_SIZE_M + SUB_MARGIN_M + toUnit(h1) * SUB_SPAN_M;
      const localU = gy * SUB_SIZE_M + SUB_MARGIN_M + toUnit(h2) * SUB_SPAN_M;
      const worldU = cellOriginU + localU;

      if (worldU <= -ctx.halfWidthM + rimSafeMargin || worldU >= ctx.halfWidthM - rimSafeMargin) {
        continue;
      }

      candH0[candCount] = h0;
      candH1[candCount] = h1;
      candH2[candCount] = h2;
      candUOcc[candCount] = uOcc;
      candS[candCount] = localS;
      candU[candCount] = worldU;
      candCount++;
    }
  }

  const faunaProfile = resolveFaunaProfileForSpec(ctx.spec);
  const optBPairs = oneillFaunaBandPairCount(ctx.spec);
  const landPoolScale = faunaProfile.landScale;
  const seaPoolScale = faunaProfile.seaScale;
  const airPoolScale = faunaProfile.airScale;
  const constructPoolScale = faunaProfile.constructScale;

  const customGen = resolveNonDefaultGenerator(ctx.spec);
  let wasmRt =
    customGen === null && optBPairs === 0 && candCount > 0 ? acquireFaunaWasmRuntime(ctx) : null;
  let useCellCarveSet = false;
  let pass2Ready = false;
  try {
    if (wasmRt !== null) {
      // Hoist water carving gatherRegion ONCE for the entire 512 m x 512 m cell instead of
      // missing valley.ts's 64 m point cache up to 48 times per cell.
      const sCell0 = ts0Base * 64;
      if (sCell0 >= 0 && sCell0 + FAUNA_CELL_SIZE_M <= ctx.spec.circumferenceM) {
        gatherRegion(
          ctx,
          sCell0 + FAUNA_CELL_SIZE_M * 0.5,
          FAUNA_CELL_SIZE_M * 0.5,
          cellOriginU,
          cellOriginU + FAUNA_CELL_SIZE_M,
          faunaCarveSet,
        );
        useCellCarveSet = true;
      }

      // Pass 1: evaluate ONLY the <= 16 candidate center points (never speculative ocean slopes).
      for (let c = 0; c < candCount; c++) {
        fillFaunaWasmCenter(
          wasmRt,
          c,
          ctx,
          ts0Base,
          candS[c] as number,
          candU[c] as number,
          batchNormTs0,
          batchNormS,
        );
      }
      if (!runFaunaWasmBaseBatch(wasmRt, ctx, candCount)) {
        wasmRt = null;
      } else {
        // Classify centers and stage slope-probe pairs ONLY for verified dry-land sites.
        let slopePtCount = 0;
        for (let c = 0; c < candCount; c++) {
          const worldU = candU[c] as number;
          const nTs0 = batchNormTs0[c] as number;
          const nS = batchNormS[c] as number;
          const baseH = wasmRt.outBaseH[c] as number;
          const groundH = useCellCarveSet
            ? carveInSet(faunaCarveSet, nTs0 * 64 + nS, worldU, baseH, true, scratchWater)
            : carvePoint(ctx, nTs0, nS, worldU, baseH, true, scratchWater);
          candGroundH[c] = groundH;
          if (!Number.isFinite(groundH)) {
            candIsDeepSea[c] = 0;
            candIsDryLand[c] = 0;
            candSlopeSlot[c] = -1;
            continue;
          }
          const isDeepSea = groundH <= ctx.waterLevelM - MIN_SEA_DEPTH_M;
          const isInlandWater =
            groundH >= ctx.waterLevelM && scratchWater.kind > 0 && groundH < scratchWater.surfaceM;
          const isDryLand = groundH >= ctx.waterLevelM && !isInlandWater;
          candIsDeepSea[c] = isDeepSea ? 1 : 0;
          candIsDryLand[c] = isDryLand ? 1 : 0;
          if (isDryLand) {
            candSlopeSlot[c] = slopePtCount;
            fillFaunaWasmSlopePair(
              wasmRt,
              c,
              candCount + slopePtCount,
              ctx,
              ts0Base,
              candS[c] as number,
              worldU,
              SLIDE_PROBE_M,
              batchNormTs0,
              batchNormS,
            );
            slopePtCount += 2;
          } else {
            candSlopeSlot[c] = -1;
          }
        }

        // Pass 2: batch-evaluate ONLY dry-land slope probes (0 work on ocean/water cells).
        if (slopePtCount > 0) {
          compactFaunaWasmPoints(wasmRt, candCount, slopePtCount, batchNormTs0, batchNormS);
          pass2Ready = runFaunaWasmBaseBatch(wasmRt, ctx, slopePtCount);
        } else {
          pass2Ready = true;
        }
      }
    }

    let herdCount = 0;

    for (let c = 0; c < candCount; c++) {
      const h0 = candH0[c] as number;
      const h1 = candH1[c] as number;
      const h2 = candH2[c] as number;
      const uOcc = candUOcc[c] as number;
      const localS = candS[c] as number;
      const worldU = candU[c] as number;

      let groundH: number;
      let isDeepSea: boolean;
      let isDryLand: boolean;
      if (wasmRt !== null) {
        groundH = candGroundH[c] as number;
        if (!Number.isFinite(groundH)) continue;
        isDeepSea = candIsDeepSea[c] === 1;
        isDryLand = candIsDryLand[c] === 1;
      } else {
        groundH = groundAndWaterAt(ctx, ts0Base, localS, worldU, scratchWater);
        if (!Number.isFinite(groundH)) continue;
        const inOptBWindow = optBPairs > 0 && isFaunaPosInOneillWindow(ctx.spec, ts0Base, localS);
        const isFoundation =
          inOptBWindow ||
          (customGen !== null &&
            customGen.materialAt(ctx, ts0Base, localS, worldU, groundH) ===
              ctx.materialIds.foundation);
        isDeepSea = !isFoundation && groundH <= ctx.waterLevelM - MIN_SEA_DEPTH_M;
        const isInlandWater =
          !isFoundation &&
          groundH >= ctx.waterLevelM &&
          scratchWater.kind > 0 &&
          groundH < scratchWater.surfaceM;
        isDryLand = !isFoundation && groundH >= ctx.waterLevelM && !isInlandWater;
      }

      let standable = false;
      if (isDryLand) {
        let hs: number;
        let hu: number;
        const p1 = candSlopeSlot[c] as number;
        if (wasmRt !== null && pass2Ready && p1 >= 0) {
          const p2 = p1 + 1;
          if (useCellCarveSet) {
            hs = carveInSet(
              faunaCarveSet,
              (batchNormTs0[p1] as number) * 64 + (batchNormS[p1] as number),
              worldU,
              wasmRt.outBaseH[p1] as number,
              true,
              null,
            );
            hu = carveInSet(
              faunaCarveSet,
              (batchNormTs0[p2] as number) * 64 + (batchNormS[p2] as number),
              worldU + SLIDE_PROBE_M,
              wasmRt.outBaseH[p2] as number,
              true,
              null,
            );
          } else {
            hs = carvePoint(
              ctx,
              batchNormTs0[p1] as number,
              batchNormS[p1] as number,
              worldU,
              wasmRt.outBaseH[p1] as number,
              true,
              null,
            );
            hu = carvePoint(
              ctx,
              batchNormTs0[p2] as number,
              batchNormS[p2] as number,
              worldU + SLIDE_PROBE_M,
              wasmRt.outBaseH[p2] as number,
              true,
              null,
            );
          }
        } else {
          hs = heightAt(ctx, ts0Base, localS + SLIDE_PROBE_M, worldU);
          hu = heightAt(ctx, ts0Base, localS, worldU + SLIDE_PROBE_M);
        }
        const slope =
          Math.max(Math.abs(hs - groundH), Math.abs(hu - groundH)) * (1 / SLIDE_PROBE_M);
        standable = Number.isFinite(slope) && slope <= MAX_STANDABLE_SLOPE;
      }

      let spIdx: number;
      let poolWeight: number;
      if (isDeepSea) {
        const seaW = seaPoolScale === 1 ? seaSum : seaSum * seaPoolScale;
        const airScaleSea = airPoolScale === 1 ? 0.3 : 0.3 * airPoolScale;
        poolWeight = seaW + airSum * airScaleSea;
        if (!(poolWeight > 0)) continue;
        spIdx = pickFromPools(
          toUnit(h0 ^ 0x517c_c1b7),
          catalog.seaIds,
          seaPoolScale,
          catalog.airIds,
          airScaleSea,
          EMPTY_U16 as unknown as readonly number[],
          0,
          scratchWeights,
          speciesCount,
          poolWeight,
        );
      } else if (standable) {
        const landW = landPoolScale === 1 ? landSum : landSum * landPoolScale;
        const airScaleLand = airPoolScale === 1 ? 0.45 : 0.45 * airPoolScale;
        const constructScaleLand = constructPoolScale === 1 ? 1.4 : 1.4 * constructPoolScale;
        poolWeight = landW + airSum * airScaleLand + constructSum * constructScaleLand;
        if (!(poolWeight > 0)) continue;
        spIdx = pickFromPools(
          toUnit(h0 ^ 0x517c_c1b7),
          catalog.landIds,
          landPoolScale,
          catalog.airIds,
          airScaleLand,
          catalog.constructIds,
          constructScaleLand,
          scratchWeights,
          speciesCount,
          poolWeight,
        );
      } else {
        // Steep cliff wall, inland river surface, or O'Neill Option B glass bay -> aerial glider only.
        if (!(airSum > 0) || uOcc >= 0.42) continue;
        spIdx = pickFromPools(
          toUnit(h0 ^ 0x517c_c1b7),
          catalog.airIds,
          1,
          EMPTY_U16 as unknown as readonly number[],
          0,
          EMPTY_U16 as unknown as readonly number[],
          0,
          scratchWeights,
          speciesCount,
          airSum,
        );
      }

      if (spIdx < 0 || spIdx >= speciesCount) continue;
      const sp = catalog.species[spIdx];
      if (!sp) continue;
      const spWeight = scratchWeights[spIdx] as number;
      if (!(spWeight > 0)) continue;

      let hPos: number;
      if (sp.bodyPlan === 'grazer' || sp.bodyPlan === 'burrower' || sp.bodyPlan === 'construct') {
        if (groundH < ctx.waterLevelM) continue;
        hPos = groundH;
      } else if (sp.bodyPlan === 'shoaler') {
        if (!(groundH <= ctx.waterLevelM - MIN_SEA_DEPTH_M)) continue;
        const depth = ctx.waterLevelM - groundH;
        const rise = Math.min(depth * 0.5, 3.0);
        hPos = Math.min(groundH + rise, ctx.waterLevelM - 0.1);
      } else {
        // 'glider': altAglM >= 15 m above dry ground or coastal surface.
        const surfaceRef = Math.max(groundH, ctx.waterLevelM);
        const altAgl = 18 + toUnit(h1 ^ h2) * 46;
        hPos = surfaceRef + altAgl;
      }

      const rawMinC = sp.herdSize[0];
      const rawMaxC = sp.herdSize[1];
      const minC = Number.isFinite(rawMinC) ? Math.max(1, Math.min(255, Math.floor(rawMinC))) : 1;
      const maxC = Number.isFinite(rawMaxC)
        ? Math.max(minC, Math.min(255, Math.floor(rawMaxC)))
        : minC;
      const countRoll = clamp(toUnit(h1 ^ 0xa5a5_5a5a) * clamp(spWeight, 0.35, 1.3), 0, 0.9999);
      const countVal = Math.min(
        maxC,
        Math.max(minC, minC + Math.floor(countRoll * (maxC - minC + 1))),
      );

      const jitterAngle = (toUnit(h2 ^ 0x27d4_eb2f) - 0.5) * 1.4;
      let heading = migrationAngle * 0.35 + jitterAngle;
      if (heading < -Math.PI) heading += TWO_PI;
      else if (heading >= Math.PI) heading -= TWO_PI;

      const herdSeed = (hash2(cellSeed ^ 0x9e37_79b9, h1 | 0, h2 | 0) | 1) >>> 0 || 1;

      scratchS[herdCount] = localS;
      scratchU[herdCount] = worldU;
      scratchH[herdCount] = hPos;
      scratchSpeciesId[herdCount] = spIdx;
      scratchCount[herdCount] = countVal;
      scratchHeading[herdCount] = heading;
      scratchSeed[herdCount] = herdSeed;
      herdCount++;
    }

    return {
      ringKey: ctx.ringKey,
      cellS: wrapCellS,
      cellU: cU,
      herdCount,
      s: scratchS.slice(0, herdCount),
      u: scratchU.slice(0, herdCount),
      h: scratchH.slice(0, herdCount),
      speciesId: scratchSpeciesId.slice(0, herdCount),
      count: scratchCount.slice(0, herdCount),
      headingRad: scratchHeading.slice(0, herdCount),
      seed: scratchSeed.slice(0, herdCount),
    };
  } finally {
    clearCarveSet(faunaCarveSet);
  }
}
