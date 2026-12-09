// Zero-import synchronous WASM kernel wrapper for `sim/fauna` flocking & steering
// (`packages/sim/src/fauna/steering.ts`). Falls back cleanly to pure TS on runtimes
// without synchronous `WebAssembly.Module` compilation (`workerd`).
import type { FaunaCatalog, FaunaSpecies } from '@arcward/worldgen';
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
const OFF_OUT_STEER_S = 12416;
const OFF_OUT_STEER_U = 13952;
const OFF_OUT_TARGET_SPD = 15488;
const OFF_OUT_BEHAVIOR = 17024;

function decodeBase64(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = tbl.indexOf(clean[i] ?? 'A');
    const b = tbl.indexOf(clean[i + 1] ?? 'A');
    const c = i + 2 < clean.length ? tbl.indexOf(clean[i + 2] ?? 'A') : 0;
    const d = i + 3 < clean.length ? tbl.indexOf(clean[i + 3] ?? 'A') : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < clean.length) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < clean.length) out[p++] = ((c & 3) << 6) | d;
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
  readonly outSteerS: Float64Array;
  readonly outSteerU: Float64Array;
  readonly outTargetSpd: Float64Array;
  readonly outBehavior: Uint8Array;
  run(
    buf: FaunaCreatureBuffer,
    herds: ActiveHerdBuffer,
    catalog: FaunaCatalog,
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
    const bytes = decodeBase64(FAUNA_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as {
      memory: WebAssembly.Memory;
      stepFaunaSteering: (
        n: number,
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
      ) => void;
    };

    const mem = exports.memory.buffer;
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

    const spCruise = new Float64Array(mem, OFF_SP_CRUISE, MAX_SPECIES);
    const spBodyLen = new Float64Array(mem, OFF_SP_BODY_LEN, MAX_SPECIES);
    const spBodyPlan = new Uint8Array(mem, OFF_SP_BODY_PLAN, MAX_SPECIES);
    const spActivity = new Uint8Array(mem, OFF_SP_ACTIVITY, MAX_SPECIES);

    const outSteerS = new Float64Array(mem, OFF_OUT_STEER_S, MAX_CREATURES);
    const outSteerU = new Float64Array(mem, OFF_OUT_STEER_U, MAX_CREATURES);
    const outTargetSpd = new Float64Array(mem, OFF_OUT_TARGET_SPD, MAX_CREATURES);
    const outBehavior = new Uint8Array(mem, OFF_OUT_BEHAVIOR, MAX_CREATURES);

    let lastCatalog: FaunaCatalog | null = null;
    let lastSpeciesCount = 0;

    return {
      speciesCountLimit: MAX_SPECIES,
      relS,
      relU,
      outTs0: bufTs0,
      outS: bufS,
      outU: bufU,
      outSteerS,
      outSteerU,
      outTargetSpd,
      outBehavior,
      run(
        buf,
        herds,
        catalog,
        playerTs0,
        playerS,
        playerU,
        playerSpeedMps,
        sunDotUp,
        circumferenceM,
        tilesAround0,
        maxU,
        dtS,
        tickSeq,
      ) {
        if (!buf || !herds || !catalog || !Array.isArray(catalog.species)) {
          return false;
        }
        const n = buf.count;
        const hCount = herds.count;
        const spLen = catalog.species.length;
        if (
          !Number.isInteger(n) ||
          n <= 0 ||
          n > MAX_CREATURES ||
          !Number.isInteger(hCount) ||
          hCount < 0 ||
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
          !Number.isFinite(dtS) ||
          dtS <= 0 ||
          buf.ts0.length < n ||
          buf.s.length < n ||
          buf.u.length < n ||
          buf.velS.length < n ||
          buf.velU.length < n ||
          buf.speciesId.length < n ||
          buf.herdIndex.length < n ||
          buf.seed.length < n ||
          herds.anchorTs0.length < hCount ||
          herds.anchorS.length < hCount ||
          herds.anchorU.length < hCount ||
          herds.fleeTimerS.length < hCount
        ) {
          return false;
        }

        if (catalog !== lastCatalog || spLen !== lastSpeciesCount) {
          lastCatalog = catalog;
          lastSpeciesCount = spLen;
          for (let s = 0; s < spLen; s++) {
            const sp = catalog.species[s];
            if (!sp) {
              spCruise[s] = 0;
              spBodyLen[s] = 1;
              spBodyPlan[s] = 0;
              spActivity[s] = 2;
              continue;
            }
            spCruise[s] =
              Number.isFinite(sp.cruiseSpeedMps) && sp.cruiseSpeedMps >= 0 ? sp.cruiseSpeedMps : 0;
            spBodyLen[s] =
              Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0 ? sp.bodyLengthM : 1;
            spBodyPlan[s] = encodeBodyPlan(sp.bodyPlan);
            spActivity[s] = encodeActivityCycle(sp.activityCycle);
          }
        }

        // Copy creature and herd arrays into fixed WASM linear memory (fast native memcpy when all standard-sized).
        const fullCreatureArrays =
          buf.ts0.length === MAX_CREATURES &&
          buf.s.length === MAX_CREATURES &&
          buf.u.length === MAX_CREATURES &&
          buf.velS.length === MAX_CREATURES &&
          buf.velU.length === MAX_CREATURES &&
          buf.speciesId.length === MAX_CREATURES &&
          buf.herdIndex.length === MAX_CREATURES &&
          buf.seed.length === MAX_CREATURES;
        if (fullCreatureArrays) {
          bufTs0.set(buf.ts0);
          bufS.set(buf.s);
          bufU.set(buf.u);
          bufVelS.set(buf.velS);
          bufVelU.set(buf.velU);
          bufSpeciesId.set(buf.speciesId);
          bufSeed.set(buf.seed);
          for (let i = 0; i < n; i++) {
            const hi = buf.herdIndex[i] ?? 0;
            bufHerdIdx[i] = hi < MAX_HERDS ? hi : 0;
          }
        } else {
          for (let i = 0; i < n; i++) {
            const hi = buf.herdIndex[i] ?? 0;
            bufTs0[i] = buf.ts0[i] ?? 0;
            bufS[i] = buf.s[i] ?? 0;
            bufU[i] = buf.u[i] ?? 0;
            bufVelS[i] = buf.velS[i] ?? 0;
            bufVelU[i] = buf.velU[i] ?? 0;
            bufSpeciesId[i] = buf.speciesId[i] ?? 0;
            bufHerdIdx[i] = hi < MAX_HERDS ? hi : 0;
            bufSeed[i] = buf.seed[i] ?? 0;
          }
        }

        const fullHerdArrays =
          herds.anchorTs0.length === MAX_HERDS &&
          herds.anchorS.length === MAX_HERDS &&
          herds.anchorU.length === MAX_HERDS &&
          herds.fleeTimerS.length === MAX_HERDS;
        if (fullHerdArrays) {
          herdAnchorTs0.set(herds.anchorTs0);
          herdAnchorS.set(herds.anchorS);
          herdAnchorU.set(herds.anchorU);
          herdFleeTimer.set(herds.fleeTimerS);
        } else {
          for (let h = 0; h < hCount; h++) {
            herdAnchorTs0[h] = herds.anchorTs0[h] ?? 0;
            herdAnchorS[h] = herds.anchorS[h] ?? 0;
            herdAnchorU[h] = herds.anchorU[h] ?? 0;
            herdFleeTimer[h] = herds.fleeTimerS[h] ?? 0;
          }
        }

        try {
          exports.stepFaunaSteering(
            n,
            spLen,
            playerTs0,
            playerS,
            playerU,
            playerSpeedMps,
            sunDotUp,
            circumferenceM,
            tilesAround0,
            maxU,
            dtS,
            tickSeq | 0,
          );
          return true;
        } catch {
          return false;
        }
      },
    };
  } catch {
    return null;
  }
}

let cachedKernel: FaunaSteeringWasmKernel | null | undefined;

/** Returns the synchronous WASM steering kernel when supported cleanly by the host runtime. */
export function getFaunaSteeringWasmKernel(): FaunaSteeringWasmKernel | null {
  if (cachedKernel === undefined) {
    cachedKernel = initFaunaKernel();
  }
  return cachedKernel;
}
