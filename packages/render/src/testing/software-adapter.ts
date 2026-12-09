// Shared WebGPU adapter classification and test-tier sizing utilities for `@arcward/render`
// browser suites (`#1496`): avoids 60 s Vitest timeouts on CI software rasterizers
// (SwiftShader, llvmpipe, WARP) while preserving full 1080p/1440p hardware GPU tests.

export interface WebGpuAdapterInfoLike {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
  readonly isFallbackAdapter?: boolean;
}

export interface WebGpuAdapterLike {
  readonly isFallbackAdapter?: boolean;
  readonly info?: WebGpuAdapterInfoLike;
  readonly features?: { has(feature: string): boolean };
}

export interface AdapterTierPreset {
  readonly width: number;
  readonly height: number;
  readonly frames: number;
}

export interface AdapterRenderTier extends AdapterTierPreset {
  readonly kind: 'software' | 'hardware';
  readonly software: boolean;
  readonly laptop: AdapterTierPreset;
  readonly hero: AdapterTierPreset;
}

export interface TierForAdapterOptions {
  readonly software?: Partial<AdapterTierPreset>;
  readonly hardware?: {
    readonly laptop?: Partial<AdapterTierPreset>;
    readonly hero?: Partial<AdapterTierPreset>;
  };
}

export const DEFAULT_SOFTWARE_LAPTOP_TIER: AdapterTierPreset = {
  width: 320,
  height: 180,
  frames: 4,
};

export const DEFAULT_SOFTWARE_HERO_TIER: AdapterTierPreset = {
  width: 640,
  height: 360,
  frames: 4,
};

export const DEFAULT_HARDWARE_LAPTOP_TIER: AdapterTierPreset = {
  width: 1920,
  height: 1080,
  frames: 24,
};

export const DEFAULT_HARDWARE_HERO_TIER: AdapterTierPreset = {
  width: 2560,
  height: 1440,
  frames: 24,
};

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|softpipe|lavapipe|microsoft basic render|software|\bwarp\b|\bcpu\b/i;

function resolvePosInt(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const n = Math.trunc(raw);
  return n >= 1 ? n : fallback;
}

function mergePreset(
  base: AdapterTierPreset,
  patch: Partial<AdapterTierPreset> | undefined,
): AdapterTierPreset {
  if (!patch) return base;
  return {
    width: resolvePosInt(patch.width, base.width),
    height: resolvePosInt(patch.height, base.height),
    frames: resolvePosInt(patch.frames, base.frames),
  };
}

/**
 * Returns `true` when `info` identifies a CPU/software WebGPU rasterizer
 * (e.g. Google SwiftShader, Mesa llvmpipe/lavapipe, or Microsoft Basic Render / WARP).
 */
export function isSoftwareWebGpuAdapterInfo(
  info: WebGpuAdapterInfoLike | null | undefined,
): boolean {
  if (!info || typeof info !== 'object') return false;
  if (info.isFallbackAdapter === true) return true;
  const combined = [info.vendor, info.architecture, info.device, info.description]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ');
  if (!combined) return false;
  return SOFTWARE_ADAPTER_RE.test(combined);
}

/**
 * Returns `true` when a `GPUAdapter` (or `{ adapter }` wrapper) is backed by a software
 * fallback or CPU rasterizer rather than hardware GPU silicon.
 */
export function isSoftwareWebGpuAdapter(
  adapterOrWrapper: WebGpuAdapterLike | { readonly adapter: WebGpuAdapterLike } | null | undefined,
): boolean {
  if (!adapterOrWrapper || typeof adapterOrWrapper !== 'object') return false;
  const adapter =
    'adapter' in adapterOrWrapper && adapterOrWrapper.adapter
      ? adapterOrWrapper.adapter
      : (adapterOrWrapper as WebGpuAdapterLike);
  if (adapter.isFallbackAdapter === true) return true;
  return isSoftwareWebGpuAdapterInfo(adapter.info);
}

/**
 * Selects safe test resolution & frame budgets for WebGPU browser tests:
 * compact `320x180` / `4`-frame runs on software/CI adapters (`< 3 s` under SwiftShader)
 * and full `1920x1080` + `2560x1440` (`24` frames) on real hardware GPUs.
 */
export function tierForAdapter(
  adapterOrWrapper: WebGpuAdapterLike | { readonly adapter: WebGpuAdapterLike } | null | undefined,
  opts: TierForAdapterOptions = {},
): AdapterRenderTier {
  const software = isSoftwareWebGpuAdapter(adapterOrWrapper);
  if (software) {
    const laptop = mergePreset(DEFAULT_SOFTWARE_LAPTOP_TIER, opts.software);
    const hero = opts.software
      ? mergePreset(DEFAULT_SOFTWARE_HERO_TIER, { frames: laptop.frames })
      : DEFAULT_SOFTWARE_HERO_TIER;
    return {
      kind: 'software',
      software: true,
      width: laptop.width,
      height: laptop.height,
      frames: laptop.frames,
      laptop,
      hero,
    };
  }
  const laptop = mergePreset(DEFAULT_HARDWARE_LAPTOP_TIER, opts.hardware?.laptop);
  const hero = mergePreset(DEFAULT_HARDWARE_HERO_TIER, opts.hardware?.hero);
  return {
    kind: 'hardware',
    software: false,
    width: laptop.width,
    height: laptop.height,
    frames: laptop.frames,
    laptop,
    hero,
  };
}
