// Zero-import synchronous WASM kernel wrapper for `sim/fauna` flocking, steering,
// staggered ground-cache compaction, vertical conformance, yaw, and gait phase
// (`packages/sim/src/fauna/steering.ts`). Keeps creature & ground-cache SoA resident
// across steady ticks while isolating per-world state cleanly (`wasm-residency.ts`).
import type { Ground } from '@arcward/core';
import type { FaunaCatalog } from '@arcward/worldgen';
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
  decodeBase64,
  encodeActivityCycle,
  encodeBodyPlan,
  MAX_CREATURES,
  MAX_HERDS,
  MAX_SPECIES,
} from './layout.ts';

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
      return null;
    }
    const bytes = decodeBase64(FAUNA_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod, {});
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
      herdAnchorTs0,
      herdAnchorS,
      herdAnchorU,
      herdFleeTimer,
      herdBaseH,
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

    let cachedInHerds: ActiveHerdBuffer | null = null;
    let cachedInHCount = -1;
    let inHerdTs0: Float64Array = herdAnchorTs0;
    let inHerdS: Float32Array = herdAnchorS;
    let inHerdU: Float64Array = herdAnchorU;
    let inHerdFlee: Float32Array = herdFleeTimer;
    let inHerdBaseH: Float32Array = herdBaseH;

    let cachedHerdWasmRef: Float64Array | null = null;
    let cachedHerdWasmHCount = -1;
    let hwTs0: Float64Array = herdAnchorTs0;
    let hwS: Float32Array = herdAnchorS;
    let hwU: Float64Array = herdAnchorU;
    let hwFlee: Float32Array = herdFleeTimer;

    function ensureHerdInputViews(herds: ActiveHerdBuffer, hCount: number): void {
      if (herds === cachedInHerds && hCount === cachedInHCount) return;
      cachedInHerds = herds;
      cachedInHCount = hCount;
      if (hCount === MAX_HERDS) {
        inHerdTs0 = herds.anchorTs0;
        inHerdS = herds.anchorS;
        inHerdU = herds.anchorU;
        inHerdFlee = herds.fleeTimerS;
        inHerdBaseH = herds.baseH;
      } else {
        inHerdTs0 = herds.anchorTs0.subarray(0, hCount);
        inHerdS = herds.anchorS.subarray(0, hCount);
        inHerdU = herds.anchorU.subarray(0, hCount);
        inHerdFlee = herds.fleeTimerS.subarray(0, hCount);
        inHerdBaseH = herds.baseH.subarray(0, hCount);
      }
    }

    function ensureResidentHerdWasmViews(res: FaunaWasmResidency, hCount: number): void {
      const srcTs0 = res.residentHerdTs0;
      if (!srcTs0 || !res.residentHerdS || !res.residentHerdU || !res.residentHerdFlee) return;
      if (srcTs0 === cachedHerdWasmRef && hCount === cachedHerdWasmHCount) return;
      cachedHerdWasmRef = srcTs0;
      cachedHerdWasmHCount = hCount;
      if (hCount === MAX_HERDS) {
        hwTs0 = srcTs0;
        hwS = res.residentHerdS;
        hwU = res.residentHerdU;
        hwFlee = res.residentHerdFlee;
      } else {
        hwTs0 = srcTs0.subarray(0, hCount);
        hwS = res.residentHerdS.subarray(0, hCount);
        hwU = res.residentHerdU.subarray(0, hCount);
        hwFlee = res.residentHerdFlee.subarray(0, hCount);
      }
    }

    // Pre-cached subarray views for `n < MAX_CREATURES` (zero steady-state allocations).
    let cachedSliceN = MAX_CREATURES;
    let slTs0 = bufTs0;
    let slS = bufS;
    let slU = bufU;
    let slH = bufH;
    let slVelS = bufVelS;
    let slVelU = bufVelU;
    let slVelH = bufVelH;
    let slYaw = bufYawRad;
    let slGait = bufGaitPhase;
    let slBeh = outBehavior;
    let slGroundH = cacheGroundH;
    let slLastS = cacheLastS;
    let slLastU = cacheLastU;
    let slHas = cacheHas;

    function ensureSliceViews(n: number): void {
      if (n === cachedSliceN) return;
      cachedSliceN = n;
      if (n === MAX_CREATURES) {
        slTs0 = bufTs0;
        slS = bufS;
        slU = bufU;
        slH = bufH;
        slVelS = bufVelS;
        slVelU = bufVelU;
        slVelH = bufVelH;
        slYaw = bufYawRad;
        slGait = bufGaitPhase;
        slBeh = outBehavior;
        slGroundH = cacheGroundH;
        slLastS = cacheLastS;
        slLastU = cacheLastU;
        slHas = cacheHas;
      } else {
        slTs0 = bufTs0.subarray(0, n);
        slS = bufS.subarray(0, n);
        slU = bufU.subarray(0, n);
        slH = bufH.subarray(0, n);
        slVelS = bufVelS.subarray(0, n);
        slVelU = bufVelU.subarray(0, n);
        slVelH = bufVelH.subarray(0, n);
        slYaw = bufYawRad.subarray(0, n);
        slGait = bufGaitPhase.subarray(0, n);
        slBeh = outBehavior.subarray(0, n);
        slGroundH = cacheGroundH.subarray(0, n);
        slLastS = cacheLastS.subarray(0, n);
        slLastU = cacheLastU.subarray(0, n);
        slHas = cacheHas.subarray(0, n);
      }
    }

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
      ensureSliceViews(residentN);
      residentCache.groundH.set(slGroundH);
      residentCache.lastSampleS.set(slLastS);
      residentCache.lastSampleU.set(slLastU);
      residentCache.hasGround.set(slHas);
    };

    const flushResidentCreatures = (): void => {
      if (!residentBuf || residentN <= 0) return;
      ensureSliceViews(residentN);
      residentBuf.ts0.set(slTs0);
      residentBuf.s.set(slS);
      residentBuf.u.set(slU);
      residentBuf.h.set(slH);
      residentBuf.velS.set(slVelS);
      residentBuf.velU.set(slVelU);
      residentBuf.velH.set(slVelH);
      residentBuf.yawRad.set(slYaw);
      residentBuf.gaitPhase.set(slGait);
      residentBuf.behaviorId.set(slBeh);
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

    registerFaunaWasmEvictor(evictResident);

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
          n <= 0 ||
          n > MAX_CREATURES ||
          hCount <= 0 ||
          hCount > MAX_HERDS ||
          spLen <= 0 ||
          spLen > MAX_SPECIES ||
          !Number.isFinite(playerTs0) ||
          !Number.isFinite(playerS) ||
          !Number.isFinite(playerU) ||
          !Number.isFinite(playerSpeedMps) ||
          !Number.isFinite(sunDotUp) ||
          !Number.isFinite(circumferenceM) ||
          circumferenceM <= 0 ||
          !Number.isFinite(tilesAround0) ||
          tilesAround0 <= 0 ||
          !Number.isFinite(maxU) ||
          !Number.isFinite(safeDt) ||
          safeDt <= 0 ||
          !Number.isFinite(dtS) ||
          dtS <= 0
        ) {
          return false;
        }

        if (catalog !== lastCatalog || spLen !== lastSpeciesCount) {
          lastCatalog = catalog;
          lastSpeciesCount = spLen;
          lastCatalogValid = true;
          for (let s = 0; s < spLen; s++) {
            const sp = catalog.species[s];
            if (!sp) {
              lastCatalogValid = false;
              break;
            }
            spCruise[s] = Number.isFinite(sp.cruiseSpeedMps) ? sp.cruiseSpeedMps : 0;
            spBodyLen[s] =
              Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0 ? sp.bodyLengthM : 1;
            spShoulderH[s] = sp.shoulderHeightM;
            spBodyPlan[s] = encodeBodyPlan(sp.bodyPlan);
            spActivity[s] = encodeActivityCycle(sp.activityCycle);
          }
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

        if (herds.anchorTs0.length === MAX_HERDS) {
          ensureHerdInputViews(herds, hCount);
          if (resOwner?.herdsInWasm && resOwner.residentHerdTs0 !== null) {
            ensureResidentHerdWasmViews(resOwner, hCount);
            herdAnchorTs0.set(hwTs0);
            herdAnchorS.set(hwS);
            herdAnchorU.set(hwU);
            herdFleeTimer.set(hwFlee);
          } else {
            herdAnchorTs0.set(inHerdTs0);
            herdAnchorS.set(inHerdS);
            herdAnchorU.set(inHerdU);
            herdFleeTimer.set(inHerdFlee);
          }
          if (!reuseHerdBase) {
            herdBaseH.set(inHerdBaseH);
          }
        } else {
          for (let h = 0; h < hCount; h++) {
            herdAnchorTs0[h] = herds.anchorTs0[h] ?? 0;
            herdAnchorS[h] = herds.anchorS[h] ?? 0;
            herdAnchorU[h] = herds.anchorU[h] ?? 0;
            herdFleeTimer[h] = herds.fleeTimerS[h] ?? 0;
            herdBaseH[h] = herds.baseH[h] ?? 0;
          }
        }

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

          if (ground && dirtyCount > 0) {
            for (let k = 0; k < dirtyCount; k++) {
              const idx = dirtyGroundIdx[k] as number;
              const sampled = ground.heightAt(
                bufTs0[idx] as number,
                bufS[idx] as number,
                bufU[idx] as number,
              );
              if (Number.isFinite(sampled)) {
                cacheGroundH[idx] = sampled;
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
            ensureSliceViews(n);
            buf.ts0.set(slTs0);
            buf.s.set(slS);
            buf.u.set(slU);
            buf.h.set(slH);
            buf.velS.set(slVelS);
            buf.velU.set(slVelU);
            buf.velH.set(slVelH);
            buf.yawRad.set(slYaw);
            buf.gaitPhase.set(slGait);
            buf.behaviorId.set(slBeh);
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
              groundCache.groundH.set(slGroundH);
              groundCache.lastSampleS.set(slLastS);
              groundCache.lastSampleU.set(slLastU);
              groundCache.hasGround.set(slHas);
            }
          }
        } else {
          copyNonStandardOut(memViews, buf, groundCache, n);
        }
        return true;
      },
    };
  } catch {
    return null;
  }
}

let cachedKernel: FaunaSteeringWasmKernel | null | undefined;
let wasmDisabledForTest = false;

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
  if (cachedKernel === undefined) {
    cachedKernel = initFaunaKernel();
  }
  return cachedKernel;
}
