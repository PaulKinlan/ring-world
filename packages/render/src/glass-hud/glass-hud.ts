// Pure layout packing, WCAG AA contrast adaptation, and WGSL types for GlassHudPass (Design 66, #5378).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag planned for Slice 2 (`?flags=glass-hud`). Not registered on `pass.ts` yet. */
export const GLASS_HUD_FLAG = 'glass-hud';

/** Pass order: after `PASS_ORDER.post` (850), strictly before `PASS_ORDER.debug` (900). */
export const GLASS_HUD_PASS_ORDER = PASS_ORDER.post + 20; // 870

/** Maximum simultaneous HTML-in-Canvas frosted-glass HUD panels composited per frame. */
export const MAX_GLASS_HUD_PANELS = 8;

/** Target GPU frame budget for 4 active glass panels on Apple Metal 3 (ms). */
export const GLASS_HUD_METAL3_BUDGET_MS = 0.15;

/** WCAG 2.1 AA normal-text contrast floor enforced by the adaptive glass scrim. */
export const GLASS_HUD_MIN_CONTRAST_RATIO = 4.5;

/** Default dark translucent slate glass linear RGB (`~#0c121a` sRGB). */
export const GLASS_HUD_DEFAULT_TINT: readonly [number, number, number] = [0.004, 0.007, 0.012];

/** Default HUD text luminance used when estimating scrim contrast (`~#f1f5f9` sRGB). */
export const GLASS_HUD_DEFAULT_TEXT_SRGB = 0.93;

export const GLASS_HUD_DEFAULT_CORNER_RADIUS_PX = 14;
export const GLASS_HUD_MAX_CORNER_RADIUS_PX = 32;
export const GLASS_HUD_DEFAULT_REFRACTION_PX = 5.0;
export const GLASS_HUD_MAX_REFRACTION_PX = 10.0;

/** Uniform block layout: 2 header vec4s + 8 * 4 vec4 items = 34 vec4s = 136 floats = 544 bytes. */
export const GLASS_HUD_HEADER_VEC4S = 2;
export const GLASS_HUD_ITEM_VEC4S = 4;
export const GLASS_HUD_UNIFORM_FLOATS =
  (GLASS_HUD_HEADER_VEC4S + MAX_GLASS_HUD_PANELS * GLASS_HUD_ITEM_VEC4S) * 4; // 136
export const GLASS_HUD_UNIFORM_BYTES = GLASS_HUD_UNIFORM_FLOATS * 4; // 544

/** Pixel rectangle `[x, y, width, height]` of an HTML-in-Canvas panel in canvas output pixels. */
export interface GlassHudRectPx {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One HTML-in-Canvas HUD panel passed to `GlassHudPass.setPanels`. */
export interface GlassHudPanelInput {
  readonly id: string;
  readonly rectPx: GlassHudRectPx;
  /** Texture holding the element image (`TEXTURE_BINDING` usage). */
  readonly texture: GPUTexture;
  /** Optional version stamp for caller tracking. */
  readonly version?: number;
  /** Corner radius in output pixels (clamped `[0, 32]`, default 14). */
  readonly cornerRadiusPx?: number;
  /** Overall panel opacity (clamped `[0, 1]`, default 1). `<= 0` is skipped with 0 GPU draws. */
  readonly opacity?: number;
  /** Frosted backdrop blur radius in pixels (`[0, 10]`, default 5; zeroed by reduced-motion). */
  readonly refractionPx?: number;
  /** Specular world-light glass border strength (`[0, 1]`, default 0.7). */
  readonly rimStrength?: number;
  /** Optional dark glass base tint in linear RGB (defaults to `[0.004, 0.007, 0.012]`). */
  readonly glassTint?: readonly [number, number, number];
  /** Optional subtle curved visor UV warp (`[0, 0.35]`, default 0; zeroed by reduced-motion). */
  readonly visorCurvature?: number;
  /** True when `texture` RGB channels are already premultiplied by alpha (default true). */
  readonly premultipliedAlpha?: boolean;
  /** Force sRGB->linear decode when `texture.format` is linear (`rgba8unorm`/`bgra8unorm`, default auto). */
  readonly srgbEncoded?: boolean;
  /** Minimum scrim alpha (`[0.55, 0.96]`, default 0.62; adaptive WCAG AA may raise further). */
  readonly minScrimAlpha?: number;
  /** Accent border halo multiplier (`[0, 1]`, default 0.5). */
  readonly accentGlow?: number;
}

export interface GlassHudPackOptions {
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly isHdrBackdrop?: boolean;
  readonly reducedMotion?: boolean;
  readonly highContrast?: boolean;
  readonly sunSheenScale?: number;
  readonly phaseRad?: number;
}

export interface AdaptiveScrimResult {
  readonly scrimAlpha: number;
  readonly effectiveBackdropLum: number;
  readonly contrastRatio: number;
}

function clampFinite(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** Converts a single `[0, 1]` sRGB channel to linear light per IEC 61966-2-1. */
export function srgbToLinearChannel(c: number): number {
  const safe = clampFinite(c, 0, 1, 0);
  return safe <= 0.04045 ? safe / 12.92 : ((safe + 0.055) / 1.055) ** 2.4;
}

/** Converts a single `[0, 1]` linear channel to IEC 61966-2-1 sRGB. */
export function linearToSrgbChannel(c: number): number {
  const safe = clampFinite(c, 0, 1, 0);
  return safe <= 0.0031308 ? safe * 12.92 : 1.055 * safe ** (1 / 2.4) - 0.055;
}

/** Rec.709 / WCAG relative luminance of linear RGB `[r, g, b]`. */
export function relativeLuminance(rgb: readonly [number, number, number]): number {
  const r = clampFinite(rgb[0], 0, 1, 0);
  const g = clampFinite(rgb[1], 0, 1, 0);
  const b = clampFinite(rgb[2], 0, 1, 0);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio `(L1 + 0.05) / (L2 + 0.05)` from relative luminances in `[0, 1]`. */
export function wcagContrastRatio(lumA: number, lumB: number): number {
  const a = clampFinite(lumA, 0, 1, 0);
  const b = clampFinite(lumB, 0, 1, 0);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Pure mirror of the shader's adaptive dark glass scrim math (`glass-hud.wgsl`), proving
 * `>= 4.5:1` WCAG AA contrast for light HUD foreground text across `[0, 1]` backdrop luminances.
 */
export function computeAdaptiveScrimAlpha(
  backdropLinearLum: number,
  options: {
    readonly textSrgb?: number;
    readonly minContrast?: number;
    readonly floorScrim?: number;
    readonly highContrast?: boolean;
    readonly glassBaseLum?: number;
  } = {},
): AdaptiveScrimResult {
  const bgLum = clampFinite(backdropLinearLum, 0, 1, 0);
  const textLinear = srgbToLinearChannel(
    clampFinite(options.textSrgb, 0, 1, GLASS_HUD_DEFAULT_TEXT_SRGB),
  );
  const minContrast = clampFinite(options.minContrast, 1, 21, GLASS_HUD_MIN_CONTRAST_RATIO);
  const floorScrim = clampFinite(options.floorScrim, 0.55, 0.96, 0.62);
  const glassBaseLum = clampFinite(options.glassBaseLum, 0, 0.05, 0.008);

  // Solve `(textLinear + 0.05) / (bgGlassLum + 0.05) >= minContrast`:
  //   bgGlassLum = (1 - a) * (bgLum * 0.72) + a * glassBaseLum <= maxAllowedBg
  const maxAllowedBg = Math.max(0.01, (textLinear + 0.05) / minContrast - 0.05);
  const frostedLeak = bgLum * 0.72;
  let requiredAlpha = floorScrim;
  if (frostedLeak > maxAllowedBg && frostedLeak > glassBaseLum + 1e-5) {
    requiredAlpha = Math.max(
      requiredAlpha,
      (frostedLeak - maxAllowedBg) / (frostedLeak - glassBaseLum),
    );
  }
  const scrimAlpha = options.highContrast
    ? Math.min(0.97, Math.max(0.9, requiredAlpha))
    : Math.min(0.95, Math.max(floorScrim, requiredAlpha));
  const effectiveBackdropLum = (1 - scrimAlpha) * frostedLeak + scrimAlpha * glassBaseLum;
  return {
    scrimAlpha,
    effectiveBackdropLum,
    contrastRatio: wcagContrastRatio(textLinear, effectiveBackdropLum),
  };
}

function isSrgbFormat(format: GPUTextureFormat | string | undefined): boolean {
  return typeof format === 'string' && format.endsWith('-srgb');
}

function isUsablePanelTexture(tex: GPUTexture | null | undefined): boolean {
  if (!tex || typeof tex !== 'object') return false;
  return (
    typeof tex.width === 'number' &&
    tex.width >= 1 &&
    typeof tex.height === 'number' &&
    tex.height >= 1 &&
    typeof tex.createView === 'function'
  );
}

/**
 * Packs up to `MAX_GLASS_HUD_PANELS` valid, visible HUD panels into a preallocated `Float32Array`
 * matching `GlassHudUniforms` in `glass-hud.wgsl`, writing active indices into `packedPanelIndices`.
 * Returns the number of panels to draw (`0` means skip GPU work completely).
 */
export function packGlassHudPanelsInto(
  outUniforms: Float32Array,
  outPanelIndices: Int32Array,
  panels: readonly GlassHudPanelInput[],
  opts: GlassHudPackOptions,
): number {
  const tw = clampFinite(opts.targetWidth, 1, 16384, 1);
  const th = clampFinite(opts.targetHeight, 1, 16384, 1);
  const reducedMotion = opts.reducedMotion === true;
  const highContrast = opts.highContrast === true;

  let count = 0;
  for (let i = 0; i < panels.length && count < MAX_GLASS_HUD_PANELS; i++) {
    const p = panels[i];
    if (!p?.rectPx || !isUsablePanelTexture(p.texture)) continue;
    const opacity = clampFinite(p.opacity, 0, 1, 1);
    if (opacity <= 0) continue;

    const x = typeof p.rectPx.x === 'number' && Number.isFinite(p.rectPx.x) ? p.rectPx.x : 0;
    const y = typeof p.rectPx.y === 'number' && Number.isFinite(p.rectPx.y) ? p.rectPx.y : 0;
    const w =
      typeof p.rectPx.width === 'number' && Number.isFinite(p.rectPx.width) ? p.rectPx.width : 0;
    const h =
      typeof p.rectPx.height === 'number' && Number.isFinite(p.rectPx.height) ? p.rectPx.height : 0;
    if (w < 2 || h < 2) continue;
    // Skip completely off-screen panels cleanly.
    if (x + w <= 0 || y + h <= 0 || x >= tw || y >= th) continue;

    const base = (GLASS_HUD_HEADER_VEC4S + count * GLASS_HUD_ITEM_VEC4S) * 4;
    // vec4 rectPx
    outUniforms[base] = x;
    outUniforms[base + 1] = y;
    outUniforms[base + 2] = w;
    outUniforms[base + 3] = h;
    // vec4 geom
    outUniforms[base + 4] = clampFinite(
      p.cornerRadiusPx,
      0,
      GLASS_HUD_MAX_CORNER_RADIUS_PX,
      GLASS_HUD_DEFAULT_CORNER_RADIUS_PX,
    );
    outUniforms[base + 5] = opacity;
    outUniforms[base + 6] = reducedMotion
      ? 0
      : clampFinite(
          p.refractionPx,
          0,
          GLASS_HUD_MAX_REFRACTION_PX,
          GLASS_HUD_DEFAULT_REFRACTION_PX,
        );
    outUniforms[base + 7] = clampFinite(p.rimStrength, 0, 1, highContrast ? 0.35 : 0.7);
    // vec4 tint
    const tint = p.glassTint ?? GLASS_HUD_DEFAULT_TINT;
    outUniforms[base + 8] = clampFinite(tint[0], 0, 0.25, GLASS_HUD_DEFAULT_TINT[0]);
    outUniforms[base + 9] = clampFinite(tint[1], 0, 0.25, GLASS_HUD_DEFAULT_TINT[1]);
    outUniforms[base + 10] = clampFinite(tint[2], 0, 0.25, GLASS_HUD_DEFAULT_TINT[2]);
    outUniforms[base + 11] = reducedMotion ? 0 : clampFinite(p.visorCurvature, 0, 0.35, 0);
    // vec4 mode
    outUniforms[base + 12] = p.premultipliedAlpha === false ? 0 : 1;
    // When htmlTex is linear format (e.g. rgba8unorm/bgra8unorm from HTML-in-Canvas), decode sRGB -> linear
    // unless caller explicitly passed linear values (`srgbEncoded: false`) or an `-srgb` view format.
    const texIsSrgbView = isSrgbFormat(p.texture.format);
    const needsDecode =
      p.srgbEncoded !== undefined ? p.srgbEncoded && !texIsSrgbView : !texIsSrgbView;
    outUniforms[base + 13] = needsDecode ? 1 : 0;
    outUniforms[base + 14] = clampFinite(p.minScrimAlpha, 0.55, 0.96, 0.62);
    outUniforms[base + 15] = clampFinite(p.accentGlow, 0, 1, 0.5);

    outPanelIndices[count] = i;
    count++;
  }

  // vec4 header
  outUniforms[0] = count;
  outUniforms[1] = tw;
  outUniforms[2] = th;
  outUniforms[3] = opts.isHdrBackdrop ? 1 : 0;
  // vec4 style
  outUniforms[4] = reducedMotion ? 1 : 0;
  outUniforms[5] = highContrast ? 1 : 0;
  outUniforms[6] = clampFinite(opts.sunSheenScale, 0, 1, 1);
  outUniforms[7] =
    typeof opts.phaseRad === 'number' && Number.isFinite(opts.phaseRad) ? opts.phaseRad : 0;

  return count;
}
