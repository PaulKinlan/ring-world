// Optimized pure-TS reference path for `sim/fauna` creature boid steering, integration,
// staggered ground conformance, yaw, and gait phase (Design 70 Stage 0 `ALGO_TS_FIRST`).
// Maintains strict 0-ULP bit-exact parity with `packages/sim/src/fauna/wasm/fauna-kernel.wat`.
import { floorMod, type Ground, TILE_BASE_M } from '@arcward/core';
import type { FaunaCatalog, FaunaSpecies } from '@arcward/worldgen';
import { faunaAtan2, faunaSin, faunaSinCos } from './det-trig.ts';
import {
  clearGroundSlopeRange,
  isTerrestrialFaunaPlan,
  sampleTerrestrialGroundSlopeInto,
} from './ground-slope.ts';
import type { FaunaGroundCache } from './steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_BEHAVIOR_ID,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from './types.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const TILE_M = TILE_BASE_M;
const GRID_SIDE = 16;
const GRID_BUCKETS = GRID_SIDE * GRID_SIDE;
const GRID_MASK = GRID_SIDE - 1;
const BUCKET_INV_SIZE = 1 / 32; // 32 m cells (exact 2^-5) -> 3x3 = 96 m x 96 m covers all <= 32 m radii

// Module-level reusable transient scratch buffers (strictly overwritten within a single call).
const bucketCount = new Uint16Array(GRID_BUCKETS);
const bucketStart = new Uint16Array(GRID_BUCKETS + 1);
const creatureBucket = new Uint16Array(FAUNA_MAX_CREATURES);
const myFlatPos = new Uint16Array(FAUNA_MAX_CREATURES);
const scratchRelS = new Float32Array(FAUNA_MAX_CREATURES);
const scratchRelU = new Float32Array(FAUNA_MAX_CREATURES);
const flatRelS = new Float64Array(FAUNA_MAX_CREATURES);
const flatRelU = new Float64Array(FAUNA_MAX_CREATURES);
const flatVelS = new Float32Array(FAUNA_MAX_CREATURES);
const flatVelU = new Float32Array(FAUNA_MAX_CREATURES);
const flatSpId = new Uint16Array(FAUNA_MAX_CREATURES);
const sinCosScratch = new Float64Array(2);

/** Fast toroidal `s` delta matching `@arcward/core:deltaPosS` bit-for-bit without redundant `%`. */
export function deltaPosSFast(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  c: number,
  halfC: number,
  tiles: number,
  halfTiles: number,
): number {
  let dt = bTs0 - aTs0;
  if (dt >= tiles || dt <= -tiles) dt %= tiles;
  if (dt > halfTiles) dt -= tiles;
  else if (dt < -halfTiles) dt += tiles;
  let d = dt * TILE_M + (bS - aS);
  if (d >= c || d <= -c) d %= c;
  if (d > halfC) d -= c;
  else if (d <= -halfC) d += c;
  return d === 0 ? 0 : d;
}

/** Fast-path `[0, TILE_BASE_M)` tile normalization matching `writeNormalizedTileS` to 0-ULP. */
export function writeNormalizedTileSFast(
  ts0Arr: Float64Array,
  sArr: Float32Array,
  idx: number,
  ts0: number,
  rawS: number,
  tilesAround0: number,
): void {
  if (!Number.isFinite(tilesAround0) || tilesAround0 <= 0) {
    ts0Arr[idx] = 0;
    sArr[idx] = 0;
    return;
  }
  let nextTs0: number;
  if (ts0 >= 0 && ts0 < tilesAround0) {
    nextTs0 = ts0 === 0 ? 0 : ts0;
  } else {
    nextTs0 = Number.isFinite(ts0) ? floorMod(ts0, tilesAround0) : 0;
  }
  let nextS = Number.isFinite(rawS) ? rawS : 0;
  if (nextS < 0 || nextS >= TILE_M) {
    const carry = Math.floor(nextS / TILE_M);
    nextS = floorMod(nextS, TILE_M);
    const sumTs0 = nextTs0 + carry;
    nextTs0 =
      sumTs0 >= 0 && sumTs0 < tilesAround0
        ? sumTs0 === 0
          ? 0
          : sumTs0
        : floorMod(sumTs0, tilesAround0);
  }
  let f32S = Math.fround(nextS);
  if (f32S >= TILE_M) {
    f32S = 0;
    const bumped = nextTs0 + 1;
    nextTs0 = bumped < tilesAround0 ? bumped : floorMod(bumped, tilesAround0);
  } else if (f32S < 0 || !Number.isFinite(f32S)) {
    f32S = 0;
  }
  ts0Arr[idx] = Number.isFinite(nextTs0) ? nextTs0 : 0;
  sArr[idx] = f32S;
}

/**
 * Single-pass contiguous counting-sort boid steering + integration + ground conformance + gait
 * in pure JS/TS (`0-ULP` bit-exact reference matching `fauna-kernel.wat`).
 */
export function stepCreaturesTsFast(
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  playerTs0: number,
  playerS: number,
  playerU: number,
  safePlayerSpd: number,
  safeSunDot: number,
  waterLevelM: number,
  circumferenceM: number,
  tilesAround0: number,
  maxU: number,
  safeDt: number,
  dtS: number,
  tickSeq: number,
  ground: Ground | null,
  groundCache: FaunaGroundCache,
): void {
  const n = buf.count;
  const bufTs0 = buf.ts0;
  const bufS = buf.s;
  const bufU = buf.u;
  const bufH = buf.h;
  const bufVelS = buf.velS;
  const bufVelU = buf.velU;
  const bufVelH = buf.velH;
  const bufYaw = buf.yawRad;
  const bufGait = buf.gaitPhase;
  const bufSpId = buf.speciesId;
  const bufHerdIdx = buf.herdIndex;
  const bufSeed = buf.seed;
  const bufBehavior = buf.behaviorId;
  const bufSlopeS = buf.groundSlopeS;
  const bufSlopeU = buf.groundSlopeU;
  const hasSlopeBuf =
    bufSlopeS !== undefined &&
    bufSlopeU !== undefined &&
    bufSlopeS.length >= n &&
    bufSlopeU.length >= n;
  if (!ground && hasSlopeBuf) {
    clearGroundSlopeRange(buf, n);
  }

  const hCount = herds.count;
  const herdAnchorTs0 = herds.anchorTs0;
  const herdAnchorS = herds.anchorS;
  const herdAnchorU = herds.anchorU;
  const herdFleeTimer = herds.fleeTimerS;
  const herdBaseH = herds.baseH;
  const speciesList = catalog.species;

  const cacheGroundH = groundCache.groundH;
  const cacheLastS = groundCache.lastSampleS;
  const cacheLastU = groundCache.lastSampleU;
  const cacheHas = groundCache.hasGround;

  const halfC = circumferenceM * 0.5;
  const tiles = circumferenceM / TILE_M;
  const halfTiles = tiles * 0.5;

  // Pass 1a: project relS/relU, compute bucket, tally counts.
  bucketCount.fill(0);
  for (let i = 0; i < n; i++) {
    const ds = deltaPosSFast(
      playerTs0,
      playerS,
      bufTs0[i] as number,
      bufS[i] as number,
      circumferenceM,
      halfC,
      tiles,
      halfTiles,
    );
    const du = (bufU[i] as number) - playerU;
    scratchRelS[i] = ds;
    scratchRelU[i] = du;
    const f32S = scratchRelS[i] as number;
    const f32U = scratchRelU[i] as number;
    const gx = Math.floor((f32S + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const gy = Math.floor((f32U + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const b = (gy << 4) | gx;
    creatureBucket[i] = b;
    bucketCount[b] = ((bucketCount[b] as number) + 1) & 0xffff;
  }

  // Pass 1b: exclusive prefix sum into bucketStart; overwrite bucketCount with descending cursor.
  let acc = 0;
  for (let b = 0; b < GRID_BUCKETS; b++) {
    bucketStart[b] = acc;
    acc += bucketCount[b] as number;
    bucketCount[b] = acc;
  }
  bucketStart[GRID_BUCKETS] = acc;

  // Pass 1c: scatter backward so forward scan visits descending index order (0-ULP vs linked list).
  for (let i = 0; i < n; i++) {
    const b = creatureBucket[i] as number;
    const pos = (bucketCount[b] as number) - 1;
    bucketCount[b] = pos;
    myFlatPos[i] = pos;
    flatRelS[pos] = scratchRelS[i] as number;
    flatRelU[pos] = scratchRelU[i] as number;
    flatVelS[pos] = bufVelS[i] as number;
    flatVelU[pos] = bufVelU[i] as number;
    flatSpId[pos] = bufSpId[i] as number;
  }

  const calmPlayer = safePlayerSpd <= 1.2;
  const fastPlayer = safePlayerSpd > 3.2;
  const alertRadiusSq = fastPlayer ? 3025 : 676; // 55^2 or 26^2
  const speedGt22 = safePlayerSpd > 2.2;
  const dtBlend = Math.min(1, safeDt * 3.5);
  const dtDenom = Math.max(dtS, 1e-3);
  const dt8 = Math.min(1, dtS * 8);
  const dt5 = Math.min(1, dtS * 5);
  const dt25 = Math.min(1, dtS * 2.5);
  const waterRefM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
  const tickShift7 = tickSeq >> 7;
  const flockRadiusSq = 1024;
  const diurnalRoost = safeSunDot < -0.05;
  const nocturnalRoost = safeSunDot > 0.2;

  // Pass 2: fused boid steering + integration + ground cache + vertical conformance + yaw + gait.
  for (let i = 0; i < n; i++) {
    const spId = bufSpId[i] as number;
    const sp = speciesList[spId] as FaunaSpecies | undefined;
    if (!sp) continue;

    const rawHerdIdx = bufHerdIdx[i] as number;
    const herdIdx = hCount > 0 && rawHerdIdx >= 0 && rawHerdIdx < hCount ? rawHerdIdx : 0;
    const relS = scratchRelS[i] as number;
    const relU = scratchRelU[i] as number;
    const distSqPlayer = relS * relS + relU * relU;

    const cb = creatureBucket[i] as number;
    const cgx = cb & GRID_MASK;
    const cgy = cb >> 4;
    const interior = cgx > 0 && cgx < GRID_MASK;
    const sepRadius = Math.max(2.0, sp.bodyLengthM * 2.4);
    const sepRadiusSq = sepRadius * sepRadius;

    let sepS = 0;
    let sepU = 0;
    let alignS = 0;
    let alignU = 0;
    let cohS = 0;
    let cohU = 0;
    let flockN = 0;

    // Exclude self from both separation and flocking via NaN sentinel (zero inner-loop j !== i branch).
    const myPos = myFlatPos[i] as number;
    flatRelS[myPos] = Number.NaN;

    for (let dy = -1; dy <= 1; dy++) {
      const by = ((cgy + dy) & GRID_MASK) << 4;
      if (interior) {
        const b0 = by | (cgx - 1);
        const kEnd = bucketStart[b0 + 3] as number;
        for (let k = bucketStart[b0] as number; k < kEnd; k++) {
          const dsN = (flatRelS[k] as number) - relS;
          const duN = (flatRelU[k] as number) - relU;
          const d2 = dsN * dsN + duN * duN;
          if (d2 < sepRadiusSq && d2 > 1e-5) {
            const invD = 1 / Math.sqrt(d2);
            const push = (sepRadius * invD - 1) * 2.5;
            sepS -= dsN * invD * push;
            sepU -= duN * invD * push;
          }
          if (d2 < flockRadiusSq && (flatSpId[k] as number) === spId) {
            alignS += flatVelS[k] as number;
            alignU += flatVelU[k] as number;
            cohS += dsN;
            cohU += duN;
            flockN++;
          }
        }
      } else {
        for (let dx = -1; dx <= 1; dx++) {
          const b = by | ((cgx + dx) & GRID_MASK);
          const kEnd = bucketStart[b + 1] as number;
          for (let k = bucketStart[b] as number; k < kEnd; k++) {
            const dsN = (flatRelS[k] as number) - relS;
            const duN = (flatRelU[k] as number) - relU;
            const d2 = dsN * dsN + duN * duN;
            if (d2 < sepRadiusSq && d2 > 1e-5) {
              const invD = 1 / Math.sqrt(d2);
              const push = (sepRadius * invD - 1) * 2.5;
              sepS -= dsN * invD * push;
              sepU -= duN * invD * push;
            }
            if (d2 < flockRadiusSq && (flatSpId[k] as number) === spId) {
              alignS += flatVelS[k] as number;
              alignU += flatVelU[k] as number;
              cohS += dsN;
              cohU += duN;
              flockN++;
            }
          }
        }
      }
    }
    flatRelS[myPos] = relS;

    const curTs0 = bufTs0[i] as number;
    const curS = bufS[i] as number;
    const curU = bufU[i] as number;
    let homeS = 0;
    let homeU = 0;
    if (hCount > 0) {
      const rawATs0 = herdAnchorTs0[herdIdx] as number;
      const rawAS = herdAnchorS[herdIdx] as number;
      const rawAU = herdAnchorU[herdIdx] as number;
      const aTs0 = Number.isFinite(rawATs0) ? rawATs0 : 0;
      const aS = Number.isFinite(rawAS) ? rawAS : 0;
      const aU = Number.isFinite(rawAU) ? rawAU : 0;
      homeS = deltaPosSFast(curTs0, curS, aTs0, aS, circumferenceM, halfC, tiles, halfTiles);
      homeU = aU - curU;
    }

    let steerS = sepS * 2.2 + homeS * 0.08;
    let steerU = sepU * 2.2 + homeU * 0.08;
    if (flockN > 0) {
      const invN = 1 / flockN;
      steerS += alignS * invN * 0.35 + cohS * invN * 0.14;
      steerU += alignU * invN * 0.35 + cohU * invN * 0.14;
    }

    const herdAlertTimer = herdFleeTimer[herdIdx] as number;
    const startled = herdAlertTimer > 0 || (distSqPlayer < alertRadiusSq && speedGt22);
    const plan = sp.bodyPlan;
    const cruise = sp.cruiseSpeedMps;
    let desiredBehavior = FAUNA_BEHAVIOR_ID.roam;
    let targetSpeed = cruise;

    let distPlayer = 0;
    let dirS = 0;
    let dirU = 0;
    if (startled || calmPlayer) {
      distPlayer = distSqPlayer > 1e-6 ? Math.sqrt(distSqPlayer) : 0.001;
      dirS = relS / distPlayer;
      dirU = relU / distPlayer;
    }

    if (plan === 'construct') {
      if (calmPlayer && distPlayer < 22) {
        desiredBehavior = FAUNA_BEHAVIOR_ID.curious;
        targetSpeed = cruise * 0.35;
        steerS -= dirS * 0.4;
        steerU -= dirU * 0.4;
      } else {
        desiredBehavior = FAUNA_BEHAVIOR_ID.patrol;
      }
    } else if (startled) {
      if (plan === 'burrower') {
        desiredBehavior = FAUNA_BEHAVIOR_ID.burrow;
        targetSpeed = cruise * 0.15;
      } else {
        desiredBehavior = FAUNA_BEHAVIOR_ID.flee;
        targetSpeed = cruise * 1.48;
        steerS += dirS * targetSpeed * 1.8;
        steerU += dirU * targetSpeed * 1.8;
      }
    } else if (
      (sp.activityCycle === 'diurnal' && diurnalRoost) ||
      (sp.activityCycle === 'nocturnal' && nocturnalRoost)
    ) {
      desiredBehavior = FAUNA_BEHAVIOR_ID.roost;
      targetSpeed = cruise * 0.12;
    } else if (calmPlayer && distPlayer < 30 && distPlayer > 6) {
      desiredBehavior = FAUNA_BEHAVIOR_ID.curious;
      targetSpeed = cruise * 0.3;
      steerS -= dirS * 0.45;
      steerU -= dirU * 0.45;
    } else if (plan === 'shoaler') {
      desiredBehavior = FAUNA_BEHAVIOR_ID.swim;
    } else if (plan === 'glider') {
      desiredBehavior = FAUNA_BEHAVIOR_ID.glide;
    } else if (plan === 'grazer') {
      const seedBit = ((bufSeed[i] as number) ^ tickShift7) & 3;
      if (seedBit === 0) {
        desiredBehavior = FAUNA_BEHAVIOR_ID.graze;
        targetSpeed *= 0.28;
      }
    }

    let vS = (bufVelS[i] as number) + steerS * safeDt * 2.4;
    let vU = (bufVelU[i] as number) + steerU * safeDt * 2.4;
    const curSpd = Math.sqrt(vS * vS + vU * vU);
    if (curSpd > 1e-4) {
      const blendSpd = curSpd + (targetSpeed - curSpd) * dtBlend;
      const scale = blendSpd / curSpd;
      vS *= scale;
      vU *= scale;
    } else {
      faunaSinCos(bufYaw[i] as number, sinCosScratch);
      vS = (sinCosScratch[1] as number) * targetSpeed;
      vU = (sinCosScratch[0] as number) * targetSpeed;
    }

    if (!Number.isFinite(vS) || !Number.isFinite(vU)) {
      vS = targetSpeed;
      vU = 0;
    }

    writeNormalizedTileSFast(bufTs0, bufS, i, curTs0, curS + vS * safeDt, tilesAround0);
    const nextTs0 = bufTs0[i] as number;
    const nextS = bufS[i] as number;
    let nextU = curU + vU * safeDt;
    if (nextU < -maxU) {
      nextU = -maxU;
      vU = Math.abs(vU);
    } else if (nextU > maxU) {
      nextU = maxU;
      vU = -Math.abs(vU);
    }
    if (!Number.isFinite(nextU)) nextU = 0;
    const speedMag = Math.sqrt(vS * vS + vU * vU);

    let gH = cacheGroundH[i] as number;
    const rawCacheDs = Math.abs(nextS - (cacheLastS[i] as number));
    const cacheDs = Math.min(rawCacheDs, TILE_M - rawCacheDs);
    const cacheDu = Math.abs(nextU - (cacheLastU[i] as number));
    const cacheThresh = plan === 'glider' ? 8.0 : 0.8;
    if (!cacheHas[i] || cacheDs + cacheDu > cacheThresh) {
      if (ground) {
        const sampled = ground.heightAt(nextTs0, nextS, nextU);
        gH = Number.isFinite(sampled) ? sampled : gH;
        if (hasSlopeBuf) {
          if (isTerrestrialFaunaPlan(plan)) {
            sampleTerrestrialGroundSlopeInto(
              ground,
              nextTs0,
              nextS,
              nextU,
              sampled,
              waterRefM,
              tilesAround0,
              maxU,
              bufSlopeS,
              bufSlopeU,
              i,
            );
          } else {
            bufSlopeS[i] = 0;
            bufSlopeU[i] = 0;
          }
        }
      } else {
        const bh = hCount > 0 ? (herdBaseH[herdIdx] as number) : 0;
        gH = Number.isFinite(bh) ? bh : 0;
      }
      cacheGroundH[i] = gH;
      gH = cacheGroundH[i] as number;
      cacheLastS[i] = nextS;
      cacheLastU[i] = nextU;
      cacheHas[i] = 1;
    }

    const origH = bufH[i] as number;
    let nextH = Number.isFinite(origH) ? origH : waterRefM;
    let vH: number;
    const curGait = bufGait[i] as number;
    if (plan === 'grazer' || plan === 'construct') {
      const targetH = Math.max(gH, waterRefM);
      vH = (targetH - nextH) / dtDenom;
      nextH = targetH;
    } else if (plan === 'burrower') {
      const duckOffset =
        desiredBehavior === FAUNA_BEHAVIOR_ID.burrow
          ? -Math.min(0.45, sp.shoulderHeightM * 0.6)
          : 0;
      const targetH = Math.max(gH, waterRefM) + duckOffset;
      nextH = nextH + (targetH - nextH) * dt8;
      vH = (nextH - origH) / dtDenom;
    } else if (plan === 'shoaler') {
      const minH = gH + 0.15;
      const maxWaterH = waterRefM - 0.1;
      const targetH =
        minH < maxWaterH
          ? Math.max(minH, Math.min(maxWaterH, minH + 0.8 + faunaSin(curGait * 0.5) * 0.35))
          : maxWaterH;
      nextH = Math.min(waterRefM - 0.05, nextH + (targetH - nextH) * dt5);
      vH = (nextH - origH) / dtDenom;
    } else {
      const surfRef = Math.max(gH, waterRefM);
      const cruiseAlt = 22 + ((bufSeed[i] as number) & 31);
      const targetH = surfRef + cruiseAlt + faunaSin((tickSeq + i) * 0.04) * 1.5;
      nextH = nextH + (targetH - nextH) * dt25;
      if (nextH - surfRef < 15.05) nextH = surfRef + 15.05;
      vH = (nextH - origH) / dtDenom;
    }

    const yaw = faunaAtan2(vU, vS);
    const stride = Math.max(0.8, sp.bodyLengthM * 1.2);
    const rawGait = curGait + (speedMag / stride) * TWO_PI * dtS * INV_TWO_PI * 0.45;
    const nextGait =
      rawGait >= 0 && rawGait < TWO_PI ? (rawGait === 0 ? 0 : rawGait) : floorMod(rawGait, TWO_PI);

    bufU[i] = nextU;
    bufH[i] = nextH;
    bufVelS[i] = vS;
    bufVelU[i] = vU;
    bufVelH[i] = Number.isFinite(vH) ? vH : 0;
    bufYaw[i] = Number.isFinite(yaw) ? yaw : 0;
    bufGait[i] = Number.isFinite(nextGait) ? nextGait : 0;
    bufBehavior[i] = desiredBehavior;
  }
}
