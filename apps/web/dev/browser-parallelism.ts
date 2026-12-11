// Chromium browser-test parallelism for `apps/web` (#5131).
//
// The web browser project boots the whole skeleton (sim worker, render worker, overlay) in many
// files. On headless Linux containers without a GPU, Chromium falls back to SwiftShader software
// WebGPU, which already spreads rasterisation across every core; running four such tabs at once
// starves the sim/render workers and a different handful of skeleton tests time out on each full
// run (field-guide, mobile integration, walk-mechanics), while all pass alone.
//
// This mirrors `packages/render`'s throttle from #5060 (`src/testing/browser-host.ts`): keep full
// parallelism on macOS (Metal) and Linux hosts with a real GPU, drop to one serial worker on
// software-GPU hosts. `ARCWARD_WEB_BROWSER_WORKERS=<n>` overrides the choice either way.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface WebBrowserParallelismOptions {
  /** Worker count `@arcward/testkit`'s `browserTest()` chose for this host. */
  readonly defaultMaxWorkers: number;
  /** Override `process.platform` (tests). */
  readonly platform?: string;
  /** Override `process.env` (tests). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Override Linux hardware GPU detection (tests). */
  readonly hasHardwareRenderDevice?: () => boolean;
}

export interface WebBrowserParallelism {
  readonly maxWorkers: number;
  readonly fileParallelism: boolean;
  /** Why this choice was made, for logs and tests. */
  readonly reason:
    | 'env:ARCWARD_WEB_BROWSER_WORKERS'
    | 'env:ARCWARD_WEBGPU_SOFTWARE'
    | 'ci'
    | 'linux-software-icd'
    | 'linux-headless-no-gpu'
    | 'default';
}

const SOFTWARE_VK_RE = /swiftshader|lvp|lavapipe|llvmpipe|softpipe/i;

function envString(env: Readonly<Record<string, string | undefined>>, key: string): string {
  if (!Object.hasOwn(env, key)) return '';
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function isTruthy(raw: string): boolean {
  const lower = raw.toLowerCase();
  return lower.length > 0 && lower !== '0' && lower !== 'false';
}

/**
 * True when a Linux host exposes a real GPU: `/dev/nvidiactl`, or a `/dev/dri/renderD*` node whose
 * sysfs PCI vendor is set and is not virtio (`0x1af4`). Containers and VMs with only virtual or no
 * DRM nodes return `false`.
 */
export function detectLinuxHardwareRenderDevice(
  probe: {
    readonly exists?: (path: string) => boolean;
    readonly readdir?: (path: string) => string[];
    readonly readText?: (path: string) => string;
  } = {},
): boolean {
  const exists = probe.exists ?? existsSync;
  const readdir = probe.readdir ?? ((dir: string) => readdirSync(dir));
  const readText = probe.readText ?? ((file: string) => readFileSync(file, 'utf8'));
  try {
    if (exists('/dev/nvidiactl')) return true;
    if (!exists('/dev/dri')) return false;
    for (const entry of readdir('/dev/dri')) {
      if (!entry.startsWith('renderD')) continue;
      const vendorPath = join('/sys/class/drm', entry, 'device/vendor');
      if (!exists(vendorPath)) continue;
      const vendor = readText(vendorPath).trim().toLowerCase();
      if (vendor && vendor !== '0x0000' && vendor !== '0x1af4') return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Resolves `maxWorkers` / `fileParallelism` for the `apps/web` Chromium projects. */
export function resolveWebBrowserParallelism(
  options: WebBrowserParallelismOptions,
): WebBrowserParallelism {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const base =
    Number.isFinite(options.defaultMaxWorkers) && options.defaultMaxWorkers >= 1
      ? Math.floor(options.defaultMaxWorkers)
      : 1;
  const serial = (reason: WebBrowserParallelism['reason']): WebBrowserParallelism => ({
    maxWorkers: 1,
    fileParallelism: false,
    reason,
  });

  const explicit = Number(envString(env, 'ARCWARD_WEB_BROWSER_WORKERS'));
  if (envString(env, 'ARCWARD_WEB_BROWSER_WORKERS') && Number.isFinite(explicit) && explicit >= 1) {
    const workers = Math.floor(explicit);
    return {
      maxWorkers: workers,
      fileParallelism: workers > 1,
      reason: 'env:ARCWARD_WEB_BROWSER_WORKERS',
    };
  }
  if (isTruthy(envString(env, 'ARCWARD_WEBGPU_SOFTWARE')))
    return serial('env:ARCWARD_WEBGPU_SOFTWARE');
  if (isTruthy(envString(env, 'CI')) || base <= 1) return serial('ci');

  if (platform === 'linux') {
    const icd = `${envString(env, 'VK_ICD_FILENAMES')} ${envString(env, 'VK_DRIVER_FILES')}`;
    if (isTruthy(envString(env, 'LIBGL_ALWAYS_SOFTWARE')) || SOFTWARE_VK_RE.test(icd)) {
      return serial('linux-software-icd');
    }
    const hasHw = options.hasHardwareRenderDevice ?? (() => detectLinuxHardwareRenderDevice());
    if (!hasHw()) return serial('linux-headless-no-gpu');
  }

  return { maxWorkers: base, fileParallelism: true, reason: 'default' };
}

interface ProjectLike {
  readonly test?: { readonly name?: unknown; readonly maxWorkers?: unknown } & Record<
    string,
    unknown
  >;
}

/**
 * Applies `resolveWebBrowserParallelism` to the Chromium project(s) of a `browserTest()` config,
 * leaving the Node project untouched.
 */
export function throttleBrowserProjects<T>(projects: readonly T[] | undefined): T[] | undefined {
  if (!projects) return undefined;
  return projects.map((proj) => {
    const p = proj as unknown as ProjectLike;
    const name = p?.test?.name;
    if (typeof name !== 'string' || !name.startsWith('chromium')) return proj;
    const current = typeof p.test?.maxWorkers === 'number' ? p.test.maxWorkers : 4;
    const { maxWorkers, fileParallelism } = resolveWebBrowserParallelism({
      defaultMaxWorkers: current,
    });
    return { ...p, test: { ...p.test, maxWorkers, fileParallelism } } as unknown as T;
  });
}
