// Memory offsets and encoding helpers shared by `packages/sim/src/fauna/herd-wasm/runtime.ts`.
import type { FaunaSpecies } from '@arcward/worldgen';
import { FAUNA_MAX_ACTIVE_HERDS } from '../types.ts';

export const MAX_HERDS = FAUNA_MAX_ACTIVE_HERDS; // 72
export const MAX_SPECIES = 64;
export const MAX_UNIQUE_CELLS = MAX_HERDS * 4; // 288

export const OFF_HERD_ANCHOR_TS0 = 0;
export const OFF_HERD_ANCHOR_S = 576;
export const OFF_HERD_ANCHOR_U = 864;
export const OFF_HERD_HEADING = 1440;
export const OFF_HERD_FLEE_TIMER = 1728;
export const OFF_HERD_BECKON_TIMER = 2016;
export const OFF_HERD_SPECIES_ID = 2304;
export const OFF_HERD_SEED = 2464;
export const OFF_SP_CRUISE = 2816;
export const OFF_SP_SEASON_PEAK = 3328;
export const OFF_SP_PREF_TEMP = 3840;
export const OFF_SP_PREF_MOIST = 4352;
export const OFF_SP_SEED_ANGLE = 4864;
export const OFF_SP_BODY_PLAN = 5376;
export const OFF_SP_ACTIVITY = 5440;
export const OFF_SP_ECO_SLOT = 5504;
export const OFF_UNIQUE_CELL_ID = 5632;
export const OFF_HERD_NBR_U_IDX = 6784;
export const OFF_HERD_GUILD_Q16 = 7360;
export const OFF_ECO_CELL_TOTAL_BIO = 8704;
export const OFF_ECO_CELL_DMG_Q16 = 11008;
export const OFF_PARAMS = 11776;

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

/** Pure-TS `atob`/`Buffer`-free Base64 decoder safe in browsers, Workers, Node, and workerd. */
export function decodeHerdWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61 /* '=' */) end--;
  if (end <= 0) return new Uint8Array(0);
  const out = new Uint8Array((end * 3) >> 2);
  let p = 0;
  for (let i = 0; i < end; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i) & 127] ?? -1;
    const c1 = i + 1 < end ? (B64_LUT[b64.charCodeAt(i + 1) & 127] ?? -1) : 0;
    const c2 = i + 2 < end ? (B64_LUT[b64.charCodeAt(i + 2) & 127] ?? -1) : 0;
    const c3 = i + 3 < end ? (B64_LUT[b64.charCodeAt(i + 3) & 127] ?? -1) : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return new Uint8Array(0);
    out[p++] = (c0 << 2) | (c1 >> 4);
    if (i + 2 < end) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (i + 3 < end) out[p++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

export function encodeHerdBodyPlan(plan: FaunaSpecies['bodyPlan']): number {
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

export function encodeHerdActivityCycle(cycle: FaunaSpecies['activityCycle']): number {
  if (cycle === 'diurnal') return 0;
  if (cycle === 'nocturnal') return 1;
  if (cycle === 'crepuscular') return 2;
  return 3;
}

export function mixHerdSeedU32(seed: number, salt: number): number {
  let h = (Math.imul(seed ^ salt, 1_597_334_677) + 1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0 || 1;
}
