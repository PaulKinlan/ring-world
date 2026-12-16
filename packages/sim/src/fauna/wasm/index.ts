// Zero-import synchronous WASM kernel wrapper for `sim/fauna` flocking, steering,
// staggered ground-cache compaction, vertical conformance, yaw, and gait phase
// (`packages/sim/src/fauna/steering.ts`). Keeps creature & ground-cache SoA resident
// across steady ticks while isolating per-world state cleanly (`wasm-residency.ts`).
import type { Ground } from '@arcward/core';
import type { FaunaCatalog } from '@arcward/worldgen';
import { clearGroundSlopeRange, sampleTerrestrialGroundSlopeInto } from '../ground-slope.ts';
import type { FaunaGroundCache } from '../steering.ts';
import type { ActiveHerdBuffer, FaunaCreatureBuffer } from '../types.ts';
import {
  evictAllFaunaWasmResidency,
  type FaunaWasmResidency,
  flushFaunaCreaturesIfResident,
  flushFaunaGroundCacheIfResident,
  registerFaunaWasmEvictor,
} from '../wasm-residency.ts';
import { FAUNA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  copyNonStandardIn,
  copyNonStandardOut,
  createFaunaKernelMemViews,
  createFaunaSliceViews,
  createFaunaWasmIdleController,
  createHerdInputSyncHelper,
  decodeBase64,
  FAUNA_STEERING_WASM_IDLE_MS,
  hasValidFaunaStepArgs,
  MAX_CREATURES,
  MAX_SPECIES,
  syncFaunaSpeciesMetadata,
  updateFaunaSliceViews,
} from './layout.ts';

export { FAUNA_STEERING_WASM_IDLE_MS };

export interface FaunaSteeringWasmKernel {
  readonly speciesCountLimit: number;
  readonly relS: Float32Array;
  readonly relU: Float32Array;
  readonly outTs0: Float64Array;
  readonly outS: Float32Array;
  readonly outU: Float64Array;
  readonly outBehavior: Uint8Array;
  stepFull(
    buf: FaunaCreatureBuffer,
    herds: ActiveHerdBuffer,
    catalog: FaunaCatalog,
    playerTs0: number,
    playerS: number,
    playerU: number,
    playerSpeedMps: number,
    sunDotUp: number,
    waterLevelM: number,
    circumferenceM: number,
    tilesAround0: number,
    maxU: number,
    safeDt: number,
    dtS: number,
    tickSeq: number,
    ground: Ground | null,
    groundCache: FaunaGroundCache,
    residency?: FaunaWasmResidency | null,
  ): boolean;
}

function initFaunaKernel(): FaunaSteeringWasmKernel | null {
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    if (cachedModule === undefined) {
      const bytes = decodeBase64(FAUNA_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes as unknown as BufferSource);
    }
    if (cachedModule === null) return null;
    const inst = new WebAssembly.Instance(cachedModule, {});
    const exports = inst.exports as {
      mem: WebAssembly.Memory;
      steer: (
        n: number,
        herdCount: number,
        speciesCount: number,
        playerTs0: number,
        playerS: number,
        playerU: number,
        playerSpeedMps: number,
        sunDotUp: number,
        circumferenceM: number,
        tilesAround0: number,
        maxU: number,
        dtS: number,
        tickSeq: number,
        hasGroundProvider: number,
      ) => number;
      post: (
        n: number,
        speciesCount: number,
        waterLevelM: number,
        dtS: number,
        tickSeq: number,
      ) => void;
    };

    const memViews = createFaunaKernelMemViews(exports.mem.buffer);
    const {
      relS,
      relU,
      bufTs0,
      bufS,
      bufU,
      bufH,
      bufVelS,
      bufVelU,
      bufVelH,
      bufYawRad,
      bufGaitPhase,
      bufSpeciesId,
      bufHerdIdx,
      bufSeed,
      outBehavior,
      cacheGroundH,
      cacheLastS,
      cacheLastU,
      cacheHas,
      dirtyGroundIdx,
      spCruise,
      spBodyLen,
      spShoulderH,
      spBodyPlan,
      spActivity,
    } = memViews;

    let lastCatalog: FaunaCatalog | null = null;
    let lastSpeciesCount = 0;
    let lastCatalogValid = false;

    // Pre-cached input subarray views for `(buf, groundCache, n)` when `n < MAX_CREATURES`.
    let cachedInBuf: FaunaCreatureBuffer | null = null;
    let cachedInCache: FaunaGroundCache | null = null;
    let cachedInN = -1;
    let inTs0: Float64Array = bufTs0;
    let inS: Float32Array = bufS;
    let inU: Float64Array = bufU;
    let inH: Float32Array = bufH;
    let inVelS: Float32Array = bufVelS;
    let inVelU: Float32Array = bufVelU;
    let inVelH: Float32Array = bufVelH;
    let inYaw: Float32Array = bufYawRad;
    let inGait: Float32Array = bufGaitPhase;
    let inSpId: Uint16Array = bufSpeciesId;
    let inHerdIdx: Uint16Array = bufHerdIdx;
    let inSeed: Uint32Array = bufSeed;
    let inBeh: Uint8Array = outBehavior;
    let inGroundH: Float32Array = cacheGroundH;
    let inLastS: Float32Array = cacheLastS;
    let inLastU: Float32Array = cacheLastU;
    let inHas: Uint8Array = cacheHas;

    function ensureInputViews(
      buf: FaunaCreatureBuffer,
      groundCache: FaunaGroundCache,
      n: number,
    ): void {
      if (buf === cachedInBuf && groundCache === cachedInCache && n === cachedInN) return;
      cachedInBuf = buf;
      cachedInCache = groundCache;
      cachedInN = n;
      if (n === MAX_CREATURES) {
        inTs0 = buf.ts0;
        inS = buf.s;
        inU = buf.u;
        inH = buf.h;
        inVelS = buf.velS;
        inVelU = buf.velU;
        inVelH = buf.velH;
        inYaw = buf.yawRad;
        inGait = buf.gaitPhase;
        inSpId = buf.speciesId;
        inHerdIdx = buf.herdIndex;
        inSeed = buf.seed;
        inBeh = buf.behaviorId;
        inGroundH = groundCache.groundH;
        inLastS = groundCache.lastSampleS;
        inLastU = groundCache.lastSampleU;
        inHas = groundCache.hasGround;
      } else {
        inTs0 = buf.ts0.subarray(0, n);
        inS = buf.s.subarray(0, n);
        inU = buf.u.subarray(0, n);
        inH = buf.h.subarray(0, n);
        inVelS = buf.velS.subarray(0, n);
        inVelU = buf.velU.subarray(0, n);
        inVelH = buf.velH.subarray(0, n);
        inYaw = buf.yawRad.subarray(0, n);
        inGait = buf.gaitPhase.subarray(0, n);
        inSpId = buf.speciesId.subarray(0, n);
        inHerdIdx = buf.herdIndex.subarray(0, n);
        inSeed = buf.seed.subarray(0, n);
        inBeh = buf.behaviorId.subarray(0, n);
        inGroundH = groundCache.groundH.subarray(0, n);
        inLastS = groundCache.lastSampleS.subarray(0, n);
        inLastU = groundCache.lastSampleU.subarray(0, n);
        inHas = groundCache.hasGround.subarray(0, n);
      }
    }

    const syncHerdsIn = createHerdInputSyncHelper(memViews);

    // Pre-cached subarray views for `n < MAX_CREATURES` (zero steady-state allocations).
    const sl = createFaunaSliceViews(memViews);

    let residentOwner: FaunaWasmResidency | null = null;
    let residentBuf: FaunaCreatureBuffer | null = null;
    let residentCache: FaunaGroundCache | null = null;
    let residentHerds: ActiveHerdBuffer | null = null;
    let residentN = 0;
    let residentHCount = 0;
    let residentBufGen = -1;
    let residentCacheGen = -1;
    let residentHerdGen = -1;

    const flushResidentCache = (): void => {
      if (!residentCache || residentN <= 0) return;
      updateFaunaSliceViews(sl, memViews, residentN);
      residentCache.groundH.set(sl.groundH);
      residentCache.lastSampleS.set(sl.lastSampleS);
      residentCache.lastSampleU.set(sl.lastSampleU);
      residentCache.hasGround.set(sl.hasGround);
    };

    const flushResidentCreatures = (): void => {
      if (!residentBuf || residentN <= 0) return;
      updateFaunaSliceViews(sl, memViews, residentN);
      residentBuf.ts0.set(sl.ts0);
      residentBuf.s.set(sl.s);
      residentBuf.u.set(sl.u);
      residentBuf.h.set(sl.h);
      residentBuf.velS.set(sl.velS);
      residentBuf.velU.set(sl.velU);
      residentBuf.velH.set(sl.velH);
      residentBuf.yawRad.set(sl.yawRad);
      residentBuf.gaitPhase.set(sl.gaitPhase);
      residentBuf.behaviorId.set(sl.behaviorId);
    };

    function evictResident(): void {
      if (residentOwner) {
        flushFaunaCreaturesIfResident(residentOwner);
        flushFaunaGroundCacheIfResident(residentOwner);
      }
      residentOwner = null;
      residentBuf = null;
      residentCache = null;
      residentHerds = null;
      residentN = 0;
      residentHCount = 0;
      residentBufGen = -1;
      residentCacheGen = -1;
      residentHerdGen = -1;
    }

    cachedMemBytes = exports.mem.buffer.byteLength;
    activeCreatureEvictor = evictResident;
    if (!creatureEvictorRegistered) {
      creatureEvictorRegistered = true;
      registerFaunaWasmEvictor(() => {
        activeCreatureEvictor?.();
      });
    }

    return {
      speciesCountLimit: MAX_SPECIES,
      relS,
      relU,
      outTs0: bufTs0,
      outS: bufS,
      outU: bufU,
      outBehavior,
      stepFull(
        buf,
        herds,
        catalog,
        playerTs0,
        playerS,
        playerU,
        playerSpeedMps,
        sunDotUp,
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
      ) {
        const n = buf.count;
        const hCount = herds.count;
        const spLen = catalog.species.length;
        if (
          !hasValidFaunaStepArgs(
            n,
            hCount,
            spLen,
            playerTs0,
            playerS,
            playerU,
            playerSpeedMps,
            sunDotUp,
            circumferenceM,
            tilesAround0,
            maxU,
            safeDt,
            dtS,
          )
        ) {
          return false;
        }

        if (catalog !== lastCatalog || spLen !== lastSpeciesCount) {
          lastCatalog = catalog;
          lastSpeciesCount = spLen;
          lastCatalogValid = syncFaunaSpeciesMetadata(
            catalog,
            spLen,
            spCruise,
            spBodyLen,
            spShoulderH,
            spBodyPlan,
            spActivity,
          );
        }
        if (!lastCatalogValid) return false;

        const standardBuf =
          buf.ts0.length === MAX_CREATURES && groundCache.groundH.length === MAX_CREATURES;
        const resOwner = residency ?? null;
        const canResident = resOwner !== null && standardBuf;
        if (residentOwner !== null && residentOwner !== resOwner) {
          evictResident();
        } else if (!canResident && residentOwner !== null) {
          evictResident();
        }

        const sameSlot =
          resOwner !== null &&
          standardBuf &&
          residentOwner === resOwner &&
          residentBuf === buf &&
          residentCache === groundCache &&
          residentN === n;
        const reuseBufIn = sameSlot && resOwner.bufGen === residentBufGen;
        const reuseCacheIn = sameSlot && resOwner.cacheGen === residentCacheGen;

        if (!standardBuf) {
          copyNonStandardIn(memViews, buf, herds, groundCache, n, hCount);
        } else if (!reuseBufIn || !reuseCacheIn) {
          ensureInputViews(buf, groundCache, n);
          if (!reuseBufIn) {
            bufTs0.set(inTs0);
            bufS.set(inS);
            bufU.set(inU);
            bufH.set(inH);
            bufVelS.set(inVelS);
            bufVelU.set(inVelU);
            bufVelH.set(inVelH);
            bufYawRad.set(inYaw);
            bufGaitPhase.set(inGait);
            bufSpeciesId.set(inSpId);
            bufHerdIdx.set(inHerdIdx);
            bufSeed.set(inSeed);
            outBehavior.set(inBeh);
          }
          if (!reuseCacheIn) {
            cacheGroundH.set(inGroundH);
            cacheLastS.set(inLastS);
            cacheLastU.set(inLastU);
            cacheHas.set(inHas);
          }
        }

        const reuseHerdBase =
          sameSlot &&
          residentHerds === herds &&
          residentHCount === hCount &&
          resOwner.herdGen === residentHerdGen;

        syncHerdsIn(herds, hCount, resOwner, reuseHerdBase);

        try {
          const dirtyCount = exports.steer(
            n,
            hCount,
            spLen,
            playerTs0,
            playerS,
            playerU,
            playerSpeedMps,
            sunDotUp,
            circumferenceM,
            tilesAround0,
            maxU,
            safeDt,
            tickSeq | 0,
            ground ? 1 : 0,
          );

          const bufSlopeS = buf.groundSlopeS;
          const bufSlopeU = buf.groundSlopeU;
          const sampleSlopes =
            bufSlopeS !== undefined &&
            bufSlopeU !== undefined &&
            bufSlopeS.length >= n &&
            bufSlopeU.length >= n;
          if (!ground) {
            if (sampleSlopes) clearGroundSlopeRange(buf, n);
          } else if (dirtyCount > 0) {
            const waterRefM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
            for (let k = 0; k < dirtyCount; k++) {
              const idx = dirtyGroundIdx[k] as number;
              const ts0 = bufTs0[idx] as number;
              const s = bufS[idx] as number;
              const u = bufU[idx] as number;
              const sampled = ground.heightAt(ts0, s, u);
              if (Number.isFinite(sampled)) {
                cacheGroundH[idx] = sampled;
              }
              if (sampleSlopes) {
                const spPlanCode = spBodyPlan[bufSpeciesId[idx] as number] ?? 2;
                if (spPlanCode === 0 || spPlanCode === 1 || spPlanCode === 4) {
                  sampleTerrestrialGroundSlopeInto(
                    ground,
                    ts0,
                    s,
                    u,
                    sampled,
                    waterRefM,
                    tilesAround0,
                    maxU,
                    bufSlopeS,
                    bufSlopeU,
                    idx,
                  );
                } else {
                  bufSlopeS[idx] = 0;
                  bufSlopeU[idx] = 0;
                }
              }
            }
          }

          exports.post(n, spLen, waterLevelM, dtS, tickSeq | 0);
        } catch {
          evictResident();
          return false;
        }

        if (standardBuf) {
          if (resOwner?.deferFlush) {
            residentOwner = resOwner;
            residentBuf = buf;
            residentCache = groundCache;
            residentHerds = herds;
            residentN = n;
            residentHCount = hCount;
            residentBufGen = resOwner.bufGen;
            residentCacheGen = resOwner.cacheGen;
            residentHerdGen = resOwner.herdGen;
            resOwner.creaturesInWasm = true;
            resOwner.flushCreaturesFromWasm = flushResidentCreatures;
            resOwner.cacheInWasm = true;
            resOwner.flushCacheFromWasm = flushResidentCache;
          } else {
            updateFaunaSliceViews(sl, memViews, n);
            buf.ts0.set(sl.ts0);
            buf.s.set(sl.s);
            buf.u.set(sl.u);
            buf.h.set(sl.h);
            buf.velS.set(sl.velS);
            buf.velU.set(sl.velU);
            buf.velH.set(sl.velH);
            buf.yawRad.set(sl.yawRad);
            buf.gaitPhase.set(sl.gaitPhase);
            buf.behaviorId.set(sl.behaviorId);
            if (resOwner !== null) {
              residentOwner = resOwner;
              residentBuf = buf;
              residentCache = groundCache;
              residentHerds = herds;
              residentN = n;
              residentHCount = hCount;
              residentBufGen = resOwner.bufGen;
              residentCacheGen = resOwner.cacheGen;
              residentHerdGen = resOwner.herdGen;
              resOwner.creaturesInWasm = false;
              resOwner.flushCreaturesFromWasm = null;
              resOwner.cacheInWasm = true;
              resOwner.flushCacheFromWasm = flushResidentCache;
            } else {
              groundCache.groundH.set(sl.groundH);
              groundCache.lastSampleS.set(sl.lastSampleS);
              groundCache.lastSampleU.set(sl.lastSampleU);
              groundCache.hasGround.set(sl.hasGround);
            }
          }
        } else {
          copyNonStandardOut(memViews, buf, groundCache, n);
        }
        return true;
      },
    };
  } catch {
    if (cachedModule === undefined) cachedModule = null;
    cachedMemBytes = 0;
    return null;
  }
}

let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: FaunaSteeringWasmKernel | null = null;
let cachedMemBytes = 0;
let wasmDisabledForTest = false;
let activeCreatureEvictor: (() => void) | null = null;
let creatureEvictorRegistered = false;
const faunaIdle = createFaunaWasmIdleController(
  disposeFaunaSteeringWasmInstance,
  FAUNA_STEERING_WASM_IDLE_MS,
);

/** Releases live fauna steering WASM linear memory while retaining Module (flushing residency). */
export function disposeFaunaSteeringWasmInstance(): void {
  faunaIdle.clear();
  const evict = activeCreatureEvictor;
  activeCreatureEvictor = null;
  evict?.();
  cachedKernel = null;
  cachedMemBytes = 0;
}

/** Returns current live WASM linear memory bytes held by fauna steering (`0` idle or TS fallback). */
export function getFaunaSteeringWasmMemoryBytes(): number {
  return cachedKernel ? cachedMemBytes : 0;
}

/** Clears both live instance and cached compiled Module (for cold-boot tests). */
export function resetFaunaSteeringWasmCacheForTest(): void {
  disposeFaunaSteeringWasmInstance();
  cachedModule = undefined;
}

/** Test hook to force pure-TS fallback without modifying module state. */
export function setFaunaWasmDisabledForTest(disabled: boolean): void {
  if (disabled) {
    evictAllFaunaWasmResidency();
  }
  wasmDisabledForTest = disabled;
}

/** Returns the synchronous WASM steering kernel when supported cleanly by the host runtime. */
export function getFaunaSteeringWasmKernel(): FaunaSteeringWasmKernel | null {
  if (wasmDisabledForTest) return null;
  if (cachedKernel) {
    faunaIdle.touch();
    return cachedKernel;
  }
  if (cachedModule === null) return null;
  cachedKernel = initFaunaKernel();
  if (cachedKernel) faunaIdle.arm();
  return cachedKernel;
}
