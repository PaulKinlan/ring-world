// Progressive WebGPU extension negotiation and runtime capability probes
// (docs/design/38-chrome-capabilities.md, Refs #4798):
// - Optional feature negotiation (`texture-compression-astc`, `uniform-buffer-standard-layout`,
//   `texture-formats-tier1`, `texture-formats-tier2`) with safe progressive fallback.
// - Chrome 146+ `GPUTextureUsage.TRANSIENT_ATTACHMENT` (`0x20`) detection, per-device validation
//   probe, and safe render-attachment creation helper for memoryless TBDR tile attachments.
// - Chrome 150+ WebGPU Immediates (`maxImmediateSize` / `setImmediateData`) non-intrusive probe.
// Every helper degrades cleanly on Safari, Firefox, older Chromium, and pure-Node test runners.

/** Standard WebGPU `GPUTextureUsage.RENDER_ATTACHMENT` bit value (`0x10`). */
export const GPU_TEXTURE_USAGE_RENDER_ATTACHMENT = 0x10;

/** WebGPU `GPUTextureUsage.TRANSIENT_ATTACHMENT` bit value (`0x20`, Chrome 146+). */
export const GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT = 0x20;

/**
 * Largest finite value representable across all three channels of `rg11b10ufloat`
 * (`(1 + 31/32) * 2^15 = 64512`, exact in 10-bit blue float, 11-bit R/G float, and fp16).
 * Clamping HDR radiance to `<= MAX_RG11B10_FLOAT` prevents `+Inf` overflow on the 10-bit B channel.
 */
export const MAX_RG11B10_FLOAT = 64512;

export type HdrRgbStorageFormat = 'rg11b10ufloat' | 'rgba16float';
export type RgFloatStorageFormat = 'rg16float' | 'rgba16float';
export type ScalarFloatStorageFormat = 'r16float' | 'rgba16float';

/**
 * Optional next-gen WebGPU features negotiated opportunistically alongside baseline features
 * (`timestamp-query`, `texture-compression-bc`, `shader-f16`). Unknown or unsupported names are
 * filtered out via `adapter.features.has(...)` before calling `requestDevice`.
 */
export const OPTIONAL_EXTENSION_FEATURES = [
  'texture-compression-astc',
  'uniform-buffer-standard-layout',
  'texture-formats-tier1',
  'texture-formats-tier2',
] as const;

export type OptionalExtensionFeature = (typeof OPTIONAL_EXTENSION_FEATURES)[number];

export type GpuCompressionSupport = 'bc+astc' | 'bc' | 'astc' | 'none';

export interface GpuImmediatesInfo {
  readonly supported: boolean;
  readonly maxImmediateSize: number;
  readonly renderPass: boolean;
  readonly computePass: boolean;
}

export interface GpuCapabilities {
  readonly textureCompressionBc: boolean;
  readonly textureCompressionAstc: boolean;
  readonly compression: GpuCompressionSupport;
  readonly uniformBufferStandardLayout: boolean;
  readonly textureFormatsTier1: boolean;
  readonly textureFormatsTier2: boolean;
  readonly subgroups: boolean;
  readonly subgroupSizeControl: boolean;
  readonly transientAttachment: boolean;
  readonly immediates: GpuImmediatesInfo;
  /** Sorted low-cardinality extension tokens recorded in `obs.event('gpu')`. */
  readonly extensions: readonly string[];
}

export interface TransientRenderAttachmentDescriptor {
  readonly label?: string;
  readonly size: GPUExtent3D;
  readonly format: GPUTextureFormat;
  readonly sampleCount?: number;
  readonly mipLevelCount?: number;
}

interface FeatureSetLike {
  has(feature: string): boolean;
}

interface LimitsLike {
  readonly maxImmediateSize?: number;
}

const transientSupportCache = new WeakMap<object, boolean>();
let tier1StorageFormatsEnabled = true;

/** Enables or disables progressive `texture-formats-tier1` compact storage formats globally (default `true`). */
export function setTier1StorageFormatsEnabled(enabled: boolean): void {
  tier1StorageFormatsEnabled = enabled === true;
}

/** Reports whether progressive `texture-formats-tier1` compact storage formats are enabled. */
export function isTier1StorageFormatsEnabled(): boolean {
  return tier1StorageFormatsEnabled;
}

function hasWgslTier1Feature(): boolean {
  const nav = (
    globalThis as unknown as {
      navigator?: { gpu?: { wgslLanguageFeatures?: FeatureSetLike } };
    }
  ).navigator;
  const langFeatures = nav?.gpu?.wgslLanguageFeatures;
  // In pure-Node or older polyfills without `wgslLanguageFeatures`, rely on device feature negotiation.
  if (!langFeatures || typeof langFeatures.has !== 'function') return true;
  return hasFeature(langFeatures, 'texture_formats_tier1');
}

/**
 * True when `device` negotiated WebGPU `'texture-formats-tier1'`, the browser's WGSL compiler
 * exposes `'texture_formats_tier1'` (when `navigator.gpu.wgslLanguageFeatures` is present), and
 * the global A/B toggle is enabled. Unlocks `STORAGE_BINDING` on compact formats (`rg11b10ufloat`,
 * `rg16float`, `r16float`, `r8unorm`).
 */
export function supportsTextureFormatsTier1(device: GPUDevice | null | undefined): boolean {
  if (!tier1StorageFormatsEnabled) return false;
  if (!hasFeature(device?.features as FeatureSetLike | undefined, 'texture-formats-tier1')) {
    return false;
  }
  return hasWgslTier1Feature();
}

/**
 * Picks `'rg11b10ufloat'` (`4 B/px`, `-50%` VRAM & bandwidth) for non-negative RGB-only HDR
 * storage+sampled intermediates on `texture-formats-tier1` devices, else `'rgba16float'` (`8 B/px`).
 */
export function selectHdrRgbStorageFormat(
  device: GPUDevice | null | undefined,
): HdrRgbStorageFormat {
  return supportsTextureFormatsTier1(device) ? 'rg11b10ufloat' : 'rgba16float';
}

/**
 * Picks `'rg16float'` (`4 B/px`, `-50%` VRAM & bandwidth, bit-exact fp16 `.rg`) for 2-channel
 * float storage+sampled targets on `texture-formats-tier1` devices, else `'rgba16float'` (`8 B/px`).
 */
export function selectRgFloatStorageFormat(
  device: GPUDevice | null | undefined,
): RgFloatStorageFormat {
  return supportsTextureFormatsTier1(device) ? 'rg16float' : 'rgba16float';
}

/**
 * Picks `'r16float'` (`2 B/px`, `-75%` VRAM & bandwidth, bit-exact fp16 `.r`) for 1-channel
 * float storage+sampled targets on `texture-formats-tier1` devices, else `'rgba16float'` (`8 B/px`).
 */
export function selectScalarFloatStorageFormat(
  device: GPUDevice | null | undefined,
): ScalarFloatStorageFormat {
  return supportsTextureFormatsTier1(device) ? 'r16float' : 'rgba16float';
}

/** True when `device` supports direct `texture_storage_2d<r8unorm, write>` (`1 B/px`, `texture-formats-tier1`). */
export function supportsR8UnormStorage(device: GPUDevice | null | undefined): boolean {
  return supportsTextureFormatsTier1(device);
}

function hasFeature(set: FeatureSetLike | null | undefined, name: string): boolean {
  if (!set || typeof set.has !== 'function') return false;
  try {
    return Boolean(set.has(name));
  } catch {
    return false;
  }
}

function readTransientUsageBit(): number {
  if (typeof GPUTextureUsage === 'undefined') return 0;
  const raw = (GPUTextureUsage as unknown as Record<string, unknown>).TRANSIENT_ATTACHMENT;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 0;
}

function readRenderAttachmentUsageBit(): number {
  if (typeof GPUTextureUsage === 'undefined') return GPU_TEXTURE_USAGE_RENDER_ATTACHMENT;
  const raw = GPUTextureUsage.RENDER_ATTACHMENT;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0
    ? raw
    : GPU_TEXTURE_USAGE_RENDER_ATTACHMENT;
}

/**
 * Returns true when `usage` carries the `GPUTextureUsage.TRANSIENT_ATTACHMENT` bit (`0x20`),
 * indicating a memoryless TBDR render-pass-local attachment with zero backing VRAM allocation.
 */
export function isTransientTextureUsage(usage: number | undefined): boolean {
  if (typeof usage !== 'number' || !Number.isFinite(usage)) return false;
  const bit = readTransientUsageBit() || GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT;
  return (usage & bit) !== 0;
}

/** True when the runtime exposes `GPUTextureUsage.TRANSIENT_ATTACHMENT` as a valid usage bit. */
export function hasTransientAttachmentUsageBit(): boolean {
  return readTransientUsageBit() > 0;
}

/** Records a verified transient-attachment support flag for `device` (used by `createGpu` & tests). */
export function registerTransientAttachmentSupport(device: GPUDevice, supported: boolean): void {
  if (!device || typeof device !== 'object') return;
  transientSupportCache.set(device as unknown as object, Boolean(supported));
}

/**
 * Probes whether `device` accepts `GPUTextureUsage.TRANSIENT_ATTACHMENT | RENDER_ATTACHMENT`
 * without a WebGPU validation error, caching the result per device.
 *
 * Returns `false` without touching `device.createTexture` when the browser/runtime does not
 * expose `GPUTextureUsage.TRANSIENT_ATTACHMENT`.
 */
export async function probeTransientAttachment(device: GPUDevice): Promise<boolean> {
  if (!device || typeof device !== 'object') return false;
  const cached = transientSupportCache.get(device as unknown as object);
  if (cached !== undefined) return cached;

  const transientBit = readTransientUsageBit();
  if (transientBit === 0 || typeof device.createTexture !== 'function') {
    transientSupportCache.set(device as unknown as object, false);
    return false;
  }

  const renderBit = readRenderAttachmentUsageBit();
  const hasScopes =
    typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
  let supported = false;
  let probeTex: GPUTexture | null = null;
  if (hasScopes) {
    try {
      device.pushErrorScope('validation');
    } catch {
      transientSupportCache.set(device as unknown as object, false);
      return false;
    }
  }
  try {
    probeTex = device.createTexture({
      label: 'probe.transient-attachment',
      size: [1, 1, 1],
      format: 'depth32float',
      usage: renderBit | transientBit,
    });
    supported = true;
  } catch {
    supported = false;
  } finally {
    try {
      probeTex?.destroy();
    } catch {
      // Ignore cleanup failures on rejected probe textures.
    }
  }

  if (hasScopes) {
    try {
      const validationErr = await device.popErrorScope();
      if (validationErr !== null) supported = false;
    } catch {
      supported = false;
    }
  }

  transientSupportCache.set(device as unknown as object, supported);
  return supported;
}

/**
 * Synchronously reports whether `device` supports `GPUTextureUsage.TRANSIENT_ATTACHMENT`.
 * Uses the cached `probeTransientAttachment(device)` result when available, falling back to
 * global `GPUTextureUsage.TRANSIENT_ATTACHMENT` presence for standalone devices.
 */
export function supportsTransientAttachment(device?: GPUDevice | null): boolean {
  if (device && typeof device === 'object') {
    const cached = transientSupportCache.get(device as unknown as object);
    if (cached !== undefined) return cached;
  }
  return hasTransientAttachmentUsageBit();
}

/**
 * Returns `RENDER_ATTACHMENT | TRANSIENT_ATTACHMENT` when supported on `device`, or plain
 * `RENDER_ATTACHMENT` otherwise. Only valid for purely render-pass-local attachments used with
 * `loadOp: 'clear'` and `storeOp: 'discard'` (never combined with `TEXTURE_BINDING` / `COPY_*`).
 */
export function transientAttachmentUsage(device?: GPUDevice | null): GPUTextureUsageFlags {
  const renderBit = readRenderAttachmentUsageBit();
  if (!supportsTransientAttachment(device)) return renderBit;
  const transientBit = readTransientUsageBit() || GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT;
  return renderBit | transientBit;
}

/**
 * Creates a render-pass-local attachment texture with `GPUTextureUsage.TRANSIENT_ATTACHMENT`
 * enabled whenever supported on `device`. By omitting `usage` from `desc`, callers cannot
 * accidentally combine `TRANSIENT_ATTACHMENT` with sampling or copy usages.
 */
export function createTransientRenderAttachment(
  device: GPUDevice,
  desc: TransientRenderAttachmentDescriptor,
): GPUTexture {
  return device.createTexture({
    ...(desc.label !== undefined ? { label: desc.label } : {}),
    size: desc.size,
    format: desc.format,
    ...(desc.sampleCount !== undefined ? { sampleCount: desc.sampleCount } : {}),
    ...(desc.mipLevelCount !== undefined ? { mipLevelCount: desc.mipLevelCount } : {}),
    usage: transientAttachmentUsage(device),
  });
}

/**
 * Builds the ordered fallback ladder of `requiredFeatures` arrays for `adapter.requestDevice`.
 * Preserves existing fallback priority:
 * 1. All supported features (base + `shader-f16` + `subgroups` + optional `#4798` extensions)
 * 2. Base + `shader-f16` + `subgroups` (if optional extensions were present and rejected)
 * 3. Base + `shader-f16` (if `subgroups` was present and rejected, preserving `shader-f16`)
 * 4. Base (`timestamp-query`, `texture-compression-bc`) (if `shader-f16` was present)
 * 5. `[]` (bare minimum fallback)
 */
export function buildFeatureRequestAttempts(
  adapterFeatures: FeatureSetLike | null | undefined,
): GPUFeatureName[][] {
  const base: GPUFeatureName[] = [];
  if (hasFeature(adapterFeatures, 'timestamp-query')) base.push('timestamp-query');
  if (hasFeature(adapterFeatures, 'texture-compression-bc')) base.push('texture-compression-bc');

  const hasF16 = hasFeature(adapterFeatures, 'shader-f16');
  const withF16: GPUFeatureName[] = hasF16 ? [...base, 'shader-f16'] : [...base];

  const hasSubgroups = hasFeature(adapterFeatures, 'subgroups');
  const withSubgroups: GPUFeatureName[] = hasSubgroups ? [...withF16, 'subgroups'] : [...withF16];

  const extensions: GPUFeatureName[] = [];
  for (let i = 0; i < OPTIONAL_EXTENSION_FEATURES.length; i++) {
    const feat = OPTIONAL_EXTENSION_FEATURES[i] as OptionalExtensionFeature;
    if (hasFeature(adapterFeatures, feat)) {
      extensions.push(feat as GPUFeatureName);
    }
  }

  const full: GPUFeatureName[] =
    extensions.length > 0 ? [...withSubgroups, ...extensions] : [...withSubgroups];
  const attempts: GPUFeatureName[][] = [full];
  if (extensions.length > 0) {
    attempts.push([...withSubgroups]);
  }
  if (hasSubgroups) {
    attempts.push([...withF16]);
  }
  if (hasF16) {
    attempts.push([...base]);
  }
  const last = attempts[attempts.length - 1];
  if (last && last.length > 0) {
    attempts.push([]);
  }
  return attempts;
}

/**
 * Non-intrusively probes Chrome 150+ WebGPU Immediates (`maxImmediateSize` limit and
 * `GPURenderPassEncoder` / `GPUComputePassEncoder` `setImmediateData` prototype methods).
 */
export function detectImmediatesSupport(
  adapter?: GPUAdapter | null,
  device?: GPUDevice | null,
): GpuImmediatesInfo {
  const devLimit = (device?.limits as LimitsLike | undefined)?.maxImmediateSize;
  const adapterLimit = (adapter?.limits as LimitsLike | undefined)?.maxImmediateSize;
  const rawMax =
    typeof devLimit === 'number' && Number.isFinite(devLimit) && devLimit > 0
      ? Math.floor(devLimit)
      : typeof adapterLimit === 'number' && Number.isFinite(adapterLimit) && adapterLimit > 0
        ? Math.floor(adapterLimit)
        : 0;

  const g = globalThis as unknown as {
    GPURenderPassEncoder?: { prototype?: { setImmediateData?: unknown } };
    GPUComputePassEncoder?: { prototype?: { setImmediateData?: unknown } };
  };
  const renderPass = typeof g.GPURenderPassEncoder?.prototype?.setImmediateData === 'function';
  const computePass = typeof g.GPUComputePassEncoder?.prototype?.setImmediateData === 'function';
  return {
    supported: rawMax > 0 && (renderPass || computePass),
    maxImmediateSize: rawMax,
    renderPass,
    computePass,
  };
}

/**
 * Summarizes all `#4798` WebGPU extension capabilities for telemetry (`obs.event('gpu')`)
 * and runtime pass selection.
 */
export function probeGpuCapabilities(
  adapter: GPUAdapter | null | undefined,
  device: GPUDevice | null | undefined,
  transientAttachment = supportsTransientAttachment(device),
): GpuCapabilities {
  const devFeatures = device?.features as FeatureSetLike | undefined;
  const adapterFeatures = adapter?.features as FeatureSetLike | undefined;

  const textureCompressionBc = hasFeature(devFeatures, 'texture-compression-bc');
  const textureCompressionAstc = hasFeature(devFeatures, 'texture-compression-astc');
  const compression: GpuCompressionSupport =
    textureCompressionBc && textureCompressionAstc
      ? 'bc+astc'
      : textureCompressionBc
        ? 'bc'
        : textureCompressionAstc
          ? 'astc'
          : 'none';

  const uniformBufferStandardLayout = hasFeature(devFeatures, 'uniform-buffer-standard-layout');
  const textureFormatsTier1 = hasFeature(devFeatures, 'texture-formats-tier1');
  const textureFormatsTier2 = hasFeature(devFeatures, 'texture-formats-tier2');
  // Report subgroups & subgroup-size-control availability from either granted device or adapter.
  const subgroups =
    hasFeature(devFeatures, 'subgroups') || hasFeature(adapterFeatures, 'subgroups');
  const subgroupSizeControl =
    hasFeature(devFeatures, 'subgroup-size-control') ||
    hasFeature(adapterFeatures, 'subgroup-size-control');
  const immediates = detectImmediatesSupport(adapter, device);

  const extensions: string[] = [];
  if (immediates.supported) extensions.push('immediates');
  if (subgroupSizeControl) extensions.push('subgroup-size-control');
  if (subgroups) extensions.push('subgroups');
  if (textureCompressionAstc) extensions.push('texture-compression-astc');
  if (textureFormatsTier1) extensions.push('texture-formats-tier1');
  if (textureFormatsTier2) extensions.push('texture-formats-tier2');
  if (transientAttachment) extensions.push('transient-attachment');
  if (uniformBufferStandardLayout) extensions.push('uniform-buffer-standard-layout');
  extensions.sort();

  return {
    textureCompressionBc,
    textureCompressionAstc,
    compression,
    uniformBufferStandardLayout,
    textureFormatsTier1,
    textureFormatsTier2,
    subgroups,
    subgroupSizeControl,
    transientAttachment,
    immediates,
    extensions,
  };
}

/**
 * Picks the best GPU-supported compressed texture family for `device`.
 * Defaults to preferring `'bc'` when both BC and ASTC are available (matching the shipped BC5/BC7
 * surface asset pack), falling back to `'astc'` on mobile/Apple GPUs without BC.
 */
export function selectPreferredCompressionFormat(
  device: GPUDevice | null | undefined,
  prefer: 'bc' | 'astc' = 'bc',
): 'bc' | 'astc' | 'none' {
  const feats = device?.features as FeatureSetLike | undefined;
  const hasBc = hasFeature(feats, 'texture-compression-bc');
  const hasAstc = hasFeature(feats, 'texture-compression-astc');
  if (prefer === 'astc') {
    if (hasAstc) return 'astc';
    if (hasBc) return 'bc';
    return 'none';
  }
  if (hasBc) return 'bc';
  if (hasAstc) return 'astc';
  return 'none';
}
