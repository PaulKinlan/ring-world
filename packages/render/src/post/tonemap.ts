// Filmic ACES tone map, star-class white balance, named grade presets, lift/gamma/gain, vignette
// and grain (docs/tasks/render-post.md). Defaults match demos/proof-of-look/src/wgsl-passes.js
// (`POST`, lines 991–1018).
import { FRAME_UNIFORMS_WGSL, type OutputRange, type Rgb } from '@arcward/core';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { encodeCanvas, HDR_ENCODE_WGSL } from '../hdr/encode.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { luminanceRec709 } from './exposure.ts';
import { hdrGain } from './hdr-gain.ts';
import tonemapBodyWgsl from './tonemap.wgsl?raw';

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;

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

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function finiteClamp(v: number | undefined, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sanitize(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, MAX_FP16);
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

/** Returns a new dial object with the named colour grade preset applied. */
export function applyGradePreset(dials: PostArtDials, id: GradePresetId): PostArtDials {
  const base = dials ?? DEFAULT_POST_DIALS;
  const p =
    typeof id === 'string' && Object.hasOwn(GRADE_PRESETS, id)
      ? GRADE_PRESETS[id]
      : GRADE_PRESETS['arcward-default'];
  return {
    ...base,
    shadowTint: p.shadowTint,
    highlightTint: p.highlightTint,
    lift: p.lift,
    gamma: p.gamma,
    gain: p.gain,
    saturation: p.saturation,
    vignette: p.vignette,
  };
}

/**
 * Computes a luminance-preserving partial white-balance gain from a star's linear `colorRGB`
 * relative to the solar yellow reference (`REFERENCE_STAR_RGB`). Preserves alien star tints while
 * keeping extreme red-dwarf or blue-white rings readable (design 33, pillars 1 & 10).
 */
export function computeStarWhiteBalance(
  starColorRgb: Rgb,
  strength: number = DEFAULT_POST_DIALS.whiteBalanceStrength,
): [number, number, number] {
  const s = finiteClamp(strength, 0, 1, DEFAULT_POST_DIALS.whiteBalanceStrength);
  if (s <= 0) return [1, 1, 1];
  const sr = Math.max(finiteOr(starColorRgb?.[0], REFERENCE_STAR_RGB[0]), 0.05);
  const sg = Math.max(finiteOr(starColorRgb?.[1], REFERENCE_STAR_RGB[1]), 0.05);
  const sb = Math.max(finiteOr(starColorRgb?.[2], REFERENCE_STAR_RGB[2]), 0.05);
  const rawR = clamp(REFERENCE_STAR_RGB[0] / sr, 0.5, 2.0);
  const rawG = clamp(REFERENCE_STAR_RGB[1] / sg, 0.5, 2.0);
  const rawB = clamp(REFERENCE_STAR_RGB[2] / sb, 0.5, 2.0);
  const r = 1 + (rawR - 1) * s;
  const g = 1 + (rawG - 1) * s;
  const b = 1 + (rawB - 1) * s;
  const lum = Math.max(luminanceRec709(r, g, b), 1e-6);
  return [r / lum, g / lum, b / lum];
}

/** CPU mirror of Stephen Hill's ACES RRT+ODT fitted curve in `tonemap.wgsl`. */
export function acesFitted(rgb: Rgb): [number, number, number] {
  const x = sanitize(rgb?.[0]);
  const y = sanitize(rgb?.[1]);
  const z = sanitize(rgb?.[2]);
  const v0 = 0.59719 * x + 0.35458 * y + 0.04823 * z;
  const v1 = 0.076 * x + 0.90834 * y + 0.01566 * z;
  const v2 = 0.0284 * x + 0.13383 * y + 0.83777 * z;
  const r0 = (v0 * (v0 + 0.0245786) - 0.000090537) / (v0 * (0.983729 * v0 + 0.432951) + 0.238081);
  const r1 = (v1 * (v1 + 0.0245786) - 0.000090537) / (v1 * (0.983729 * v1 + 0.432951) + 0.238081);
  const r2 = (v2 * (v2 + 0.0245786) - 0.000090537) / (v2 * (0.983729 * v2 + 0.432951) + 0.238081);
  return [
    clamp(1.60475 * r0 - 0.53108 * r1 - 0.07367 * r2, 0, 1),
    clamp(-0.10208 * r0 + 1.10813 * r1 - 0.00605 * r2, 0, 1),
    clamp(-0.00327 * r0 - 0.07276 * r1 + 1.07602 * r2, 0, 1),
  ];
}

function grainHashCpu(x: number, y: number): number {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

function linearToSrgbChannel(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
}

function srgbToLinearChannel(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

/** Direct transcription of `fsFinal` from `demos/proof-of-look/src/wgsl-passes.js` (lines 1002–1018). */
export function demoPostReference(opts: {
  readonly hdr: Rgb;
  readonly bloom: Rgb;
  readonly exposure: number;
  readonly bloomMix: number;
  readonly uv: readonly [number, number];
  readonly fragPos?: readonly [number, number];
  readonly grainSeed?: number;
  readonly includeGrain?: boolean;
}): [number, number, number] {
  const k = opts.bloomMix;
  let r = (opts.hdr[0] * (1 - k) + opts.bloom[0] * k) * opts.exposure;
  let g = (opts.hdr[1] * (1 - k) + opts.bloom[1] * k) * opts.exposure;
  let b = (opts.hdr[2] * (1 - k) + opts.bloom[2] * k) * opts.exposure;
  const l = luminanceRec709(r, g, b);
  const t = smoothstep(0.05, 0.6, l);
  r = r * (0.96 + (1.04 - 0.96) * t);
  g = g * (0.99 + (1.0 - 0.99) * t);
  b = b * (1.06 + (0.95 - 1.06) * t);
  [r, g, b] = acesFitted([r * 1.1, g * 1.1, b * 1.1]);
  const lo = luminanceRec709(r, g, b);
  r = lo + (r - lo) * 1.08;
  g = lo + (g - lo) * 1.08;
  b = lo + (b - lo) * 1.08;
  const qx = opts.uv[0] - 0.5;
  const qy = opts.uv[1] - 0.5;
  const vig = 1 - (qx * qx + qy * qy) * 0.45;
  r = Math.max(r * vig, 0) ** (1 / 2.2);
  g = Math.max(g * vig, 0) ** (1 / 2.2);
  b = Math.max(b * vig, 0) ** (1 / 2.2);
  if (opts.includeGrain) {
    const fx = opts.fragPos?.[0] ?? 0;
    const fy = opts.fragPos?.[1] ?? 0;
    const seed = opts.grainSeed ?? 0;
    const n = ((grainHashCpu(fx + seed, fy + seed) - 0.5) / 255) * 1.5;
    r += n;
    g += n;
    b += n;
  }
  return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)];
}

/** CPU mirror of `fsTonemap` in `tonemap.wgsl`. */
export function evaluateTonemapCpu(opts: {
  readonly hdr: Rgb;
  readonly bloom: Rgb;
  readonly exposure: number;
  readonly dials: PostArtDials;
  readonly whiteBalance?: Rgb;
  readonly artDialBloom?: number;
  readonly artDialGrain?: number;
  readonly exposureCompensationStops?: number;
  readonly uv: readonly [number, number];
  readonly fragPos?: readonly [number, number];
  readonly grainSeed?: number;
  readonly gammaEncode?: boolean;
  /** Optional `frame.sunDir.w` star visibility in `[0, 1]` for penumbra temperature grading (defaults to `1`). */
  readonly sunVisible?: number;
  /** `TM_HDR`: the hdrHeadroom dial (1..4). Left out or 1: no gain. */
  readonly hdrHeadroom?: number;
  /** `params.reserved.w`: the HDR gain limit 0..1. Left out: 1. */
  readonly hdrLimit?: number;
  /** `TM_EXTENDED`: return the extended canvas encoding (may exceed 1) instead of sRGB. */
  readonly extended?: boolean;
}): [number, number, number] {
  const d = opts?.dials ?? DEFAULT_POST_DIALS;
  const wbRaw = opts?.whiteBalance ?? d.whiteBalanceOverride ?? [1, 1, 1];
  const wb0 = Math.max(0, finiteOr(wbRaw?.[0], 1));
  const wb1 = Math.max(0, finiteOr(wbRaw?.[1], 1));
  const wb2 = Math.max(0, finiteOr(wbRaw?.[2], 1));
  const bloomMix = finiteClamp(
    DEMO_BLOOM_MIX * finiteOr(d.bloom, 0) * finiteOr(opts?.artDialBloom ?? 1, 1),
    0,
    1,
    0,
  );
  const h0 = sanitize(opts?.hdr?.[0]);
  const h1 = sanitize(opts?.hdr?.[1]);
  const h2 = sanitize(opts?.hdr?.[2]);
  const b0 = sanitize(opts?.bloom?.[0]);
  const b1 = sanitize(opts?.bloom?.[1]);
  const b2 = sanitize(opts?.bloom?.[2]);
  const comp = finiteClamp(
    finiteOr(d.exposureCompensation, 0) + finiteOr(opts?.exposureCompensationStops ?? 0, 0),
    -20,
    20,
    0,
  );
  const safeExposure = Number.isFinite(opts?.exposure) && opts.exposure > 0 ? opts.exposure : 1;
  const safeManual = Math.max(0, finiteOr(d.manualExposure, 1));
  const expScale = safeExposure * safeManual * 2 ** comp;

  let r = Math.max((h0 * (1 - bloomMix) + b0 * bloomMix) * expScale * wb0, 0);
  let g = Math.max((h1 * (1 - bloomMix) + b1 * bloomMix) * expScale * wb1, 0);
  let b = Math.max((h2 * (1 - bloomMix) + b2 * bloomMix) * expScale * wb2, 0);

  const sunVis = finiteClamp(opts?.sunVisible ?? 1, 0, 1, 1);
  const penumbra =
    clamp(4 * sunVis * (1 - sunVis), 0, 1) * finiteClamp(d.eclipsePenumbraTint ?? 1, 0, 2, 1);
  const st0 = Math.max(0, finiteOr(d.shadowTint?.[0], DEMO_SHADOW_TINT[0]));
  const st1 = Math.max(0, finiteOr(d.shadowTint?.[1], DEMO_SHADOW_TINT[1]));
  const st2 = Math.max(0, finiteOr(d.shadowTint?.[2], DEMO_SHADOW_TINT[2]));
  const ht0 = Math.max(0, finiteOr(d.highlightTint?.[0], DEMO_HIGHLIGHT_TINT[0]));
  const ht1 = Math.max(0, finiteOr(d.highlightTint?.[1], DEMO_HIGHLIGHT_TINT[1]));
  const ht2 = Math.max(0, finiteOr(d.highlightTint?.[2], DEMO_HIGHLIGHT_TINT[2]));
  const sTintR = st0 + (0.8 - st0) * 0.65 * penumbra;
  const sTintG = st1 + (0.88 - st1) * 0.65 * penumbra;
  const sTintB = st2 + (1.24 - st2) * 0.65 * penumbra;
  const hTintR = ht0 + (1.18 - ht0) * 0.65 * penumbra;
  const hTintG = ht1 + (0.96 - ht1) * 0.65 * penumbra;
  const hTintB = ht2 + (0.78 - ht2) * 0.65 * penumbra;

  const lumaIn = luminanceRec709(r, g, b);
  const splitT = smoothstep(0.05, 0.6, lumaIn);
  r *= sTintR + (hTintR - sTintR) * splitT;
  g *= sTintG + (hTintG - sTintG) * splitT;
  b *= sTintB + (hTintB - sTintB) * splitT;

  const preScale = Math.max(0, finiteOr(d.preExposureScale, DEMO_PRE_EXPOSURE_SCALE));
  // 42-hdr-sky: the gain is driven by the luminance that goes into the filmic curve.
  const hdrOn = opts?.hdrHeadroom !== undefined;
  const hdrFactor = hdrOn
    ? hdrGain(
        luminanceRec709(r * preScale, g * preScale, b * preScale),
        opts?.hdrHeadroom ?? 1,
        opts?.hdrLimit ?? 1,
      )
    : 1;
  [r, g, b] = acesFitted([r * preScale, g * preScale, b * preScale]);

  const gain0 = Math.max(finiteOr(d.gain?.[0], 1), 0);
  const gain1 = Math.max(finiteOr(d.gain?.[1], 1), 0);
  const gain2 = Math.max(finiteOr(d.gain?.[2], 1), 0);
  const lift0 = finiteOr(d.lift?.[0], 0);
  const lift1 = finiteOr(d.lift?.[1], 0);
  const lift2 = finiteOr(d.lift?.[2], 0);
  const gamma0 = Math.max(finiteOr(d.gamma?.[0], 1), 0.05);
  const gamma1 = Math.max(finiteOr(d.gamma?.[1], 1), 0.05);
  const gamma2 = Math.max(finiteOr(d.gamma?.[2], 1), 0.05);
  r = clamp(r * gain0 + lift0 * (1 - r), 0, 1) ** (1 / gamma0);
  g = clamp(g * gain1 + lift1 * (1 - g), 0, 1) ** (1 / gamma1);
  b = clamp(b * gain2 + lift2 * (1 - b), 0, 1) ** (1 / gamma2);

  const sat = Math.max(0, finiteOr(d.saturation, DEMO_SATURATION));
  const lumaOut = luminanceRec709(r, g, b);
  r = Math.max(lumaOut + (r - lumaOut) * sat, 0);
  g = Math.max(lumaOut + (g - lumaOut) * sat, 0);
  b = Math.max(lumaOut + (b - lumaOut) * sat, 0);

  const qx = finiteOr(opts?.uv?.[0], 0.5) - 0.5;
  const qy = finiteOr(opts?.uv?.[1], 0.5) - 0.5;
  const vigStrength = Math.max(0, finiteOr(d.vignette, DEMO_VIGNETTE));
  const vig = clamp(1 - (qx * qx + qy * qy) * vigStrength, 0, 1);
  r *= vig;
  g *= vig;
  b *= vig;

  if (hdrOn) {
    r *= hdrFactor;
    g *= hdrFactor;
    b *= hdrFactor;
  }
  if (opts?.extended) {
    const e = encodeCanvas([r, g, b]);
    const amp =
      Math.max(
        0,
        DEMO_GRAIN_STRENGTH * finiteOr(d.grain, 0) * finiteOr(opts?.artDialGrain ?? 1, 1),
      ) / 255;
    let n = 0;
    if (amp > 0) {
      const fx = finiteOr(opts?.fragPos?.[0] ?? 0, 0);
      const fy = finiteOr(opts?.fragPos?.[1] ?? 0, 0);
      const seed = finiteOr(opts?.grainSeed ?? 0, 0);
      n = (grainHashCpu(fx + seed, fy + seed) - 0.5) * amp;
    }
    return [Math.max(e[0] + n, 0), Math.max(e[1] + n, 0), Math.max(e[2] + n, 0)];
  }

  if (opts?.gammaEncode !== false) {
    r = linearToSrgbChannel(r);
    g = linearToSrgbChannel(g);
    b = linearToSrgbChannel(b);
  }

  const grainAmp =
    Math.max(0, DEMO_GRAIN_STRENGTH * finiteOr(d.grain, 0) * finiteOr(opts?.artDialGrain ?? 1, 1)) /
    255;
  if (grainAmp > 0) {
    const fx = finiteOr(opts?.fragPos?.[0] ?? 0, 0);
    const fy = finiteOr(opts?.fragPos?.[1] ?? 0, 0);
    const seed = finiteOr(opts?.grainSeed ?? 0, 0);
    const n = (grainHashCpu(fx + seed, fy + seed) - 0.5) * grainAmp;
    if (opts?.gammaEncode !== false) {
      r += n;
      g += n;
      b += n;
    } else {
      r = srgbToLinearChannel(linearToSrgbChannel(r) + n);
      g = srgbToLinearChannel(linearToSrgbChannel(g) + n);
      b = srgbToLinearChannel(linearToSrgbChannel(b) + n);
    }
  }

  return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)];
}

export interface PackTonemapInputs {
  readonly dials: PostArtDials;
  readonly whiteBalance: Rgb;
  readonly grainSeed: number;
  readonly artDialBloom?: number;
  readonly artDialGrain?: number;
  readonly exposureCompensationStops?: number;
  /** Multiply bloom & grain by `frame.artDials.zw` in WGSL when no explicit CPU override is supplied. */
  readonly useFrameArtDials?: boolean;
  /** Add `frame.exposure.z` EV stops in WGSL when no explicit CPU override is supplied. */
  readonly useFrameExposureComp?: boolean;
  /** HDR gain limit 0..1 (`areaLimit * flashLimit`, post/hdr-gain.ts). Left out: 0, no gain. */
  readonly hdrLimit?: number;
}

/** Writes `TonemapParams` (32 floats / 128 bytes) into `out` with zero allocations. */
export function packTonemapParams(out: Float32Array, input: PackTonemapInputs): void {
  const d = input?.dials ?? DEFAULT_POST_DIALS;
  const wb = d.whiteBalanceOverride ?? input?.whiteBalance;
  out[0] = finiteClamp(
    DEMO_BLOOM_MIX * finiteOr(d.bloom, 0) * finiteOr(input?.artDialBloom ?? 1, 1),
    0,
    1,
    0,
  );
  out[1] = Math.max(0, finiteOr(d.manualExposure, 1));
  out[2] = finiteClamp(
    finiteOr(d.exposureCompensation, 0) + finiteOr(input?.exposureCompensationStops ?? 0, 0),
    -20,
    20,
    0,
  );
  out[3] = d.autoExposure ? 1 : 0;

  out[4] = Math.max(0, finiteOr(wb?.[0], 1));
  out[5] = Math.max(0, finiteOr(wb?.[1], 1));
  out[6] = Math.max(0, finiteOr(wb?.[2], 1));
  out[7] = Math.max(0, finiteOr(d.vignette, DEMO_VIGNETTE));

  out[8] = Math.max(0, finiteOr(d.shadowTint?.[0], DEMO_SHADOW_TINT[0]));
  out[9] = Math.max(0, finiteOr(d.shadowTint?.[1], DEMO_SHADOW_TINT[1]));
  out[10] = Math.max(0, finiteOr(d.shadowTint?.[2], DEMO_SHADOW_TINT[2]));
  out[11] = Math.max(0, finiteOr(d.preExposureScale, DEMO_PRE_EXPOSURE_SCALE));

  out[12] = Math.max(0, finiteOr(d.highlightTint?.[0], DEMO_HIGHLIGHT_TINT[0]));
  out[13] = Math.max(0, finiteOr(d.highlightTint?.[1], DEMO_HIGHLIGHT_TINT[1]));
  out[14] = Math.max(0, finiteOr(d.highlightTint?.[2], DEMO_HIGHLIGHT_TINT[2]));
  out[15] = Math.max(0, finiteOr(d.saturation, DEMO_SATURATION));

  out[16] = finiteOr(d.lift?.[0], 0);
  out[17] = finiteOr(d.lift?.[1], 0);
  out[18] = finiteOr(d.lift?.[2], 0);
  out[19] =
    Math.max(
      0,
      DEMO_GRAIN_STRENGTH * finiteOr(d.grain, 0) * finiteOr(input?.artDialGrain ?? 1, 1),
    ) / 255;

  out[20] = Math.max(finiteOr(d.gamma?.[0], 1), 0.05);
  out[21] = Math.max(finiteOr(d.gamma?.[1], 1), 0.05);
  out[22] = Math.max(finiteOr(d.gamma?.[2], 1), 0.05);
  out[23] = finiteOr(input?.grainSeed, 0);

  out[24] = Math.max(finiteOr(d.gain?.[0], 1), 0);
  out[25] = Math.max(finiteOr(d.gain?.[1], 1), 0);
  out[26] = Math.max(finiteOr(d.gain?.[2], 1), 0);
  out[27] = input?.useFrameArtDials ? 1 : 0;

  out[28] = input?.useFrameExposureComp ? 1 : 0;
  out[29] = finiteClamp(d.eclipsePenumbraTint ?? 1, 0, 2, 1);
  out[30] = 0;
  out[31] = finiteClamp(input?.hdrLimit, 0, 1, 0);
}

export interface TonemapEncodeOptions {
  readonly frameUniforms: GPUBuffer;
  readonly sceneView: GPUTextureView;
  readonly bloomView: GPUTextureView;
  readonly exposureStateBuffer: GPUBuffer;
  readonly outputView: GPUTextureView;
  readonly outputFormat: GPUTextureFormat;
  /**
   * What the output shows (42-hdr-sky). `extended` selects the pipeline with the highlight
   * gain and the extended canvas encoding; anything else is the standard pipeline, which
   * is unchanged. Left out: `standard`.
   */
  readonly outputRange?: OutputRange;
  /** For tests: run the gain (TM_HDR) on a standard output, to prove H = 1 changes no byte. */
  readonly forceHdrGain?: boolean;
  readonly params: Float32Array;
  /** Optional output target pixel width for explicit viewport/scissor enforcement. */
  readonly outputWidth?: number;
  /** Optional output target pixel height for explicit viewport/scissor enforcement. */
  readonly outputHeight?: number;
}

const SPEC_SLOT_COUNT = 128;

interface TonemapFormatCache {
  readonly base: GPURenderPipeline;
  readonly spec: Array<GPURenderPipeline | null>;
  readonly pending: Uint8Array;
}

/** GPU render stage applying bloom mix, exposure, ACES tone map, grade, vignette and grain. */
export class PostToneMapStage {
  readonly #device: GPUDevice;
  readonly #module: GPUShaderModule;
  readonly #layout: GPUBindGroupLayout;
  readonly #pipelineLayout: GPUPipelineLayout;
  readonly #sampler: GPUSampler;
  readonly #paramsBuffer: GPUBuffer;
  /** Keyed by output format plus the HDR variant, so a range switch builds only its own pipeline. */
  readonly #pipelines = new Map<string, TonemapFormatCache>();
  readonly #attachment: GPURenderPassColorAttachment;
  readonly #passDesc: GPURenderPassDescriptor;
  #bindGroups = new WeakMap<
    GPUTextureView,
    { frame: GPUBuffer; bloom: GPUTextureView; exposure: GPUBuffer; group: GPUBindGroup }
  >();
  #generation = 0;
  #destroyed = false;
  #usingF16 = false;
  readonly #lastUploadedParams = new Float32Array(TONEMAP_PARAMS_FLOATS);
  #paramsUploaded = false;
  #lastUploadedBytes = 0;
  readonly #pendingSpecialized = new Set<Promise<void>>();

  constructor(device: GPUDevice) {
    this.#device = device;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      this.#sampler = device.createSampler({
        label: 'post.tonemap.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      paramsBuffer = device.createBuffer({
        label: 'post.tonemap.params',
        size: TONEMAP_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#paramsBuffer = paramsBuffer;
      this.#layout = device.createBindGroupLayout({
        label: 'post.tonemap',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float' },
          },
          {
            binding: 3,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'float' },
          },
          { binding: 4, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
          {
            binding: 5,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });
      this.#pipelineLayout = device.createPipelineLayout({
        label: 'post.tonemap',
        bindGroupLayouts: [this.#layout],
      });
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      this.#module = device.createShaderModule({
        label: 'post.tonemap',
        code: hasF16 ? POST_TONEMAP_F16_WGSL : POST_TONEMAP_WGSL,
      });
      this.#usingF16 = hasF16;
      this.#attachment = {
        view: undefined as unknown as GPUTextureView,
        loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        storeOp: 'store',
      };
      this.#passDesc = { label: 'post.tonemap', colorAttachments: [this.#attachment] };
    } catch (err) {
      safeDestroy(paramsBuffer);
      throw err;
    }
  }

  /** True when the tone-map stage compiled with hardware `shader-f16` (false after `destroy()`). */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Uniform bytes uploaded to the GPU on the most recent `encode()` call (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** Number of in-flight async specialized tone-map render pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecialized.size;
  }

  /** Resolves once all currently in-flight specialized tone-map pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecialized.size > 0) {
      await Promise.allSettled(Array.from(this.#pendingSpecialized));
    }
  }

  #pipelineFor(
    format: GPUTextureFormat,
    params: Float32Array,
    extended = false,
    forceHdrGain = false,
  ): GPURenderPipeline {
    const gammaEncode = !format.endsWith('-srgb');
    const hdr = extended || forceHdrGain;
    const key = extended ? `${format}|extended` : forceHdrGain ? `${format}|gain` : format;
    let cache = this.#pipelines.get(key);
    if (!cache) {
      const base = this.#device.createRenderPipeline({
        label: `post.tonemap.${key}`,
        layout: this.#pipelineLayout,
        vertex: { module: this.#module, entryPoint: 'vsFull' },
        fragment: {
          module: this.#module,
          entryPoint: 'fsTonemap',
          targets: [{ format }],
          constants: {
            GAMMA_ENCODE: gammaEncode ? 1 : 0,
            TM_HDR: hdr ? 1 : 0,
            TM_EXTENDED: extended ? 1 : 0,
          },
        },
        primitive: { topology: 'triangle-list' },
      });
      cache = {
        base,
        spec: new Array<GPURenderPipeline | null>(SPEC_SLOT_COUNT).fill(null),
        pending: new Uint8Array(SPEC_SLOT_COUNT),
      };
      this.#pipelines.set(key, cache);
    }

    const hasBloom = (params[0] ?? 0) > 0;
    const hasGrain = (params[19] ?? 0) > 0;
    const g0 = Math.max(params[20] ?? 1, 0.05);
    const g1 = Math.max(params[21] ?? 1, 0.05);
    const g2 = Math.max(params[22] ?? 1, 0.05);
    const hasGamma = Math.abs(g0 - 1) > 1e-4 || Math.abs(g1 - 1) > 1e-4 || Math.abs(g2 - 1) > 1e-4;
    const gain0 = Math.max(params[24] ?? 1, 0);
    const gain1 = Math.max(params[25] ?? 1, 0);
    const gain2 = Math.max(params[26] ?? 1, 0);
    const hasLiftGain =
      Math.abs(gain0 - 1) > 1e-5 ||
      Math.abs(gain1 - 1) > 1e-5 ||
      Math.abs(gain2 - 1) > 1e-5 ||
      Math.abs(params[16] ?? 0) > 1e-5 ||
      Math.abs(params[17] ?? 0) > 1e-5 ||
      Math.abs(params[18] ?? 0) > 1e-5;
    const hasVignette = (params[7] ?? 0) > 0;
    const checkArtDial = (params[27] ?? 0) > 0.5;
    const slot =
      (gammaEncode ? 1 : 0) |
      (hasBloom ? 2 : 0) |
      (hasGrain ? 4 : 0) |
      (hasGamma ? 8 : 0) |
      (hasLiftGain ? 16 : 0) |
      (hasVignette ? 32 : 0) |
      (checkArtDial ? 64 : 0);

    const specialized = cache.spec[slot];
    if (specialized) return specialized;

    const createAsync = this.#device.createRenderPipelineAsync;
    if (typeof createAsync === 'function' && cache.pending[slot] === 0) {
      cache.pending[slot] = 1;
      const gen = this.#generation;
      const formatCache = cache;
      const p = createAsync
        .call(this.#device, {
          label: `post.tonemap.${key}.spec-${slot}`,
          layout: this.#pipelineLayout,
          vertex: { module: this.#module, entryPoint: 'vsFull' },
          fragment: {
            module: this.#module,
            entryPoint: 'fsTonemap',
            targets: [{ format }],
            constants: {
              GAMMA_ENCODE: gammaEncode ? 1 : 0,
              TM_USE_SPEC: 1,
              TM_HAS_BLOOM: hasBloom ? 1 : 0,
              TM_HAS_GRAIN: hasGrain ? 1 : 0,
              TM_HAS_GAMMA: hasGamma ? 1 : 0,
              TM_HAS_LIFT_GAIN: hasLiftGain ? 1 : 0,
              TM_HAS_VIGNETTE: hasVignette ? 1 : 0,
              TM_CHECK_ART_DIAL: checkArtDial ? 1 : 0,
              TM_HDR: hdr ? 1 : 0,
              TM_EXTENDED: extended ? 1 : 0,
            },
          },
          primitive: { topology: 'triangle-list' },
        })
        .then(
          (pipe) => {
            formatCache.pending[slot] = 0;
            if (!this.#destroyed && gen === this.#generation) {
              formatCache.spec[slot] = pipe;
            }
          },
          () => {
            formatCache.pending[slot] = 0;
          },
        )
        .finally(() => {
          this.#pendingSpecialized.delete(p);
        });
      this.#pendingSpecialized.add(p);
    }
    return cache.base;
  }

  encode(encoder: GPUCommandEncoder, opts: TonemapEncodeOptions): void {
    if (this.#destroyed) return;
    let paramsDirty = !this.#paramsUploaded;
    if (!paramsDirty) {
      for (let i = 0; i < TONEMAP_PARAMS_FLOATS; i++) {
        if (opts.params[i] !== this.#lastUploadedParams[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        opts.params.buffer,
        opts.params.byteOffset,
        TONEMAP_PARAMS_BYTES,
      );
      this.#lastUploadedParams.set(opts.params.subarray(0, TONEMAP_PARAMS_FLOATS));
      this.#paramsUploaded = true;
      this.#lastUploadedBytes = TONEMAP_PARAMS_BYTES;
    } else {
      this.#lastUploadedBytes = 0;
    }
    let cached = this.#bindGroups.get(opts.sceneView);
    if (
      !cached ||
      cached.frame !== opts.frameUniforms ||
      cached.bloom !== opts.bloomView ||
      cached.exposure !== opts.exposureStateBuffer
    ) {
      cached = {
        frame: opts.frameUniforms,
        bloom: opts.bloomView,
        exposure: opts.exposureStateBuffer,
        group: this.#device.createBindGroup({
          label: 'post.tonemap',
          layout: this.#layout,
          entries: [
            { binding: 0, resource: { buffer: opts.frameUniforms } },
            { binding: 1, resource: { buffer: this.#paramsBuffer } },
            { binding: 2, resource: opts.sceneView },
            { binding: 3, resource: opts.bloomView },
            { binding: 4, resource: this.#sampler },
            { binding: 5, resource: { buffer: opts.exposureStateBuffer } },
          ],
        }),
      };
      this.#bindGroups.set(opts.sceneView, cached);
    }

    const pipe = this.#pipelineFor(
      opts.outputFormat,
      opts.params,
      opts.outputRange === 'extended',
      opts.forceHdrGain === true,
    );
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#attachment.view = opts.outputView;
      pass = encoder.beginRenderPass(this.#passDesc);
      if (opts.outputWidth !== undefined && opts.outputHeight !== undefined) {
        applySharedColorViewport(
          pass,
          opts.outputWidth,
          opts.outputHeight,
          opts.outputWidth,
          opts.outputHeight,
        );
      }
      pass.setPipeline(pipe);
      pass.setBindGroup(0, cached.group);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#attachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#generation++;
    safeDestroy(this.#paramsBuffer);
    this.#pipelines.clear();
    this.#pendingSpecialized.clear();
    this.#usingF16 = false;
    this.#paramsUploaded = false;
    this.#lastUploadedBytes = 0;
    this.#bindGroups = new WeakMap();
    this.#attachment.view = undefined as unknown as GPUTextureView;
  }
}
