import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RenderBrowserParallelismOptions {
  /** Override `process.platform` for testing. */
  readonly platform?: string;
  /** Override `process.env` for testing. */
  readonly env?: Record<string, string | undefined>;
  /** Default worker count from `@arcward/testkit` `browserTest()`. */
  readonly defaultMaxWorkers: number;
  /** Override Linux hardware DRM / NVIDIA device detection for testing. */
  readonly hasHardwareRenderDevice?: () => boolean;
}

export interface RenderBrowserParallelism {
  readonly maxWorkers: number;
  readonly fileParallelism: boolean;
  readonly reason: string;
}

const SOFTWARE_VK_RE = /swiftshader|lvp|lavapipe|llvmpipe|softpipe/i;

function readEnvFlag(env: Record<string, string | undefined>, key: string): string {
  if (!Object.hasOwn(env, key)) return '';
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function isTruthyFlag(raw: string): boolean {
  const lower = raw.toLowerCase();
  return Boolean(lower && lower !== '0' && lower !== 'false');
}

/**
 * Probes Linux `/dev/nvidiactl` and `/dev/dri/renderD*` + sysfs PCI vendor nodes to distinguish
 * workstations with a real GPU from headless Linux containers / VMs that only expose software
 * Vulkan/SwiftShader (or virtual DRM without hardware PCI backing).
 */
export function detectLinuxHardwareRenderDevice(
  probe: {
    readonly exists?: (path: string) => boolean;
    readonly readdir?: (path: string) => string[];
    readonly readText?: (path: string) => string;
  } = {},
): boolean {
  const pathExists = probe.exists ?? existsSync;
  const listDir = probe.readdir ?? ((dir: string) => readdirSync(dir));
  const readText = probe.readText ?? ((file: string) => readFileSync(file, 'utf8'));

  try {
    if (pathExists('/dev/nvidiactl')) return true;
    if (!pathExists('/dev/dri')) return false;
    const entries = listDir('/dev/dri');
    for (const entry of entries) {
      if (!entry.startsWith('renderD')) continue;
      // Ignore pure virtual GEM/DRM nodes (`vgem`) without physical PCI/platform vendor backing.
      const vendorPath = join('/sys/class/drm', entry, 'device/vendor');
      if (!pathExists(vendorPath)) continue;
      const vendor = readText(vendorPath).trim().toLowerCase();
      if (vendor && vendor !== '0x0000' && vendor !== '0x1af4') {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Resolves `maxWorkers` and `fileParallelism` for `@arcward/render`'s Chromium browser project:
 * - Preserves full parallel execution (`defaultMaxWorkers`, e.g. `4`) on macOS Metal 3 and real
 *   desktop hardware GPUs.
 * - Automatically throttles to `maxWorkers: 1` + `fileParallelism: false` under software WebGPU /
 *   headless Linux containers without a hardware GPU (`#5060`), even when `CI` is unset, so
 *   concurrent SwiftShader instances never saturate CPU cores and trip spurious timeouts.
 */
export function resolveRenderBrowserParallelism(
  options: RenderBrowserParallelismOptions,
): RenderBrowserParallelism {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const baseWorkers =
    Number.isFinite(options.defaultMaxWorkers) && options.defaultMaxWorkers >= 1
      ? Math.floor(options.defaultMaxWorkers)
      : 1;

  const explicitRaw = readEnvFlag(env, 'ARCWARD_RENDER_BROWSER_WORKERS');
  if (explicitRaw) {
    const parsed = Number(explicitRaw);
    if (Number.isFinite(parsed) && parsed >= 1) {
      const workers = Math.floor(parsed);
      return {
        maxWorkers: workers,
        fileParallelism: workers > 1,
        reason: 'env:ARCWARD_RENDER_BROWSER_WORKERS',
      };
    }
  }

  if (isTruthyFlag(readEnvFlag(env, 'ARCWARD_WEBGPU_SOFTWARE'))) {
    return {
      maxWorkers: 1,
      fileParallelism: false,
      reason: 'env:ARCWARD_WEBGPU_SOFTWARE',
    };
  }

  if (isTruthyFlag(readEnvFlag(env, 'CI')) || baseWorkers <= 1) {
    return {
      maxWorkers: 1,
      fileParallelism: false,
      reason: 'ci',
    };
  }

  if (platform === 'linux') {
    const vkIcd = [readEnvFlag(env, 'VK_ICD_FILENAMES'), readEnvFlag(env, 'VK_DRIVER_FILES')]
      .filter(Boolean)
      .join(' ');
    if (isTruthyFlag(readEnvFlag(env, 'LIBGL_ALWAYS_SOFTWARE')) || SOFTWARE_VK_RE.test(vkIcd)) {
      return {
        maxWorkers: 1,
        fileParallelism: false,
        reason: 'linux-software-icd',
      };
    }
    const hasHw = options.hasHardwareRenderDevice ?? (() => detectLinuxHardwareRenderDevice());
    if (!hasHw()) {
      return {
        maxWorkers: 1,
        fileParallelism: false,
        reason: 'linux-headless-no-gpu',
      };
    }
  }

  return {
    maxWorkers: baseWorkers,
    fileParallelism: baseWorkers > 1,
    reason: 'hardware',
  };
}
