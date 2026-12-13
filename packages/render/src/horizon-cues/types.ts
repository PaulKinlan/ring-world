// Types, constants, and local WorldExperienceDeck mirror for diegetic Horizon Pull cues
// (`?flags=horizon-cues`, verified-unused order 393 = PASS_ORDER.clouds + 83, Wave 40 Pillar 4B #5678).
// Local mirror of `#5674` `WorldExperienceDeck` / `WorldExperienceSite`; swap to `@arcward/worldgen`
// imports once `#5674` lands on `main`.
import { PASS_ORDER, type Rgb, type RingKey, type RingPos } from '@arcward/core';

/** Feature flag gating the diegetic atmospheric Horizon Pull render pass (`?flags=horizon-cues`). */
export const HORIZON_CUES_FLAG = 'horizon-cues';

/**
 * Verified-unused execution order `PASS_ORDER.clouds + 83 = 393` (between `langmuir-foam` 391 and
 * `tangent-halo` 394, strictly before `PASS_ORDER.resolve` 800). Coalesces into depth-attached
 * `ctx.sharedColorPass` with reversed-Z `greater-equal` depth testing (`depthWriteEnabled: false`).
 */
export const HORIZON_CUES_PASS_ORDER = PASS_ORDER.clouds + 83;

/** Canonical Signature World Experience kinds mirrored from `#5674` (`WorldExperienceDeck`). */
export const WORLD_EXPERIENCE_KINDS = [
  'monolith-sanctuary',
  'biolum-bloom-valley',
  'tidal-mirror-basin',
  'geothermal-updraft-spire',
  'migration-corridor',
] as const;

export type WorldExperienceKind = (typeof WORLD_EXPERIENCE_KINDS)[number];

/** Diegetic long-range visual cue archetypes paired with Signature World Experiences. */
export const HORIZON_CUE_KINDS = [
  'light-shaft',
  'dusk-glow',
  'mirror-glint',
  'thermal-flock',
  'migration-ribbon',
] as const;

export type HorizonCueKind = (typeof HORIZON_CUE_KINDS)[number];

export type ExperiencePeakWindow = 'any' | 'dusk-night' | 'golden-hour' | 'midday';

/** Compact numeric GPU shader cue primitive kind (`0..5`). */
export const HORIZON_CUE_SHADER_KIND = {
  lightShaft: 0,
  duskGlow: 1,
  mirrorGlint: 2,
  thermalPlume: 3,
  thermalSoarer: 4,
  migrationRibbon: 5,
} as const;

export type HorizonCueShaderKind =
  (typeof HORIZON_CUE_SHADER_KIND)[keyof typeof HORIZON_CUE_SHADER_KIND];

/** Maximum regional Signature World Experience sites evaluated per frame (`3–5` nominal). */
export const HORIZON_CUES_MAX_SITES = 8;

/**
 * Maximum GPU billboard/ribbon primitives emitted in one instanced draw call (`draw(6, visible)`):
 * accommodates 8 regional sites including circling thermal soarers and distant migration ribbons.
 */
export const HORIZON_CUES_MAX_INSTANCES = 48;

/**
 * GPU instance stride in floats (`3 x vec4<f32>` = 12 floats = 48 bytes):
 * - `posScale`: `(relS_m, relU_m, baseH_m, widthM)`
 * - `heightTint`: `(heightM, tintR, tintG, tintB)`
 * - `motionFade`: `(shaderKind, phaseRad, gain, orbitRadiusOrSpeed)`
 */
export const HORIZON_CUES_INSTANCE_FLOATS = 12;
export const HORIZON_CUES_INSTANCE_BYTES = HORIZON_CUES_INSTANCE_FLOATS * 4;

/** Inner distance (m) below which diegetic horizon cues fully dissolve so physical geometry leads. */
export const HORIZON_CUES_MIN_DIST_M = 300;

/** Distance (m) at which near-arrival cue dissolution completes (`[300 m, 400 m]` smoothstep). */
export const HORIZON_CUES_NEAR_FADE_END_M = 400;

/** Maximum outer visibility range (m) for diegetic horizon cues across the ring horizon. */
export const HORIZON_CUES_MAX_DIST_M = 14_000;

/** Hue-preserving linear HDR radiance ceiling matching `HC_HDR_CAP` in `horizon-cues.wgsl`. */
export const HORIZON_CUES_HDR_CAP = 1.6;

/** Deterministic frozen simulation time (s) used when `prefers-reduced-motion` is active. */
export const HORIZON_CUES_FROZEN_TIME_S = 24.5;

/** Serenity gain threshold at or below which `HorizonCuesPass` takes its exact `0`-draw early skip. */
export const HORIZON_CUES_MIN_SERENITY_GAIN = 0.005;

/**
 * Local mirror of `#5674` `WorldExperienceSite` consumed by `HorizonCuesPass`.
 * Structurally compatible with `@arcward/worldgen`'s `WorldExperienceSite` once `#5674` merges.
 */
export interface HorizonCueSiteInput {
  readonly id: string;
  readonly kind: WorldExperienceKind;
  readonly ringKey?: RingKey;
  readonly pos: RingPos;
  readonly provinceStyleId?: string;
  readonly nameSeed: number;
  readonly radiusM: number;
  readonly cueRangeM: number;
  readonly cueKind: HorizonCueKind;
  readonly peakWindow: ExperiencePeakWindow;
  readonly discoveryRadiusM?: number;
  readonly updraftMps?: number;
  readonly corridorWaypoints?: readonly RingPos[];
  readonly cueRgb: Rgb;
}

export type HorizonCuesSkipReason =
  | 'none'
  | 'inactive'
  | 'serenity-muted'
  | 'no-sites'
  | 'out-of-range'
  | 'airless-or-wrecked'
  | 'unready';

export interface HorizonCuesPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly initialSites?: readonly HorizonCueSiteInput[];
}

export interface HorizonCuesDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export interface HorizonCuesPassStats {
  lastVisibleCount: number;
  lastActiveSiteCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastDaylight: number;
  lastTwilightGain: number;
  lastSerenityGain: number;
  lastSkippedReason: HorizonCuesSkipReason;
  lastBindGroupRebuilds: number;
}
