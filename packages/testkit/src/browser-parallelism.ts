// Host-aware Chromium browser-test parallelism for `@arcward/testkit` (#5060, #5131, #5172).
//
// Keeps full multi-worker Chromium parallelism on macOS Metal and Linux workstations with a
// real hardware GPU, while throttling to a single serial Chromium worker (`maxWorkers: 1`,
// `fileParallelism: false`) under CI, explicit software flags, software Vulkan/GL ICDs, or
// headless Linux containers without a physical DRM/NVIDIA device so concurrent SwiftShader
// instances never saturate CPU cores and trip spurious test timeouts.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCiEnv } from './browser-slots.ts';

/** Env var overriding Vitest's Chromium worker count across `@arcward/testkit` browser configs. */
export const BROWSER_WORKERS_ENV = 'ARCWARD_BROWSER_WORKERS';

const DEFAULT_FALLBACK_MAX_WORKERS = 4;
const SOFTWARE_VK_RE = /swiftshader|lvp|lavapipe|llvmpipe|softpipe/i;

export interface BrowserParallelismOptions {
  /** Base worker count when hardware GPU parallelism applies (defaults to `4`). */
  readonly defaultMaxWorkers?: number;
  /** Override `process.platform` for testing. */
  readonly platform?: string;
  /** Override `process.env` for testing. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Override Linux hardware GPU detection for testing. */
  readonly hasHardwareRenderDevice?: () => boolean;
}

export type BrowserParallelismReason =
  | 'env:ARCWARD_BROWSER_WORKERS'
  | 'env:ARCWARD_WEBGPU_SOFTWARE'
  | 'ci'
  | 'linux-software-icd'
  | 'linux-headless-no-gpu'
  | 'default';

export interface BrowserParallelism {
  readonly maxWorkers: number;
  readonly fileParallelism: boolean;
  readonly reason: BrowserParallelismReason;
}

export function ownEnvString(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
  key: string,
): string {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, key)) {
    return '';
  }
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function isTruthyFlag(raw: string): boolean {
  const lower = raw.toLowerCase();
  return lower.length > 0 && lower !== '0' && lower !== 'false';
}

/**
 * Probes Linux `/dev/nvidiactl` and `/dev/dri/renderD*` sysfs PCI vendor nodes to distinguish
 * workstations with a real GPU from containers/VMs exposing only virtual (`0x1af4`) or software
 * rendering nodes.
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
    for (const entry of listDir('/dev/dri')) {
      if (!entry.startsWith('renderD')) continue;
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
 * Resolves `maxWorkers` and `fileParallelism` for `@arcward/testkit` Chromium browser projects.
 */
export function resolveBrowserParallelism(
  options: BrowserParallelismOptions = {},
): BrowserParallelism {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const rawBase = options.defaultMaxWorkers ?? DEFAULT_FALLBACK_MAX_WORKERS;
  const base = Number.isFinite(rawBase) && rawBase >= 1 ? Math.floor(rawBase) : 1;

  const serial = (reason: BrowserParallelismReason): BrowserParallelism => ({
    maxWorkers: 1,
    fileParallelism: false,
    reason,
  });

  const explicitRaw = ownEnvString(env, BROWSER_WORKERS_ENV);
  if (explicitRaw) {
    const parsed = Number(explicitRaw);
    if (Number.isFinite(parsed) && parsed >= 1) {
      const workers = Math.floor(parsed);
      return {
        maxWorkers: workers,
        fileParallelism: workers > 1,
        reason: 'env:ARCWARD_BROWSER_WORKERS',
      };
    }
  }

  if (isTruthyFlag(ownEnvString(env, 'ARCWARD_WEBGPU_SOFTWARE'))) {
    return serial('env:ARCWARD_WEBGPU_SOFTWARE');
  }

  if (isCiEnv(env)) {
    return serial('ci');
  }

  if (base <= 1) {
    return serial('default');
  }

  if (platform === 'linux') {
    const vkIcd = [ownEnvString(env, 'VK_ICD_FILENAMES'), ownEnvString(env, 'VK_DRIVER_FILES')]
      .filter(Boolean)
      .join(' ');
    if (isTruthyFlag(ownEnvString(env, 'LIBGL_ALWAYS_SOFTWARE')) || SOFTWARE_VK_RE.test(vkIcd)) {
      return serial('linux-software-icd');
    }
    const hasHw = options.hasHardwareRenderDevice ?? (() => detectLinuxHardwareRenderDevice());
    if (!hasHw()) {
      return serial('linux-headless-no-gpu');
    }
  }

  return {
    maxWorkers: base,
    fileParallelism: base > 1,
    reason: 'default',
  };
}
