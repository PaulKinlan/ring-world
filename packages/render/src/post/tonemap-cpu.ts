// CPU reference tone-map evaluation, white-balance calculation, preset application, and uniform packing.
import type { Rgb } from '@arcward/core';
import { luminanceRec709 } from './exposure.ts';
import { hdrGain } from './hdr-gain.ts';
import {
  clampRcasSharpness,
  grainHashCpu,
  linearToSrgbChannel,
  srgbToLinearChannel,
} from './rcas.ts';
import {
  clamp,
  DEFAULT_POST_DIALS,
  DEMO_BLOOM_MIX,
  DEMO_GRAIN_STRENGTH,
  DEMO_HIGHLIGHT_TINT,
  DEMO_PRE_EXPOSURE_SCALE,
  DEMO_SATURATION,
  DEMO_SHADOW_TINT,
  DEMO_VIGNETTE,
  encodeCanvasExtended,
  finiteClamp,
  finiteOr,
  finiteRgb,
  GRADE_PRESETS,
  type GradePresetId,
  type PostArtDials,
  REFERENCE_STAR_RGB,
  sanitize,
  smoothstep,
  writeRgb,
} from './tonemap-presets.ts';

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
  const st = finiteRgb(d.shadowTint, DEMO_SHADOW_TINT, 0);
  const ht = finiteRgb(d.highlightTint, DEMO_HIGHLIGHT_TINT, 0);
  const sTintR = st[0] + (0.8 - st[0]) * 0.65 * penumbra;
  const sTintG = st[1] + (0.88 - st[1]) * 0.65 * penumbra;
  const sTintB = st[2] + (1.24 - st[2]) * 0.65 * penumbra;
  const hTintR = ht[0] + (1.18 - ht[0]) * 0.65 * penumbra;
  const hTintG = ht[1] + (0.96 - ht[1]) * 0.65 * penumbra;
  const hTintB = ht[2] + (0.78 - ht[2]) * 0.65 * penumbra;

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

  const gain = finiteRgb(d.gain, [1, 1, 1], 0);
  const lift = finiteRgb(d.lift, [0, 0, 0]);
  const gamma = finiteRgb(d.gamma, [1, 1, 1], 0.05);
  r = clamp(r * gain[0] + lift[0] * (1 - r), 0, 1) ** (1 / gamma[0]);
  g = clamp(g * gain[1] + lift[1] * (1 - g), 0, 1) ** (1 / gamma[1]);
  b = clamp(b * gain[2] + lift[2] * (1 - b), 0, 1) ** (1 / gamma[2]);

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
    const e = encodeCanvasExtended([r, g, b]);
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
  /** Fused 5-tap RCAS contrast-adaptive sharpening strength `[0, 1]` (default `0`). */
  readonly rcasSharpness?: number;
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

  writeRgb(out, 4, wb, [1, 1, 1], 0);
  out[7] = Math.max(0, finiteOr(d.vignette, DEMO_VIGNETTE));
  writeRgb(out, 8, d.shadowTint, DEMO_SHADOW_TINT, 0);
  out[11] = Math.max(0, finiteOr(d.preExposureScale, DEMO_PRE_EXPOSURE_SCALE));
  writeRgb(out, 12, d.highlightTint, DEMO_HIGHLIGHT_TINT, 0);
  out[15] = Math.max(0, finiteOr(d.saturation, DEMO_SATURATION));
  writeRgb(out, 16, d.lift, [0, 0, 0]);
  out[19] =
    Math.max(
      0,
      DEMO_GRAIN_STRENGTH * finiteOr(d.grain, 0) * finiteOr(input?.artDialGrain ?? 1, 1),
    ) / 255;
  writeRgb(out, 20, d.gamma, [1, 1, 1], 0.05);
  out[23] = finiteOr(input?.grainSeed, 0);
  writeRgb(out, 24, d.gain, [1, 1, 1], 0);
  out[27] = input?.useFrameArtDials ? 1 : 0;

  out[28] = input?.useFrameExposureComp ? 1 : 0;
  out[29] = finiteClamp(d.eclipsePenumbraTint ?? 1, 0, 2, 1);
  out[30] = clampRcasSharpness(input?.rcasSharpness);
  out[31] = finiteClamp(input?.hdrLimit, 0, 1, 0);
}
