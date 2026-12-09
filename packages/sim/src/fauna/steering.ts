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
  let x = a;
  if (x >= Math.PI) x -= TWO_PI * Math.floor((x + Math.PI) / TWO_PI);
  else if (x < -Math.PI) x += TWO_PI * Math.ceil((-x - Math.PI) / TWO_PI);
  return x;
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
  if (
    !(ts0Arr instanceof Float64Array) ||
    !(sArr instanceof Float32Array) ||
    !Number.isInteger(idx) ||
    idx < 0 ||
    idx >= ts0Arr.length ||
    idx >= sArr.length
  ) {
    return;
  }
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
  if (!cache || !(cache.hasGround instanceof Uint8Array)) return;
  cache.hasGround.fill(0);
}

function safeGroundHeight(
  ground: Ground,
  ts0: number,
  s: number,
  u: number,
  fallback: number,
): number {
  try {
    const sampled = ground.heightAt(ts0, s, u);
    return Number.isFinite(sampled) ? sampled : fallback;
  } catch {
    return fallback;
  }
}

function safeHypot2(a: number, b: number): number {
  const sq = a * a + b * b;
  if (Number.isFinite(sq) && sq > 0) return Math.sqrt(sq);
  return Math.hypot(a, b);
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
  const hCount = Math.min(
    Number.isFinite(herds.count) ? Math.trunc(herds.count) : 0,
    herds.anchorTs0.length,
    herds.anchorS.length,
    herds.anchorU.length,
    herds.headingRad.length,
    herds.speciesId.length,
    herds.fleeTimerS.length,
  );
  const boundU = Math.max(0, halfWidthM - 8);
  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const timer = herds.fleeTimerS[hIdx] as number;
    if (Number.isFinite(timer) && timer > 0) {
      herds.fleeTimerS[hIdx] = Math.max(0, timer - dtS);
    } else if (!Number.isFinite(timer)) {
      herds.fleeTimerS[hIdx] = 0;
    }
    const sp = catalog.species[herds.speciesId[hIdx] as number];
    if (!sp) continue;
    const cruise =
      Number.isFinite(sp.cruiseSpeedMps) && sp.cruiseSpeedMps >= 0 ? sp.cruiseSpeedMps : 0;
    const driftSpeed = cruise * 0.12;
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
    const curU = herds.anchorU[hIdx] as number;
    const nextU = (Number.isFinite(curU) ? curU : 0) + Math.sin(hd) * driftSpeed * dtS;
    if (!Number.isFinite(nextU)) {
      herds.anchorU[hIdx] = 0;
    } else if (nextU < -boundU || nextU > boundU) {
      herds.headingRad[hIdx] = wrapAnglePi(-hd);
      herds.anchorU[hIdx] = Math.max(-boundU, Math.min(boundU, nextU));
    } else {
      herds.anchorU[hIdx] = nextU;
    }
  }
}

function computeSteeringForcesTs(
  n: number,
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  catalog: FaunaCatalog,
  playerPos: Readonly<RingPos>,
  playerSpeedMps: number,
  sunDotUp: number,
  circumferenceM: number,
  tickSeq: number,
): void {
  gridHead.fill(-1);

  for (let i = 0; i < n; i++) {
    tmpPos.ts0 = buf.ts0[i] as number;
    tmpPos.s = buf.s[i] as number;
    tmpPos.u = buf.u[i] as number;
    tmpPos.h = buf.h[i] as number;
    const rawDs = deltaPosS(playerPos, tmpPos, circumferenceM);
    const rawDu = tmpPos.u - playerPos.u;
    const ds = Number.isFinite(rawDs) ? rawDs : 0;
    const du = Number.isFinite(rawDu) ? rawDu : 0;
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
  const safeHerdCount = Math.min(
    Number.isFinite(herds.count) ? Math.trunc(herds.count) : 0,
    herds.anchorTs0.length,
    herds.anchorS.length,
    herds.anchorU.length,
    herds.fleeTimerS.length,
  );

  for (let i = 0; i < n; i++) {
    const spId = buf.speciesId[i] as number;
    const sp = catalog.species[spId] as FaunaSpecies | undefined;
    if (!sp) {
      scratchBehavior[i] = SKIP_BEHAVIOR_SENTINEL;
      continue;
    }

    const herdIdx = buf.herdIndex[i] as number;
    const hasValidHerd = herdIdx >= 0 && herdIdx < safeHerdCount;
    const relS = scratchRelS[i] as number;
    const relU = scratchRelU[i] as number;
    const distSqPlayer = relS * relS + relU * relU;
    const distPlayer =
      distSqPlayer > 1e-6
        ? Number.isFinite(distSqPlayer)
          ? Math.sqrt(distSqPlayer)
          : Math.hypot(relS, relU)
        : 0.001;

    const cgx = Math.floor((relS + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const cgy = Math.floor((relU + 400) * BUCKET_INV_SIZE) & GRID_MASK;
    const bodyLen = Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0 ? sp.bodyLengthM : 1;
    const cruiseSpd =
      Number.isFinite(sp.cruiseSpeedMps) && sp.cruiseSpeedMps >= 0 ? sp.cruiseSpeedMps : 0;
    const sepRadius = Math.max(2.0, bodyLen * 2.4);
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

    let homeS = 0;
    let homeU = 0;
    if (hasValidHerd) {
      anchorTmpPos.ts0 = herds.anchorTs0[herdIdx] as number;
      anchorTmpPos.s = herds.anchorS[herdIdx] as number;
      anchorTmpPos.u = herds.anchorU[herdIdx] as number;
      tmpPos.ts0 = buf.ts0[i] as number;
      tmpPos.s = buf.s[i] as number;
      tmpPos.u = buf.u[i] as number;
      const rawHomeS = deltaPosS(tmpPos, anchorTmpPos, circumferenceM);
      const rawHomeU = anchorTmpPos.u - tmpPos.u;
      homeS = Number.isFinite(rawHomeS) ? rawHomeS : 0;
      homeU = Number.isFinite(rawHomeU) ? rawHomeU : 0;
    }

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

    const herdAlertTimer = hasValidHerd ? (herds.fleeTimerS[herdIdx] as number) : 0;
    const alertRadiusM = fastPlayer ? 55 : 26;
    const startled =
      herdAlertTimer > 0 || (distPlayer < alertRadiusM && (fastPlayer || playerSpeedMps > 2.2));

    let desiredBehavior = FAUNA_BEHAVIOR_ID.roam;
    let targetSpeed = cruiseSpd;

    if (sp.bodyPlan === 'construct') {
      desiredBehavior =
        distPlayer < 22 && calmPlayer ? FAUNA_BEHAVIOR_ID.curious : FAUNA_BEHAVIOR_ID.patrol;
      targetSpeed = cruiseSpd * (desiredBehavior === FAUNA_BEHAVIOR_ID.curious ? 0.35 : 1.0);
      if (desiredBehavior === FAUNA_BEHAVIOR_ID.curious) {
        steerS -= (relS / distPlayer) * 0.4;
        steerU -= (relU / distPlayer) * 0.4;
      }
    } else if (startled) {
      if (sp.bodyPlan === 'burrower') {
        desiredBehavior = FAUNA_BEHAVIOR_ID.burrow;
        targetSpeed = cruiseSpd * 0.15;
      } else {
        desiredBehavior = FAUNA_BEHAVIOR_ID.flee;
        targetSpeed = cruiseSpd * 1.48;
        const fleeDirS = relS / distPlayer;
        const fleeDirU = relU / distPlayer;
        steerS += fleeDirS * targetSpeed * 1.8;
        steerU += fleeDirU * targetSpeed * 1.8;
      }
    } else if (roosting) {
      desiredBehavior = FAUNA_BEHAVIOR_ID.roost;
      targetSpeed = cruiseSpd * 0.12;
    } else if (calmPlayer && distPlayer < 30 && distPlayer > 6) {
      desiredBehavior = FAUNA_BEHAVIOR_ID.curious;
      targetSpeed = cruiseSpd * 0.3;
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

    scratchSteerS[i] = Number.isFinite(steerS) ? steerS : 0;
    scratchSteerU[i] = Number.isFinite(steerU) ? steerU : 0;
    scratchTargetSpd[i] = Number.isFinite(targetSpeed) ? targetSpeed : 0;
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
  if (
    !buf ||
    !herds ||
    !catalog ||
    !Array.isArray(catalog.species) ||
    !playerPos ||
    !groundCache ||
    !Number.isFinite(playerPos.ts0) ||
    !Number.isFinite(playerPos.s) ||
    !Number.isFinite(playerPos.u) ||
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0
  ) {
    return;
  }

  const n = Math.min(
    Number.isFinite(buf.count) ? Math.trunc(buf.count) : 0,
    FAUNA_MAX_CREATURES,
    buf.ts0.length,
    buf.s.length,
    buf.u.length,
    buf.h.length,
    buf.velS.length,
    buf.velU.length,
    buf.velH.length,
    buf.yawRad.length,
    buf.gaitPhase.length,
    buf.speciesId.length,
    buf.behaviorId.length,
    buf.herdIndex.length,
    buf.seed.length,
    groundCache.groundH.length,
    groundCache.lastSampleS.length,
    groundCache.lastSampleU.length,
    groundCache.hasGround.length,
  );
  if (n <= 0) return;

  const safePlayerSpeed =
    Number.isFinite(playerSpeedMps) && playerSpeedMps >= 0 ? playerSpeedMps : 0;
  const safeSunDotUp = Number.isFinite(sunDotUp) ? sunDotUp : 1;
  const safeWaterLevelM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
  const safeHalfWidthM = Number.isFinite(halfWidthM) && halfWidthM > 0 ? halfWidthM : 16;
  const safeTickSeq = Number.isFinite(tickSeq) ? Math.trunc(tickSeq) : 0;

  advanceHerdsInPlace(herds, catalog, safeHalfWidthM, tilesAround0, dtS);

  const invHalfPI = 1 / TWO_PI;
  const maxU = Math.max(8, safeHalfWidthM - 4);

  const kernel = useWasm && n === buf.count ? getFaunaSteeringWasmKernel() : null;
  let usedWasm = false;
  if (kernel) {
    try {
      usedWasm = kernel.run(
        buf,
        herds,
        catalog,
        playerPos.ts0,
        playerPos.s,
        playerPos.u,
        safePlayerSpeed,
        safeSunDotUp,
        circumferenceM,
        tilesAround0,
        maxU,
        dtS,
        safeTickSeq,
      );
    } catch {
      usedWasm = false;
    }
  }

  if (!usedWasm) {
    computeSteeringForcesTs(
      n,
      buf,
      herds,
      catalog,
      playerPos,
      safePlayerSpeed,
      safeSunDotUp,
      circumferenceM,
      safeTickSeq,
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

    const herdIdx = buf.herdIndex[i] as number;
    const relS = relSArr[i] as number;
    const relU = relUArr[i] as number;

    let vS: number;
    let vU: number;
    let nextTs0: number;
    let nextS: number;
    let nextU: number;
    let speedMag: number;

    if (integratedInWasm) {
      vS = steerSArr[i] as number;
      vU = steerUArr[i] as number;
      speedMag = targetSpdArr[i] as number;
      nextTs0 = wTs0[i] as number;
      nextS = wS[i] as number;
      nextU = wU[i] as number;
      if (!Number.isFinite(vS) || !Number.isFinite(vU)) {
        vS = 0;
        vU = 0;
      }
      if (!Number.isFinite(speedMag)) speedMag = safeHypot2(vS, vU);
      if (!Number.isFinite(nextTs0) || !Number.isFinite(nextS)) {
        nextTs0 = 0;
        nextS = 0;
      }
      if (!Number.isFinite(nextU)) nextU = 0;
      buf.ts0[i] = nextTs0;
      buf.s[i] = nextS;
    } else {
      const steerS = steerSArr[i] as number;
      const steerU = steerUArr[i] as number;
      const targetSpeed = targetSpdArr[i] as number;

      // Smooth steering acceleration toward desired velocity.
      const prevVS = Number.isFinite(buf.velS[i] as number) ? (buf.velS[i] as number) : 0;
      const prevVU = Number.isFinite(buf.velU[i] as number) ? (buf.velU[i] as number) : 0;
      vS = prevVS + steerS * dtS * 2.4;
      vU = prevVU + steerU * dtS * 2.4;
      const curSpd = safeHypot2(vS, vU);
      if (Number.isFinite(curSpd) && curSpd > 1e-4) {
        const blendSpd = curSpd + (targetSpeed - curSpd) * Math.min(1, dtS * 3.5);
        const scale = blendSpd / curSpd;
        vS *= scale;
        vU *= scale;
      } else {
        const rawYaw = buf.yawRad[i] as number;
        const yaw = Number.isFinite(rawYaw) ? rawYaw : 0;
        vS = Math.cos(yaw) * targetSpeed;
        vU = Math.sin(yaw) * targetSpeed;
      }

      // Clamp non-finite velocity safeguard.
      if (!Number.isFinite(vS) || !Number.isFinite(vU)) {
        vS = Number.isFinite(targetSpeed) ? targetSpeed : 0;
        vU = 0;
      }

      const rawNextS = (buf.s[i] as number) + vS * dtS;
      writeNormalizedTileS(buf.ts0, buf.s, i, buf.ts0[i] as number, rawNextS, tilesAround0);
      nextTs0 = buf.ts0[i] as number;
      nextS = buf.s[i] as number;
      const prevU = Number.isFinite(buf.u[i] as number) ? (buf.u[i] as number) : 0;
      nextU = prevU + vU * dtS;
      if (!Number.isFinite(nextU)) {
        nextU = 0;
      } else if (nextU < -maxU) {
        nextU = -maxU;
        vU = Math.abs(vU);
      } else if (nextU > maxU) {
        nextU = maxU;
        vU = -Math.abs(vU);
      }
      speedMag = safeHypot2(vS, vU);
    }

    // Query terrain ground height (staggered 1-in-3 ticks for calm creatures or when displaced > 1 m).
    const cacheGroundH = groundCache.groundH;
    const cacheLastS = groundCache.lastSampleS;
    const cacheLastU = groundCache.lastSampleU;
    const cacheHas = groundCache.hasGround;
    const rawCachedGH = cacheGroundH[i] as number;
    let gH = Number.isFinite(rawCachedGH) ? rawCachedGH : safeWaterLevelM;
    const needGround =
      !cacheHas[i] ||
      desiredBehavior === FAUNA_BEHAVIOR_ID.flee ||
      (i + safeTickSeq) % 3 === 0 ||
      Math.abs(relS - (cacheLastS[i] as number)) + Math.abs(relU - (cacheLastU[i] as number)) > 1.2;

    if (needGround) {
      if (ground) {
        gH = safeGroundHeight(ground, nextTs0, nextS, nextU, gH);
      } else if (herdIdx >= 0 && herdIdx < herds.baseH.length) {
        const bh = herds.baseH[herdIdx] as number;
        if (Number.isFinite(bh)) gH = bh;
      }
      cacheGroundH[i] = gH;
      cacheLastS[i] = Number.isFinite(relS) ? relS : 0;
      cacheLastU[i] = Number.isFinite(relU) ? relU : 0;
      cacheHas[i] = 1;
    }

    // Vertical conformance strictly honoring habitat body-plan invariants.
    const prevH = Number.isFinite(buf.h[i] as number) ? (buf.h[i] as number) : gH;
    let nextH = prevH;
    let vH = Number.isFinite(buf.velH[i] as number) ? (buf.velH[i] as number) : 0;
    if (sp.bodyPlan === 'grazer' || sp.bodyPlan === 'construct') {
      const targetH = Math.max(gH, safeWaterLevelM);
      vH = (targetH - nextH) / Math.max(dtS, 1e-3);
      nextH = targetH;
    } else if (sp.bodyPlan === 'burrower') {
      const shoulderH =
        Number.isFinite(sp.shoulderHeightM) && sp.shoulderHeightM > 0 ? sp.shoulderHeightM : 0.5;
      const duckOffset =
        desiredBehavior === FAUNA_BEHAVIOR_ID.burrow ? -Math.min(0.45, shoulderH * 0.6) : 0;
      const targetH = Math.max(gH, safeWaterLevelM) + duckOffset;
      nextH = nextH + (targetH - nextH) * Math.min(1, dtS * 8);
      vH = (nextH - prevH) / Math.max(dtS, 1e-3);
    } else if (sp.bodyPlan === 'shoaler') {
      const seaFloor = gH;
      const minH = seaFloor + 0.15;
      const maxWaterH = safeWaterLevelM - 0.1;
      const gait = Number.isFinite(buf.gaitPhase[i] as number) ? (buf.gaitPhase[i] as number) : 0;
      const bob = Math.sin(gait * 0.5) * 0.35;
      const targetH =
        minH < maxWaterH ? Math.max(minH, Math.min(maxWaterH, minH + 0.8 + bob)) : maxWaterH;
      nextH = Math.min(safeWaterLevelM - 0.05, nextH + (targetH - nextH) * Math.min(1, dtS * 5));
      vH = (nextH - prevH) / Math.max(dtS, 1e-3);
    } else {
      // 'glider': enforce >= 15 m AGL above dry terrain or coastal sea surface.
      const surfRef = Math.max(gH, safeWaterLevelM);
      const cruiseAlt = 22 + ((buf.seed[i] as number) & 31);
      const targetH = surfRef + cruiseAlt + Math.sin((safeTickSeq + i) * 0.04) * 1.5;
      nextH = nextH + (targetH - nextH) * Math.min(1, dtS * 2.5);
      if (nextH - surfRef < 15.05) nextH = surfRef + 15.05;
      vH = (nextH - prevH) / Math.max(dtS, 1e-3);
    }

    const yaw = Math.atan2(vU, vS);
    const bodyLen = Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0 ? sp.bodyLengthM : 1;
    const stride = Math.max(0.8, bodyLen * 1.2);
    const prevGait = Number.isFinite(buf.gaitPhase[i] as number) ? (buf.gaitPhase[i] as number) : 0;
    const nextGait = floorMod(
      prevGait + (speedMag / stride) * TWO_PI * dtS * invHalfPI * 0.45,
      TWO_PI,
    );

    buf.u[i] = Number.isFinite(nextU) ? nextU : 0;
    buf.h[i] = Number.isFinite(nextH) ? nextH : safeWaterLevelM;
    buf.velS[i] = Number.isFinite(vS) ? vS : 0;
    buf.velU[i] = Number.isFinite(vU) ? vU : 0;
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
