// Zero-import WAT/WASM runtime and pure-TS fallback for sim/survival horizon & batch stepping.
import { DEFAULT_SURVIVAL_TUNING } from '../tuning.ts';
import type {
  SurvivalAlertLevel,
  SurvivalState,
  SurvivalStepInputs,
  SurvivalTuning,
} from '../types.ts';
import { SURVIVAL_KERNEL_WASM_B64 } from './bytes.ts';

export const SURVIVAL_WASM_MAX_BATCH = 512;

const ALERT_CODES: readonly SurvivalAlertLevel[] = ['nominal', 'advisory', 'warning', 'critical'];

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array((validLen * 3) >> 2);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

export interface SurvivalKernelExports {
  readonly mem: WebAssembly.Memory;
  computeAlertFromBuf(): number;
  stepSurvivalHorizon(ticks: number, dtS: number): void;
  stepSurvivalBatch(count: number, dtS: number): void;
}

export interface SurvivalWasmRuntime {
  readonly byteLength: number;
  readonly exports: SurvivalKernelExports;
  readonly stF64: Float64Array;
  readonly stI32: Int32Array;
  readonly inF64: Float64Array;
  readonly inI32: Int32Array;
  readonly tuneF64: Float64Array;
  readonly bHydration: Float64Array;
  readonly bNutrition: Float64Array;
  readonly bWarmth: Float64Array;
  readonly bAir: Float64Array;
  readonly bHealth: Float64Array;
  readonly bWetness: Float64Array;
  readonly bTempC: Float64Array;
  readonly bAirDens: Float64Array;
  readonly bAltM: Float64Array;
  readonly bSunVis: Float64Array;
  readonly bBiomeHeat: Float64Array;
  readonly bPrecip: Float64Array;
  readonly bWind: Float64Array;
  readonly bBreach: Float64Array;
  readonly bRawAirDens: Float64Array;
  readonly bInFlags: Int32Array;
  readonly bOutMeta: Uint16Array;
}

let cachedRuntime: SurvivalWasmRuntime | null | undefined;
let forceTsFallback = false;

function initRuntime(): SurvivalWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    const bytes = decodeBase64(SURVIVAL_KERNEL_WASM_B64);
    if (bytes.byteLength === 0) return null;
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as SurvivalKernelExports;
    const buf = exports.mem.buffer;
    return {
      byteLength: bytes.byteLength,
      exports,
      stF64: new Float64Array(buf, 0, 16),
      stI32: new Int32Array(buf, 128, 8),
      inF64: new Float64Array(buf, 160, 16),
      inI32: new Int32Array(buf, 288, 8),
      tuneF64: new Float64Array(buf, 320, 24),
      bHydration: new Float64Array(buf, 1024, SURVIVAL_WASM_MAX_BATCH),
      bNutrition: new Float64Array(buf, 5120, SURVIVAL_WASM_MAX_BATCH),
      bWarmth: new Float64Array(buf, 9216, SURVIVAL_WASM_MAX_BATCH),
      bAir: new Float64Array(buf, 13312, SURVIVAL_WASM_MAX_BATCH),
      bHealth: new Float64Array(buf, 17408, SURVIVAL_WASM_MAX_BATCH),
      bWetness: new Float64Array(buf, 21504, SURVIVAL_WASM_MAX_BATCH),
      bTempC: new Float64Array(buf, 25600, SURVIVAL_WASM_MAX_BATCH),
      bAirDens: new Float64Array(buf, 29696, SURVIVAL_WASM_MAX_BATCH),
      bAltM: new Float64Array(buf, 33792, SURVIVAL_WASM_MAX_BATCH),
      bSunVis: new Float64Array(buf, 37888, SURVIVAL_WASM_MAX_BATCH),
      bBiomeHeat: new Float64Array(buf, 41984, SURVIVAL_WASM_MAX_BATCH),
      bPrecip: new Float64Array(buf, 46080, SURVIVAL_WASM_MAX_BATCH),
      bWind: new Float64Array(buf, 50176, SURVIVAL_WASM_MAX_BATCH),
      bBreach: new Float64Array(buf, 54272, SURVIVAL_WASM_MAX_BATCH),
      bRawAirDens: new Float64Array(buf, 58368, SURVIVAL_WASM_MAX_BATCH),
      bInFlags: new Int32Array(buf, 62464, SURVIVAL_WASM_MAX_BATCH),
      bOutMeta: new Uint16Array(buf, 64512, SURVIVAL_WASM_MAX_BATCH),
    };
  } catch {
    return null;
  }
}

export function setForceSurvivalTsFallback(disabled: boolean): void {
  forceTsFallback = disabled;
}

export function isSurvivalWasmActive(): boolean {
  return getSurvivalWasmRuntime() !== null;
}

export function getSurvivalWasmRuntime(): SurvivalWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initRuntime();
  }
  return cachedRuntime;
}

function writeTuning(dst: Float64Array, tuning: Readonly<SurvivalTuning>): void {
  dst[0] = tuning.comfortTempC;
  dst[1] = tuning.lapseRateCPerM;
  dst[2] = tuning.shadowNightDropC;
  dst[3] = tuning.stalledPlateExtraDropC;
  dst[4] = tuning.wetChillDropC;
  dst[5] = tuning.precipChillDropC;
  dst[6] = tuning.hydrationBaseRatePerS;
  dst[7] = tuning.nutritionBaseRatePerS;
  dst[8] = tuning.desertHeatThresholdC;
  dst[9] = tuning.desertHydrationMultiplier;
  dst[10] = tuning.exertionMultiplier;
  dst[11] = tuning.coldThresholdC;
  dst[12] = tuning.hotThresholdC;
  dst[13] = tuning.hypoxiaDensityThreshold;
  dst[14] = tuning.airRecoveryRatePerS;
  dst[15] = tuning.airDrainMaxRatePerS;
  dst[16] = tuning.warmthShelterRecoveryPerS;
  dst[17] = tuning.safeFallSpeedMps;
  dst[18] = tuning.fallDamagePerMps;
  dst[19] = tuning.criticalHealthDrainPerS;
  dst[20] = tuning.advisoryThreshold;
  dst[21] = tuning.warningThreshold;
  dst[22] = tuning.criticalThreshold;
}

/**
 * Advances `state` cleanly through `ticks` fixed `dtS` steps via WAT/WASM when active.
 * Returns `false` if WASM is disabled/unavailable or arguments are invalid (caller runs TS fallback).
 */
export function runSurvivalHorizonWasm(
  state: SurvivalState,
  inputs: Readonly<SurvivalStepInputs>,
  dtS: number,
  ticks: number,
  tuning: Readonly<SurvivalTuning> = DEFAULT_SURVIVAL_TUNING,
): boolean {
  if (!state || typeof state !== 'object' || !state.active || !inputs || !state.hazards) {
    return false;
  }
  if (!Number.isFinite(ticks) || ticks <= 0) return false;
  const rt = getSurvivalWasmRuntime();
  if (!rt) return false;

  const t = tuning && typeof tuning === 'object' ? tuning : DEFAULT_SURVIVAL_TUNING;
  const n = Math.floor(ticks);
  if (n <= 0) return false;

  const { stF64, stI32, inF64, inI32, tuneF64 } = rt;
  stF64[0] = state.hydration;
  stF64[1] = state.nutrition;
  stF64[2] = state.warmth;
  stF64[3] = state.air;
  stF64[4] = state.health;
  stF64[5] = state.ambientTempC;
  stF64[6] = state.airDensity;
  stF64[7] = state.wetness;
  stF64[8] = state.lastFallSpeedMps;
  stF64[9] = state.lastFallDamage;

  const h = state.hazards;
  stI32[0] = state.active ? 1 : 0;
  stI32[1] = state.sheltered ? 1 : 0;
  stI32[2] = state.pressurized ? 1 : 0;
  stI32[3] = state.needsRespawn ? 1 : 0;
  stI32[4] =
    (h.dehydrated ? 1 : 0) |
    (h.hungry ? 2 : 0) |
    (h.chilled ? 4 : 0) |
    (h.hypoxia ? 8 : 0) |
    (h.overheated ? 16 : 0) |
    (h.fallImpact ? 32 : 0) |
    (h.sheltered ? 64 : 0) |
    (h.incapacitated ? 128 : 0);

  inF64[0] = inputs.altitudeM;
  inF64[1] = inputs.airDensity;
  inF64[2] = inputs.sunVisible;
  inF64[3] = inputs.biomeHeatC;
  inF64[4] = inputs.precipCooling;
  inF64[5] = inputs.windMps;
  inF64[6] = inputs.breachProximity;
  inF64[7] = inputs.landingSpeedMps;
  inF64[8] = inputs.fallDampingFactor;

  inI32[0] = inputs.exerting ? 1 : 0;
  inI32[1] = inputs.inWater ? 1 : 0;
  inI32[2] = inputs.inFreshwater ? 1 : 0;
  inI32[3] = inputs.sheltered ? 1 : 0;
  inI32[4] = inputs.pressurized ? 1 : 0;
  inI32[5] = inputs.stalledPlate ? 1 : 0;
  inI32[6] = inputs.crouchDrink ? 1 : 0;

  writeTuning(tuneF64, t);
  rt.exports.stepSurvivalHorizon(n, dtS);

  state.hydration = stF64[0] ?? state.hydration;
  state.nutrition = stF64[1] ?? state.nutrition;
  state.warmth = stF64[2] ?? state.warmth;
  state.air = stF64[3] ?? state.air;
  state.health = stF64[4] ?? state.health;
  state.ambientTempC = stF64[5] ?? state.ambientTempC;
  state.airDensity = stF64[6] ?? state.airDensity;
  state.wetness = stF64[7] ?? state.wetness;
  state.lastFallSpeedMps = stF64[8] ?? state.lastFallSpeedMps;
  state.lastFallDamage = stF64[9] ?? state.lastFallDamage;
  state.sheltered = (stI32[1] ?? 0) !== 0;
  state.pressurized = (stI32[2] ?? 0) !== 0;
  state.needsRespawn = (stI32[3] ?? 0) !== 0;
  const mask = stI32[4] ?? 0;
  h.dehydrated = (mask & 1) !== 0;
  h.hungry = (mask & 2) !== 0;
  h.chilled = (mask & 4) !== 0;
  h.hypoxia = (mask & 8) !== 0;
  h.overheated = (mask & 16) !== 0;
  h.fallImpact = (mask & 32) !== 0;
  h.sheltered = (mask & 64) !== 0;
  h.incapacitated = (mask & 128) !== 0;
  state.alert = ALERT_CODES[stI32[5] ?? 0] ?? 'critical';
  return true;
}

export interface SurvivalBatchBuffers {
  readonly hydration: Float64Array;
  readonly nutrition: Float64Array;
  readonly warmth: Float64Array;
  readonly air: Float64Array;
  readonly health: Float64Array;
  readonly wetness: Float64Array;
  readonly ambientTempC: Float64Array;
  readonly airDensity: Float64Array;
  readonly altitudeM: Float64Array;
  readonly sunVisible: Float64Array;
  readonly biomeHeatC: Float64Array;
  readonly precipCooling: Float64Array;
  readonly windMps: Float64Array;
  readonly breachProximity: Float64Array;
  readonly rawAirDensity: Float64Array;
  readonly flags: Int32Array;
  readonly outMeta: Uint16Array;
}

function clampTs(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOrTs(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Steps `count` SOA survival records forward by `dtS` seconds using WAT/WASM or TS fallback.
 * Returns number of processed records.
 */
export function stepSurvivalBatch(
  soa: SurvivalBatchBuffers,
  count: number,
  dtS: number,
  tuning: Readonly<SurvivalTuning> = DEFAULT_SURVIVAL_TUNING,
): number {
  if (!soa || typeof soa !== 'object' || !Number.isFinite(count)) return 0;
  const n = Math.max(
    0,
    Math.min(
      Math.floor(count),
      soa.hydration.length,
      soa.nutrition.length,
      soa.warmth.length,
      soa.air.length,
      soa.health.length,
      soa.wetness.length,
      soa.ambientTempC.length,
      soa.airDensity.length,
      soa.altitudeM.length,
      soa.sunVisible.length,
      soa.biomeHeatC.length,
      soa.precipCooling.length,
      soa.windMps.length,
      soa.breachProximity.length,
      soa.rawAirDensity.length,
      soa.flags.length,
      soa.outMeta.length,
    ),
  );
  if (n === 0) return 0;
  const t = tuning && typeof tuning === 'object' ? tuning : DEFAULT_SURVIVAL_TUNING;

  const rt = getSurvivalWasmRuntime();
  if (rt) {
    writeTuning(rt.tuneF64, t);
    for (let off = 0; off < n; off += SURVIVAL_WASM_MAX_BATCH) {
      const chunk = Math.min(SURVIVAL_WASM_MAX_BATCH, n - off);
      rt.bHydration.set(soa.hydration.subarray(off, off + chunk));
      rt.bNutrition.set(soa.nutrition.subarray(off, off + chunk));
      rt.bWarmth.set(soa.warmth.subarray(off, off + chunk));
      rt.bAir.set(soa.air.subarray(off, off + chunk));
      rt.bHealth.set(soa.health.subarray(off, off + chunk));
      rt.bWetness.set(soa.wetness.subarray(off, off + chunk));
      rt.bAltM.set(soa.altitudeM.subarray(off, off + chunk));
      rt.bSunVis.set(soa.sunVisible.subarray(off, off + chunk));
      rt.bBiomeHeat.set(soa.biomeHeatC.subarray(off, off + chunk));
      rt.bPrecip.set(soa.precipCooling.subarray(off, off + chunk));
      rt.bWind.set(soa.windMps.subarray(off, off + chunk));
      rt.bBreach.set(soa.breachProximity.subarray(off, off + chunk));
      rt.bRawAirDens.set(soa.rawAirDensity.subarray(off, off + chunk));
      rt.bTempC.set(soa.ambientTempC.subarray(off, off + chunk));
      rt.bAirDens.set(soa.airDensity.subarray(off, off + chunk));
      rt.bInFlags.set(soa.flags.subarray(off, off + chunk));
      rt.bOutMeta.set(soa.outMeta.subarray(off, off + chunk));

      rt.exports.stepSurvivalBatch(chunk, dtS);

      soa.hydration.set(rt.bHydration.subarray(0, chunk), off);
      soa.nutrition.set(rt.bNutrition.subarray(0, chunk), off);
      soa.warmth.set(rt.bWarmth.subarray(0, chunk), off);
      soa.air.set(rt.bAir.subarray(0, chunk), off);
      soa.health.set(rt.bHealth.subarray(0, chunk), off);
      soa.wetness.set(rt.bWetness.subarray(0, chunk), off);
      soa.ambientTempC.set(rt.bTempC.subarray(0, chunk), off);
      soa.airDensity.set(rt.bAirDens.subarray(0, chunk), off);
      soa.outMeta.set(rt.bOutMeta.subarray(0, chunk), off);
    }
    return n;
  }

  // Pure-TS SOA fallback matching WAT semantics cleanly.
  const dt = Number.isFinite(dtS) && dtS > 0 ? Math.min(300, dtS) : 0;
  const hypoThreshold =
    Number.isFinite(t.hypoxiaDensityThreshold) && t.hypoxiaDensityThreshold > 0
      ? t.hypoxiaDensityThreshold
      : 0;
  for (let i = 0; i < n; i++) {
    const fl = soa.flags[i] ?? 0;
    const active = (fl & 128) !== 0;
    if (!active) continue;
    let needsRespawn = (fl & 256) !== 0;
    const exerting = (fl & 1) !== 0;
    const inWater = (fl & 2) !== 0;
    const inFresh = (fl & 4) !== 0;
    const sheltered = (fl & 8) !== 0;
    const pressurized = (fl & 16) !== 0;
    const stalled = (fl & 32) !== 0;
    const crouchDrink = (fl & 64) !== 0;

    const altM = finiteOrTs(soa.altitudeM[i] ?? 0, 0);
    const sunVis = clampTs(finiteOrTs(soa.sunVisible[i] ?? 1, 1), 0, 1);
    const biomeHeatC = clampTs(finiteOrTs(soa.biomeHeatC[i] ?? 0, 0), -50, 50);
    const precipCool = clampTs(finiteOrTs(soa.precipCooling[i] ?? 0, 0), 0, 1);
    const windMps = Math.max(0, finiteOrTs(soa.windMps[i] ?? 0, 0));
    const breachProx = clampTs(finiteOrTs(soa.breachProximity[i] ?? 0, 0), 0, 1);
    const rawAir = clampTs(finiteOrTs(soa.rawAirDensity[i] ?? 1, 1), 0, 1);
    const effAir = clampTs(rawAir * (1 - breachProx * 0.9), 0, 1);
    soa.airDensity[i] = effAir;

    let wet = clampTs(soa.wetness[i] ?? 0, 0, 1);
    if (inWater) {
      wet = 1;
    } else {
      const target = precipCool * 0.65;
      if (wet < target) {
        wet = Math.min(target, wet + 0.08 * dt);
      } else {
        const dryRate = sheltered ? 0.08 : 0.02 + Math.min(0.03, windMps * 0.002);
        wet = Math.max(0, wet - dryRate * dt);
      }
    }
    soa.wetness[i] = wet;

    const shadowChill = (1 - sunVis) * t.shadowNightDropC;
    const stalledChill = stalled ? t.stalledPlateExtraDropC * (1 - sunVis * 0.5) : 0;
    const lapseChill = Math.max(0, altM) * t.lapseRateCPerM;
    const precipDrop = precipCool * t.precipChillDropC;
    const wetDrop = wet * t.wetChillDropC * (1 + Math.min(1, windMps * 0.08));
    const tempC = clampTs(
      t.comfortTempC + biomeHeatC - shadowChill - stalledChill - lapseChill - precipDrop - wetDrop,
      -200,
      120,
    );
    soa.ambientTempC[i] = tempC;

    let health = soa.health[i] ?? 0;
    if (needsRespawn || health <= 0) {
      soa.health[i] = 0;
      soa.outMeta[i] = (sheltered ? 64 : 0) | 128 | (3 << 8) | (1 << 10);
      continue;
    }

    const exertFactor = exerting ? t.exertionMultiplier : 1;
    const heatFactor = tempC > t.desertHeatThresholdC ? t.desertHydrationMultiplier : 1;
    let hyd = clampTs(
      (soa.hydration[i] ?? 0) - t.hydrationBaseRatePerS * exertFactor * heatFactor * dt,
      0,
      100,
    );
    const nut = clampTs(
      (soa.nutrition[i] ?? 0) - t.nutritionBaseRatePerS * exertFactor * dt,
      0,
      100,
    );
    if (inFresh && crouchDrink && dt > 0) {
      hyd = clampTs(hyd + 25 * dt, 0, 100);
    }
    soa.hydration[i] = hyd;
    soa.nutrition[i] = nut;

    let warm = soa.warmth[i] ?? 0;
    if (sheltered || pressurized) {
      warm = clampTs(warm + t.warmthShelterRecoveryPerS * dt, 0, 100);
    } else if (tempC < t.coldThresholdC) {
      const coldDrain = Math.min(4.5, 0.08 * (t.coldThresholdC - tempC));
      warm = clampTs(warm - coldDrain * dt, 0, 100);
    } else {
      const warmRate = Math.min(3.5, 0.25 + (tempC - t.coldThresholdC) * 0.12);
      warm = clampTs(warm + warmRate * dt, 0, 100);
    }
    soa.warmth[i] = warm;

    const thinAir = hypoThreshold > 0 && effAir < hypoThreshold && !sheltered && !pressurized;
    let air = soa.air[i] ?? 0;
    if (thinAir) {
      const deficit = clampTs((hypoThreshold - effAir) / hypoThreshold, 0, 1);
      air = clampTs(air - deficit * t.airDrainMaxRatePerS * dt, 0, 100);
    } else {
      air = clampTs(air + t.airRecoveryRatePerS * dt, 0, 100);
    }
    soa.air[i] = air;

    const dep = (hyd <= 0 ? 1 : 0) + (nut <= 0 ? 1 : 0) + (warm <= 0 ? 1 : 0) + (air <= 0 ? 2 : 0);
    if (dep > 0) {
      health = clampTs(health - dep * t.criticalHealthDrainPerS * dt, 0, 100);
    } else if (
      (sheltered || pressurized) &&
      hyd > t.warningThreshold &&
      nut > t.warningThreshold &&
      warm > t.warningThreshold
    ) {
      health = clampTs(health + 1.5 * dt, 0, 100);
    }
    soa.health[i] = health;

    const ch = warm <= t.warningThreshold || tempC < t.coldThresholdC;
    const hy = thinAir || air <= t.warningThreshold;
    const ov = tempC >= t.hotThresholdC;
    let mask = 0;
    if (hyd <= t.warningThreshold) mask |= 1;
    if (nut <= t.warningThreshold) mask |= 2;
    if (ch) mask |= 4;
    if (hy) mask |= 8;
    if (ov) mask |= 16;
    if (sheltered) mask |= 64;
    if (health <= 0) {
      mask |= 128;
      needsRespawn = true;
    }

    const chHealth = clampTs(health, 0, 100);
    const minNeed = Math.min(
      clampTs(hyd, 0, 100),
      clampTs(nut, 0, 100),
      clampTs(warm, 0, 100),
      clampTs(air, 0, 100),
    );
    let alertCode = 0;
    if (
      needsRespawn ||
      chHealth <= t.criticalThreshold ||
      minNeed <= t.criticalThreshold ||
      chHealth <= t.warningThreshold
    ) {
      alertCode = 3;
    } else if (minNeed <= t.warningThreshold || hy) {
      alertCode = 2;
    } else if (minNeed <= t.advisoryThreshold || ch || ov) {
      alertCode = 1;
    }
    soa.outMeta[i] = mask | (alertCode << 8) | (needsRespawn ? 1024 : 0);
  }
  return n;
}
