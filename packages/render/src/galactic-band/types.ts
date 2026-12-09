// Types & constants for Galactic Dust-Lane, Nebula Wisps & Deep-Space Starfield (`?flags=galactic-band`).

/** Feature flag gating this pass (`?flags=galactic-band`). */
export const GALACTIC_BAND_FLAG = 'galactic-band';

/**
 * Local pass order: strictly after `SkyPass`/`HifiSkyPass` (260) and `ArchOpticsPass` (262),
 * and before `SkyDelightersPass` (265) and `SceneCopyPass` (270), coalescing cleanly into the
 * opaque-to-sky `ctx.sharedColorPass` with hardware reversed-Z `depthCompare: 'equal'`.
 */
export const GALACTIC_BAND_PASS_ORDER = 263;

/** 7 x vec4<f32> = 28 floats = 112 bytes uniform buffer layout. */
export const GALACTIC_BAND_UNIFORM_FLOATS = 28;
export const GALACTIC_BAND_UNIFORM_BYTES = GALACTIC_BAND_UNIFORM_FLOATS * 4;

/** Daylight cutoff above which atmospheric rings fast-skip with 0 GPU draws. */
export const GALACTIC_BAND_MAX_DAY_SUN_VIS = 0.28;
/** Airless atmosphere density cutoff below which the deep-space band shines even in daylight. */
export const GALACTIC_BAND_VACUUM_DENSITY = 0.02;
/** WCAG-calm maximum additive HDR sky emission (zero strobe or garish saturation). */
export const GALACTIC_BAND_MAX_HDR = 0.35;

export interface GalacticBandOptions {
  /** Freezes subtle star scintillation cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface GalacticBandDebugOverride {
  /** Overrides visibility in [0, 1] (values > 0 force draw in tests). */
  readonly visibility?: number;
  /** Optional explicit animation time in seconds. */
  readonly timeS?: number;
}

export interface GalacticOrientation {
  readonly galX: readonly [number, number, number];
  readonly galY: readonly [number, number, number];
  readonly galN: readonly [number, number, number];
  /** Ring-seeded nebula palette accent blend in [0, 1). */
  readonly hueMix: number;
}
