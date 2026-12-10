// Render quality selection (?q=low|high) and devicePixelRatio capping (issue #210).
//
// Keeps HTML/CSS UI crisp at native pixels while bounding the offscreen WebGPU
// framebuffer size on high-DPR laptops and 3x mobile displays (design 34).
import type { Quality } from '@arcward/core';

/** Maximum offscreen canvas DPR at `high` quality (caps 3x mobile/HiDPI to 2x). */
export const MAX_DPR_HIGH = 2;

/** Maximum offscreen canvas DPR at `low` quality (bounds fragment work on laptop/mobile). */
export const MAX_DPR_LOW = 1.5;

function isQuality(value: unknown): value is Quality {
  return value === 'low' || value === 'high';
}

/** Parses `?q=low|high` from a URL query string; returns undefined when absent or invalid. */
export function parseQualityParam(search: string): Quality | undefined {
  if (typeof search !== 'string' || search.length === 0) return undefined;
  const raw = new URLSearchParams(search).get('q')?.trim().toLowerCase();
  return isQuality(raw) ? raw : undefined;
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
  const validOverride = isQuality(override) ? override : undefined;
  const quality = validOverride ?? fromUrl ?? 'high';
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

/** Maximum physical-pixel disagreement allowed between `devicePixelContentBoxSize` and `css * rawDpr`. */
const DEVICE_BOX_TOLERANCE_PX = 2;

/**
 * Computes CSS-equivalent `{ width, height }` and capped `dpr` for `MainToRender['resize']`
 * (`Renderer.resize` multiplies `width * dpr` and `height * dpr` to size the drawing buffer).
 *
 * When `deviceBox` (`devicePixelContentBoxSize`, physical pixels at `rawDpr`) agrees with
 * `cssWidth * rawDpr` and `cssHeight * rawDpr` within sub-pixel snapping tolerance (<= 2 px),
 * dividing by `rawDpr` keeps uncapped displays pixel-exact (`Math.round((box / raw) * raw) === box`)
 * while capped displays scale proportionally (`Math.round((box / raw) * dpr)`).
 *
 * When `deviceBox` disagrees with `css * rawDpr` (e.g. Chromium DevTools or Playwright CDP
 * device emulation reporting a 1x host pixel box alongside an emulated `devicePixelRatio` of 2 or 3),
 * falls back to `{ width: cssWidth, height: cssHeight, dpr }` so the backing canvas never shrinks
 * below 1x CSS pixels (#243).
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
  const safeW =
    typeof cssWidth === 'number' && Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 0;
  const safeH =
    typeof cssHeight === 'number' && Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 0;
  const expectedInline = safeW * raw;
  const expectedBlock = safeH * raw;
  if (
    deviceBox &&
    typeof deviceBox === 'object' &&
    !Array.isArray(deviceBox) &&
    Number.isFinite(expectedInline) &&
    Number.isFinite(expectedBlock) &&
    typeof deviceBox.inlineSize === 'number' &&
    typeof deviceBox.blockSize === 'number' &&
    Number.isFinite(deviceBox.inlineSize) &&
    Number.isFinite(deviceBox.blockSize) &&
    deviceBox.inlineSize > 0 &&
    deviceBox.blockSize > 0 &&
    Math.abs(deviceBox.inlineSize - expectedInline) <= DEVICE_BOX_TOLERANCE_PX &&
    Math.abs(deviceBox.blockSize - expectedBlock) <= DEVICE_BOX_TOLERANCE_PX
  ) {
    const boxW = deviceBox.inlineSize / raw;
    const boxH = deviceBox.blockSize / raw;
    if (Number.isFinite(boxW) && Number.isFinite(boxH)) {
      return {
        width: boxW,
        height: boxH,
        dpr,
      };
    }
  }
  return {
    width: safeW,
    height: safeH,
    dpr,
  };
}

/** Why the page started at the quality it did (obs event `quality.start`). */
export type QualityStartReason = 'url' | 'override' | 'coarse-pointer' | 'default';

/** What the start rule knows about the device. */
export interface QualityStartEnv {
  /** `matchMedia('(pointer: coarse)')`: a phone or tablet, where a finger is the pointer. */
  readonly coarsePointer: boolean;
}

/**
 * The quality a page starts at, and why (task mobile-quality-tier): an explicit override
 * (tests, flags) wins, then `?q=`, then a coarse-pointer device starts at `low`, and
 * everything else at `high` as before.
 */
export function startQuality(
  search: string,
  env: QualityStartEnv,
  override?: Quality,
): { quality: Quality; reason: QualityStartReason } {
  if (isQuality(override)) return { quality: override, reason: 'override' };
  const fromUrl = parseQualityParam(search);
  if (fromUrl !== undefined) return { quality: fromUrl, reason: 'url' };
  if (
    env &&
    typeof env === 'object' &&
    !Array.isArray(env) &&
    Object.hasOwn(env, 'coarsePointer') &&
    env.coarsePointer === true
  ) {
    return { quality: 'low', reason: 'coarse-pointer' };
  }
  return { quality: 'high', reason: 'default' };
}

/** Fallback maximum texture edge matching `Renderer.resize` before adapter limits load. */
export const DEFAULT_MAX_BACKING_DIM = 8192;

/** Active offscreen WebGPU backing dimensions alongside the quality tier that produced them (#300). */
export interface BackingResolution {
  readonly quality: Quality;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/**
 * Converts a `scaledCanvasSize` result into integer backing framebuffer pixels matching
 * `Renderer.resize` (`Math.max(1, Math.min(maxDim, Math.round(dim * dpr)))`). Returns
 * `0 × 0` when CSS dimensions are non-positive or non-finite.
 */
export function backingCanvasSize(
  width: number,
  height: number,
  dpr: number,
  quality: Quality,
  maxDim: number = DEFAULT_MAX_BACKING_DIM,
): BackingResolution {
  const safeQuality: Quality = quality === 'low' ? 'low' : 'high';
  const safeDpr = normaliseDpr(dpr);
  const safeMax =
    typeof maxDim === 'number' && Number.isFinite(maxDim) && maxDim >= 1 ? Math.floor(maxDim) : 1;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return { quality: safeQuality, width: 0, height: 0, dpr: safeDpr };
  }
  return {
    quality: safeQuality,
    width: Math.max(1, Math.min(safeMax, Math.round(width * safeDpr))),
    height: Math.max(1, Math.min(safeMax, Math.round(height * safeDpr))),
    dpr: safeDpr,
  };
}

/**
 * Computes the `?q=` URL parameter to persist after a runtime quality change (#300).
 * Keeps `?q=` explicit whenever the page loaded with one; otherwise emits `?q=` only while
 * departing from the initial default quality so clean default URLs remain uncluttered.
 */
export function nextQualityUrlParam(
  next: Quality,
  initialUrlParam: Quality | undefined,
  defaultQuality: Quality = 'high',
): Quality | undefined {
  const safeDefault: Quality = isQuality(defaultQuality) ? defaultQuality : 'high';
  const safeNext: Quality = isQuality(next) ? next : safeDefault;
  if (isQuality(initialUrlParam)) return safeNext;
  return safeNext === safeDefault ? undefined : safeNext;
}

/** Whole-frame summed GPU pass duration histogram recorded by `GpuTimer` (#4573). */
export const GPU_FRAME_METRIC = 'gpu.frame';
/** Render-worker event emitted when `DynamicResolution` steps internal scale (#4573). */
export const RENDER_DYNRES_EVENT = 'render.dynres';
/**
 * Render-worker event emitted when `DynamicResolution` reaches its `min` scale floor and remains
 * over budget across consecutive decisions (#4573).
 */
export const RENDER_TIER_HEAVY_EVENT = 'render.tier-heavy';

export interface TierHeavySignal {
  readonly tier: string;
  readonly scale: number;
  readonly gpuMs: number;
  readonly statMs: number;
  readonly budgetMs: number;
  readonly usesGpuTime: boolean;
  readonly streak: number;
}

function ownRecordField(obj: object, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/**
 * Validates and extracts a `render.tier-heavy` event from an incoming `ObsRecord` emitted by the
 * render worker. Returns `undefined` for unrelated or malformed records.
 */
export function parseTierHeavyRecord(record: unknown): TierHeavySignal | undefined {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined;
  if (
    ownRecordField(record, 'k') !== 'event' ||
    ownRecordField(record, 'n') !== RENDER_TIER_HEAVY_EVENT ||
    ownRecordField(record, 'th') !== 'render'
  ) {
    return undefined;
  }
  const d = ownRecordField(record, 'd');
  if (!d || typeof d !== 'object' || Array.isArray(d)) return undefined;
  const tier = ownRecordField(d, 'tier');
  const scale = ownRecordField(d, 'scale');
  const gpuMs = ownRecordField(d, 'gpuMs');
  const statMs = ownRecordField(d, 'statMs');
  const budgetMs = ownRecordField(d, 'budgetMs');
  const usesGpuTime = ownRecordField(d, 'usesGpuTime');
  const streak = ownRecordField(d, 'streak');
  if (
    typeof tier !== 'string' ||
    tier.length === 0 ||
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    !(scale > 0) ||
    typeof gpuMs !== 'number' ||
    !Number.isFinite(gpuMs) ||
    gpuMs < 0 ||
    typeof statMs !== 'number' ||
    !Number.isFinite(statMs) ||
    statMs < 0 ||
    typeof budgetMs !== 'number' ||
    !Number.isFinite(budgetMs) ||
    !(budgetMs > 0) ||
    typeof usesGpuTime !== 'boolean' ||
    typeof streak !== 'number' ||
    !Number.isFinite(streak) ||
    streak < 1
  ) {
    return undefined;
  }
  return {
    tier,
    scale,
    gpuMs,
    statMs,
    budgetMs,
    usesGpuTime,
    streak: Math.round(streak),
  };
}

/**
 * True when a device running on `low` quality has exhausted `DynamicResolution` at the `low` /
 * `laptop` floor and should engage the backing DPR resolution governor (#4573).
 */
export function shouldEngageLowTierGovernor(
  quality: Quality,
  signal: TierHeavySignal | undefined,
): boolean {
  if (quality !== 'low' || !signal) return false;
  return signal.tier === 'low' || signal.tier === 'laptop';
}
