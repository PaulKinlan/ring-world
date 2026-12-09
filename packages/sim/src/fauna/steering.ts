// Allocation-free O(1)-neighbor boid steering & terrain/water/air conforming locomotion
// within `< 400 m` of the player (docs/tasks/sim-fauna.md, design 12).
import { deltaPosS, floorMod, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { FaunaCatalog, FaunaSpecies } from '@arcward/worldgen';
import {
  type ActiveHerdBuffer,
  FAUNA_BEHAVIOR_ID,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from './types.ts';
import { getFaunaSteeringWasmKernel } from './wasm/index.ts';

const TWO_PI = 2 * Math.PI;
const GRID_SIDE = 16;
const GRID_BUCKETS = GRID_SIDE * GRID_SIDE;
const GRID_MASK = GRID_SIDE - 1;
const BUCKET_INV_SIZE = 1 / 50; // 50 m cells -> 800 m toroidal window
const SKIP_BEHAVIOR_SENTINEL = 255;

// Module-level reusable transient scratch buffers (strictly overwritten within a single call;
// per-world persistent ground cache lives on FaunaGroundCache inside FaunaRuntime).
const gridHead = new Int16Array(GRID_BUCKETS);
const gridNext = new Int16Array(FAUNA_MAX_CREATURES);
const scratchRelS = new Float32Array(FAUNA_MAX_CREATURES);
const scratchRelU = new Float32Array(FAUNA_MAX_CREATURES);
const scratchSteerS = new Float64Array(FAUNA_MAX_CREATURES);
const scratchSteerU = new Float64Array(FAUNA_MAX_CREATURES);
const scratchTargetSpd = new Float64Array(FAUNA_MAX_CREATURES);
const scratchBehavior = new Uint8Array(FAUNA_MAX_CREATURES);
const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const anchorTmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const safePlayerScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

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

function wrapAnglePi(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let x = a;
  if (x >= Math.PI) x -= TWO_PI * Math.floor((x + Math.PI) / TWO_PI);
  else if (x < -Math.PI) x += TWO_PI * Math.ceil((-x - Math.PI) / TWO_PI);
  return Number.isFinite(x) ? x : 0;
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
  if (!Number.isFinite(tilesAround0) || tilesAround0 <= 0) {
    ts0Arr[idx] = 0;
    sArr[idx] = 0;
    return;
  }
  let nextTs0 = Number.isFinite(ts0) ? floorMod(ts0, tilesAround0) : 0;
  let nextS = Number.isFinite(rawS) ? rawS : 0;
  if (nextS < 0 || nextS >= TILE_BASE_M) {
    const carry = Math.floor(nextS / TILE_BASE_M);
    nextS = floorMod(nextS, TILE_BASE_M);
    nextTs0 = floorMod(nextTs0 + carry, tilesAround0);
  }
  let f32S = Math.fround(nextS);
  if (f32S >= TILE_BASE_M) {
    f32S = 0;
    nextTs0 = floorMod(nextTs0 + 1, tilesAround0);
  } else if (f32S < 0 || !Number.isFinite(f32S)) {
    f32S = 0;
  }
  ts0Arr[idx] = Number.isFinite(nextTs0) ? nextTs0 : 0;
  sArr[idx] = f32S;
}

export function resetSteeringGroundCache(cache: FaunaGroundCache): void {
  cache.hasGround.fill(0);
}

/**
 * Steps active creature positions, headings, gait phases, and non-combat behaviors strictly in place.
 * Uses an O(1)-per-creature spatial hash grid (`16×16` buckets of `50 m`) and staggered
 * terrain-height resampling so full `192`-creature updates finish well below `0.4 ms/tick`.
 */
function advanceHerdsInPlace(
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  halfWidthM: number,
  tilesAround0: number,
  dtS: number,
): void {
  const hCount = herds.count;
  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const timer = herds.fleeTimerS[hIdx] as number;
    if (timer > 0) {
      herds.fleeTimerS[hIdx] = Math.max(0, timer - dtS);
    }
    const sp = catalog.species[herds.speciesId[hIdx] as number];
    if (!sp) continue;
    const driftSpeed = Number.isFinite(sp.cruiseSpeedMps) ? sp.cruiseSpeedMps * 0.12 : 0;
    const rawHd = herds.headingRad[hIdx] as number;
    const hd = Number.isFinite(rawHd) ? rawHd : 0;
    const nextAnchorS = (herds.anchorS[hIdx] as number) + Math.cos(hd) * driftSpeed * dtS;
    writeNormalizedTileS(
      herds.anchorTs0,
      herds.anchorS,
      hIdx,
      herds.anchorTs0[hIdx] as number,
      nextAnchorS,
      tilesAround0,
    );
    const curU = Number.isFinite(herds.anchorU[hIdx] as number)
      ? (herds.anchorU[hIdx] as number)
      : 0;
    const nextU = curU + Math.sin(hd) * driftSpeed * dtS;
    const boundU = Number.isFinite(halfWidthM) ? Math.max(0, halfWidthM - 8) : 1e6;
    if (!Number.isFinite(nextU)) {
      herds.anchorU[hIdx] = 0;
      herds.headingRad[hIdx] = 0;
    } else if (nextU < -boundU || nextU > boundU) {
      herds.headingRad[hIdx] = wrapAnglePi(-hd);
      herds.anchorU[hIdx] = Math.max(-boundU, Math.min(boundU, nextU));
    } else {
      herds.anchorU[hIdx] = nextU;
    }
  }
}

function computeSteeringForcesTs(
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  playerPos: Readonly<RingPos>,
  playerSpeedMps: number,
  sunDotUp: number,
  circumferenceM: number,
  tickSeq: number,
): void {
  const n = buf.count;
  gridHead.fill(-1);

  for (let i = 0; i < n; i++) {
    tmpPos.ts0 = buf.ts0[i] as number;
    tmpPos.s = buf.s[i] as number;
    tmpPos.u = buf.u[i] as number;
    tmpPos.h = buf.h[i] as number;
    const ds = deltaPosS(playerPos, tmpPos, circumferenceM);
    const du = tmpPos.u - playerPos.u;
    scratchRelS[i] = ds;
    scratchRelU[i] = du;

    const gx = Math.floor((ds + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const gy = Math.floor((du + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const bucket = (gy << 4) | gx;
    gridNext[i] = gridHead[bucket] as number;
    gridHead[bucket] = i;
  }

  const calmPlayer = playerSpeedMps <= 1.2;
  const fastPlayer = playerSpeedMps > 3.2;

  for (let i = 0; i < n; i++) {
    const spId = buf.speciesId[i] as number;
    const sp = catalog.species[spId] as FaunaSpecies | undefined;
    if (!sp) {
      scratchBehavior[i] = SKIP_BEHAVIOR_SENTINEL;
      continue;
    }

    const rawHerdIdx = buf.herdIndex[i] as number;
    const herdIdx = herds.count > 0 && rawHerdIdx >= 0 && rawHerdIdx < herds.count ? rawHerdIdx : 0;
    const relS = scratchRelS[i] as number;
    const relU = scratchRelU[i] as number;
    const distSqPlayer = relS * relS + relU * relU;
    const distPlayer = distSqPlayer > 1e-6 ? Math.sqrt(distSqPlayer) : 0.001;

    const cgx = Math.floor((relS + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const cgy = Math.floor((relU + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const sepRadius = Math.max(2.0, sp.bodyLengthM * 2.4);
    const sepRadiusSq = sepRadius * sepRadius;
    const flockRadiusSq = 32 * 32;

    let sepS = 0;
    let sepU = 0;
    let alignS = 0;
    let alignU = 0;
    let cohS = 0;
    let cohU = 0;
    let flockN = 0;

    for (let dy = -1; dy <= 1; dy++) {
      const by = ((cgy + dy) & GRID_MASK) << 4;
      for (let dx = -1; dx <= 1; dx++) {
        let j = gridHead[by | ((cgx + dx) & GRID_MASK)] as number;
        while (j !== -1) {
          if (j !== i) {
            const dsN = (scratchRelS[j] as number) - relS;
            const duN = (scratchRelU[j] as number) - relU;
            const d2 = dsN * dsN + duN * duN;
            if (d2 < sepRadiusSq && d2 > 1e-5) {
              const invD = 1 / Math.sqrt(d2);
              const push = (sepRadius * invD - 1) * 2.5;
              sepS -= dsN * invD * push;
              sepU -= duN * invD * push;
            }
            if (d2 < flockRadiusSq && (buf.speciesId[j] as number) === spId) {
              alignS += buf.velS[j] as number;
              alignU += buf.velU[j] as number;
              cohS += dsN;
              cohU += duN;
              flockN++;
            }
          }
          j = gridNext[j] as number;
        }
      }
    }

    if (herds.count > 0) {
      anchorTmpPos.ts0 = Number.isFinite(herds.anchorTs0[herdIdx])
        ? (herds.anchorTs0[herdIdx] as number)
        : 0;
      anchorTmpPos.s = Number.isFinite(herds.anchorS[herdIdx])
        ? (herds.anchorS[herdIdx] as number)
        : 0;
      anchorTmpPos.u = Number.isFinite(herds.anchorU[herdIdx])
        ? (herds.anchorU[herdIdx] as number)
        : 0;
    } else {
      anchorTmpPos.ts0 = buf.ts0[i] as number;
      anchorTmpPos.s = buf.s[i] as number;
      anchorTmpPos.u = buf.u[i] as number;
    }
    tmpPos.ts0 = buf.ts0[i] as number;
    tmpPos.s = buf.s[i] as number;
    tmpPos.u = buf.u[i] as number;
    const homeS = herds.count > 0 ? deltaPosS(tmpPos, anchorTmpPos, circumferenceM) : 0;
    const homeU = herds.count > 0 ? anchorTmpPos.u - tmpPos.u : 0;

    let steerS = sepS * 2.2 + homeS * 0.08;
    let steerU = sepU * 2.2 + homeU * 0.08;
    if (flockN > 0) {
      const invN = 1 / flockN;
      steerS += alignS * invN * 0.35 + cohS * invN * 0.14;
      steerU += alignU * invN * 0.35 + cohU * invN * 0.14;
    }

    let roosting = false;
    if (sp.activityCycle === 'diurnal' && sunDotUp < -0.05) roosting = true;
    else if (sp.activityCycle === 'nocturnal' && sunDotUp > 0.2) roosting = true;

    const herdAlertTimer = herds.fleeTimerS[herdIdx] as number;
    const alertRadiusM = fastPlayer ? 55 : 26;
    const startled =
      herdAlertTimer > 0 || (distPlayer < alertRadiusM && (fastPlayer || playerSpeedMps > 2.2));

    let desiredBehavior = FAUNA_BEHAVIOR_ID.roam;
    let targetSpeed = sp.cruiseSpeedMps;

    if (sp.bodyPlan === 'construct') {
      desiredBehavior =
        distPlayer < 22 && calmPlayer ? FAUNA_BEHAVIOR_ID.curious : FAUNA_BEHAVIOR_ID.patrol;
      targetSpeed =
        sp.cruiseSpeedMps * (desiredBehavior === FAUNA_BEHAVIOR_ID.curious ? 0.35 : 1.0);
      if (desiredBehavior === FAUNA_BEHAVIOR_ID.curious) {
        steerS -= (relS / distPlayer) * 0.4;
        steerU -= (relU / distPlayer) * 0.4;
      }
    } else if (startled) {
      if (sp.bodyPlan === 'burrower') {
        desiredBehavior = FAUNA_BEHAVIOR_ID.burrow;
        targetSpeed = sp.cruiseSpeedMps * 0.15;
      } else {
        desiredBehavior = FAUNA_BEHAVIOR_ID.flee;
        targetSpeed = sp.cruiseSpeedMps * 1.48;
        const fleeDirS = relS / distPlayer;
        const fleeDirU = relU / distPlayer;
        steerS += fleeDirS * targetSpeed * 1.8;
        steerU += fleeDirU * targetSpeed * 1.8;
      }
    } else if (roosting) {
      desiredBehavior = FAUNA_BEHAVIOR_ID.roost;
      targetSpeed = sp.cruiseSpeedMps * 0.12;
    } else if (calmPlayer && distPlayer < 30 && distPlayer > 6) {
      desiredBehavior = FAUNA_BEHAVIOR_ID.curious;
      targetSpeed = sp.cruiseSpeedMps * 0.3;
      steerS -= (relS / distPlayer) * 0.45;
      steerU -= (relU / distPlayer) * 0.45;
    } else if (sp.bodyPlan === 'shoaler') {
      desiredBehavior = FAUNA_BEHAVIOR_ID.swim;
    } else if (sp.bodyPlan === 'glider') {
      desiredBehavior = FAUNA_BEHAVIOR_ID.glide;
    } else if (sp.bodyPlan === 'grazer') {
      const seedBit = ((buf.seed[i] as number) ^ (tickSeq >> 7)) & 3;
      desiredBehavior = seedBit === 0 ? FAUNA_BEHAVIOR_ID.graze : FAUNA_BEHAVIOR_ID.roam;
      if (desiredBehavior === FAUNA_BEHAVIOR_ID.graze) targetSpeed *= 0.28;
    }

    scratchSteerS[i] = steerS;
    scratchSteerU[i] = steerU;
    scratchTargetSpd[i] = targetSpeed;
    scratchBehavior[i] = desiredBehavior;
  }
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
  const pRawTs0 =
    playerPos && Number.isFinite(playerPos.ts0) ? floorMod(playerPos.ts0, tilesAround0) : 0;
  let pRawS = playerPos && Number.isFinite(playerPos.s) ? playerPos.s : 0;
  let pTs0 = pRawTs0;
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

  advanceHerdsInPlace(herds, catalog, safeHalfW, tilesAround0, safeDt);

  const invHalfPI = 1 / TWO_PI;
  const maxU = Math.max(8, safeHalfW - 4);
  const safePlayerSpd = Number.isFinite(playerSpeedMps) ? playerSpeedMps : 0;
  const safeSunDot = Number.isFinite(sunDotUp) ? sunDotUp : 1;

  const kernel = useWasm ? getFaunaSteeringWasmKernel() : null;
  const usedWasm =
    kernel?.run(
      buf,
      herds,
      catalog,
      safePlayerScratch.ts0,
      safePlayerScratch.s,
      safePlayerScratch.u,
      safePlayerSpd,
      safeSunDot,
      circumferenceM,
      tilesAround0,
      maxU,
      safeDt,
      tickSeq,
    ) ?? false;

  if (!usedWasm) {
    computeSteeringForcesTs(
      buf,
      herds,
      catalog,
      safePlayerScratch,
      safePlayerSpd,
      safeSunDot,
      circumferenceM,
      tickSeq,
    );
  }

  const relSArr = usedWasm && kernel ? kernel.relS : scratchRelS;
  const relUArr = usedWasm && kernel ? kernel.relU : scratchRelU;
  const steerSArr = usedWasm && kernel ? kernel.outSteerS : scratchSteerS;
  const steerUArr = usedWasm && kernel ? kernel.outSteerU : scratchSteerU;
  const targetSpdArr = usedWasm && kernel ? kernel.outTargetSpd : scratchTargetSpd;
  const behaviorArr = usedWasm && kernel ? kernel.outBehavior : scratchBehavior;
  const wTs0 = usedWasm && kernel ? kernel.outTs0 : buf.ts0;
  const wS = usedWasm && kernel ? kernel.outS : buf.s;
  const wU = usedWasm && kernel ? kernel.outU : buf.u;

  // Steer & integrate each creature cleanly in place.
  for (let i = 0; i < n; i++) {
    const rawBehavior = behaviorArr[i] as number;
    if (rawBehavior === SKIP_BEHAVIOR_SENTINEL) continue;
    const sp = catalog.species[buf.speciesId[i] as number] as FaunaSpecies | undefined;
    if (!sp) continue;

    const desiredBehavior = rawBehavior & 127;
    const integratedInWasm = usedWasm && (rawBehavior & 128) === 0;

    const rawHerdIdx = buf.herdIndex[i] as number;
    const herdIdx = herds.count > 0 && rawHerdIdx >= 0 && rawHerdIdx < herds.count ? rawHerdIdx : 0;
    const relS = relSArr[i] as number;
    const relU = relUArr[i] as number;

    let vS: number;
    let vU: number;
    let nextTs0: number;
    let nextS: number;
    let nextU: number;
    let speedMag: number;

    if (integratedInWasm) {
      const rawVS = steerSArr[i] as number;
      const rawVU = steerUArr[i] as number;
      const rawSpd = targetSpdArr[i] as number;
      const rawTs0 = wTs0[i] as number;
      const rawS = wS[i] as number;
      const rawU = wU[i] as number;
      vS = Number.isFinite(rawVS) ? rawVS : 0;
      vU = Number.isFinite(rawVU) ? rawVU : 0;
      speedMag = Number.isFinite(rawSpd) ? rawSpd : 0;
      nextTs0 = Number.isFinite(rawTs0) ? floorMod(rawTs0, tilesAround0) : 0;
      nextS = Number.isFinite(rawS) ? floorMod(rawS, TILE_BASE_M) : 0;
      nextU = Number.isFinite(rawU) ? Math.max(-maxU, Math.min(maxU, rawU)) : 0;
      buf.ts0[i] = nextTs0;
      buf.s[i] = nextS;
    } else {
      const steerS = steerSArr[i] as number;
      const steerU = steerUArr[i] as number;
      const targetSpeed = targetSpdArr[i] as number;

      // Smooth steering acceleration toward desired velocity.
      vS = (buf.velS[i] as number) + steerS * safeDt * 2.4;
      vU = (buf.velU[i] as number) + steerU * safeDt * 2.4;
      const curSpd = Math.sqrt(vS * vS + vU * vU);
      if (curSpd > 1e-4) {
        const blendSpd = curSpd + (targetSpeed - curSpd) * Math.min(1, safeDt * 3.5);
        const scale = blendSpd / curSpd;
        vS *= scale;
        vU *= scale;
      } else {
        const yaw = buf.yawRad[i] as number;
        vS = Math.cos(yaw) * targetSpeed;
        vU = Math.sin(yaw) * targetSpeed;
      }

      // Clamp non-finite velocity safeguard.
      if (!Number.isFinite(vS) || !Number.isFinite(vU)) {
        vS = targetSpeed;
        vU = 0;
      }

      const rawNextS = (buf.s[i] as number) + vS * safeDt;
      writeNormalizedTileS(buf.ts0, buf.s, i, buf.ts0[i] as number, rawNextS, tilesAround0);
      nextTs0 = buf.ts0[i] as number;
      nextS = buf.s[i] as number;
      nextU = (buf.u[i] as number) + vU * safeDt;
      if (nextU < -maxU) {
        nextU = -maxU;
        vU = Math.abs(vU);
      } else if (nextU > maxU) {
        nextU = maxU;
        vU = -Math.abs(vU);
      }
      speedMag = Math.sqrt(vS * vS + vU * vU);
    }

    // Query terrain ground height (staggered 1-in-3 ticks for calm creatures or when displaced > 1 m).
    const cacheGroundH = groundCache.groundH;
    const cacheLastS = groundCache.lastSampleS;
    const cacheLastU = groundCache.lastSampleU;
    const cacheHas = groundCache.hasGround;
    let gH = cacheGroundH[i] as number;
    const needGround =
      !cacheHas[i] ||
      desiredBehavior === FAUNA_BEHAVIOR_ID.flee ||
      (i + tickSeq) % 3 === 0 ||
      Math.abs(relS - (cacheLastS[i] as number)) + Math.abs(relU - (cacheLastU[i] as number)) > 1.2;

    if (needGround) {
      if (ground) {
        const sampled = ground.heightAt(nextTs0, nextS, nextU);
        gH = Number.isFinite(sampled) ? sampled : gH;
      } else {
        const bh = herds.count > 0 ? (herds.baseH[herdIdx] as number) : 0;
        gH = Number.isFinite(bh) ? bh : 0;
      }
      cacheGroundH[i] = gH;
      cacheLastS[i] = relS;
      cacheLastU[i] = relU;
      cacheHas[i] = 1;
    }

    const waterRefM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
    // Vertical conformance strictly honoring habitat body-plan invariants.
    let nextH = Number.isFinite(buf.h[i] as number) ? (buf.h[i] as number) : waterRefM;
    let vH = buf.velH[i] as number;
    if (sp.bodyPlan === 'grazer' || sp.bodyPlan === 'construct') {
      const targetH = Math.max(gH, waterRefM);
      vH = (targetH - nextH) / Math.max(dtS, 1e-3);
      nextH = targetH;
    } else if (sp.bodyPlan === 'burrower') {
      const duckOffset =
        desiredBehavior === FAUNA_BEHAVIOR_ID.burrow
          ? -Math.min(0.45, sp.shoulderHeightM * 0.6)
          : 0;
      const targetH = Math.max(gH, waterRefM) + duckOffset;
      nextH = nextH + (targetH - nextH) * Math.min(1, dtS * 8);
      vH = (nextH - (buf.h[i] as number)) / Math.max(dtS, 1e-3);
    } else if (sp.bodyPlan === 'shoaler') {
      const seaFloor = gH;
      const minH = seaFloor + 0.15;
      const maxWaterH = waterRefM - 0.1;
      const bob = Math.sin((buf.gaitPhase[i] as number) * 0.5) * 0.35;
      const targetH =
        minH < maxWaterH ? Math.max(minH, Math.min(maxWaterH, minH + 0.8 + bob)) : maxWaterH;
      nextH = Math.min(waterRefM - 0.05, nextH + (targetH - nextH) * Math.min(1, dtS * 5));
      vH = (nextH - (buf.h[i] as number)) / Math.max(dtS, 1e-3);
    } else {
      // 'glider': enforce >= 15 m AGL above dry terrain or coastal sea surface.
      const surfRef = Math.max(gH, waterRefM);
      const cruiseAlt = 22 + ((buf.seed[i] as number) & 31);
      const targetH = surfRef + cruiseAlt + Math.sin((tickSeq + i) * 0.04) * 1.5;
      nextH = nextH + (targetH - nextH) * Math.min(1, dtS * 2.5);
      if (nextH - surfRef < 15.05) nextH = surfRef + 15.05;
      vH = (nextH - (buf.h[i] as number)) / Math.max(dtS, 1e-3);
    }

    const yaw = Math.atan2(vU, vS);
    const stride = Math.max(0.8, sp.bodyLengthM * 1.2);
    const nextGait = floorMod(
      (buf.gaitPhase[i] as number) + (speedMag / stride) * TWO_PI * dtS * invHalfPI * 0.45,
      TWO_PI,
    );

    buf.u[i] = nextU;
    buf.h[i] = nextH;
    buf.velS[i] = vS;
    buf.velU[i] = vU;
    buf.velH[i] = Number.isFinite(vH) ? vH : 0;
    buf.yawRad[i] = Number.isFinite(yaw) ? yaw : 0;
    buf.gaitPhase[i] = Number.isFinite(nextGait) ? nextGait : 0;
    buf.behaviorId[i] = desiredBehavior;
  }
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
  );
}
