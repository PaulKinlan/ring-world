// Shared craft tier and HUD telemetry contracts for `?flags=craft` (#331).
// Strictly additive contracts keeping InputSnapshot and ViewSnapshot layouts unchanged.

/** Feature flag token enabling personal craft & boost behind `?flags=craft`. */
export const CRAFT_FLAG = 'craft';

/** Ordered personal craft tiers supported by `@arcward/sim` and `@arcward/ui`. */
export const CRAFT_TIERS = ['none', 'suit', 'flycycle', 'ship'] as const;

export type CraftTier = (typeof CRAFT_TIERS)[number];

/** Craft tiers where the player is mounted in a dedicated vehicle physics frame. */
export type MountedCraftTier = 'flycycle' | 'ship';

/** Runtime guard validating arbitrary worker/UI values against `CRAFT_TIERS`. */
export function isCraftTier(value: unknown): value is CraftTier {
  return value === 'none' || value === 'suit' || value === 'flycycle' || value === 'ship';
}

/** Finite telemetry snapshot streamed from `@arcward/sim` to main when `?flags=craft` is active. */
export interface CraftTelemetry {
  readonly tier: CraftTier;
  readonly mounted: boolean;
  /** 3D local ring-frame speed `Math.hypot(velS, velU, velH)` in m/s. */
  readonly speedMps: number;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly altAglM: number;
  /** Boost capacitor charge in `[0, 1]`. */
  readonly energy: number;
  readonly boostActive: boolean;
  readonly overWater: boolean;
  readonly grounded: boolean;
  /** Relative air density (`1` = sea level, `0` = vacuum or above atmosphere slab). */
  readonly airDensity: number;
  /** Apparent outward acceleration in units of standard gravity (`g`). */
  readonly effectiveG: number;
  readonly rollRad: number;
  readonly reducedMotion: boolean;
}
