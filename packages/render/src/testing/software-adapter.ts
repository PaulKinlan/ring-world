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
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  return {
    width: resolvePosInt(patch.width, base.width),
    height: resolvePosInt(patch.height, base.height),
    frames: resolvePosInt(patch.frames, base.frames),
  };
}

function safeProp<T>(obj: unknown, key: string): T | undefined {
  try {
    return (obj as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns `true` when `info` identifies a CPU/software WebGPU rasterizer
 * (e.g. Google SwiftShader, Mesa llvmpipe/lavapipe, or Microsoft Basic Render / WARP).
 */
export function isSoftwareWebGpuAdapterInfo(
  info: WebGpuAdapterInfoLike | null | undefined,
): boolean {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return false;
  if (safeProp<boolean>(info, 'isFallbackAdapter') === true) return true;
  const combined = [
    safeProp<string>(info, 'vendor'),
    safeProp<string>(info, 'architecture'),
    safeProp<string>(info, 'device'),
    safeProp<string>(info, 'description'),
  ]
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
  if (
    !adapterOrWrapper ||
    typeof adapterOrWrapper !== 'object' ||
    Array.isArray(adapterOrWrapper)
  ) {
    return false;
  }
  const inner = safeProp<WebGpuAdapterLike>(adapterOrWrapper, 'adapter');
  const adapter =
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? inner
      : (adapterOrWrapper as WebGpuAdapterLike);
  if (safeProp<boolean>(adapter, 'isFallbackAdapter') === true) return true;
  return isSoftwareWebGpuAdapterInfo(safeProp<WebGpuAdapterInfoLike>(adapter, 'info'));
}

export interface HardwareGpuTimestampBudgetOptions {
  /** Human-readable pass/benchmark label for advisory & failure diagnostics. */
  readonly label: string;
  /** Measured p50 GPU timestamp duration in ms (`NaN`/negative fails on all adapters). */
  readonly p50Ms: number;
  /** Hardware GPU p50 budget in ms (enforced strictly whenever `!software`). */
  readonly hardwareCapMs: number;
  /** Software-adapter flag (`isSoftwareWebGpuAdapter(...)`). */
  readonly software: boolean;
  /** Optional p95 GPU timestamp duration in ms for diagnostic logging. */
  readonly p95Ms?: number;
  /** Optional timestamp sample count for diagnostic logging. */
  readonly sampleCount?: number;
}

/**
 * Enforces hardware GPU `p50` timestamp budgets strictly (`p50Ms < hardwareCapMs`) while printing
 * an advisory log and skipping ONLY the brittle wall-clock timestamp cap on software WebGPU
 * rasterizers (`software === true`, `#5060`), where CPU timing under host load is not a GPU
 * signal. Always validates finite non-negative timings on both hardware and software adapters.
 * Returns `true` when the hardware assertion ran and passed, or `false` when skipped on software.
 */
export function assertHardwareGpuTimestampBudget(opts: HardwareGpuTimestampBudgetOptions): boolean {
  if (!Number.isFinite(opts.p50Ms) || opts.p50Ms < 0) {
    throw new Error(
      `${opts.label}: expected finite non-negative GPU p50 ms, got ${String(opts.p50Ms)}`,
    );
  }
  if (!Number.isFinite(opts.hardwareCapMs) || opts.hardwareCapMs <= 0) {
    throw new Error(
      `${opts.label}: expected positive finite hardwareCapMs, got ${String(opts.hardwareCapMs)}`,
    );
  }
  if (opts.software) {
    const p95Part =
      typeof opts.p95Ms === 'number' && Number.isFinite(opts.p95Ms)
        ? ` p95=${opts.p95Ms.toFixed(4)} ms`
        : '';
    const nPart =
      typeof opts.sampleCount === 'number' && Number.isFinite(opts.sampleCount)
        ? ` (n=${opts.sampleCount})`
        : '';
    console.info(
      `[${opts.label}] software WebGPU p50=${opts.p50Ms.toFixed(4)} ms${p95Part}${nPart} — skipping hardware GPU cap (< ${opts.hardwareCapMs} ms; software timing is not a GPU signal, #5060)`,
    );
    return false;
  }
  if (!(opts.p50Ms < opts.hardwareCapMs)) {
    throw new Error(
      `${opts.label}: hardware GPU p50 ${opts.p50Ms.toFixed(4)} ms exceeded budget ${opts.hardwareCapMs} ms`,
    );
  }
  return true;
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
  const safeOpts =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : ({} as TierForAdapterOptions);
  const software = isSoftwareWebGpuAdapter(adapterOrWrapper);
  if (software) {
    const laptop = mergePreset(DEFAULT_SOFTWARE_LAPTOP_TIER, safeOpts.software);
    const hero =
      safeOpts.software &&
      typeof safeOpts.software === 'object' &&
      !Array.isArray(safeOpts.software)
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
  const hw =
    safeOpts.hardware && typeof safeOpts.hardware === 'object' && !Array.isArray(safeOpts.hardware)
      ? safeOpts.hardware
      : undefined;
  const laptop = mergePreset(DEFAULT_HARDWARE_LAPTOP_TIER, hw?.laptop);
  const hero = mergePreset(DEFAULT_HARDWARE_HERO_TIER, hw?.hero);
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
