// Memory offsets and Base64/enum helpers shared by `packages/sim/src/fauna/wasm/index.ts`.
import type { FaunaCatalog, FaunaSpecies } from '@arcward/worldgen';
import type { FaunaGroundCache } from '../steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from '../types.ts';

interface FaunaKernelMemViews {
  readonly relS: Float32Array;
  readonly relU: Float32Array;
  readonly bufTs0: Float64Array;
  readonly bufS: Float32Array;
  readonly bufU: Float64Array;
  readonly bufH: Float32Array;
  readonly bufVelS: Float32Array;
  readonly bufVelU: Float32Array;
  readonly bufVelH: Float32Array;
  readonly bufYawRad: Float32Array;
  readonly bufGaitPhase: Float32Array;
  readonly bufSpeciesId: Uint16Array;
  readonly bufHerdIdx: Uint16Array;
  readonly bufSeed: Uint32Array;
  readonly outBehavior: Uint8Array;
  readonly cacheGroundH: Float32Array;
  readonly cacheLastS: Float32Array;
  readonly cacheLastU: Float32Array;
  readonly cacheHas: Uint8Array;
  readonly dirtyGroundIdx: Uint16Array;
  readonly herdAnchorTs0: Float64Array;
  readonly herdAnchorS: Float32Array;
  readonly herdAnchorU: Float64Array;
  readonly herdFleeTimer: Float32Array;
  readonly herdBaseH: Float32Array;
  readonly spCruise: Float64Array;
  readonly spBodyLen: Float64Array;
  readonly spShoulderH: Float64Array;
  readonly spBodyPlan: Uint8Array;
  readonly spActivity: Uint8Array;
}

export function createFaunaKernelMemViews(mem: ArrayBuffer): FaunaKernelMemViews {
  return {
    relS: new Float32Array(mem, OFF_REL_S, MAX_CREATURES),
    relU: new Float32Array(mem, OFF_REL_U, MAX_CREATURES),
    bufTs0: new Float64Array(mem, OFF_BUF_TS0, MAX_CREATURES),
    bufS: new Float32Array(mem, OFF_BUF_S, MAX_CREATURES),
    bufU: new Float64Array(mem, OFF_BUF_U, MAX_CREATURES),
    bufH: new Float32Array(mem, OFF_BUF_H, MAX_CREATURES),
    bufVelS: new Float32Array(mem, OFF_BUF_VEL_S, MAX_CREATURES),
    bufVelU: new Float32Array(mem, OFF_BUF_VEL_U, MAX_CREATURES),
    bufVelH: new Float32Array(mem, OFF_BUF_VEL_H, MAX_CREATURES),
    bufYawRad: new Float32Array(mem, OFF_BUF_YAW_RAD, MAX_CREATURES),
    bufGaitPhase: new Float32Array(mem, OFF_BUF_GAIT_PHASE, MAX_CREATURES),
    bufSpeciesId: new Uint16Array(mem, OFF_BUF_SPECIES_ID, MAX_CREATURES),
    bufHerdIdx: new Uint16Array(mem, OFF_BUF_HERD_IDX, MAX_CREATURES),
    bufSeed: new Uint32Array(mem, OFF_BUF_SEED, MAX_CREATURES),
    outBehavior: new Uint8Array(mem, OFF_OUT_BEHAVIOR, MAX_CREATURES),
    cacheGroundH: new Float32Array(mem, OFF_CACHE_GROUND_H, MAX_CREATURES),
    cacheLastS: new Float32Array(mem, OFF_CACHE_LAST_S, MAX_CREATURES),
    cacheLastU: new Float32Array(mem, OFF_CACHE_LAST_U, MAX_CREATURES),
    cacheHas: new Uint8Array(mem, OFF_CACHE_HAS, MAX_CREATURES),
    dirtyGroundIdx: new Uint16Array(mem, OFF_DIRTY_GROUND_IDX, MAX_CREATURES),
    herdAnchorTs0: new Float64Array(mem, OFF_HERD_ANCHOR_TS0, MAX_HERDS),
    herdAnchorS: new Float32Array(mem, OFF_HERD_ANCHOR_S, MAX_HERDS),
    herdAnchorU: new Float64Array(mem, OFF_HERD_ANCHOR_U, MAX_HERDS),
    herdFleeTimer: new Float32Array(mem, OFF_HERD_FLEE_TIMER, MAX_HERDS),
    herdBaseH: new Float32Array(mem, OFF_HERD_BASE_H, MAX_HERDS),
    spCruise: new Float64Array(mem, OFF_SP_CRUISE, MAX_SPECIES),
    spBodyLen: new Float64Array(mem, OFF_SP_BODY_LEN, MAX_SPECIES),
    spShoulderH: new Float64Array(mem, OFF_SP_SHOULDER_H, MAX_SPECIES),
    spBodyPlan: new Uint8Array(mem, OFF_SP_BODY_PLAN, MAX_SPECIES),
    spActivity: new Uint8Array(mem, OFF_SP_ACTIVITY, MAX_SPECIES),
  };
}

export function copyNonStandardIn(
  v: FaunaKernelMemViews,
  buf: FaunaCreatureBuffer,
  herds: ActiveHerdBuffer,
  groundCache: FaunaGroundCache,
  n: number,
  hCount: number,
): void {
  for (let i = 0; i < n; i++) {
    const hi = buf.herdIndex[i] ?? 0;
    v.bufTs0[i] = buf.ts0[i] ?? 0;
    v.bufS[i] = buf.s[i] ?? 0;
    v.bufU[i] = buf.u[i] ?? 0;
    v.bufH[i] = buf.h[i] ?? 0;
    v.bufVelS[i] = buf.velS[i] ?? 0;
    v.bufVelU[i] = buf.velU[i] ?? 0;
    v.bufVelH[i] = buf.velH[i] ?? 0;
    v.bufYawRad[i] = buf.yawRad[i] ?? 0;
    v.bufGaitPhase[i] = buf.gaitPhase[i] ?? 0;
    v.bufSpeciesId[i] = buf.speciesId[i] ?? 0;
    v.bufHerdIdx[i] = hi >= 0 && hi < hCount ? hi : 0;
    v.bufSeed[i] = buf.seed[i] ?? 0;
    v.outBehavior[i] = buf.behaviorId[i] ?? 0;
    v.cacheGroundH[i] = groundCache.groundH[i] ?? 0;
    v.cacheLastS[i] = groundCache.lastSampleS[i] ?? 0;
    v.cacheLastU[i] = groundCache.lastSampleU[i] ?? 0;
    v.cacheHas[i] = groundCache.hasGround[i] ?? 0;
  }
  for (let h = 0; h < hCount; h++) {
    v.herdAnchorTs0[h] = herds.anchorTs0[h] ?? 0;
    v.herdAnchorS[h] = herds.anchorS[h] ?? 0;
    v.herdAnchorU[h] = herds.anchorU[h] ?? 0;
    v.herdFleeTimer[h] = herds.fleeTimerS[h] ?? 0;
    v.herdBaseH[h] = herds.baseH[h] ?? 0;
  }
}

export function copyNonStandardOut(
  v: FaunaKernelMemViews,
  buf: FaunaCreatureBuffer,
  groundCache: FaunaGroundCache,
  n: number,
): void {
  for (let i = 0; i < n; i++) {
    buf.ts0[i] = v.bufTs0[i] as number;
    buf.s[i] = v.bufS[i] as number;
    buf.u[i] = v.bufU[i] as number;
    buf.h[i] = v.bufH[i] as number;
    buf.velS[i] = v.bufVelS[i] as number;
    buf.velU[i] = v.bufVelU[i] as number;
    buf.velH[i] = v.bufVelH[i] as number;
    buf.yawRad[i] = v.bufYawRad[i] as number;
    buf.gaitPhase[i] = v.bufGaitPhase[i] as number;
    buf.behaviorId[i] = v.outBehavior[i] as number;
    groundCache.groundH[i] = v.cacheGroundH[i] as number;
    groundCache.lastSampleS[i] = v.cacheLastS[i] as number;
    groundCache.lastSampleU[i] = v.cacheLastU[i] as number;
    groundCache.hasGround[i] = v.cacheHas[i] as number;
  }
}

export const MAX_CREATURES = FAUNA_MAX_CREATURES; // 192
export const MAX_HERDS = FAUNA_MAX_ACTIVE_HERDS; // 72
export const MAX_SPECIES = 64;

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
export function decodeBase64(b64: string): Uint8Array {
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

export function encodeBodyPlan(plan: FaunaSpecies['bodyPlan']): number {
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

import type { FaunaWasmResidency } from '../wasm-residency.ts';

export function createHerdInputSyncHelper(memViews: FaunaKernelMemViews) {
  const { herdAnchorTs0, herdAnchorS, herdAnchorU, herdFleeTimer, herdBaseH } = memViews;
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

  return function syncHerdsIn(
    herds: ActiveHerdBuffer,
    hCount: number,
    resOwner: FaunaWasmResidency | null,
    reuseHerdBase: boolean,
  ): void {
    if (herds.anchorTs0.length === MAX_HERDS) {
      if (herds !== cachedInHerds || hCount !== cachedInHCount) {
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
      if (
        resOwner?.herdsInWasm &&
        resOwner.residentHerdTs0 &&
        resOwner.residentHerdS &&
        resOwner.residentHerdU &&
        resOwner.residentHerdFlee
      ) {
        const srcTs0 = resOwner.residentHerdTs0;
        if (srcTs0 !== cachedHerdWasmRef || hCount !== cachedHerdWasmHCount) {
          cachedHerdWasmRef = srcTs0;
          cachedHerdWasmHCount = hCount;
          if (hCount === MAX_HERDS) {
            hwTs0 = srcTs0;
            hwS = resOwner.residentHerdS;
            hwU = resOwner.residentHerdU;
            hwFlee = resOwner.residentHerdFlee;
          } else {
            hwTs0 = srcTs0.subarray(0, hCount);
            hwS = resOwner.residentHerdS.subarray(0, hCount);
            hwU = resOwner.residentHerdU.subarray(0, hCount);
            hwFlee = resOwner.residentHerdFlee.subarray(0, hCount);
          }
        }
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
      return;
    }
    for (let h = 0; h < hCount; h++) {
      herdAnchorTs0[h] = herds.anchorTs0[h] ?? 0;
      herdAnchorS[h] = herds.anchorS[h] ?? 0;
      herdAnchorU[h] = herds.anchorU[h] ?? 0;
      herdFleeTimer[h] = herds.fleeTimerS[h] ?? 0;
      herdBaseH[h] = herds.baseH[h] ?? 0;
    }
  };
}

export function encodeActivityCycle(cycle: FaunaSpecies['activityCycle']): number {
  if (cycle === 'diurnal') return 0;
  if (cycle === 'nocturnal') return 1;
  return 2;
}

/** Idle duration (ms) before dropping live fauna steering WASM linear memory while retaining Module. */
export const FAUNA_STEERING_WASM_IDLE_MS = 1000;

interface FaunaWasmIdleController {
  arm(): void;
  touch(): void;
  clear(): void;
}

/** Lightweight dirty-flag idle timer controller (`0 Date.now()`, `.unref?.()`, Node & browser safe). */
export function createFaunaWasmIdleController(
  onIdle: () => void,
  idleMs: number,
): FaunaWasmIdleController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let touched = false;
  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    touched = false;
  };
  const arm = (): void => {
    if (typeof setTimeout !== 'function') return;
    touched = false;
    const next = setTimeout(() => {
      timer = null;
      if (touched) {
        arm();
        return;
      }
      onIdle();
    }, idleMs);
    if (typeof next === 'object' && next !== null && 'unref' in next) {
      (next as { unref?: () => void }).unref?.();
    }
    timer = next;
  };
  const touch = (): void => {
    if (timer !== null) {
      touched = true;
      return;
    }
    arm();
  };
  return { arm, touch, clear };
}

/** Validates step arguments before dispatching to the fauna steering WASM kernel. */
export function hasValidFaunaStepArgs(
  n: number,
  hCount: number,
  spLen: number,
  playerTs0: number,
  playerS: number,
  playerU: number,
  playerSpeedMps: number,
  sunDotUp: number,
  circumferenceM: number,
  tilesAround0: number,
  maxU: number,
  safeDt: number,
  dtS: number,
): boolean {
  return !(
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
  );
}

/** Copies species metadata from `catalog` into WASM linear memory, returning validity. */
export function syncFaunaSpeciesMetadata(
  catalog: FaunaCatalog,
  spLen: number,
  spCruise: Float64Array,
  spBodyLen: Float64Array,
  spShoulderH: Float64Array,
  spBodyPlan: Uint8Array,
  spActivity: Uint8Array,
): boolean {
  for (let s = 0; s < spLen; s++) {
    const sp = catalog.species[s];
    if (!sp) return false;
    spCruise[s] = Number.isFinite(sp.cruiseSpeedMps) ? sp.cruiseSpeedMps : 0;
    spBodyLen[s] = Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0 ? sp.bodyLengthM : 1;
    spShoulderH[s] = sp.shoulderHeightM;
    spBodyPlan[s] = encodeBodyPlan(sp.bodyPlan);
    spActivity[s] = encodeActivityCycle(sp.activityCycle);
  }
  return true;
}

export interface FaunaSliceViews {
  cachedN: number;
  ts0: Float64Array;
  s: Float32Array;
  u: Float64Array;
  h: Float32Array;
  velS: Float32Array;
  velU: Float32Array;
  velH: Float32Array;
  yawRad: Float32Array;
  gaitPhase: Float32Array;
  behaviorId: Uint8Array;
  groundH: Float32Array;
  lastSampleS: Float32Array;
  lastSampleU: Float32Array;
  hasGround: Uint8Array;
}

/** Pre-allocated subarray slice views for zero steady-state allocations when `n < MAX_CREATURES`. */
export function createFaunaSliceViews(v: FaunaKernelMemViews): FaunaSliceViews {
  return {
    cachedN: MAX_CREATURES,
    ts0: v.bufTs0,
    s: v.bufS,
    u: v.bufU,
    h: v.bufH,
    velS: v.bufVelS,
    velU: v.bufVelU,
    velH: v.bufVelH,
    yawRad: v.bufYawRad,
    gaitPhase: v.bufGaitPhase,
    behaviorId: v.outBehavior,
    groundH: v.cacheGroundH,
    lastSampleS: v.cacheLastS,
    lastSampleU: v.cacheLastU,
    hasGround: v.cacheHas,
  };
}

/** Updates `sl` views in place when `n` changes. */
export function updateFaunaSliceViews(
  sl: FaunaSliceViews,
  v: FaunaKernelMemViews,
  n: number,
): void {
  if (n === sl.cachedN) return;
  sl.cachedN = n;
  const full = n === MAX_CREATURES;
  sl.ts0 = full ? v.bufTs0 : v.bufTs0.subarray(0, n);
  sl.s = full ? v.bufS : v.bufS.subarray(0, n);
  sl.u = full ? v.bufU : v.bufU.subarray(0, n);
  sl.h = full ? v.bufH : v.bufH.subarray(0, n);
  sl.velS = full ? v.bufVelS : v.bufVelS.subarray(0, n);
  sl.velU = full ? v.bufVelU : v.bufVelU.subarray(0, n);
  sl.velH = full ? v.bufVelH : v.bufVelH.subarray(0, n);
  sl.yawRad = full ? v.bufYawRad : v.bufYawRad.subarray(0, n);
  sl.gaitPhase = full ? v.bufGaitPhase : v.bufGaitPhase.subarray(0, n);
  sl.behaviorId = full ? v.outBehavior : v.outBehavior.subarray(0, n);
  sl.groundH = full ? v.cacheGroundH : v.cacheGroundH.subarray(0, n);
  sl.lastSampleS = full ? v.cacheLastS : v.cacheLastS.subarray(0, n);
  sl.lastSampleU = full ? v.cacheLastU : v.cacheLastU.subarray(0, n);
  sl.hasGround = full ? v.cacheHas : v.cacheHas.subarray(0, n);
}
