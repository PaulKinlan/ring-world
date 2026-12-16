// Lazy synchronous WebAssembly runtime and zero-alloc wrapper for `packages/render/src/craft/particles.ts`.
// `particles-kernel.wasm` is <= 4,096 B with zero external imports so `new WebAssembly.Module`
// compiles synchronously on browser main threads, Workers, and Node; environments disallowing
// runtime Wasm compilation (e.g. `workerd`) fall back cleanly to TypeScript.
import { type CraftTelemetry, type CraftTier, QUALITY_LEVEL_OF, type Quality } from '@arcward/core';
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../wasm-idle.ts';
import {
  CRAFT_UNIFORM_FLOATS,
  type CraftVisualState,
  type CraftVisualStepResult,
  MAX_TRAIL_INSTANCES,
  TRAIL_INSTANCE_FLOATS,
} from './particles.ts';
import { CRAFT_PARTICLES_KERNEL_WASM_B64 } from './wasm/bytes.ts';

interface CraftParticlesWasmExports {
  readonly memory: WebAssembly.Memory;
  stepCraftParticles(
    tierId: number,
    rawSpeed: number,
    rawAir: number,
    rawAlt: number,
    rawEnergy: number,
    rawRoll: number,
    targetMounted: number,
    targetBoost: number,
    targetOverWater: number,
    reducedMotion: number,
    safeDt: number,
    safeAspect: number,
    isHero: number,
  ): number;
}

export interface CraftParticlesWasmKernel {
  readonly wasmByteLength: number;
  step(
    state: CraftVisualState,
    telemetry: CraftTelemetry,
    dtS: number,
    aspect: number,
    quality: Quality,
    outUniforms: Float32Array,
    outInstances: Float32Array,
    outResult: CraftVisualStepResult,
  ): void;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;
let cachedKernel: CraftParticlesWasmKernel | null | undefined;

/** Drops the cached 64 KiB craft particles WASM instance while keeping the compiled Module cached. */
export function disposeCraftParticlesWasmInstance(): void {
  idleCtrl.clear();
  if (cachedKernel) {
    cachedKernel = undefined;
  }
}

const idleCtrl = createWasmIdleController(
  disposeCraftParticlesWasmInstance,
  RENDER_WASM_TIER1B_IDLE_MS,
);

export function hasCraftParticlesWasmInstanceForTests(): boolean {
  return cachedKernel != null;
}

export function resetCraftParticlesWasmForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedByteLength = 0;
  cachedKernel = undefined;
  forceTsFallback = false;
}

export function decodeCraftWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array(new ArrayBuffer((clean.length * 3) >> 2));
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

function tierToId(tier: CraftTier): number {
  switch (tier) {
    case 'suit':
      return 1;
    case 'flycycle':
      return 2;
    case 'ship':
      return 3;
    default:
      return 0;
  }
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function initCraftParticlesWasmKernel(): CraftParticlesWasmKernel | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    if (cachedModule === null) {
      const bytes = decodeCraftWasmBase64(CRAFT_PARTICLES_KERNEL_WASM_B64);
      if (bytes.byteLength === 0 || bytes.byteLength > 4096) return null;
      cachedModule = new WebAssembly.Module(bytes);
      cachedByteLength = bytes.byteLength;
    }
    const instance = new WebAssembly.Instance(cachedModule);
    const exports = instance.exports as unknown as CraftParticlesWasmExports;
    if (!exports.memory || typeof exports.stepCraftParticles !== 'function') {
      return null;
    }

    const buf = exports.memory.buffer;
    const stateF64 = new Float64Array(buf, 0, 16);
    const uniformsF32 = new Float32Array(buf, 256, CRAFT_UNIFORM_FLOATS);
    const instancesF32 = new Float32Array(buf, 512, MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
    // Pre-cache exact-length instance slice views so steady-state frame copies allocate 0 objects.
    const instSlices: Float32Array[] = new Array(MAX_TRAIL_INSTANCES + 1);
    for (let c = 0; c <= MAX_TRAIL_INSTANCES; c++) {
      instSlices[c] = new Float32Array(buf, 512, c * TRAIL_INSTANCE_FLOATS);
    }

    return {
      wasmByteLength: cachedByteLength,
      step(state, telemetry, dtS, aspect, quality, outUniforms, outInstances, outResult) {
        idleCtrl.touch();
        const safeDt = clamp(finiteOr(dtS, 1 / 60), 0, 0.25);
        const safeAspect = clamp(finiteOr(aspect, 16 / 9), 0.35, 4.0);
        const tier = telemetry.tier;
        const tierId = tierToId(tier);
        const reducedMotion = telemetry.reducedMotion ? 1 : 0;

        const rawSpeed = Math.max(0, finiteOr(telemetry.speedMps, 0));
        const rawAir = clamp(finiteOr(telemetry.airDensity, 1), 0, 1);
        const rawAlt = Math.max(0, finiteOr(telemetry.altAglM, 0));
        const rawEnergy = clamp(finiteOr(telemetry.energy, 1), 0, 1);
        const rawRoll = finiteOr(telemetry.rollRad, 0);
        const targetMounted = tier === 'flycycle' || tier === 'ship' ? 1 : 0;
        const targetBoost = telemetry.boostActive && tier !== 'none' ? 1 : 0;
        const targetOverWater = telemetry.overWater ? 1 : 0;
        const isHero = QUALITY_LEVEL_OF[quality] === 'hero' ? 1 : 0;

        stateF64[0] = tierToId(state.tier);
        stateF64[1] = state.initialized ? 1 : 0;
        if (state.initialized) {
          stateF64[2] = finiteOr(state.mountedBlend, targetMounted);
          stateF64[3] = finiteOr(state.boostRamp, 0);
          stateF64[4] = finiteOr(state.rollRad, 0);
          stateF64[5] = Math.max(0, finiteOr(state.speedMps, rawSpeed));
          stateF64[6] = clamp(finiteOr(state.airDensity, rawAir), 0, 1);
          stateF64[7] = Math.max(0, finiteOr(state.altAglM, rawAlt));
          stateF64[8] = clamp(finiteOr(state.overWaterBlend, targetOverWater), 0, 1);
          stateF64[9] = clamp(finiteOr(state.energy, rawEnergy), 0, 1);
        }
        stateF64[10] = Number.isFinite(state.phaseS) && state.phaseS >= 0 ? state.phaseS : 0;

        const packed = exports.stepCraftParticles(
          tierId,
          rawSpeed,
          rawAir,
          rawAlt,
          rawEnergy,
          rawRoll,
          targetMounted,
          targetBoost,
          targetOverWater,
          reducedMotion,
          safeDt,
          safeAspect,
          isHero,
        );

        state.initialized = true;
        state.tier = tier;
        state.tierId = tierId;
        state.mountedBlend = stateF64[2] as number;
        state.boostRamp = stateF64[3] as number;
        state.rollRad = stateF64[4] as number;
        state.speedMps = stateF64[5] as number;
        state.airDensity = stateF64[6] as number;
        state.altAglM = stateF64[7] as number;
        state.overWaterBlend = stateF64[8] as number;
        state.energy = stateF64[9] as number;
        state.phaseS = stateF64[10] as number;
        state.machGlow = stateF64[11] as number;
        state.skimIntensity = stateF64[12] as number;
        state.groundWashIntensity = stateF64[13] as number;
        state.slipstreamIntensity = stateF64[14] as number;
        state.orbitalWakeIntensity = stateF64[15] as number;
        state.reducedMotion = reducedMotion === 1;

        if (packed < 0) {
          outResult.shouldDraw = false;
          outResult.trailCount = 0;
          outResult.frameVertCount = 0;
          return;
        }

        const frameVertCount = packed >>> 8;
        const trailCount = packed & 0xff;
        if (outUniforms.length === CRAFT_UNIFORM_FLOATS) {
          outUniforms.set(uniformsF32);
        } else {
          const lim = Math.min(outUniforms.length, CRAFT_UNIFORM_FLOATS);
          for (let i = 0; i < lim; i++) outUniforms[i] = uniformsF32[i] as number;
        }
        if (trailCount > 0) {
          const needed = trailCount * TRAIL_INSTANCE_FLOATS;
          const slice = instSlices[trailCount];
          if (slice && outInstances.length >= needed) {
            outInstances.set(slice);
          } else {
            const lim = Math.min(outInstances.length, needed);
            for (let i = 0; i < lim; i++) outInstances[i] = instancesF32[i] as number;
          }
        }
        outResult.shouldDraw = true;
        outResult.trailCount = trailCount;
        outResult.frameVertCount = frameVertCount;
      },
    };
  } catch {
    return null;
  }
}

/** Returns the cached synchronous WASM particle solver, or `null` when forced/unsupported. */
export function getCraftParticlesWasmKernel(): CraftParticlesWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initCraftParticlesWasmKernel();
  }
  if (cachedKernel) {
    idleCtrl.touch();
  }
  return cachedKernel;
}

/** Test-only toggle for exercising the `workerd`/no-WASM pure-TypeScript fallback path. */
export function setCraftParticlesWasmFallbackForTesting(force: boolean): void {
  forceTsFallback = force;
}
