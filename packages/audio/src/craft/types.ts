// Pure parameter contracts, `CraftTelemetry` adapter, and zero-allocation sanitizers
// for procedural M2 Craft Audio (`Refs #1099, Refs #331`, `?flags=craft`).
// Rule: zero DOM, `@arcward/sim`, or `@arcward/worldgen` imports; zero allocations in sanitizers.
import { CRAFT_FLAG, type CraftTelemetry, type CraftTier, isCraftTier } from '@arcward/core';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Query flag gating procedural craft audio (`?flags=craft`, OFF by default). */
export const CRAFT_AUDIO_FLAG = CRAFT_FLAG;

/** Soft output ceiling leaving headroom for ambience and Echo-Stones. */
export const CRAFT_PEAK_CEILING = 0.72;

/** Minimum airspeed (m/s) before aerodynamic slipstream hiss becomes audible. */
export const CRAFT_SLIPSTREAM_MIN_SPEED_MPS = 4;

/** Maximum ground-effect altitude (m) contributing hover cushion / water skim wash. */
export const CRAFT_GROUND_WASH_MAX_ALT_M = 6;

/** Reference speed scales matching `packages/sim/src/craft/tuning.ts`. */
export const CRAFT_FLYCYCLE_BOOST_MPS = 85;
export const CRAFT_SHIP_BOOST_MPS = 900;
export const CRAFT_SUIT_DASH_MPS = 24;

/** Continuous kinematic and accessibility parameters consumed by `CraftAudioVoice`. */
export interface CraftAudioParams {
  /** Active personal craft tier (`'none' | 'suit' | 'flycycle' | 'ship'`). */
  tier: CraftTier;
  /** Whether the player is mounted in a vehicle frame (`'flycycle'` or `'ship'`). */
  mounted: boolean;
  /** 3D ring-frame speed in m/s (`[0, 5000]`). */
  speedMps: number;
  /** Height above terrain/water support surface in metres (`[0, 100_000]`). */
  altAglM: number;
  /** Boost capacitor charge in `[0, 1]`. */
  energy: number;
  /** Whether boost thrust or suit jet dash is currently firing. */
  boostActive: boolean;
  /** Whether skimming over surface water (adds aerated water-spray character on Flycycle). */
  overWater: boolean;
  /** Relative local air density in `[0, 4]` (`0` = vacuum -> exact `0` aerodynamic slipstream). */
  airDensity: number;
  /** First-person bank angle in radians (`[-0.5, 0.5]`, drives subtle stereo tilt unless mono). */
  rollRad: number;
  /** Collapse stereo output to bit-identical mono channels (`30-accessibility.md`). */
  mono: boolean;
  /** Master linear gain trim in `[0, 1]`. */
  gain: number;
}

/** Per-block acoustic telemetry frame emitted by `CraftAudioVoice` and `CraftAudioController`. */
export interface CraftAudioFrame {
  /** Engine/turbine/drive peak amplitude in the latest block (`[0, 1]`). */
  engineLevel: number;
  /** Aerodynamic slipstream peak amplitude in the latest block (`0` in vacuum). */
  slipstreamLevel: number;
  /** Boost chord swell envelope in `[0, 1]`. */
  boostLevel: number;
  /** Overall post-limiter peak output in `[0, 1]`. */
  outputLevel: number;
}

export const DEFAULT_CRAFT_AUDIO_PARAMS: Readonly<CraftAudioParams> = {
  tier: 'none',
  mounted: false,
  speedMps: 0,
  altAglM: 0,
  energy: 1,
  boostActive: false,
  overWater: false,
  airDensity: 1,
  rollRad: 0,
  mono: false,
  gain: 1,
};

/** Allocates a fresh `CraftAudioParams` initialized to silent idle defaults. */
export function emptyCraftAudioParams(): CraftAudioParams {
  return {
    tier: DEFAULT_CRAFT_AUDIO_PARAMS.tier,
    mounted: DEFAULT_CRAFT_AUDIO_PARAMS.mounted,
    speedMps: DEFAULT_CRAFT_AUDIO_PARAMS.speedMps,
    altAglM: DEFAULT_CRAFT_AUDIO_PARAMS.altAglM,
    energy: DEFAULT_CRAFT_AUDIO_PARAMS.energy,
    boostActive: DEFAULT_CRAFT_AUDIO_PARAMS.boostActive,
    overWater: DEFAULT_CRAFT_AUDIO_PARAMS.overWater,
    airDensity: DEFAULT_CRAFT_AUDIO_PARAMS.airDensity,
    rollRad: DEFAULT_CRAFT_AUDIO_PARAMS.rollRad,
    mono: DEFAULT_CRAFT_AUDIO_PARAMS.mono,
    gain: DEFAULT_CRAFT_AUDIO_PARAMS.gain,
  };
}

/** Allocates a fresh `CraftAudioFrame` initialized to zero levels. */
export function emptyCraftAudioFrame(): CraftAudioFrame {
  return {
    engineLevel: 0,
    slipstreamLevel: 0,
    boostLevel: 0,
    outputLevel: 0,
  };
}

/**
 * Returns `true` when the given sanitized params should actively produce audio (either a
 * mounted vehicle or an active suit jet dash, with positive linear gain).
 */
export function isCraftAudioActive(params: Readonly<CraftAudioParams>): boolean {
  if (!params || !Number.isFinite(params.gain) || params.gain <= 0) return false;
  if (params.tier === 'flycycle' || params.tier === 'ship') return params.mounted;
  if (params.tier === 'suit') return params.boostActive;
  return false;
}

/**
 * Computes aerodynamic slipstream intensity in `[0, 1]` scaled strictly by local air density.
 * Returns exact `0` in vacuum (`airDensity <= 0`), on non-finite inputs, or below threshold speed.
 */
export function computeCraftSlipstreamFactor(
  speedMps: number,
  airDensity: number,
  tier: CraftTier,
): number {
  if (!isCraftTier(tier) || tier === 'none') return 0;
  if (!Number.isFinite(airDensity) || airDensity <= 0) return 0;
  if (!Number.isFinite(speedMps) || speedMps <= CRAFT_SLIPSTREAM_MIN_SPEED_MPS) return 0;

  const refSpeed =
    tier === 'ship'
      ? CRAFT_SHIP_BOOST_MPS
      : tier === 'flycycle'
        ? CRAFT_FLYCYCLE_BOOST_MPS
        : CRAFT_SUIT_DASH_MPS;
  const speedFrac = clamp01(
    (speedMps - CRAFT_SLIPSTREAM_MIN_SPEED_MPS) /
      Math.max(1, refSpeed - CRAFT_SLIPSTREAM_MIN_SPEED_MPS),
  );
  const densityScale = Math.min(1.25, Math.sqrt(Math.min(airDensity, 4)));
  return clamp01(speedFrac ** 0.85 * densityScale);
}

/**
 * Sanitizes all fields of `input` into `out` in place with zero heap allocations.
 * Invalid tiers normalize to `'none'`; non-finite `gain` defaults safely to `0`.
 */
export function sanitizeCraftAudioParams(
  input: Readonly<Partial<CraftAudioParams>>,
  out: CraftAudioParams,
): CraftAudioParams {
  const src = input && typeof input === 'object' ? input : DEFAULT_CRAFT_AUDIO_PARAMS;
  const tier: CraftTier = isCraftTier(src.tier) ? src.tier : DEFAULT_CRAFT_AUDIO_PARAMS.tier;
  out.tier = tier;
  out.mounted = tier === 'flycycle' || tier === 'ship' ? Boolean(src.mounted) : false;
  out.speedMps = clampFinite(src.speedMps, 0, 5_000, DEFAULT_CRAFT_AUDIO_PARAMS.speedMps);
  out.altAglM = clampFinite(src.altAglM, 0, 100_000, DEFAULT_CRAFT_AUDIO_PARAMS.altAglM);
  out.energy = clampFinite(src.energy, 0, 1, DEFAULT_CRAFT_AUDIO_PARAMS.energy);
  out.boostActive = Boolean(src.boostActive ?? DEFAULT_CRAFT_AUDIO_PARAMS.boostActive);
  out.overWater = Boolean(src.overWater ?? DEFAULT_CRAFT_AUDIO_PARAMS.overWater);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_CRAFT_AUDIO_PARAMS.airDensity);
  out.rollRad = clampFinite(src.rollRad, -0.5, 0.5, DEFAULT_CRAFT_AUDIO_PARAMS.rollRad);
  out.mono = Boolean(src.mono ?? DEFAULT_CRAFT_AUDIO_PARAMS.mono);
  out.gain =
    src.gain === undefined ? DEFAULT_CRAFT_AUDIO_PARAMS.gain : clampFinite(src.gain, 0, 1, 0);
  return out;
}

/** Copies defined fields from `patch` into `target` and sanitizes all fields in place. */
export function mergeCraftAudioParams(
  target: CraftAudioParams,
  patch: Readonly<Partial<CraftAudioParams>>,
): CraftAudioParams {
  if (patch && typeof patch === 'object') {
    if (patch.tier !== undefined) target.tier = patch.tier;
    if (patch.mounted !== undefined) target.mounted = patch.mounted;
    if (patch.speedMps !== undefined) target.speedMps = patch.speedMps;
    if (patch.altAglM !== undefined) target.altAglM = patch.altAglM;
    if (patch.energy !== undefined) target.energy = patch.energy;
    if (patch.boostActive !== undefined) target.boostActive = patch.boostActive;
    if (patch.overWater !== undefined) target.overWater = patch.overWater;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.rollRad !== undefined) target.rollRad = patch.rollRad;
    if (patch.mono !== undefined) target.mono = patch.mono;
    if (patch.gain !== undefined) target.gain = patch.gain;
  }
  return sanitizeCraftAudioParams(target, target);
}

/** Zero-allocation adapter from `@arcward/core` `CraftTelemetry` into `CraftAudioParams`. */
export function craftAudioParamsFromTelemetry(
  telemetry: Readonly<CraftTelemetry>,
  out: CraftAudioParams,
  opts?: { readonly mono?: boolean; readonly gain?: number },
): CraftAudioParams {
  if (telemetry && typeof telemetry === 'object') {
    out.tier = telemetry.tier;
    out.mounted = telemetry.mounted;
    out.speedMps = telemetry.speedMps;
    out.altAglM = telemetry.altAglM;
    out.energy = telemetry.energy;
    out.boostActive = telemetry.boostActive;
    out.overWater = telemetry.overWater;
    out.airDensity = telemetry.airDensity;
    out.rollRad = telemetry.rollRad;
  }
  if (opts?.mono !== undefined) out.mono = opts.mono;
  if (opts?.gain !== undefined) out.gain = opts.gain;
  return sanitizeCraftAudioParams(out, out);
}
