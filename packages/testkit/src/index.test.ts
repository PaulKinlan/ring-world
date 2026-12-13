import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as parallelism from './browser-parallelism.ts';
import {
  BROWSER_CONNECT_TIMEOUT_MS,
  BROWSER_LAUNCH_TIMEOUT_MS,
  BROWSER_MAX_WORKERS,
  BROWSER_WORKERS_ENV,
  BROWSER_WS_ENDPOINT_ENV,
  browserTest,
  CI_BROWSER_MAX_WORKERS,
  defaultBrowserMaxWorkers,
  patchVitestBrowserClientConnectTimeout,
  resolveBrowserParallelism,
  resolveBrowserWsEndpoint,
  webgpuLaunchArgs,
  webgpuLaunchOptions,
} from './index.ts';

describe('browserTest', () => {
  // `pnpm check` runs dependent packages with ARCWARD_NODE_ONLY=1, which drops the Chromium
  // project. These tests describe the full config, so they run with it unset; the last test
  // covers the node-only switch itself.
  beforeEach(() => {
    vi.spyOn(parallelism, 'detectLinuxHardwareRenderDevice').mockReturnValue(true);
    vi.stubEnv('VK_DRIVER_FILES', '');
    vi.stubEnv('VK_ICD_FILENAMES', '');
    vi.stubEnv('ARCWARD_NODE_ONLY', '');
    vi.stubEnv(BROWSER_WORKERS_ENV, '');
    vi.stubEnv('ARCWARD_WEBGPU_SOFTWARE', '');
    vi.stubEnv('VITEST_BROWSER_IFRAME_TIMEOUT', '');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('sends isolation headers by default and none when asked not to', () => {
    expect(browserTest().server?.headers).toMatchObject({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    expect(browserTest({ isolated: false }).server?.headers).toBeUndefined();
  });

  it('gives tests and hooks ten times the usual time limit, in both set-ups', () => {
    for (const config of [browserTest(), browserTest({ isolated: false })]) {
      expect(config.test?.testTimeout).toBe(60_000);
      expect(config.test?.hookTimeout).toBe(60_000);
      // Projects inherit the limits; none of them sets a shorter one.
      for (const project of config.test?.projects ?? []) {
        if (typeof project === 'string' || typeof project === 'function') continue;
        expect((project as { extends?: unknown }).extends).toBe(true);
        expect((project as { test?: { testTimeout?: number } }).test?.testTimeout).toBeUndefined();
      }
    }
  });

  it('uses Vulkan ANGLE flags only on Linux and native backend flags elsewhere', () => {
    expect(webgpuLaunchArgs('linux')).toEqual([
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-angle=vulkan',
    ]);
    expect(webgpuLaunchArgs('darwin')).toEqual(['--enable-unsafe-webgpu']);
    expect(webgpuLaunchArgs('win32')).toEqual(['--enable-unsafe-webgpu']);
  });

  it('selects SwiftShader Vulkan only on GPU-less Linux without a driver override (#5591)', () => {
    vi.mocked(parallelism.detectLinuxHardwareRenderDevice).mockReturnValue(false);
    const flag = '--use-vulkan=swiftshader';
    expect(webgpuLaunchOptions('', 'linux').args).toContain(flag);
    expect(webgpuLaunchArgs('darwin')).not.toContain(flag);
    for (const key of ['VK_DRIVER_FILES', 'VK_ICD_FILENAMES']) {
      vi.stubEnv(key, '/etc/vulkan/custom.json');
      expect(webgpuLaunchArgs('linux')).not.toContain(flag);
      vi.stubEnv(key, '');
    }
  });

  it('selects full Chrome for Testing on macOS unless ARCWARD_CHROMIUM is set', () => {
    expect(webgpuLaunchOptions('', 'darwin')).toEqual({
      channel: 'chromium',
      args: ['--enable-unsafe-webgpu'],
    });
    expect(webgpuLaunchOptions('/custom/chromium', 'darwin')).toEqual({
      executablePath: '/custom/chromium',
      args: ['--enable-unsafe-webgpu'],
    });
    expect(webgpuLaunchOptions('', 'linux')).toEqual({
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'],
    });
  });

  it('caps browser workers, orders browser after node, and configures resilient launch/connect limits', () => {
    const config = browserTest();
    const projects = config.test?.projects ?? [];
    const browserProject = projects[1] as {
      test?: {
        maxWorkers?: number;
        fileParallelism?: boolean;
        sequence?: { groupOrder?: number };
        browser?: {
          connectTimeout?: number;
          provider?: {
            name?: string;
            prewarm?: unknown;
            options?: { launchOptions?: { timeout?: number } };
          };
        };
      };
    };

    const hostParallelism = resolveBrowserParallelism();
    expect(browserProject.test?.maxWorkers).toBe(hostParallelism.maxWorkers);
    expect(browserProject.test?.fileParallelism).toBe(hostParallelism.fileParallelism);
    expect(browserProject.test?.sequence?.groupOrder).toBe(1);
    expect(browserProject.test?.browser?.connectTimeout).toBe(BROWSER_CONNECT_TIMEOUT_MS);
    expect(browserProject.test?.browser?.provider?.name).toBe('playwright');
    expect(browserProject.test?.browser?.provider?.prewarm).toBeUndefined();
    expect(browserProject.test?.browser?.provider?.options?.launchOptions?.timeout).toBe(
      BROWSER_LAUNCH_TIMEOUT_MS,
    );
  });

  it('caps browser workers on CI and software-GPU hosts while keeping explicit overrides', () => {
    expect(defaultBrowserMaxWorkers({})).toBe(BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: 'false' })).toBe(BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: '0' })).toBe(BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: 'true' })).toBe(CI_BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: '1' })).toBe(CI_BROWSER_MAX_WORKERS);

    const custom = browserTest({ maxWorkers: 2 });
    const browserProject = (custom.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(browserProject.test?.maxWorkers).toBe(2);
    expect(browserProject.test?.fileParallelism).toBe(true);

    vi.stubEnv('ARCWARD_WEBGPU_SOFTWARE', '1');
    const soft = browserTest();
    const softProject = (soft.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(softProject.test?.maxWorkers).toBe(1);
    expect(softProject.test?.fileParallelism).toBe(false);

    vi.stubEnv(BROWSER_WORKERS_ENV, '3');
    const envOverride = browserTest();
    const envProject = (envOverride.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(envProject.test?.maxWorkers).toBe(3);
    expect(envProject.test?.fileParallelism).toBe(true);
    vi.stubEnv(BROWSER_WORKERS_ENV, '');
    vi.stubEnv('ARCWARD_WEBGPU_SOFTWARE', '');

    // Whitespace-only executablePath falls back to native channel, and invalid maxWorkers falls back to default.
    expect(webgpuLaunchOptions('   ', 'darwin')).toEqual({
      channel: 'chromium',
      args: ['--enable-unsafe-webgpu'],
    });
    const badWorkers = browserTest({ maxWorkers: Number.NaN });
    const badProject = (badWorkers.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(badProject.test?.maxWorkers).toBe(resolveBrowserParallelism().maxWorkers);
    expect(badProject.test?.fileParallelism).toBe(resolveBrowserParallelism().fileParallelism);
    const arrayOpts = browserTest([] as unknown as import('./index.ts').BrowserTestOptions);
    expect(arrayOpts.server?.headers).toMatchObject({
      'Cross-Origin-Opener-Policy': 'same-origin',
    });
  });

  it('drops the Chromium project when ARCWARD_NODE_ONLY=1', () => {
    vi.stubEnv('ARCWARD_NODE_ONLY', '1');
    const names = (browserTest().test?.projects ?? []).map(
      (p) => (p as { test?: { name?: string } }).test?.name,
    );
    expect(names).toEqual(['node']);
  });

  it('validates ARCWARD_BROWSER_WS_ENDPOINT, wires connectOptions, and isolates Vite cacheDirs', () => {
    expect(resolveBrowserWsEndpoint({})).toBeUndefined();
    expect(resolveBrowserWsEndpoint({ [BROWSER_WS_ENDPOINT_ENV]: '   ' })).toBeUndefined();
    expect(
      resolveBrowserWsEndpoint({ [BROWSER_WS_ENDPOINT_ENV]: 'http://127.0.0.1:9222' }),
    ).toBeUndefined();
    expect(
      resolveBrowserWsEndpoint(
        Object.create({ [BROWSER_WS_ENDPOINT_ENV]: 'ws://127.0.0.1:9222/proto' }),
      ),
    ).toBeUndefined();
    expect(
      resolveBrowserWsEndpoint({ [BROWSER_WS_ENDPOINT_ENV]: '  ws://127.0.0.1:9222/abc  ' }),
    ).toBe('ws://127.0.0.1:9222/abc');
    expect(
      resolveBrowserWsEndpoint({ [BROWSER_WS_ENDPOINT_ENV]: 'wss://127.0.0.1:9222/secure' }),
    ).toBe('wss://127.0.0.1:9222/secure');

    vi.stubEnv(BROWSER_WS_ENDPOINT_ENV, 'ws://127.0.0.1:43210/shared');
    const isolatedCfg = browserTest();
    const copyCfg = browserTest({ isolated: false });
    const customCacheCfg = browserTest({ cacheDir: '/tmp/arcward-custom-vite-cache' });

    expect(isolatedCfg.cacheDir).toBeTruthy();
    expect(copyCfg.cacheDir).toBeTruthy();
    expect(isolatedCfg.cacheDir).not.toContain('node_modules');
    expect(copyCfg.cacheDir).not.toContain('node_modules');
    expect(isolatedCfg.cacheDir).not.toBe(copyCfg.cacheDir);
    expect(
      isolatedCfg.cacheDir?.endsWith('/isolated') || isolatedCfg.cacheDir?.endsWith('\\isolated'),
    ).toBe(true);
    expect(copyCfg.cacheDir?.endsWith('/copy') || copyCfg.cacheDir?.endsWith('\\copy')).toBe(true);
    expect(customCacheCfg.cacheDir).toBe('/tmp/arcward-custom-vite-cache');
    expect(isolatedCfg.test?.fsModuleCachePath).toBeTruthy();
    expect(isolatedCfg.test?.fsModuleCachePath).not.toContain('node_modules');
    expect(isolatedCfg.optimizeDeps?.holdUntilCrawlEnd).toBe(false);

    const browserProject = (isolatedCfg.test?.projects ?? [])[1] as {
      test?: {
        browser?: {
          provider?: { options?: { connectOptions?: { wsEndpoint?: string } } };
        };
      };
    };
    expect(browserProject.test?.browser?.provider?.options?.connectOptions).toEqual({
      wsEndpoint: 'ws://127.0.0.1:43210/shared',
    });

    // nodeIsolate defaults to true (safe default) and supports explicit opt-in to false.
    const defaultNode = (isolatedCfg.test?.projects ?? [])[0] as { test?: { isolate?: boolean } };
    expect(defaultNode.test?.isolate).toBe(true);
    const fastNode = (browserTest({ nodeIsolate: false }).test?.projects ?? [])[0] as {
      test?: { isolate?: boolean };
    };
    expect(fastNode.test?.isolate).toBe(false);
  });

  it('supports maxWorkersCap while preserving CI/software throttling and ARCWARD_BROWSER_WORKERS overrides (#5412)', () => {
    vi.stubEnv('CI', '');
    const serialCap = browserTest({ maxWorkersCap: 1 });
    const serialProj = (serialCap.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(serialProj.test?.maxWorkers).toBe(1);
    expect(serialProj.test?.fileParallelism).toBe(false);

    vi.stubEnv('ARCWARD_WEBGPU_SOFTWARE', '1');
    const softCap = browserTest({ maxWorkersCap: 2 });
    const softProj = (softCap.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(softProj.test?.maxWorkers).toBe(1);
    expect(softProj.test?.fileParallelism).toBe(false);

    vi.stubEnv(BROWSER_WORKERS_ENV, '3');
    const overrideCap = browserTest({ maxWorkersCap: 1 });
    const overrideProj = (overrideCap.test?.projects ?? [])[1] as {
      test?: { maxWorkers?: number; fileParallelism?: boolean };
    };
    expect(overrideProj.test?.maxWorkers).toBe(3);
    expect(overrideProj.test?.fileParallelism).toBe(true);
  });

  it('aligns Vitest browser client connectTimeout and iframe ack timeout with BROWSER_CONNECT_TIMEOUT_MS (#5412)', () => {
    const cfg = browserTest();
    const browserProj = (cfg.test?.projects ?? [])[1] as {
      test?: { env?: Record<string, string> };
    };
    expect(browserProj.test?.env?.VITEST_BROWSER_IFRAME_TIMEOUT).toBe(
      String(BROWSER_CONNECT_TIMEOUT_MS),
    );

    vi.stubEnv('VITEST_BROWSER_IFRAME_TIMEOUT', '120000');
    const customEnvCfg = browserTest();
    const customEnvProj = (customEnvCfg.test?.projects ?? [])[1] as {
      test?: { env?: Record<string, string> };
    };
    expect(customEnvProj.test?.env?.VITEST_BROWSER_IFRAME_TIMEOUT).toBe('120000');
    vi.stubEnv('VITEST_BROWSER_IFRAME_TIMEOUT', '');

    expect(
      patchVitestBrowserClientConnectTimeout(
        'function createClient() {\n\tconst connectTimeout = 6e4;\n}',
      ),
    ).toBe(`function createClient() {\n\tconst connectTimeout = ${BROWSER_CONNECT_TIMEOUT_MS};\n}`);
    expect(patchVitestBrowserClientConnectTimeout('const connectTimeout = 90000;')).toBeNull();

    const plugin = (cfg.plugins ?? [])[0] as {
      name?: string;
      transform?: (code: string, id: string) => { code: string; map: null } | null;
    };
    expect(plugin?.name).toBe('arcward-vitest-browser-connect-timeout');
    expect(
      plugin?.transform?.(
        'const connectTimeout = 6e4;',
        '/repo/node_modules/@vitest/browser/dist/client.js?v=abc123',
      ),
    ).toEqual({ code: `const connectTimeout = ${BROWSER_CONNECT_TIMEOUT_MS};`, map: null });
    expect(
      plugin?.transform?.(
        'const connectTimeout = 6e4;',
        'C:\\repo\\node_modules\\@vitest\\browser\\dist\\client.js',
      ),
    ).toEqual({ code: `const connectTimeout = ${BROWSER_CONNECT_TIMEOUT_MS};`, map: null });
    expect(
      plugin?.transform?.('const connectTimeout = 6e4;', '/repo/apps/web/src/client.js'),
    ).toBeNull();

    vi.stubEnv('ARCWARD_NODE_ONLY', '1');
    expect(browserTest().plugins).toBeUndefined();
  });
});
