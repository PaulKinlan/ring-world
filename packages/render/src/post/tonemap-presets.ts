// Tonemap presets, art-dial types/defaults, WGSL shader composition, and bounded scalar helpers.
import { FRAME_UNIFORMS_WGSL, type Rgb } from '@arcward/core';
import { encodeCanvas, HDR_ENCODE_WGSL } from '../hdr/encode.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import tonemapBodyWgsl from './tonemap.wgsl?raw';

/** Baseline bloom mix factor from `demos/proof-of-look/src/main.js` (line 45). */
export const DEMO_BLOOM_MIX = 0.05;
/** Baseline grain scale (in 1/255 units) from `demos/proof-of-look/src/wgsl-passes.js` (line 1016). */
export const DEMO_GRAIN_STRENGTH = 1.5;
export const DEMO_PRE_EXPOSURE_SCALE = 1.1;
export const DEMO_SATURATION = 1.08;
export const DEMO_VIGNETTE = 0.45;
export const DEMO_SHADOW_TINT: Rgb = [0.96, 0.99, 1.06];
export const DEMO_HIGHLIGHT_TINT: Rgb = [1.04, 1.0, 0.95];
/** Solar yellow G-star linear colour (`packages/content/src/star-classes/yellow.json`). */
export const REFERENCE_STAR_RGB: Rgb = [1.0, 0.882, 0.828];

export const TONEMAP_PARAMS_FLOATS = 32; // 8 vec4<f32>
export const TONEMAP_PARAMS_BYTES = TONEMAP_PARAMS_FLOATS * 4; // 128

const MAX_FP16 = 65504;

export interface PostArtDials {
  /** Multiplier on `DEMO_BLOOM_MIX` (1 = designed look, 0 = bloom off). */
  readonly bloom: number;
  /** Multiplier on `DEMO_GRAIN_STRENGTH` (1 = designed look, 0 = grain off). */
  readonly grain: number;
  /** Exposure offset in EV stops. */
  readonly exposureCompensation: number;
  /** Linear exposure multiplier applied directly in manual mode or on top of auto exposure. */
  readonly manualExposure: number;
  /** Uses the compute luminance histogram exposure state when true. */
  readonly autoExposure: boolean;
  /** Partial chromatic adaptation toward the star's linear RGB relative to `REFERENCE_STAR_RGB`. */
  readonly whiteBalanceStrength: number;
  /** Optional explicit linear RGB white-balance multiplier; null derives it from `RingSpec.star`. */
  readonly whiteBalanceOverride: Rgb | null;
  /** Cool/warm shadow tint applied before the ACES curve. */
  readonly shadowTint: Rgb;
  /** Cool/warm highlight tint applied before the ACES curve. */
  readonly highlightTint: Rgb;
  /** Display-linear shadow-weighted lift (0 = identity). */
  readonly lift: Rgb;
  /** Display-linear midtone gamma (1 = identity). */
  readonly gamma: Rgb;
  /** Display-linear highlight gain (1 = identity). */
  readonly gain: Rgb;
  /** Post-tone-map saturation multiplier (1 = unchanged, 1.08 = demo default). */
  readonly saturation: number;
  /** Radial vignette factor (0.45 = demo default; raise for comfort vignette per design 30). */
  readonly vignette: number;
  /** Scale right before the ACES fit (1.1 = demo default). */
  readonly preExposureScale: number;
  /** Eclipse shadow-edge penumbra cool-indigo / warm-amber colour grade strength (1 = default, 0 = off). */
  readonly eclipsePenumbraTint?: number;
}

export interface GradePreset {
  readonly id: GradePresetId;
  readonly label: string;
  readonly shadowTint: Rgb;
  readonly highlightTint: Rgb;
  readonly lift: Rgb;
  readonly gamma: Rgb;
  readonly gain: Rgb;
  readonly saturation: number;
  readonly vignette: number;
}

export type GradePresetId =
  | 'arcward-default'
  | 'golden-hour'
  | 'high-day'
  | 'long-dusk'
  | 'neutral';

export const GRADE_PRESETS: Readonly<Record<GradePresetId, GradePreset>> = {
  'arcward-default': {
    id: 'arcward-default',
    label: 'Arcward default',
    shadowTint: DEMO_SHADOW_TINT,
    highlightTint: DEMO_HIGHLIGHT_TINT,
    lift: [0, 0, 0],
    gamma: [1, 1, 1],
    gain: [1, 1, 1],
    saturation: DEMO_SATURATION,
    vignette: DEMO_VIGNETTE,
  },
  'golden-hour': {
    id: 'golden-hour',
    label: 'Golden hour',
    shadowTint: [0.94, 0.98, 1.08],
    highlightTint: [1.07, 1.0, 0.92],
    lift: [0.008, 0.004, 0.012],
    gamma: [1.01, 1.0, 0.98],
    gain: [1.03, 1.0, 0.96],
    saturation: 1.1,
    vignette: 0.48,
  },
  'high-day': {
    id: 'high-day',
    label: 'High day',
    shadowTint: [0.97, 0.99, 1.03],
    highlightTint: [1.01, 1.0, 0.98],
    lift: [0, 0, 0],
    gamma: [0.99, 1.0, 1.0],
    gain: [1, 1, 1],
    saturation: 1.04,
    vignette: 0.35,
  },
  'long-dusk': {
    id: 'long-dusk',
    label: 'Long dusk',
    shadowTint: [0.9, 0.95, 1.12],
    highlightTint: [1.08, 0.98, 0.9],
    lift: [0.004, 0.008, 0.02],
    gamma: [0.98, 0.99, 1.02],
    gain: [1.02, 0.99, 0.97],
    saturation: 1.06,
    vignette: 0.55,
  },
  neutral: {
    id: 'neutral',
    label: 'Neutral',
    shadowTint: [1, 1, 1],
    highlightTint: [1, 1, 1],
    lift: [0, 0, 0],
    gamma: [1, 1, 1],
    gain: [1, 1, 1],
    saturation: 1.0,
    vignette: 0.0,
  },
};

export const DEFAULT_POST_DIALS: Readonly<PostArtDials> = {
  bloom: 1.0,
  grain: 1.0,
  exposureCompensation: 0.0,
  manualExposure: 1.0,
  autoExposure: true,
  whiteBalanceStrength: 0.25,
  whiteBalanceOverride: null,
  shadowTint: DEMO_SHADOW_TINT,
  highlightTint: DEMO_HIGHLIGHT_TINT,
  lift: [0, 0, 0],
  gamma: [1, 1, 1],
  gain: [1, 1, 1],
  saturation: DEMO_SATURATION,
  vignette: DEMO_VIGNETTE,
  preExposureScale: DEMO_PRE_EXPOSURE_SCALE,
  eclipsePenumbraTint: 1.0,
};

/** Full composed WGSL source for the final tone map and grade shader. */
export const POST_TONEMAP_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, HDR_ENCODE_WGSL, tonemapBodyWgsl);

/** Builds tone-map WGSL with optional `shader-f16` post-ACES FP16 registers (#736). */
export function buildTonemapWgsl(useF16: boolean): string {
  if (!useF16) return POST_TONEMAP_WGSL;
  return `enable f16;\n${POST_TONEMAP_WGSL.replace(
    'alias tf16 = f32;\nalias tvec3 = vec3<f32>;',
    'alias tf16 = f16;\nalias tvec3 = vec3<f16>;',
  )}`;
}

/** Pre-composed `shader-f16` tone-map WGSL. */
export const POST_TONEMAP_F16_WGSL = buildTonemapWgsl(true);

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function finiteClamp(
  v: number | undefined,
  lo: number,
  hi: number,
  fallback: number,
): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function sanitize(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, MAX_FP16);
}

export function finiteRgb(
  src: Rgb | readonly [number, number, number] | undefined,
  fallback: Rgb,
  minVal = -Infinity,
): [number, number, number] {
  return [
    Math.max(finiteOr(src?.[0], fallback[0]), minVal),
    Math.max(finiteOr(src?.[1], fallback[1]), minVal),
    Math.max(finiteOr(src?.[2], fallback[2]), minVal),
  ];
}

export function writeRgb(
  out: Float32Array,
  offset: number,
  src: Rgb | readonly [number, number, number] | undefined,
  fallback: Rgb,
  minVal = -Infinity,
): void {
  for (let i = 0; i < 3; i++) {
    out[offset + i] = Math.max(finiteOr(src?.[i], fallback[i] as number), minVal);
  }
}

export function encodeCanvasExtended(rgb: Rgb): [number, number, number] {
  return encodeCanvas(rgb);
}
