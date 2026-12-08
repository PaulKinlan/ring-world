// Temporary local mirror matching `docs/tasks/contract-craft.md` (`PR #800`).
// Deleted and replaced with direct `@arcward/core` imports as soon as `PR #800` merges.

export const CRAFT_FLAG = 'craft';

export const CRAFT_TIERS = ['none', 'suit', 'flycycle', 'ship'] as const;

export type CraftTier = (typeof CRAFT_TIERS)[number];

export interface CraftTelemetry {
  readonly tier: CraftTier;
  readonly mounted: boolean;
  readonly speedMps: number;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly altAglM: number;
  readonly energy: number;
  readonly boostActive: boolean;
  readonly overWater: boolean;
  readonly grounded: boolean;
  readonly airDensity: number;
  readonly effectiveG: number;
  readonly rollRad: number;
  readonly reducedMotion: boolean;
}
