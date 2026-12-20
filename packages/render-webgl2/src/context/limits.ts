// Mobile-tier resolution clamping and privacy-safe coarse GPU vendor bucketing
// (design `78-non-webgpu-mobile-fallback.md` §3.6, §3.7; `32-telemetry-privacy.md`).
import { WebGl2Budgets } from './contract-mirror.ts';

/** Privacy-safe coarse GPU vendor group; raw unmasked strings are never emitted. */
export type GlVendorGroup =
  | 'arm'
  | 'qualcomm'
  | 'samsung'
  | 'apple'
  | 'intel'
  | 'amd'
  | 'nvidia'
  | 'software'
  | 'other';

export interface BackingResolution {
  readonly width: number;
  readonly height: number;
  readonly effectiveDpr: number;
  readonly pixels: number;
}

/**
 * Clamps CSS viewport dimensions and devicePixelRatio to the WebGL2 mobile budget:
 * - `effectiveDpr <= WebGl2Budgets.maxDpr` (1.25)
 * - `width * height <= WebGl2Budgets.maxPixels` (518,400)
 * - both axes in `[1, maxTextureSize]` while preserving aspect ratio.
 */
export function clampBackingResolution(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  maxTextureSize = 4096,
): BackingResolution {
  const safeCssW = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1;
  const safeCssH = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 1;
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, WebGl2Budgets.maxDpr) : 1;
  const safeMaxTex =
    Number.isFinite(maxTextureSize) && maxTextureSize >= 1 ? Math.floor(maxTextureSize) : 4096;

  let width = Math.max(1, Math.min(safeMaxTex, Math.round(safeCssW * safeDpr)));
  let height = Math.max(1, Math.min(safeMaxTex, Math.round(safeCssH * safeDpr)));

  if (width * height > WebGl2Budgets.maxPixels) {
    const scale = Math.sqrt(WebGl2Budgets.maxPixels / (width * height));
    width = Math.max(1, Math.floor(width * scale));
    height = Math.max(1, Math.floor(height * scale));
    while (width * height > WebGl2Budgets.maxPixels && (width > 1 || height > 1)) {
      if (width >= height && width > 1) width -= 1;
      else if (height > 1) height -= 1;
    }
  }

  const effectiveDpr = Math.min(safeDpr, Math.max(width / safeCssW, height / safeCssH));
  return {
    width,
    height,
    effectiveDpr: Math.round(effectiveDpr * 1000) / 1000,
    pixels: width * height,
  };
}

/**
 * Maps WebGL vendor/renderer identifiers into a coarse allow-listed vendor group.
 * Pure helper; raw strings are discarded immediately and never returned or logged.
 */
export function classifyGlVendorString(vendor: string, renderer: string): GlVendorGroup {
  const combined = `${vendor} ${renderer}`.toLowerCase();
  if (
    combined.includes('swiftshader') ||
    combined.includes('llvmpipe') ||
    combined.includes('softpipe') ||
    combined.includes('software') ||
    combined.includes('basic render') ||
    combined.includes('lavapipe')
  ) {
    return 'software';
  }
  if (combined.includes('xclipse') || combined.includes('samsung')) return 'samsung';
  if (combined.includes('adreno') || combined.includes('qualcomm')) return 'qualcomm';
  if (combined.includes('mali') || combined.includes('immortalis') || /\barm\b/.test(combined)) {
    return 'arm';
  }
  if (combined.includes('apple')) return 'apple';
  if (combined.includes('nvidia') || combined.includes('geforce') || combined.includes('tegra')) {
    return 'nvidia';
  }
  if (combined.includes('radeon') || /\bamd\b/.test(combined) || combined.includes('ati ')) {
    return 'amd';
  }
  if (
    combined.includes('intel') ||
    combined.includes('iris') ||
    combined.includes('uhd graphics')
  ) {
    return 'intel';
  }
  return 'other';
}

interface DebugRendererInfoExt {
  readonly UNMASKED_VENDOR_WEBGL: number;
  readonly UNMASKED_RENDERER_WEBGL: number;
}

/**
 * Queries the active WebGL2 context and returns ONLY a privacy-safe coarse `GlVendorGroup`.
 * Never returns, caches, or logs raw `UNMASKED_VENDOR_WEBGL` / `UNMASKED_RENDERER_WEBGL` strings.
 */
export function classifyGlVendorGroup(gl: WebGL2RenderingContext): GlVendorGroup {
  let vendor = '';
  let renderer = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info') as DebugRendererInfoExt | null;
    if (ext) {
      const rawVendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
      const rawRenderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
      if (typeof rawVendor === 'string') vendor = rawVendor;
      if (typeof rawRenderer === 'string') renderer = rawRenderer;
    }
    if (!vendor) {
      const v = gl.getParameter(gl.VENDOR);
      if (typeof v === 'string') vendor = v;
    }
    if (!renderer) {
      const r = gl.getParameter(gl.RENDERER);
      if (typeof r === 'string') renderer = r;
    }
  } catch {
    return 'other';
  }
  return classifyGlVendorString(vendor, renderer);
}
