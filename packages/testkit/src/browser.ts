// The one way to run tests in a real browser (Chromium), so every package does it the same.
//
//   // packages/<name>/vitest.config.ts
//   import { browserTest } from '@arcward/testkit';
//   export default browserTest({ include: ['src/**/*.browser.test.ts'] });
//
// Tests that need no browser stay as *.test.ts and run in Node from the default config.
import { resolve } from 'node:path';
import { defineConfig, type ViteUserConfig } from 'vitest/config';
import {
  detectLinuxHardwareRenderDevice,
  resolveBrowserParallelism,
} from './browser-parallelism.ts';
import { isCiEnv } from './browser-slots.ts';
import { resolveVitestCacheConfig } from './cache-dir.ts';
import { resolveNodeParallelism } from './node-parallelism.ts';
import { resilientPlaywright } from './provider.ts';

export interface BrowserTestOptions {
  /** Test files that need a browser. Default: src/**\/*.browser.test.ts */
  include?: string[];
  /** Node test files in the same package. Default: every other src test file. */
  nodeInclude?: string[];
  /**
   * Send the cross-origin isolation headers, so SharedArrayBuffer works as it does in the
   * game (docs/design/14). Default true. Set false to test the copy fallback.
   */
  isolated?: boolean;
  /** Override max parallel browser tabs per Vitest package. */
  maxWorkers?: number;
  /**
   * Optional upper ceiling on default desktop browser workers passed to
   * `resolveBrowserParallelism` (still throttles to `1` on CI / software-GPU hosts and
   * still honors explicit `ARCWARD_BROWSER_WORKERS` overrides).
   */
  maxWorkersCap?: number;
  /** Override max parallel Node workers per Vitest package. */
  nodeMaxWorkers?: number;
  /** Override Vite's persistent pre-bundle cache directory for browser test runs. */
  cacheDir?: string;
  /**
   * Isolate each Node test file in its own module graph (default: `true`).
   * Pass `false` on packages whose Node tests do not share/mutate module-level or global
   * state across files to reuse compiled ESM modules on the default `forks` pool (3–5× faster).
   */
  nodeIsolate?: boolean;
}

export interface NodeTestOptions {
  /** Test files to run in Node (defaults to Vitest's standard discovery pattern when omitted). */
  include?: string[];
  /** Isolate each test file in its own module graph (default: `true`). */
  isolate?: boolean;
  /** Override max parallel Node workers (defaults to `resolveNodeParallelism()`). */
  maxWorkers?: number;
  /** Optional worker upper ceiling passed to `resolveNodeParallelism({ cap })`. */
  cap?: number;
  /** Test timeout in ms (defaults to `TEST_TIMEOUT_MS` = 60 s). */
  testTimeout?: number;
  /** Hook timeout in ms (defaults to `TEST_TIMEOUT_MS` = 60 s). */
  hookTimeout?: number;
  /** Override Vite's cache directory (defaults to host external cache root outside `node_modules`). */
  cacheDir?: string;
}

/** Env var pointing at a shared Playwright Chromium BrowserServer (`ws://...`) to reuse across packages. */
export const BROWSER_WS_ENDPOINT_ENV = 'ARCWARD_BROWSER_WS_ENDPOINT';

/** Resolves a validated WebSocket endpoint (`ws://` or `wss://`) from `ARCWARD_BROWSER_WS_ENDPOINT`. */
export function resolveBrowserWsEndpoint(
  env: Record<string, string | undefined> | null | undefined = process.env,
): string | undefined {
  if (
    !env ||
    typeof env !== 'object' ||
    Array.isArray(env) ||
    !Object.hasOwn(env, BROWSER_WS_ENDPOINT_ENV)
  ) {
    return undefined;
  }
  const raw = env[BROWSER_WS_ENDPOINT_ENV];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!/^wss?:\/\/\S+$/i.test(trimmed)) return undefined;
  return trimmed;
}

/** Headers the game is served with; the collector sends the same ones. */
export const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
} as const;

/** Vitest's default is 5 s; see the note in `browserTest`. */
export const TEST_TIMEOUT_MS = 60_000;

/**
 * Browser session connect timeout (Vitest's default is 60 s). Chromium launch itself
 * happens before this timer starts (inside `resilientPlaywright`'s `providerFactory`),
 * and 90 s gives page load + Vite module transform generous headroom on loaded machines.
 */
export const BROWSER_CONNECT_TIMEOUT_MS = 90_000;

const VITEST_BROWSER_CLIENT_SUFFIX = '/@vitest/browser/dist/client.js';
const VITEST_CLIENT_CONNECT_TIMEOUT_RE = /\bconst connectTimeout = 6e4;/;

/**
 * Aligns `@vitest/browser`'s hardcoded 60 s browser-side WebSocket connect timer
 * (`@vitest/browser/dist/client.js`) with `BROWSER_CONNECT_TIMEOUT_MS` (#5412).
 * Returns `null` (no-op) if a future Vitest release reads `browser.connectTimeout` natively.
 */
export function patchVitestBrowserClientConnectTimeout(
  code: string,
  timeoutMs: number = BROWSER_CONNECT_TIMEOUT_MS,
): string | null {
  if (typeof code !== 'string' || !VITEST_CLIENT_CONNECT_TIMEOUT_RE.test(code)) return null;
  const safeMs = positiveFloor(timeoutMs) ?? BROWSER_CONNECT_TIMEOUT_MS;
  const timed = code.replace(VITEST_CLIENT_CONNECT_TIMEOUT_RE, `const connectTimeout = ${safeMs};`);

  // Vitest 5.1.1 replaces openPromise on every reconnect. If a socket closes before
  // opening, the tester still awaits the abandoned promise and fails at 90 s even
  // when the next socket opens (#6417). Reuse its open handler (and original timer)
  // until connected. A disconnect after open still starts a fresh handshake.
  const register = 'function registerWS() {\n\t\topenPromise = new Promise';
  const listen = 'ctx.ws.addEventListener("open", () => {';
  if (!timed.includes(register) || !timed.includes(listen)) return timed;
  return timed
    .replace(
      register,
      `let pendingOpen;
  function registerWS() {
    if (pendingOpen) {
      ctx.ws.addEventListener("open", pendingOpen);
    } else openPromise = new Promise`,
    )
    .replace(
      listen,
      'ctx.ws.addEventListener("open", pendingOpen = () => { pendingOpen = undefined;',
    );
}

function browserConnectTimeoutPlugin(timeoutMs: number) {
  return {
    name: 'arcward-vitest-browser-connect-timeout',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      const cleanId = (id.split('?', 1)[0] ?? '').replaceAll('\\', '/');
      if (!cleanId.endsWith(VITEST_BROWSER_CLIENT_SUFFIX)) return null;
      const patched = patchVitestBrowserClientConnectTimeout(code, timeoutMs);
      return patched === null ? null : { code: patched, map: null };
    },
  };
}

/**
 * Cap parallel browser tabs per Vitest package on desktop hosts (Vitest defaults to up to
 * 12 on a 14-core Mac). Combined with the cross-process browser slot semaphore, this
 * prevents concurrent packages and agents from spawning hundreds of Chromium renderer/GPU
 * processes at once.
 */
export const BROWSER_MAX_WORKERS = 4;

/**
 * Cap parallel browser tabs per Vitest package on CI (`CI=true`).
 * Linux CI runs SwiftShader software WebGPU, which already parallelizes rasterization across
 * all vCPUs internally; running 4 tabs at once oversubscribes the runner and multiplies
 * per-test wall time by 3-4x, causing WebGPU render tests to time out (issue #639).
 */
export const CI_BROWSER_MAX_WORKERS = 1;

/** Max parallel browser tabs for the current host (`CI_BROWSER_MAX_WORKERS` on CI, else `BROWSER_MAX_WORKERS`). */
export function defaultBrowserMaxWorkers(
  env: Record<string, string | undefined> = process.env,
): number {
  return isCiEnv(env) ? CI_BROWSER_MAX_WORKERS : BROWSER_MAX_WORKERS;
}

/**
 * Chromium WebGPU launch flags per host OS:
 * - Linux needs ANGLE on Vulkan (SwiftShader when no GPU exists), otherwise headless
 *   Chromium loses the WebGPU device on first canvas present (issue #24).
 * - macOS (Metal) and other non-Linux hosts use their native backend; forcing
 *   `--use-angle=vulkan` on macOS breaks worker OffscreenCanvas adapter acquisition
 *   with `no WebGPU adapter` (issue #141).
 */
export function webgpuLaunchArgs(platform: string = process.platform): string[] {
  if (platform === 'linux') {
    const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'];
    // Without a hardware or explicitly selected Vulkan driver, headless Chromium can
    // complete WebGPU submissions but present transparent black (SkSurface, #5591).
    if (
      !process.env.VK_DRIVER_FILES?.trim() &&
      !process.env.VK_ICD_FILENAMES?.trim() &&
      !detectLinuxHardwareRenderDevice()
    ) {
      args.push('--use-vulkan=swiftshader');
    }
    return args;
  }
  return ['--enable-unsafe-webgpu'];
}

/**
 * Playwright Chromium launch options for WebGPU browser tests.
 * On macOS (when `ARCWARD_CHROMIUM` is not set), `channel: 'chromium'` selects full Chrome
 * for Testing (new headless mode) rather than `chromium_headless_shell`, whose stripped GPU
 * process stalls worker WebGPU timestamp queries (issue #141).
 */
export function webgpuLaunchOptions(
  executablePath: string | undefined = process.env.ARCWARD_CHROMIUM,
  platform: string = process.platform,
): { executablePath?: string; channel?: 'chromium'; args: string[] } {
  const trimmedExecutable = typeof executablePath === 'string' ? executablePath.trim() : '';
  return {
    ...(trimmedExecutable
      ? { executablePath: trimmedExecutable }
      : platform === 'darwin'
        ? { channel: 'chromium' as const }
        : {}),
    args: webgpuLaunchArgs(platform),
  };
}

function positiveFloor(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return undefined;
  return Math.floor(raw);
}

/** Bounded Vitest configuration for pure-Node workspace packages (#5379, #5389). */
export function nodeTest(options: NodeTestOptions = {}): ViteUserConfig {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const explicitWorkers = positiveFloor(opts.maxWorkers);
  const cap = positiveFloor(opts.cap);
  const maxWorkers =
    explicitWorkers !== undefined
      ? cap !== undefined
        ? Math.min(explicitWorkers, cap)
        : explicitWorkers
      : resolveNodeParallelism(cap !== undefined ? { cap } : {}).maxWorkers;
  const isolate = typeof opts.isolate === 'boolean' ? opts.isolate : true;
  const testTimeout =
    typeof opts.testTimeout === 'number' &&
    Number.isFinite(opts.testTimeout) &&
    opts.testTimeout > 0
      ? opts.testTimeout
      : TEST_TIMEOUT_MS;
  const hookTimeout =
    typeof opts.hookTimeout === 'number' &&
    Number.isFinite(opts.hookTimeout) &&
    opts.hookTimeout > 0
      ? opts.hookTimeout
      : TEST_TIMEOUT_MS;
  const cache = resolveVitestCacheConfig({
    variant: 'node',
    explicitCacheDir: opts.cacheDir,
  });
  return defineConfig({
    cacheDir: cache.cacheDir,
    test: {
      pool: 'forks',
      maxWorkers,
      isolate,
      testTimeout,
      hookTimeout,
      fsModuleCache: cache.fsModuleCache,
      fsModuleCachePath: cache.fsModuleCachePath,
      ...(Array.isArray(opts.include) ? { include: opts.include } : {}),
    },
  });
}

export function browserTest(options: BrowserTestOptions = {}): ViteUserConfig {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const include = Array.isArray(opts.include) ? opts.include : ['src/**/*.browser.test.ts'];
  const nodeInclude = Array.isArray(opts.nodeInclude) ? opts.nodeInclude : ['src/**/*.test.ts'];
  const isolated = opts.isolated ?? true;
  const explicitWorkers = positiveFloor(opts.maxWorkers);
  const workersCap = positiveFloor(opts.maxWorkersCap);
  const defaultMaxWorkers =
    workersCap !== undefined ? Math.min(BROWSER_MAX_WORKERS, workersCap) : BROWSER_MAX_WORKERS;
  const parallelism =
    explicitWorkers !== undefined
      ? { maxWorkers: explicitWorkers, fileParallelism: explicitWorkers > 1 }
      : resolveBrowserParallelism({ defaultMaxWorkers });
  const rawIframeTimeout = Number(process.env.VITEST_BROWSER_IFRAME_TIMEOUT);
  const iframeTimeoutMs = positiveFloor(rawIframeTimeout) ?? BROWSER_CONNECT_TIMEOUT_MS;
  const nodeWorkers = positiveFloor(opts.nodeMaxWorkers) ?? resolveNodeParallelism().maxWorkers;
  // ARCWARD_CHROMIUM points at a Chromium binary when Playwright's own download is not there.
  const launchOptions = webgpuLaunchOptions(process.env.ARCWARD_CHROMIUM);
  // ARCWARD_BROWSER_WS_ENDPOINT lets `pnpm check` share one warm Chromium BrowserServer across
  // packages instead of cold-launching Chromium + Metal GPU processes once per package.
  const wsEndpoint = resolveBrowserWsEndpoint(process.env);
  const cache = resolveVitestCacheConfig({
    variant: isolated ? 'isolated' : 'copy',
    explicitCacheDir: opts.cacheDir,
  });
  const cacheDir = cache.cacheDir;
  const nodeIsolate = typeof opts.nodeIsolate === 'boolean' ? opts.nodeIsolate : true;
  // `pnpm check` sets ARCWARD_NODE_ONLY=1 for packages that only depend on a change, so
  // their Chromium tests are skipped there (decision 2026-12-10-agents-run-the-check).
  const nodeOnly = process.env.ARCWARD_NODE_ONLY === '1';
  return defineConfig({
    cacheDir,
    ...(nodeOnly ? {} : { plugins: [browserConnectTimeoutPlugin(BROWSER_CONNECT_TIMEOUT_MS)] }),
    optimizeDeps: {
      // Avoid stalling browser module delivery behind a full workspace crawl on packages with
      // hundreds of `.ts` files; Vite serves ESM workspace modules directly.
      holdUntilCrawlEnd: false,
    },
    server: {
      ...(isolated ? { headers: { ...ISOLATION_HEADERS } } : {}),
      fs: { allow: [cache.workspaceRoot, resolve(cacheDir)] },
    },
    test: {
      // Whole-workspace CI runs many packages at once on two cores, where a 1 s test has
      // taken over 5 s. Time limits fail only at about ten times the normal (AGENTS.md
      // rule 9), so a slow machine never turns `main` red; speed is held by `pnpm bench`.
      testTimeout: TEST_TIMEOUT_MS,
      hookTimeout: TEST_TIMEOUT_MS,
      fsModuleCache: cache.fsModuleCache,
      fsModuleCachePath: cache.fsModuleCachePath,
      // A browser-only config has no Node tests left when its Chromium project is dropped.
      ...(nodeOnly ? { passWithNoTests: true } : {}),
      projects: [
        {
          extends: true,
          test: {
            name: 'node',
            pool: 'forks',
            maxWorkers: nodeWorkers,
            isolate: nodeIsolate,
            include: nodeInclude,
            exclude: include,
          },
        },
        ...(nodeOnly
          ? []
          : [
              {
                extends: true as const,
                test: {
                  name: isolated ? 'chromium-isolated' : 'chromium',
                  include,
                  maxWorkers: parallelism.maxWorkers,
                  fileParallelism: parallelism.fileParallelism,
                  sequence: { groupOrder: 1 },
                  env: {
                    VITEST_BROWSER_IFRAME_TIMEOUT: String(iframeTimeoutMs),
                  },
                  browser: {
                    enabled: true,
                    headless: true,
                    screenshotFailures: false,
                    connectTimeout: BROWSER_CONNECT_TIMEOUT_MS,
                    provider: resilientPlaywright({
                      launchOptions,
                      ...(wsEndpoint ? { connectOptions: { wsEndpoint } } : {}),
                    }),
                    instances: [{ browser: 'chromium' as const }],
                  },
                },
              },
            ]),
      ],
    },
  });
}
