// Render quality selection (?q=low|medium|high|ultra) and devicePixelRatio capping (issues #210, #4603).
//
// Keeps HTML/CSS UI crisp at native pixels while bounding the offscreen WebGPU
// framebuffer size on high-DPR laptops and 3x mobile displays (design 34).
import {
  isQualityPreset,
  QUALITY_LEVEL_OF,
  QUALITY_PRESET_BASE,
  QUALITY_PRESET_MAX_DPR,
  type Quality,
  type QualityPreset,
  qualityPresetFromLegacy,
  stepDownQualityPreset,
} from '@arcward/core';

export type { QualityPreset } from '@arcward/core';
export {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  QUALITY_PRESET_MAX_DPR,
  QUALITY_PRESET_SETTINGS,
  QUALITY_PRESETS,
  qualityPresetFromLegacy,
  resolveQualityPreset,
  stepDownQualityPreset,
  stepUpQualityPreset,
} from '@arcward/core';

/** localStorage key persisting the player's explicit 4-tier quality preset (#4603). */
export const QUALITY_PRESET_STORAGE_KEY = 'arcward.quality-preset.v1';
const LEARNED_KEY = 'arcward.quality-learned.v1';
const PROBE_AFTER_MS = 7 * 86400000;

/** Device-local hint, never an Options choice. Expire it to retry the hardware default. */
export function rememberAutomaticQuality(
  preset: QualityPreset,
  dpr?: number,
  storage?: QualityPresetStorageLike | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem?.(LEARNED_KEY, JSON.stringify({ preset, dpr, at: Date.now() }));
  } catch {
    // Storage can be blocked or full.
  }
}

function learnedStart(storage?: QualityPresetStorageLike | null) {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem?.(LEARNED_KEY);
    if (!raw) return undefined;
    const { preset, dpr, at } = JSON.parse(raw);
    const age = Date.now() - at;
    if (
      !isQualityPreset(preset) ||
      preset === 'ultra' ||
      !Number.isFinite(at) ||
      age < 0 ||
      age >= PROBE_AFTER_MS
    )
      return undefined;
    if (
      dpr !== undefined &&
      (preset !== 'low' || !Number.isFinite(dpr) || dpr < 0.8 || dpr > MAX_DPR_LOW)
    )
      return undefined;
    return {
      preset,
      quality: QUALITY_PRESET_BASE[preset],
      reason: 'learned' as const,
      ...(typeof dpr === 'number' ? { learnedDpr: dpr } : {}),
    };
  } catch {
    return undefined;
  }
}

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

/** Parses `?q=low|medium|high|ultra` from a URL query string; returns undefined when absent or invalid. */
export function parseQualityPresetParam(search: string): QualityPreset | undefined {
  if (typeof search !== 'string' || search.length === 0) return undefined;
  const raw = new URLSearchParams(search).get('q')?.trim().toLowerCase();
  return isQualityPreset(raw) ? raw : undefined;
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
  readonly preset?: QualityPreset;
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

/** Storage interface accepted by `loadSavedQualityPreset` / `saveQualityPreset`. */
export interface QualityPresetStorageLike {
  getItem?(key: string): string | null;
  setItem?(key: string, value: string): void;
}

/** Loads a persisted 4-tier quality preset cleanly inside `try/catch`, or `undefined`. */
export function loadSavedQualityPreset(
  storage?: QualityPresetStorageLike | null,
): QualityPreset | undefined {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.getItem !== 'function') return undefined;
    const raw = store.getItem(QUALITY_PRESET_STORAGE_KEY)?.trim().toLowerCase();
    return isQualityPreset(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Persists a 4-tier quality preset cleanly inside `try/catch`; returns false on error. */
export function saveQualityPreset(
  preset: QualityPreset,
  storage?: QualityPresetStorageLike | null,
): boolean {
  if (!isQualityPreset(preset)) return false;
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.setItem !== 'function') return false;
    store.setItem(QUALITY_PRESET_STORAGE_KEY, preset);
    return true;
  } catch {
    return false;
  }
}

/** Hardware / GPU adapter signals used by `detectDefaultQualityPreset` (#4603). */
export interface SmartQualityEnv {
  readonly coarsePointer?: boolean;
  readonly userAgent?: string;
  readonly platform?: string;
  readonly hardwareConcurrency?: number;
  readonly maxTouchPoints?: number;
  readonly gpuVendor?: string;
  readonly gpuArchitecture?: string;
  readonly gpuDescription?: string;
  readonly isFallbackAdapter?: boolean;
}

/** Why the page started at a given 4-tier `QualityPreset`. */
export type QualityPresetStartReason =
  | 'override'
  | 'url'
  | 'saved'
  | 'learned'
  | 'smart-mobile'
  | 'smart-integrated'
  | 'smart-discrete'
  | 'coarse-pointer'
  | 'default';

function ownStr(obj: object, key: string): string {
  const val = ownRecordField(obj, key);
  return typeof val === 'string' ? val.trim().toLowerCase() : '';
}

function ownBool(obj: object, key: string): boolean {
  return ownRecordField(obj, key) === true;
}

const DISCRETE_GPU_RE =
  /\b(nvidia|geforce|rtx|gtx|quadro|titan|radeon rx|radeon pro|radeon vii|navi|rdna|rx \d{3,4}|arc a\d{3}|arc b\d{3})\b/;
const INTEGRATED_OR_APPLE_GPU_RE =
  /\b(apple|m1|m2|m3|m4|intel|uhd|iris|hd graphics|adreno|mali|powervr|radeon graphics|vega \d{1,2}|renoir|cezanne|barcelo|phoenix|hawk point|strix)\b/;
const SOFTWARE_GPU_RE = /\b(swiftshader|llvmpipe|lavapipe|microsoft basic render)\b/;
const MOBILE_UA_RE = /\b(iphone|ipad|ipod|android|mobile)\b/;

/**
 * Picks the smart first-load `QualityPreset` for the current hardware without ever auto-selecting
 * `'ultra'`: mobile / software fallback -> `'low'`, Apple Silicon / integrated / ambiguous laptops
 * -> `'medium'`, discrete desktop GPU -> `'high'` (#4603).
 */
export function detectDefaultQualityPreset(env: SmartQualityEnv | null | undefined): {
  readonly preset: QualityPreset;
  readonly reason: 'smart-mobile' | 'smart-integrated' | 'smart-discrete';
} {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return { preset: 'medium', reason: 'smart-integrated' };
  }
  const coarsePointer = ownBool(env, 'coarsePointer');
  const ua = ownStr(env, 'userAgent');
  const platform = ownStr(env, 'platform');
  const gpuText =
    `${ownStr(env, 'gpuVendor')} ${ownStr(env, 'gpuArchitecture')} ${ownStr(env, 'gpuDescription')}`.trim();
  const isFallback = ownBool(env, 'isFallbackAdapter') || SOFTWARE_GPU_RE.test(gpuText);

  if (coarsePointer || isFallback || MOBILE_UA_RE.test(ua)) {
    return { preset: 'low', reason: 'smart-mobile' };
  }

  const isMac = platform.includes('mac') || ua.includes('mac os') || ua.includes('macintosh');
  if (gpuText.length > 0) {
    if (INTEGRATED_OR_APPLE_GPU_RE.test(gpuText) || gpuText.includes('apple')) {
      return { preset: 'medium', reason: 'smart-integrated' };
    }
    if (!isMac && DISCRETE_GPU_RE.test(gpuText)) {
      return { preset: 'high', reason: 'smart-discrete' };
    }
    if (isMac && (gpuText.includes('nvidia') || gpuText.includes('radeon pro'))) {
      return { preset: 'high', reason: 'smart-discrete' };
    }
  }

  return { preset: 'medium', reason: 'smart-integrated' };
}

/** Optional adapter info subset returned by WebGPU `GPUAdapter.info`. */
export interface WebGpuAdapterProbeInfo {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly description?: string;
  readonly isFallbackAdapter?: boolean;
}

/** Reads synchronous browser + optional WebGPU adapter metadata cleanly inside `try/catch`. */
export function readBrowserSmartQualityEnv(
  adapterInfo?: WebGpuAdapterProbeInfo | null,
): SmartQualityEnv {
  let coarsePointer = false;
  try {
    coarsePointer = globalThis.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarsePointer = false;
  }
  let userAgent = '';
  let platform = '';
  let hardwareConcurrency: number | undefined;
  let maxTouchPoints: number | undefined;
  try {
    const nav = globalThis.navigator as
      | {
          userAgent?: string;
          platform?: string;
          hardwareConcurrency?: number;
          maxTouchPoints?: number;
        }
      | undefined;
    userAgent = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
    platform = typeof nav?.platform === 'string' ? nav.platform : '';
    if (typeof nav?.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)) {
      hardwareConcurrency = nav.hardwareConcurrency;
    }
    if (typeof nav?.maxTouchPoints === 'number' && Number.isFinite(nav.maxTouchPoints)) {
      maxTouchPoints = nav.maxTouchPoints;
    }
  } catch {
    // Isolate restricted navigator getters.
  }
  const safeInfo =
    adapterInfo && typeof adapterInfo === 'object' && !Array.isArray(adapterInfo)
      ? adapterInfo
      : undefined;
  const gpuVendor = safeInfo ? ownStr(safeInfo, 'vendor') : '';
  const gpuArchitecture = safeInfo ? ownStr(safeInfo, 'architecture') : '';
  const gpuDescription = safeInfo ? ownStr(safeInfo, 'description') : '';
  const isFallbackAdapter = safeInfo ? ownBool(safeInfo, 'isFallbackAdapter') : false;

  return {
    coarsePointer,
    ...(userAgent ? { userAgent } : {}),
    ...(platform ? { platform } : {}),
    ...(hardwareConcurrency !== undefined ? { hardwareConcurrency } : {}),
    ...(maxTouchPoints !== undefined ? { maxTouchPoints } : {}),
    ...(gpuVendor ? { gpuVendor } : {}),
    ...(gpuArchitecture ? { gpuArchitecture } : {}),
    ...(gpuDescription ? { gpuDescription } : {}),
    ...(isFallbackAdapter ? { isFallbackAdapter: true } : {}),
  };
}

/** Safely probes `GPU.requestAdapter()` metadata for smart GPU tier refinement (`null` when unavailable). */
export async function probeWebGpuAdapterInfo(
  gpu?: Pick<GPU, 'requestAdapter'> | null,
): Promise<WebGpuAdapterProbeInfo | null> {
  try {
    const target =
      gpu === undefined
        ? (globalThis.navigator as { gpu?: Pick<GPU, 'requestAdapter'> } | undefined)?.gpu
        : gpu;
    if (!target || typeof target.requestAdapter !== 'function') return null;
    const adapter = await target.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const info = (adapter as { info?: WebGpuAdapterProbeInfo; isFallbackAdapter?: boolean }).info;
    const isFallbackAdapter =
      info?.isFallbackAdapter === true ||
      (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter === true;
    return {
      ...(typeof info?.vendor === 'string' && info.vendor ? { vendor: info.vendor } : {}),
      ...(typeof info?.architecture === 'string' && info.architecture
        ? { architecture: info.architecture }
        : {}),
      ...(typeof info?.description === 'string' && info.description
        ? { description: info.description }
        : {}),
      ...(isFallbackAdapter ? { isFallbackAdapter: true } : {}),
    };
  } catch {
    return null;
  }
}

export interface ResolveQualityPresetOptions {
  readonly override?: QualityPreset;
  readonly legacyOverride?: Quality;
  /** Gates smart first-load `medium` default + saved preset behind `?flags=four-tier-quality`. */
  readonly smartDefaultEnabled?: boolean;
  readonly storage?: QualityPresetStorageLike | null;
}

/**
 * Resolves the boot 4-tier `QualityPreset`. Explicit `override`, `legacyOverride`, or
 * `?q=low|medium|high|ultra` always apply; smart hardware detection + saved preset apply only
 * when `smartDefaultEnabled` is true (preserving bare `/` defaults otherwise).
 */
export function resolveQualityPresetStart(
  search: string,
  env: SmartQualityEnv | null | undefined,
  opts: ResolveQualityPresetOptions = {},
): {
  readonly preset: QualityPreset;
  readonly quality: Quality;
  readonly reason: QualityPresetStartReason;
  readonly learnedDpr?: number;
  readonly urlParam?: QualityPreset;
} {
  const fromUrl = parseQualityPresetParam(search);
  if (isQualityPreset(opts.override)) {
    const preset = opts.override;
    return {
      preset,
      quality: QUALITY_PRESET_BASE[preset],
      reason: 'override',
      ...(fromUrl !== undefined ? { urlParam: fromUrl } : {}),
    };
  }
  if (isQuality(opts.legacyOverride)) {
    const preset = qualityPresetFromLegacy(opts.legacyOverride);
    return {
      preset,
      quality: QUALITY_PRESET_BASE[preset],
      reason: 'override',
      ...(fromUrl !== undefined ? { urlParam: fromUrl } : {}),
    };
  }
  if (fromUrl !== undefined) {
    return {
      preset: fromUrl,
      quality: QUALITY_PRESET_BASE[fromUrl],
      reason: 'url',
      urlParam: fromUrl,
    };
  }
  if (opts.smartDefaultEnabled === true) {
    const saved = loadSavedQualityPreset(opts.storage);
    if (saved !== undefined) {
      return {
        preset: saved,
        quality: QUALITY_PRESET_BASE[saved],
        reason: 'saved',
      };
    }
    const params = new URLSearchParams(typeof search === 'string' ? search : '');
    if (params.get('scale') !== 'fixed' && !params.has('bench') && !env?.coarsePointer) {
      const learned = learnedStart(opts.storage);
      if (learned) return learned;
    }
    const detected = detectDefaultQualityPreset(env);
    return {
      preset: detected.preset,
      quality: QUALITY_PRESET_BASE[detected.preset],
      reason: detected.reason,
    };
  }
  const coarse =
    env && typeof env === 'object' && !Array.isArray(env) && ownBool(env, 'coarsePointer');
  if (coarse) {
    return { preset: 'low', quality: 'low', reason: 'coarse-pointer' };
  }
  return { preset: 'high', quality: 'high', reason: 'default' };
}

/** Returns the capped offscreen canvas DPR for the given 4-tier `QualityPreset`. */
export function effectiveDprForPreset(rawDpr: number | undefined, preset: QualityPreset): number {
  const safePreset: QualityPreset = isQualityPreset(preset) ? preset : 'high';
  return Math.min(normaliseDpr(rawDpr), QUALITY_PRESET_MAX_DPR[safePreset]);
}

/** Scaled CSS-equivalent canvas dimensions and capped DPR for a 4-tier `QualityPreset`. */
export function scaledCanvasSizeForPreset(
  cssWidth: number,
  cssHeight: number,
  rawDpr: number | undefined,
  preset: QualityPreset,
  deviceBox?: { readonly inlineSize: number; readonly blockSize: number },
): { width: number; height: number; dpr: number } {
  const safePreset: QualityPreset = isQualityPreset(preset) ? preset : 'high';
  return scaledCanvasSize(cssWidth, cssHeight, rawDpr, QUALITY_PRESET_BASE[safePreset], deviceBox);
}

/** Integer backing framebuffer dimensions annotated with the active 4-tier `QualityPreset`. */
export function backingCanvasSizeForPreset(
  width: number,
  height: number,
  dpr: number,
  preset: QualityPreset,
  maxDim: number = DEFAULT_MAX_BACKING_DIM,
): BackingResolution {
  const safePreset: QualityPreset = isQualityPreset(preset) ? preset : 'high';
  const base = backingCanvasSize(width, height, dpr, QUALITY_PRESET_BASE[safePreset], maxDim);
  return {
    ...base,
    preset: safePreset,
  };
}

/** Computes the `?q=` URL parameter to preserve after a runtime 4-tier preset change (#4603). */
export function nextQualityPresetUrlParam(
  next: QualityPreset,
  initialUrlParam: QualityPreset | undefined,
  defaultPreset: QualityPreset = 'high',
): QualityPreset | undefined {
  const safeDefault: QualityPreset = isQualityPreset(defaultPreset) ? defaultPreset : 'high';
  const safeNext: QualityPreset = isQualityPreset(next) ? next : safeDefault;
  if (isQualityPreset(initialUrlParam)) return safeNext;
  return safeNext === safeDefault ? undefined : safeNext;
}

/**
 * Returns the next lighter `QualityPreset` (`ultra -> high -> medium -> low`) when `signal`
 * confirms `DynamicResolution` is saturated at the floor of `preset`, or `null` at `'low'`.
 */
export function shouldStepDownPresetOnTierHeavy(
  preset: QualityPreset,
  signal: TierHeavySignal | undefined,
): QualityPreset | null {
  if (!isQualityPreset(preset) || !signal) return null;
  const next = stepDownQualityPreset(preset);
  if (next === null) return null;
  const expectedBaseLevel = QUALITY_LEVEL_OF[QUALITY_PRESET_BASE[preset]];
  if (
    signal.tier !== preset &&
    signal.tier !== expectedBaseLevel &&
    signal.tier !== QUALITY_PRESET_BASE[preset]
  ) {
    return null;
  }
  return signal.usesGpuTime && signal.gpuMs > 2 * signal.budgetMs
    ? (stepDownQualityPreset(next) ?? next)
    : next;
}
