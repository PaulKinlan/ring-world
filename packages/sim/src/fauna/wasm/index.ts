// Zero-import synchronous WASM kernel wrapper for `sim/fauna` flocking, steering,
// staggered ground-cache compaction, vertical conformance, yaw, and gait phase
// (`packages/sim/src/fauna/steering.ts`). Falls back cleanly to pure TS on runtimes
// without synchronous `WebAssembly.Module` compilation (`workerd`).
import type { Ground } from '@arcward/core';
import type { FaunaCatalog, FaunaSpecies } from '@arcward/worldgen';
import type { FaunaGroundCache } from '../steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from '../types.ts';
import { FAUNA_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_CREATURES = FAUNA_MAX_CREATURES; // 192
const MAX_HERDS = FAUNA_MAX_ACTIVE_HERDS; // 72
const MAX_SPECIES = 64;

const OFF_REL_S = 1024;
const OFF_REL_U = 1792;
const OFF_BUF_TS0 = 2560;
const OFF_BUF_S = 4096;
const OFF_BUF_U = 4864;
const OFF_BUF_VEL_S = 6400;
const OFF_BUF_VEL_U = 7168;
const OFF_BUF_SPECIES_ID = 7936;
const OFF_BUF_HERD_IDX = 8320;
const OFF_BUF_SEED = 8704;
const OFF_HERD_ANCHOR_TS0 = 9472;
const OFF_HERD_ANCHOR_S = 10048;
const OFF_HERD_ANCHOR_U = 10368;
const OFF_HERD_FLEE_TIMER = 10944;
const OFF_SP_CRUISE = 11264;
const OFF_SP_BODY_LEN = 11776;
const OFF_SP_BODY_PLAN = 12288;
const OFF_SP_ACTIVITY = 12352;
const OFF_OUT_BEHAVIOR = 17024;
const OFF_BUF_H = 17216;
const OFF_BUF_VEL_H = 17984;
const OFF_BUF_YAW_RAD = 18752;
const OFF_BUF_GAIT_PHASE = 19520;
const OFF_CACHE_GROUND_H = 20288;
const OFF_CACHE_LAST_S = 21056;
const OFF_CACHE_LAST_U = 21824;
const OFF_CACHE_HAS = 22592;
const OFF_DIRTY_GROUND_IDX = 22784;
const OFF_HERD_BASE_H = 23168;
const OFF_SP_SHOULDER_H = 23456;

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

/** Pure-TS `atob`/`Buffer`-free Base64 decoder safe in browsers, Workers, Node, and workerd. */
function decodeBase64(b64: string): Uint8Array {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61 /* '=' */) end--;
  const out = new Uint8Array((end * 3) >> 2);
  let p = 0;
  for (let i = 0; i < end; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = i + 1 < end ? (B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0) : 0;
    const c = i + 2 < end ? (B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0) : 0;
    const d = i + 3 < end ? (B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0) : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < end) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < end) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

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
  ): boolean;
}

function encodeBodyPlan(plan: FaunaSpecies['bodyPlan']): number {
  switch (plan) {
    case 'grazer':
      return 0;
    case 'burrower':
      return 1;
    case 'shoaler':
      return 2;
    case 'glider':
      return 3;
    case 'construct':
      return 4;
  }
}

function encodeActivityCycle(cycle: FaunaSpecies['activityCycle']): number {
  if (cycle === 'diurnal') return 0;
  if (cycle === 'nocturnal') return 1;
  return 2;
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

    const mem = exports.mem.buffer;
    const relS = new Float32Array(mem, OFF_REL_S, MAX_CREATURES);
    const relU = new Float32Array(mem, OFF_REL_U, MAX_CREATURES);
    const bufTs0 = new Float64Array(mem, OFF_BUF_TS0, MAX_CREATURES);
    const bufS = new Float32Array(mem, OFF_BUF_S, MAX_CREATURES);
    const bufU = new Float64Array(mem, OFF_BUF_U, MAX_CREATURES);
    const bufVelS = new Float32Array(mem, OFF_BUF_VEL_S, MAX_CREATURES);
    const bufVelU = new Float32Array(mem, OFF_BUF_VEL_U, MAX_CREATURES);
    const bufSpeciesId = new Uint16Array(mem, OFF_BUF_SPECIES_ID, MAX_CREATURES);
    const bufHerdIdx = new Uint16Array(mem, OFF_BUF_HERD_IDX, MAX_CREATURES);
    const bufSeed = new Uint32Array(mem, OFF_BUF_SEED, MAX_CREATURES);

    const herdAnchorTs0 = new Float64Array(mem, OFF_HERD_ANCHOR_TS0, MAX_HERDS);
    const herdAnchorS = new Float32Array(mem, OFF_HERD_ANCHOR_S, MAX_HERDS);
    const herdAnchorU = new Float64Array(mem, OFF_HERD_ANCHOR_U, MAX_HERDS);
    const herdFleeTimer = new Float32Array(mem, OFF_HERD_FLEE_TIMER, MAX_HERDS);
    const herdBaseH = new Float32Array(mem, OFF_HERD_BASE_H, MAX_HERDS);

    const spCruise = new Float64Array(mem, OFF_SP_CRUISE, MAX_SPECIES);
    const spBodyLen = new Float64Array(mem, OFF_SP_BODY_LEN, MAX_SPECIES);
    const spShoulderH = new Float64Array(mem, OFF_SP_SHOULDER_H, MAX_SPECIES);
    const spBodyPlan = new Uint8Array(mem, OFF_SP_BODY_PLAN, MAX_SPECIES);
    const spActivity = new Uint8Array(mem, OFF_SP_ACTIVITY, MAX_SPECIES);

    const outBehavior = new Uint8Array(mem, OFF_OUT_BEHAVIOR, MAX_CREATURES);

    const bufH = new Float32Array(mem, OFF_BUF_H, MAX_CREATURES);
    const bufVelH = new Float32Array(mem, OFF_BUF_VEL_H, MAX_CREATURES);
    const bufYawRad = new Float32Array(mem, OFF_BUF_YAW_RAD, MAX_CREATURES);
    const bufGaitPhase = new Float32Array(mem, OFF_BUF_GAIT_PHASE, MAX_CREATURES);
    const cacheGroundH = new Float32Array(mem, OFF_CACHE_GROUND_H, MAX_CREATURES);
    const cacheLastS = new Float32Array(mem, OFF_CACHE_LAST_S, MAX_CREATURES);
    const cacheLastU = new Float32Array(mem, OFF_CACHE_LAST_U, MAX_CREATURES);
    const cacheHas = new Uint8Array(mem, OFF_CACHE_HAS, MAX_CREATURES);
    const dirtyGroundIdx = new Uint16Array(mem, OFF_DIRTY_GROUND_IDX, MAX_CREATURES);

    let lastCatalog: FaunaCatalog | null = null;
    let lastSpeciesCount = 0;
    let lastCatalogValid = false;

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
        if (standardBuf) {
          bufTs0.set(buf.ts0);
          bufS.set(buf.s);
          bufU.set(buf.u);
          bufH.set(buf.h);
          bufVelS.set(buf.velS);
          bufVelU.set(buf.velU);
          bufVelH.set(buf.velH);
          bufYawRad.set(buf.yawRad);
          bufGaitPhase.set(buf.gaitPhase);
          bufSpeciesId.set(buf.speciesId);
          bufHerdIdx.set(buf.herdIndex);
          bufSeed.set(buf.seed);
          outBehavior.set(buf.behaviorId);
          cacheGroundH.set(groundCache.groundH);
          cacheLastS.set(groundCache.lastSampleS);
          cacheLastU.set(groundCache.lastSampleU);
          cacheHas.set(groundCache.hasGround);
        } else {
          for (let i = 0; i < n; i++) {
            const hi = buf.herdIndex[i] ?? 0;
            bufTs0[i] = buf.ts0[i] ?? 0;
            bufS[i] = buf.s[i] ?? 0;
            bufU[i] = buf.u[i] ?? 0;
            bufH[i] = buf.h[i] ?? 0;
            bufVelS[i] = buf.velS[i] ?? 0;
            bufVelU[i] = buf.velU[i] ?? 0;
            bufVelH[i] = buf.velH[i] ?? 0;
            bufYawRad[i] = buf.yawRad[i] ?? 0;
            bufGaitPhase[i] = buf.gaitPhase[i] ?? 0;
            bufSpeciesId[i] = buf.speciesId[i] ?? 0;
            bufHerdIdx[i] = hi >= 0 && hi < hCount ? hi : 0;
            bufSeed[i] = buf.seed[i] ?? 0;
            outBehavior[i] = buf.behaviorId[i] ?? 0;
            cacheGroundH[i] = groundCache.groundH[i] ?? 0;
            cacheLastS[i] = groundCache.lastSampleS[i] ?? 0;
            cacheLastU[i] = groundCache.lastSampleU[i] ?? 0;
            cacheHas[i] = groundCache.hasGround[i] ?? 0;
          }
        }

        if (herds.anchorTs0.length === MAX_HERDS) {
          herdAnchorTs0.set(herds.anchorTs0);
          herdAnchorS.set(herds.anchorS);
          herdAnchorU.set(herds.anchorU);
          herdFleeTimer.set(herds.fleeTimerS);
          herdBaseH.set(herds.baseH);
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
          return false;
        }

        if (standardBuf) {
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
          groundCache.groundH.set(slGroundH);
          groundCache.lastSampleS.set(slLastS);
          groundCache.lastSampleU.set(slLastU);
          groundCache.hasGround.set(slHas);
        } else {
          for (let i = 0; i < n; i++) {
            buf.ts0[i] = bufTs0[i] as number;
            buf.s[i] = bufS[i] as number;
            buf.u[i] = bufU[i] as number;
            buf.h[i] = bufH[i] as number;
            buf.velS[i] = bufVelS[i] as number;
            buf.velU[i] = bufVelU[i] as number;
            buf.velH[i] = bufVelH[i] as number;
            buf.yawRad[i] = bufYawRad[i] as number;
            buf.gaitPhase[i] = bufGaitPhase[i] as number;
            buf.behaviorId[i] = outBehavior[i] as number;
            groundCache.groundH[i] = cacheGroundH[i] as number;
            groundCache.lastSampleS[i] = cacheLastS[i] as number;
            groundCache.lastSampleU[i] = cacheLastU[i] as number;
            groundCache.hasGround[i] = cacheHas[i] as number;
          }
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
