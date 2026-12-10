// Pure, zero-allocation mapping from live `?flags=craft` telemetry (`CraftTelemetry`) to
// `?flags=audio-soundscape` slipstream, over-water skim acoustics, and footstep grounding
// (`Refs #331`, `docs/design/25-audio.md`, `docs/design/30-accessibility.md`).
import type { CraftTelemetry } from '@arcward/core';

/** Local atmospheric density below which aerodynamic slipstream & skim spray are silent (vacuum). */
const VACUUM_AIR_DENSITY = 0.001;
/** Density threshold below which slipstream smoothly tapers to zero near the exosphere boundary. */
const THIN_AIR_TAPER_DENSITY = 0.05;
/** Upper-slab lid fade fraction matching `packages/audio/src/soundscape/params.ts`. */
const AIR_LID_FADE_FRAC = 0.14;
/** Maximum height above water (metres) at which Flycycle ground-effect skim adds water-spray audio. */
const FLYCYCLE_SKIM_MAX_AGL_M = 8;
/** Minimum speed (m/s) before Flycycle water-skim spray becomes audible. */
const FLYCYCLE_SKIM_MIN_SPEED_MPS = 12;

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

function smoothstep01(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

function safeNonNeg(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

export interface CraftSoundscapeInput {
  /** Live craft telemetry from `readLatestCraftTelemetry(app)`, or `undefined` when inactive. */
  readonly craft?: CraftTelemetry;
  /** Pose-derived 3D speed (m/s) from finite-differencing `live.pos`. */
  readonly poseSpeedMps: number;
  /** Pose-derived horizontal speed (m/s) from finite-differencing `live.pos`. */
  readonly poseHorizontalSpeedMps?: number;
  /** Surface atmosphere density from `spec.atmosphere.density` (Earth = 1, vacuum = 0). */
  readonly surfaceAirDensity: number;
  /** Atmosphere slab thickness in metres (`airThicknessM`). */
  readonly airThicknessM: number;
  /** Listener altitude above ring datum in metres (`live.pos.h`). */
  readonly heightM: number;
  /** Speed -> `[0, 1]` slipstream factor (`computeCraftAirspeedFactor` from `@arcward/audio`). */
  readonly computeCraftAirspeedFactor?: (speedMps: number) => number;
}

export interface CraftSoundscapeResolution {
  /** Resolved 3D speed (m/s) for soundscape motion & slipstream (immune to floating-origin rebases). */
  readonly speedMps: number;
  /** Resolved horizontal speed (m/s) for on-foot stride cadence. */
  readonly horizontalSpeedMps: number;
  /** Resolved aerodynamic slipstream intensity in `[0, 1]` (exact `0` in vacuum or above atmosphere). */
  readonly craftAirspeed: number;
  /** Additional water-spray proximity `[0, 1]` when skimming water on a Flycycle. */
  readonly waterSkimProximity: number;
  /** Additional water-spray flow energy `[0, 1]` when skimming water on a Flycycle. */
  readonly waterSkimFlow: number;
  /**
   * Authoritative footstep grounding override when `?flags=craft` is active:
   * - `false` when mounted in a vehicle (`flycycle`/`ship`) or airborne in `suit`
   * - `true` when on foot in `suit` with `craft.grounded === true`
   * - `undefined` when `?flags=craft` is inactive or `tier === 'none'` (defer to probe AGL).
   */
  readonly groundedOverride: boolean | undefined;
  /** `true` when mounted in a vehicle so footstep cadence resets cleanly until dismount. */
  readonly resetFootstepCadence: boolean;
}

/**
 * Resolves live craft telemetry into soundscape slipstream, Flycycle water-skim spray,
 * authoritative motion speed, and footstep grounding without pulling `@arcward/audio`
 * or craft controllers into the initial boot bundle.
 */
export function resolveCraftSoundscape(input: CraftSoundscapeInput): CraftSoundscapeResolution {
  if (!input || typeof input !== 'object') {
    return {
      speedMps: 0,
      horizontalSpeedMps: 0,
      craftAirspeed: 0,
      waterSkimProximity: 0,
      waterSkimFlow: 0,
      groundedOverride: undefined,
      resetFootstepCadence: false,
    };
  }
  const poseSpeed = safeNonNeg(input.poseSpeedMps);
  const poseHoriz = safeNonNeg(input.poseHorizontalSpeedMps ?? poseSpeed);
  const surfaceDensity = safeNonNeg(input.surfaceAirDensity);
  const airThicknessM = safeNonNeg(input.airThicknessM);
  const heightM = Number.isFinite(input.heightM) ? input.heightM : 0;

  const craft =
    input.craft &&
    typeof input.craft === 'object' &&
    !Array.isArray(input.craft) &&
    input.craft.tier !== 'none'
      ? input.craft
      : undefined;
  const speedMps =
    craft && Number.isFinite(craft.speedMps) ? Math.max(0, craft.speedMps) : poseSpeed;
  const rawHoriz =
    craft && Number.isFinite(craft.velS) && Number.isFinite(craft.velU)
      ? Math.hypot(craft.velS, craft.velU)
      : poseHoriz;
  const horizontalSpeedMps = Number.isFinite(rawHoriz) ? rawHoriz : poseHoriz;

  const hasAtmosphereSlab = surfaceDensity > 0 && airThicknessM > 0 && heightM < airThicknessM;
  const altFrac = hasAtmosphereSlab ? clamp01(heightM / airThicknessM) : 1;
  const lidScale = hasAtmosphereSlab ? smoothstep01((1 - altFrac) / AIR_LID_FADE_FRAC) : 0;

  const craftAirDensity =
    craft && Number.isFinite(craft.airDensity) ? Math.max(0, craft.airDensity) : surfaceDensity;
  const densityScale =
    craftAirDensity > VACUUM_AIR_DENSITY
      ? smoothstep01(
          (craftAirDensity - VACUUM_AIR_DENSITY) / (THIN_AIR_TAPER_DENSITY - VACUUM_AIR_DENSITY),
        )
      : 0;
  const localAirScale = hasAtmosphereSlab ? lidScale * densityScale : 0;

  let baseAirspeed = 0;
  if (localAirScale > 0 && typeof input.computeCraftAirspeedFactor === 'function') {
    try {
      baseAirspeed = clamp01(input.computeCraftAirspeedFactor(speedMps));
    } catch {
      baseAirspeed = 0;
    }
  }

  let craftAirspeed = 0;
  let waterSkimProximity = 0;
  let waterSkimFlow = 0;
  let groundedOverride: boolean | undefined;
  let resetFootstepCadence = false;

  if (!craft) {
    craftAirspeed = clamp01(baseAirspeed * localAirScale);
  } else if (craft.tier === 'suit' && !craft.mounted) {
    const dashBoost =
      craft.boostActive && speedMps > 10 ? 0.28 * smoothstep01((speedMps - 10) / 30) : 0;
    craftAirspeed = clamp01((baseAirspeed + dashBoost) * localAirScale);
    groundedOverride = Boolean(craft.grounded);
  } else if (craft.tier === 'flycycle') {
    const boostSurge =
      craft.boostActive && speedMps > 18 ? 0.22 * smoothstep01((speedMps - 18) / 42) : 0;
    craftAirspeed = clamp01((baseAirspeed + boostSurge) * localAirScale);
    const agl = Number.isFinite(craft.altAglM) ? craft.altAglM : Number.POSITIVE_INFINITY;
    if (
      craft.overWater &&
      localAirScale > 0 &&
      agl >= -1 &&
      agl <= FLYCYCLE_SKIM_MAX_AGL_M &&
      speedMps > FLYCYCLE_SKIM_MIN_SPEED_MPS
    ) {
      const altFade = smoothstep01(1 - Math.max(0, agl) / FLYCYCLE_SKIM_MAX_AGL_M);
      const speedFade = smoothstep01((speedMps - FLYCYCLE_SKIM_MIN_SPEED_MPS) / 55);
      const skim = altFade * speedFade * localAirScale;
      waterSkimProximity = skim * 0.75;
      waterSkimFlow = skim * 0.9;
    }
    groundedOverride = false;
    resetFootstepCadence = true;
  } else {
    // Personal ship (or any other mounted craft tier): enclosed canopy softens low-Mach hiss
    // while boost & high-Mach flight drive full slipstream, dropping cleanly to 0 in vacuum.
    const canopyScale = 0.85 + 0.15 * baseAirspeed;
    const boostSurge =
      craft.boostActive && speedMps > 35 ? 0.18 * smoothstep01((speedMps - 35) / 80) : 0;
    craftAirspeed = clamp01((baseAirspeed * canopyScale + boostSurge) * localAirScale);
    groundedOverride = false;
    resetFootstepCadence = true;
  }

  return {
    speedMps,
    horizontalSpeedMps,
    craftAirspeed,
    waterSkimProximity,
    waterSkimFlow,
    groundedOverride,
    resetFootstepCadence,
  };
}
