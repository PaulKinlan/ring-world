// Pure deterministic visual math and screen-space ribbon/plume packing for `CraftPass` (#331).
// Zero DOM / WebGPU dependencies; strictly `Number.isFinite`-guarded and `Math.hypot`-free hot path.
import {
  type CraftTelemetry,
  type CraftTier,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  type Quality,
} from '@arcward/core';
import { getCraftParticlesWasmKernel } from './wasm.ts';

/** Pass execution order: strictly after atmosphere/clouds/micro-life, before resolve/post. */
export const CRAFT_PASS_ORDER = PASS_ORDER.clouds + 20;

/** Uniform buffer layout: 8 x vec4<f32> = 32 floats = 128 bytes. */
export const CRAFT_UNIFORM_FLOATS = 32;
export const CRAFT_UNIFORM_BYTES = CRAFT_UNIFORM_FLOATS * 4;

/** Maximum instanced screen-space skim spray / dust / boost exhaust streaks per frame. */
export const MAX_TRAIL_INSTANCES = 64;
export const LAPTOP_MAX_TRAIL_INSTANCES = 32;
/** Per-instance layout: posUvScale (vec4) + colorAlpha (vec4) = 8 floats = 32 bytes. */
export const TRAIL_INSTANCE_FLOATS = 8;
export const TRAIL_INSTANCE_BYTES = TRAIL_INSTANCE_FLOATS * 4;

/** Reduced-motion roll ceiling (~2 deg, docs/tasks/render-craft.md). */
export const REDUCED_MOTION_MAX_ROLL_RAD = 0.035;
/** Standard visual roll ceiling (~20 deg). */
export const DEFAULT_MAX_ROLL_RAD = 0.35;
/** Monotonic boost ramp time constant (>= 250 ms prevents > 3 Hz flash oscillation). */
export const BOOST_RAMP_TAU_S = 0.28;
/** Maximum lower-viewport occlusion budget (14% of viewport height). */
export const CRAFT_OCCLUSION_CAP = 0.14;

export interface CraftVisualState {
  tier: CraftTier;
  tierId: number;
  mountedBlend: number;
  boostRamp: number;
  rollRad: number;
  speedMps: number;
  airDensity: number;
  altAglM: number;
  overWaterBlend: number;
  energy: number;
  machGlow: number;
  skimIntensity: number;
  groundWashIntensity: number;
  slipstreamIntensity: number;
  orbitalWakeIntensity: number;
  reducedMotion: boolean;
  phaseS: number;
  initialized: boolean;
}

export interface CraftVisualStepResult {
  shouldDraw: boolean;
  trailCount: number;
  frameVertCount: number;
}

export function createCraftVisualState(): CraftVisualState {
  return {
    tier: 'none',
    tierId: 0,
    mountedBlend: 0,
    boostRamp: 0,
    rollRad: 0,
    speedMps: 0,
    airDensity: 1,
    altAglM: 0,
    overWaterBlend: 0,
    energy: 1,
    machGlow: 0,
    skimIntensity: 0,
    groundWashIntensity: 0,
    slipstreamIntensity: 0,
    orbitalWakeIntensity: 0,
    reducedMotion: false,
    phaseS: 0,
    initialized: false,
  };
}

export function resetCraftVisualState(s: CraftVisualState): void {
  s.tier = 'none';
  s.tierId = 0;
  s.mountedBlend = 0;
  s.boostRamp = 0;
  s.rollRad = 0;
  s.speedMps = 0;
  s.airDensity = 1;
  s.altAglM = 0;
  s.overWaterBlend = 0;
  s.energy = 1;
  s.machGlow = 0;
  s.skimIntensity = 0;
  s.groundWashIntensity = 0;
  s.slipstreamIntensity = 0;
  s.orbitalWakeIntensity = 0;
  s.reducedMotion = false;
  s.phaseS = 0;
  s.initialized = false;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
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

function emaStep(current: number, target: number, dtS: number, tauS: number): number {
  if (dtS <= 0) return current;
  const a = 1 - Math.exp(-dtS / tauS);
  const next = current + (target - current) * a;
  return Math.abs(target - next) < 1e-5 ? target : next;
}

/** Deterministic [0, 1) hash for particle slot phase offsets without Math.random. */
function slotHash(i: number, salt: number): number {
  let n = Math.imul((i + 1) | 0, 374761393) ^ Math.imul((salt + 1) | 0, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = n ^ (n >>> 16);
  return (n >>> 0) / 4294967296;
}

/**
 * Advances smoothed craft visual state from 10 Hz `CraftTelemetry` and packs uniform +
 * instanced ribbon/plume buffers in place with zero heap allocation when `outResult` is reused.
 * Uses the synchronous zero-import WASM kernel when supported, falling back to TS seamlessly.
 */
export function computeCraftVisualUniformsInto(
  state: CraftVisualState,
  telemetry: CraftTelemetry,
  dtS: number,
  aspect: number,
  quality: Quality,
  outUniforms: Float32Array,
  outInstances: Float32Array,
  outResult: CraftVisualStepResult = { shouldDraw: false, trailCount: 0, frameVertCount: 0 },
): CraftVisualStepResult {
  const kernel = getCraftParticlesWasmKernel();
  if (kernel) {
    kernel.step(state, telemetry, dtS, aspect, quality, outUniforms, outInstances, outResult);
    return outResult;
  }
  return computeCraftVisualUniformsIntoTs(
    state,
    telemetry,
    dtS,
    aspect,
    quality,
    outUniforms,
    outInstances,
    outResult,
  );
}

/** Pure TypeScript reference path & `workerd` fallback for `computeCraftVisualUniformsInto`. */
export function computeCraftVisualUniformsIntoTs(
  state: CraftVisualState,
  telemetry: CraftTelemetry,
  dtS: number,
  aspect: number,
  quality: Quality,
  outUniforms: Float32Array,
  outInstances: Float32Array,
  outResult: CraftVisualStepResult = { shouldDraw: false, trailCount: 0, frameVertCount: 0 },
): CraftVisualStepResult {
  const safeDt = clamp(finiteOr(dtS, 1 / 60), 0, 0.25);
  const safeAspect = clamp(finiteOr(aspect, 16 / 9), 0.35, 4.0);
  const tier = telemetry.tier;
  const tierId = tierToId(tier);
  const reducedMotion = Boolean(telemetry.reducedMotion);

  const rawSpeed = Math.max(0, finiteOr(telemetry.speedMps, 0));
  const rawAir = clamp(finiteOr(telemetry.airDensity, 1), 0, 1);
  const rawAlt = Math.max(0, finiteOr(telemetry.altAglM, 0));
  const rawEnergy = clamp(finiteOr(telemetry.energy, 1), 0, 1);
  const maxRoll = reducedMotion ? REDUCED_MOTION_MAX_ROLL_RAD : DEFAULT_MAX_ROLL_RAD;
  const rawRoll = clamp(finiteOr(telemetry.rollRad, 0), -maxRoll, maxRoll);
  const targetMounted = tier === 'flycycle' || tier === 'ship' ? 1 : 0;
  const targetBoost = telemetry.boostActive && tier !== 'none' ? 1 : 0;
  const targetOverWater = telemetry.overWater ? 1 : 0;

  if (!state.initialized) {
    state.initialized = true;
    state.tier = tier;
    state.tierId = tierId;
    state.mountedBlend = targetMounted;
    state.boostRamp = targetBoost > 0 ? emaStep(0, 1, safeDt, BOOST_RAMP_TAU_S) : 0;
    state.rollRad = rawRoll;
    state.speedMps = rawSpeed;
    state.airDensity = rawAir;
    state.altAglM = rawAlt;
    state.overWaterBlend = targetOverWater;
    state.energy = rawEnergy;
    state.reducedMotion = reducedMotion;
  } else {
    const tierChanged = state.tier !== tier;
    state.tier = tier;
    state.tierId = tierId;
    state.mountedBlend = emaStep(state.mountedBlend, targetMounted, safeDt, 0.14);
    state.boostRamp = emaStep(state.boostRamp, targetBoost, safeDt, BOOST_RAMP_TAU_S);
    state.rollRad = clamp(emaStep(state.rollRad, rawRoll, safeDt, 0.12), -maxRoll, maxRoll);
    state.speedMps = tierChanged ? rawSpeed : emaStep(state.speedMps, rawSpeed, safeDt, 0.1);
    state.airDensity = tierChanged ? rawAir : emaStep(state.airDensity, rawAir, safeDt, 0.15);
    state.altAglM = tierChanged ? rawAlt : emaStep(state.altAglM, rawAlt, safeDt, 0.1);
    state.overWaterBlend = tierChanged
      ? targetOverWater
      : emaStep(state.overWaterBlend, targetOverWater, safeDt, 0.18);
    state.energy = emaStep(state.energy, rawEnergy, safeDt, 0.08);
    state.reducedMotion = reducedMotion;
  }

  // Exact zero airDensity in vacuum suppresses Mach compression glow completely.
  const effectiveAir = rawAir <= 1e-6 && state.airDensity < 1e-4 ? 0 : state.airDensity;
  if (effectiveAir === 0) state.airDensity = 0;

  const machGlow =
    tier === 'ship' && effectiveAir > 0 ? effectiveAir * smoothstep(250, 900, state.speedMps) : 0;
  const skimIntensity =
    tier === 'flycycle'
      ? (1 - smoothstep(1.5, 6.0, state.altAglM)) * smoothstep(6, 35, state.speedMps)
      : 0;

  // Altitude- and atmosphere-attenuated ground-wash dust / spray (exact 0 in vacuum or high alt).
  let groundWashIntensity = 0;
  if (effectiveAir > 0) {
    if (tier === 'flycycle') {
      groundWashIntensity =
        effectiveAir *
        (1 - smoothstep(1.5, 12.0, state.altAglM)) *
        Math.max(smoothstep(6, 35, state.speedMps), state.boostRamp * 0.9);
    } else if (tier === 'ship') {
      groundWashIntensity =
        effectiveAir *
        (1 - smoothstep(3.0, 45.0, state.altAglM)) *
        Math.max(smoothstep(12, 85, state.speedMps), state.boostRamp);
    } else if (tier === 'suit') {
      groundWashIntensity =
        effectiveAir * (1 - smoothstep(0.5, 8.0, state.altAglM)) * state.boostRamp;
    }
  }

  // Volumetric boost & high-speed slipstream ribbons (zero when flycycle cruises unboosted <= 50 m/s).
  let slipstreamIntensity = 0;
  if (tier === 'flycycle') {
    slipstreamIntensity = clamp(
      state.boostRamp * (0.45 + 0.55 * effectiveAir) +
        smoothstep(52, 110, state.speedMps) * effectiveAir * 0.65,
      0,
      1,
    );
  } else if (tier === 'ship') {
    slipstreamIntensity = clamp(
      state.boostRamp * (0.55 + 0.45 * effectiveAir) +
        smoothstep(220, 780, state.speedMps) * effectiveAir * 0.7,
      0,
      1,
    );
  } else if (tier === 'suit') {
    slipstreamIntensity = clamp(state.boostRamp * (0.4 + 0.6 * effectiveAir), 0, 1);
  }

  // Orbital wake shimmer on ship at high-altitude orbital velocity or thin-air boost.
  const orbitalWakeIntensity =
    tier === 'ship'
      ? clamp(
          Math.max(
            smoothstep(6_000, 35_000, state.altAglM) * smoothstep(260, 950, state.speedMps),
            (1 - effectiveAir * 0.65) * state.boostRamp * smoothstep(120, 500, state.speedMps),
          ),
          0,
          1,
        )
      : 0;

  state.machGlow = machGlow;
  state.skimIntensity = skimIntensity;
  state.groundWashIntensity = groundWashIntensity;
  state.slipstreamIntensity = slipstreamIntensity;
  state.orbitalWakeIntensity = orbitalWakeIntensity;

  // Monotonic bounded clock advance for particle motion (freezes smoothly under reducedMotion).
  const phaseRate = reducedMotion ? 0.25 : 1.0 + Math.min(2.5, state.speedMps * 0.008);
  state.phaseS = (state.phaseS + safeDt * phaseRate) % 4096;

  // Early-out: 0 draws and 0 GPU cost when walking or unboosted in suit with decayed fades.
  const activeVisual =
    targetMounted > 0 || state.mountedBlend > 1e-3 || targetBoost > 0 || state.boostRamp > 1e-3;
  if (!activeVisual) {
    outResult.shouldDraw = false;
    outResult.trailCount = 0;
    outResult.frameVertCount = 0;
    return outResult;
  }

  const isHero = QUALITY_LEVEL_OF[quality] === 'hero';
  const maxTrails = isHero ? MAX_TRAIL_INSTANCES : LAPTOP_MAX_TRAIL_INSTANCES;
  let trailCount = 0;

  // Skim & ground-wash tint: sunlit ochre dust on terrain -> cyan-white mist spray over water.
  const ow = state.overWaterBlend;
  const skimR = 0.76 + (0.62 - 0.76) * ow;
  const skimG = 0.58 + (0.9 - 0.58) * ow;
  const skimB = 0.36 + (0.98 - 0.36) * ow;
  const washR = 0.8 + (0.62 - 0.8) * ow;
  const washG = 0.62 + (0.9 - 0.62) * ow;
  const washB = 0.4 + (0.98 - 0.4) * ow;
  const washAlphaScale = reducedMotion ? 0.35 : 1.0;

  // Tier accent HDR tint (subtle, feeds downstream bloom only on strong boost/Mach).
  let accentR = 1.0;
  let accentG = 0.72;
  let accentB = 0.32;
  if (tier === 'flycycle') {
    accentR = 0.32;
    accentG = 0.88;
    accentB = 0.96;
  } else if (tier === 'ship') {
    // Cool plasma cyan-white boost blending toward warm orange-amber atmospheric Mach shimmer.
    accentR = 0.52 + 0.88 * machGlow;
    accentG = 0.82 - 0.18 * machGlow;
    accentB = 1.25 - 0.85 * machGlow;
  }

  // Pack instanced screen-space ground-wash dust puffs (positive alpha) and volumetric
  // slipstream ribbons (negative alpha) into `outInstances` (zero heap allocations).
  if (tier === 'flycycle') {
    const dustStrength = Math.max(skimIntensity, groundWashIntensity);
    if (dustStrength > 0.01) {
      const desired = Math.min(maxTrails, isHero ? 36 : 18);
      const count = reducedMotion ? Math.min(desired, 12) : desired;
      for (let i = 0; i < count && trailCount < maxTrails; i++) {
        const side = (i & 1) === 0 ? -1 : 1;
        const seed = slotHash(i, 11);
        const lane = slotHash(i, 29);
        const life = (state.phaseS * (1.0 + seed * 0.68) + seed) % 1;
        const fade = Math.sin(life * Math.PI) * dustStrength;
        if (fade <= 0.005) continue;
        // Swept velocity-aligned spray/dust ribbons fanning outward from beneath the cowl flanks,
        // strictly inside bottom <= 13% of viewport (yNdc <= -0.74).
        const xNdc = side * (0.24 + life * 0.72 + lane * 0.06);
        const yNdc = -0.97 + (0.03 + life * 0.14 + lane * 0.035) * (1 - 0.18 * life);
        const halfW = (0.04 + life * 0.062) / safeAspect;
        const halfH = (ow > 0.5 ? 0.008 : 0.012) + life * 0.014;
        const sparkle = ow > 0.5 ? 0.96 + 0.3 * lane : 0.88 + 0.24 * lane;
        const o = trailCount * TRAIL_INSTANCE_FLOATS;
        outInstances[o] = xNdc;
        outInstances[o + 1] = yNdc;
        outInstances[o + 2] = halfW;
        outInstances[o + 3] = halfH;
        outInstances[o + 4] = skimR * sparkle;
        outInstances[o + 5] = skimG * sparkle;
        outInstances[o + 6] = skimB * sparkle;
        outInstances[o + 7] = clamp(fade * (ow > 0.5 ? 0.56 : 0.46) * washAlphaScale, 0, 0.75);
        trailCount++;
      }
    }
    // Volumetric peripheral slipstream ribbons while boosting or sprinting (suppressed in reducedMotion).
    if (slipstreamIntensity > 0.01 && !reducedMotion) {
      const ribbonCount = Math.min(maxTrails - trailCount, isHero ? 24 : 12);
      for (let i = 0; i < ribbonCount && trailCount < maxTrails; i++) {
        const side = (i & 1) === 0 ? -1 : 1;
        const seed = slotHash(i, 103);
        const lane = slotHash(i, 127);
        const life = (state.phaseS * (1.35 + seed * 0.75) + seed) % 1;
        const fade = Math.sin(life * Math.PI) * slipstreamIntensity;
        if (fade <= 0.005) continue;
        // Strictly inside outer perimeter (|xNdc| >= 0.76, halfW <= 0.085 -> outside 20%..80% center sightline).
        const xNdc = side * (0.76 + life * 0.22);
        const yNdc = -0.86 + lane * 1.46;
        const halfW = Math.min(0.085, (0.045 + life * 0.05) / safeAspect);
        const halfH = 0.0045 + seed * 0.004;
        const o = trailCount * TRAIL_INSTANCE_FLOATS;
        outInstances[o] = xNdc;
        outInstances[o + 1] = yNdc;
        outInstances[o + 2] = halfW;
        outInstances[o + 3] = halfH;
        outInstances[o + 4] = accentR * 1.3;
        outInstances[o + 5] = accentG * 1.3;
        outInstances[o + 6] = accentB * 1.35;
        // Negative alpha selects crisp volumetric slipstream ribbon shading in fsTrail.
        outInstances[o + 7] = -clamp(fade * 0.48, 0, 0.62);
        trailCount++;
      }
    }
  } else if (tier === 'ship' && !reducedMotion) {
    // 1. Perspective-radial volumetric boost / high-speed peripheral slipstream ribbons.
    if (slipstreamIntensity > 0.01) {
      const count = Math.min(maxTrails, isHero ? 36 : 18);
      const pulseMix = 1 - effectiveAir;
      for (let i = 0; i < count && trailCount < maxTrails; i++) {
        const side = (i & 1) === 0 ? -1 : 1;
        const seed = slotHash(i, 41);
        const lane = slotHash(i, 59);
        const life = (state.phaseS * (1.3 + seed * 0.8) + seed) % 1;
        const fade = Math.sin(life * Math.PI) * slipstreamIntensity;
        if (fade <= 0.005) continue;
        // Strictly confined to outer left/right bands (|xNdc| >= 0.76, halfW <= 0.085 -> outside center sightline).
        const xNdc = side * (0.76 + life * 0.22);
        const yNdc = -0.68 + lane * 1.46;
        const halfW = Math.min(0.085, (0.045 + life * 0.05) / safeAspect);
        const halfH = 0.0038 + seed * 0.0034;
        const o = trailCount * TRAIL_INSTANCE_FLOATS;
        outInstances[o] = xNdc;
        outInstances[o + 1] = yNdc;
        outInstances[o + 2] = halfW;
        outInstances[o + 3] = halfH;
        outInstances[o + 4] = accentR * (1.38 - 0.16 * pulseMix) + 0.24 * pulseMix;
        outInstances[o + 5] = accentG * 1.34 + 0.2 * pulseMix;
        outInstances[o + 6] = accentB * (1.42 + 0.3 * pulseMix);
        outInstances[o + 7] = -clamp(fade * (0.44 + 0.12 * pulseMix), 0, 0.58);
        trailCount++;
      }
    }
    // 2. Low-altitude ship downwash ground-wash dust / spray puffs (exact 0 in vacuum or > 45 m AGL).
    if (groundWashIntensity > 0.01) {
      const washCount = Math.min(maxTrails - trailCount, isHero ? 24 : 12);
      for (let i = 0; i < washCount && trailCount < maxTrails; i++) {
        const side = (i & 1) === 0 ? -1 : 1;
        const seed = slotHash(i, 151);
        const lane = slotHash(i, 173);
        const life = (state.phaseS * (0.85 + seed * 0.55) + seed) % 1;
        const fade = Math.sin(life * Math.PI) * groundWashIntensity;
        if (fade <= 0.005) continue;
        // Strictly inside lower <= 13% rim so center sightline remains 100% clear.
        const xNdc = side * (0.2 + life * 0.78 + lane * 0.08);
        const yNdc = -0.96 + (0.04 + life * 0.14 + lane * 0.03) * (1 - 0.2 * life);
        const halfW = (0.032 + life * 0.055) / safeAspect;
        const halfH = 0.014 + life * 0.024;
        const o = trailCount * TRAIL_INSTANCE_FLOATS;
        outInstances[o] = xNdc;
        outInstances[o + 1] = yNdc;
        outInstances[o + 2] = halfW;
        outInstances[o + 3] = halfH;
        outInstances[o + 4] = washR * (0.88 + 0.24 * lane);
        outInstances[o + 5] = washG * (0.88 + 0.24 * lane);
        outInstances[o + 6] = washB * (0.88 + 0.24 * lane);
        outInstances[o + 7] = clamp(fade * 0.44, 0, 0.58);
        trailCount++;
      }
    }
  } else if (tier === 'suit' && state.boostRamp > 0.01 && !reducedMotion) {
    const count = Math.min(maxTrails, isHero ? 18 : 10);
    for (let i = 0; i < count && trailCount < maxTrails; i++) {
      const side = (i & 1) === 0 ? -1 : 1;
      const seed = slotHash(i, 73);
      const lane = slotHash(i, 89);
      const life = (state.phaseS * (0.95 + seed * 0.55) + seed) % 1;
      const fade = Math.sin(life * Math.PI) * state.boostRamp;
      if (fade <= 0.005) continue;
      // Peripheral boost slipstream wisps (strictly outside central sightline, <= 10% bottom rim).
      const xNdc = side * (0.64 + lane * 0.32);
      const yNdc = -0.96 + life * 0.14;
      const halfW = Math.min(0.06, (0.032 + life * 0.04) / safeAspect);
      const halfH = 0.0055 + seed * 0.005;
      const o = trailCount * TRAIL_INSTANCE_FLOATS;
      outInstances[o] = xNdc;
      outInstances[o + 1] = yNdc;
      outInstances[o + 2] = halfW;
      outInstances[o + 3] = halfH;
      outInstances[o + 4] = accentR * 1.3;
      outInstances[o + 5] = accentG * 1.15;
      outInstances[o + 6] = accentB * 0.95;
      outInstances[o + 7] = -clamp(fade * 0.36, 0, 0.45);
      trailCount++;
    }
    if (groundWashIntensity > 0.01) {
      const washCount = Math.min(maxTrails - trailCount, isHero ? 12 : 6);
      for (let i = 0; i < washCount && trailCount < maxTrails; i++) {
        const side = (i & 1) === 0 ? -1 : 1;
        const seed = slotHash(i, 191);
        const lane = slotHash(i, 211);
        const life = (state.phaseS * (0.8 + seed * 0.5) + seed) % 1;
        const fade = Math.sin(life * Math.PI) * groundWashIntensity;
        if (fade <= 0.005) continue;
        const xNdc = side * (0.28 + life * 0.66 + lane * 0.08);
        const yNdc = -0.97 + life * 0.11;
        const halfW = (0.028 + life * 0.04) / safeAspect;
        const halfH = 0.012 + life * 0.018;
        const o = trailCount * TRAIL_INSTANCE_FLOATS;
        outInstances[o] = xNdc;
        outInstances[o + 1] = yNdc;
        outInstances[o + 2] = halfW;
        outInstances[o + 3] = halfH;
        outInstances[o + 4] = washR;
        outInstances[o + 5] = washG;
        outInstances[o + 6] = washB;
        outInstances[o + 7] = clamp(fade * 0.34, 0, 0.45);
        trailCount++;
      }
    }
  }

  // Ship uses 4 perimeter quads (24 verts: bottom nose + top/left/right struts);
  // suit & flycycle draw only the bottom 14% band quad (6 verts) to keep TBDR shading minimal.
  const frameVertCount = tier === 'ship' ? 24 : 6;

  // Pack 8 x vec4<f32> uniform block (128 bytes).
  const speedNorm = clamp(state.speedMps / 900, 0, 1.5);

  outUniforms[0] = state.tierId;
  outUniforms[1] = state.mountedBlend;
  outUniforms[2] = state.boostRamp;
  outUniforms[3] = state.rollRad;

  outUniforms[4] = speedNorm;
  outUniforms[5] = effectiveAir;
  outUniforms[6] = machGlow;
  outUniforms[7] = skimIntensity;

  outUniforms[8] = ow;
  outUniforms[9] = state.energy;
  outUniforms[10] = reducedMotion ? 1 : 0;
  outUniforms[11] = state.phaseS;

  outUniforms[12] = safeAspect;
  outUniforms[13] = isHero ? 1 : 0;
  outUniforms[14] = trailCount;
  outUniforms[15] = CRAFT_OCCLUSION_CAP;

  outUniforms[16] = skimR;
  outUniforms[17] = skimG;
  outUniforms[18] = skimB;
  outUniforms[19] = skimIntensity;

  outUniforms[20] = accentR;
  outUniforms[21] = accentG;
  outUniforms[22] = accentB;
  outUniforms[23] = state.boostRamp;

  // washAndSlip (vec4): groundWashIntensity, slipstreamIntensity, orbitalWakeIntensity, altNorm
  outUniforms[24] = groundWashIntensity;
  outUniforms[25] = slipstreamIntensity;
  outUniforms[26] = orbitalWakeIntensity;
  outUniforms[27] = clamp(state.altAglM / 50, 0, 1);

  // washTint (vec4): ground-wash RGB + reducedMotion-aware alpha scale
  outUniforms[28] = washR;
  outUniforms[29] = washG;
  outUniforms[30] = washB;
  outUniforms[31] = washAlphaScale;

  outResult.shouldDraw = true;
  outResult.trailCount = trailCount;
  outResult.frameVertCount = frameVertCount;
  return outResult;
}
