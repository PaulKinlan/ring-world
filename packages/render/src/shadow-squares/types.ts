// Types & constants for Niven's Ringworld Orbiting Shadow-Square Eclipse Curtain,
// Tether Filaments & Rim Twilight Glow pass (`?flags=shadow-squares`).
import { SKY_PASS_ORDER } from '../sky/pass.ts';

/** Feature flag gating this pass (`?flags=shadow-squares`). */
export const SHADOW_SQUARES_FLAG = 'shadow-squares';

/**
 * Pass order: `264`, right after SkyPass/HifiSkyPass (260), ArchOpticsPass (262), and
 * GalacticBandPass (263), and before SkyDelightersPass (265), SceneCopy (270), Water (280),
 * and Atmosphere (300). Uses hardware early-Z `depthCompare: 'equal'` at reversed-Z 0.0 so
 * shadow squares silhouette cleanly over deep-space sky/stars while never painting over
 * foreground terrain or structures, and remain visible in water reflections.
 */
export const SHADOW_SQUARES_PASS_ORDER = SKY_PASS_ORDER + 4;

/** 8 vec4<f32> = 32 floats = 128 bytes. */
export const SHADOW_SQUARES_UNIFORM_FLOATS = 32;
export const SHADOW_SQUARES_UNIFORM_BYTES = SHADOW_SQUARES_UNIFORM_FLOATS * 4;

/** Height below datum (metres) automatically treated as deep underground (strict 0-draw skip). */
export const SHADOW_SQUARES_UNDERGROUND_H_M = -25;

/** Cave enclosure threshold [0, 1] above which sky vault is fully occluded underground. */
export const SHADOW_SQUARES_UNDERGROUND_ENCLOSURE = 0.85;

/** Depth below local surface height (metres) treated as subterranean when cave context is set. */
export const SHADOW_SQUARES_UNDERGROUND_DEPTH_M = 10;

/** WCAG-calm maximum HDR peak contribution for corona / diamond-ring flare. */
export const SHADOW_SQUARES_MAX_HDR = 1.85;

/** Constructor options for `ShadowSquaresPass`. */
export interface ShadowSquaresOptions {
  /** Initial enable toggle (default `true`). When `false`, `encode()` fast-skips with 0 draws. */
  readonly enabled?: boolean;
  /** Honors `prefers-reduced-motion`: freezes orbital drift & wire shimmer cleanly. */
  readonly reducedMotion?: boolean;
  /** Overall visual intensity multiplier in `[0, 2]` (default `1`). */
  readonly intensity?: number;
  /** Shadow-square wire filament glint gain in `[0, 2]` (default `1`). */
  readonly wireGlintGain?: number;
  /** Horizon twilight band modulation gain in `[0, 2]` (default `1`). */
  readonly twilightGain?: number;
}

/** Deterministic debug / test overrides for inspecting eclipse phases or timing states. */
export interface ShadowSquaresDebugOverride {
  /** Overrides shadow-square slot phase `[0, 1)` (`0` = plate centered overhead, `0.5` = sunlit gap). */
  readonly platePhase?: number;
  /** Overrides eclipse coverage fraction `[0, 1]` (`0` = clear noon, `0.5` = diamond ring, `1` = totality). */
  readonly eclipseAmount?: number;
  /** Overrides effective animation/orbital time in seconds (ignored for shimmer when reducedMotion=true). */
  readonly timeS?: number;
  /** Overrides master intensity `[0, 2]`. */
  readonly intensity?: number;
  /** Overrides wire glint gain `[0, 2]`. */
  readonly wireGlintGain?: number;
  /** Overrides twilight horizon gain `[0, 2]`. */
  readonly twilightGain?: number;
  /** Overrides underground state (`true` forces strict 0-draw skip). */
  readonly underground?: boolean;
}

/** Resolved per-frame shadow-square geometry & eclipse state (populated in-place, zero alloc). */
export interface MutableShadowSquaresState {
  count: number;
  pOverR: number;
  halfLenRad: number;
  slotPhase0: number;
  slotAngleRad: number;
  zp: number;
  camSNorm: number;
  silhouetteOpacity: number;
  rc: number;
  cCyl: number;
  halfWOverR: number;
  u0OverR: number;
  starAxisX: number;
  starAxisY: number;
  starAxisZ: number;
  effAlphaRad: number;
  starR: number;
  starG: number;
  starB: number;
  cosCoronaCone: number;
  eclipseAmt: number;
  penumbra: number;
  totality: number;
  diamondSide: number;
  pixAngApprox: number;
  airFade: number;
  animTimeRad: number;
  reducedMotion: boolean;
  intensity: number;
  wireGlintGain: number;
  twilightGain: number;
}

/** Read-only snapshot of `ShadowSquaresPass` state for tests and telemetry. */
export interface ShadowSquaresStats {
  readonly enabled: boolean;
  readonly useF16: boolean;
  readonly lastUsedF16: boolean;
  readonly lastDrawn: boolean;
  readonly lastCoalesced: boolean;
  readonly lastUploadedBytes: number;
  readonly lastEclipseAmount: number;
  readonly lastPenumbra: number;
}
