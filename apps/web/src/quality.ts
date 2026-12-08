// Render quality selection (?q=low|high) and devicePixelRatio capping (issue #210).
//
// Keeps HTML/CSS UI crisp at native pixels while bounding the offscreen WebGPU
// framebuffer size on high-DPR laptops and 3x mobile displays (design 34).
import type { Quality } from '@arcward/core';

/** Maximum offscreen canvas DPR at `high` quality (caps 3x mobile/HiDPI to 2x). */
export const MAX_DPR_HIGH = 2;

/** Maximum offscreen canvas DPR at `low` quality (bounds fragment work on laptop/mobile). */
export const MAX_DPR_LOW = 1.5;

/** Parses `?q=low|high` from a URL query string; returns undefined when absent or invalid. */
export function parseQualityParam(search: string): Quality | undefined {
  const raw = new URLSearchParams(search).get('q')?.trim().toLowerCase();
  if (raw === 'low' || raw === 'high') return raw;
  return undefined;
}

/**
 * Resolves the initial render quality from an explicit option, `?q=low|high`, or default `'high'`.
 * `urlParam` is set when a valid `?q=` was present in the URL and should be preserved on replaceState.
 */
export function resolveQuality(
  search: string,
  override?: Quality,
): { quality: Quality; urlParam?: Quality } {
  const fromUrl = parseQualityParam(search);
  const quality = override ?? fromUrl ?? 'high';
  return fromUrl !== undefined ? { quality, urlParam: fromUrl } : { quality };
}

/** Normalises a raw `devicePixelRatio` value (falling back to 1 for invalid/non-positive inputs). */
export function normaliseDpr(rawDpr: number | undefined): number {
  return typeof rawDpr === 'number' && Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
}

/** Returns the capped offscreen canvas DPR for the given quality tier. */
export function effectiveDpr(rawDpr: number | undefined, quality: Quality): number {
  const raw = normaliseDpr(rawDpr);
  const cap = quality === 'low' ? MAX_DPR_LOW : MAX_DPR_HIGH;
  return Math.min(raw, cap);
}

/**
 * Computes the offscreen WebGPU framebuffer size and effective DPR for a canvas resize.
 * Uses `deviceBox` verbatim when uncapped so 1x/2x displays stay pixel-exact, and scales
 * proportionally when the raw DPR exceeds the quality tier's cap.
 */
export function scaledCanvasSize(
  cssWidth: number,
  cssHeight: number,
  rawDpr: number | undefined,
  quality: Quality,
  deviceBox?: { readonly inlineSize: number; readonly blockSize: number },
): { width: number; height: number; dpr: number } {
  const raw = normaliseDpr(rawDpr);
  const dpr = effectiveDpr(raw, quality);
  if (deviceBox) {
    if (dpr === raw) {
      return {
        width: Math.round(deviceBox.inlineSize),
        height: Math.round(deviceBox.blockSize),
        dpr,
      };
    }
    const scale = dpr / raw;
    return {
      width: Math.round(deviceBox.inlineSize * scale),
      height: Math.round(deviceBox.blockSize * scale),
      dpr,
    };
  }
  return {
    width: Math.round(cssWidth * dpr),
    height: Math.round(cssHeight * dpr),
    dpr,
  };
}
