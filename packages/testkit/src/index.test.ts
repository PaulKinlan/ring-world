import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_CONNECT_TIMEOUT_MS,
  BROWSER_LAUNCH_TIMEOUT_MS,
  BROWSER_MAX_WORKERS,
  browserTest,
  CI_BROWSER_MAX_WORKERS,
  defaultBrowserMaxWorkers,
  webgpuLaunchArgs,
  webgpuLaunchOptions,
} from './index.ts';

describe('browserTest', () => {
  // `pnpm check` runs dependent packages with ARCWARD_NODE_ONLY=1, which drops the Chromium
  // project. These tests describe the full config, so they run with it unset; the last test
  // covers the node-only switch itself.
  beforeEach(() => {
    vi.stubEnv('ARCWARD_NODE_ONLY', '');
  });
  afterEach(() => {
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

    expect(browserProject.test?.maxWorkers).toBe(defaultBrowserMaxWorkers());
    expect(browserProject.test?.sequence?.groupOrder).toBe(1);
    expect(browserProject.test?.browser?.connectTimeout).toBe(BROWSER_CONNECT_TIMEOUT_MS);
    expect(browserProject.test?.browser?.provider?.name).toBe('playwright');
    expect(browserProject.test?.browser?.provider?.prewarm).toBeUndefined();
    expect(browserProject.test?.browser?.provider?.options?.launchOptions?.timeout).toBe(
      BROWSER_LAUNCH_TIMEOUT_MS,
    );
  });

  it('caps browser workers to 1 on CI while keeping desktop parallelism and explicit overrides', () => {
    expect(defaultBrowserMaxWorkers({})).toBe(BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: 'false' })).toBe(BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: '0' })).toBe(BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: 'true' })).toBe(CI_BROWSER_MAX_WORKERS);
    expect(defaultBrowserMaxWorkers({ CI: '1' })).toBe(CI_BROWSER_MAX_WORKERS);

    const custom = browserTest({ maxWorkers: 2 });
    const browserProject = (custom.test?.projects ?? [])[1] as { test?: { maxWorkers?: number } };
    expect(browserProject.test?.maxWorkers).toBe(2);

    // Whitespace-only executablePath falls back to native channel, and invalid maxWorkers falls back to default.
    expect(webgpuLaunchOptions('   ', 'darwin')).toEqual({
      channel: 'chromium',
      args: ['--enable-unsafe-webgpu'],
    });
    const badWorkers = browserTest({ maxWorkers: Number.NaN });
    const badProject = (badWorkers.test?.projects ?? [])[1] as { test?: { maxWorkers?: number } };
    expect(badProject.test?.maxWorkers).toBe(defaultBrowserMaxWorkers());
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
});
