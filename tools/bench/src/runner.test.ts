import fs, { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readBaselineBeforeSave, resolveBaselinePath } from './cli.ts';
import {
  assertHealthySceneReport,
  awaitShotReady,
  awaitWithTimeout,
  browserLaunchOptions,
  buildRunnerUrl,
  HEADED_GPU_ARGS,
  headlessGpuArgs,
  parseStandaloneScriptMetadata,
  resolveGpuScriptHeadless,
  runCaptureWithVideoCleanup,
  type ShotReadyResult,
  standaloneScriptArgs,
  validateShotReady,
} from './runner.ts';
import type { BenchRunReport, BenchScene, SceneReport } from './types.ts';

const sampleScene: BenchScene = {
  id: 'great-noon-walk',
  description: 'Sample scene',
  address: '/r/amber-hollow?class=great&t=0.5',
  quality: 'high',
  durationS: 60,
  keyframes: [],
};

function makeSceneReport(overrides: Partial<SceneReport> = {}): SceneReport {
  return {
    scene: 'great-noon-walk',
    address: sampleScene.address,
    quality: 'high',
    durationS: 6,
    elapsedMs: 6200,
    firstFrameMs: 120,
    adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
    isSoftwareAdapter: false,
    timestamps: true,
    threads: {},
    passes: {},
    hists: {},
    counts: {},
    errors: [],
    ...overrides,
  };
}

describe('runner validation helpers', () => {
  it('rejects scene reports with errors, missing first frame, or software GPU in gpu-check mode', () => {
    expect(() => assertHealthySceneReport(makeSceneReport())).not.toThrow();
    expect(() => assertHealthySceneReport(makeSceneReport({ firstFrameMs: null }))).toThrow(
      /never produced a first frame/,
    );
    expect(() =>
      assertHealthySceneReport(makeSceneReport({ errors: ['[render] fatal: lost'] })),
    ).toThrow(/failed with errors/);
    expect(() =>
      assertHealthySceneReport(
        makeSceneReport({
          adapter: { vendor: 'google', architecture: '', description: 'SwiftShader' },
          isSoftwareAdapter: true,
        }),
        { requireHardwareGpu: true },
      ),
    ).toThrow(/software adapter/);
  });

  it('validates screenshot readiness results before accepting PNGs', () => {
    expect(() =>
      validateShotReady('noon', {
        adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
        isSoftwareAdapter: false,
        firstFrameMs: 95,
        errors: [],
      }),
    ).not.toThrow();
    expect(() => validateShotReady('noon', undefined)).toThrow(/not initialised/);
    expect(() =>
      validateShotReady('noon', {
        adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
        isSoftwareAdapter: false,
        firstFrameMs: null,
        errors: [],
      }),
    ).toThrow(/before first frame/);
    expect(() =>
      validateShotReady('noon', {
        adapter: { vendor: 'google', architecture: '', description: 'SwiftShader' },
        isSoftwareAdapter: true,
        firstFrameMs: 100,
        errors: [],
      }),
    ).toThrow(/software GPU adapter/);
  });

  it('parses and validates standalone GPU-check script adapter metadata', () => {
    const hw = parseStandaloneScriptMetadata(
      [
        '## render-core GPU check',
        '- Browser: 159.0.8154.6',
        '- Adapter: apple metal-3 Apple M3 Pro',
        '| gpu.debug | 300 | 0.100 | 0.120 | 0.150 | 0.200 |',
      ].join('\n'),
    );
    expect(hw.adapterText).toBe('apple metal-3 Apple M3 Pro');
    expect(hw.browserVersion).toBe('159.0.8154.6');
    expect(hw.timestamps).toBe(true);

    const sw = parseStandaloneScriptMetadata('- Adapter: google swiftshader\n- Browser: 159.0');
    expect(sw.adapterText).toBe('google swiftshader');
    expect(sw.timestamps).toBe(false);

    const missing = parseStandaloneScriptMetadata('- Adapter: none\n');
    expect(missing.adapterText).toBe('');
  });

  it('uses /src/bench/runner.html by default with --url and only uses direct /r/ paths with --direct', () => {
    const defaultUrl = buildRunnerUrl('http://localhost:5173', sampleScene, { durationS: 6 });
    expect(defaultUrl).toContain('/src/bench/runner.html?');
    expect(defaultUrl).toContain('bench=great-noon-walk');

    const directUrl = buildRunnerUrl('https://preview.arcward.workers.dev', sampleScene, {
      direct: true,
      durationS: 6,
    });
    expect(directUrl).toContain('/r/amber-hollow?');
    expect(directUrl).toContain('bench=great-noon-walk');
  });

  it('reads existing baseline before saving so --compare main --save main preserves prior baseline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-bench-base-'));
    try {
      const prior: BenchRunReport = {
        v: 1,
        timestamp: '2026-12-08T01:00:00.000Z',
        gitSha: 'prior1234567',
        branch: 'main',
        platform: 'darwin-arm64',
        chromeVersion: '159.0',
        gpuMode: 'hardware',
        scenes: [makeSceneReport()],
      };
      writeFileSync(join(dir, 'main.json'), JSON.stringify(prior));
      const loaded = await readBaselineBeforeSave('main', dir);
      expect(loaded?.report.gitSha).toBe('prior1234567');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('selects SwiftShader Vulkan only for GPU-less Linux without a driver override (#5616)', ({
    onTestFinished,
  }) => {
    onTestFinished(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });
    vi.stubEnv('VK_DRIVER_FILES', ' ').stubEnv('VK_ICD_FILENAMES', undefined);
    const exists = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    const base = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'];
    expect(browserLaunchOptions(true, [], '', 'linux').args).toEqual([
      ...base,
      '--use-vulkan=swiftshader',
    ]);
    expect(browserLaunchOptions(true, ['--use-vulkan=native'], '', 'linux').args).toEqual([
      ...base,
      '--use-vulkan=native',
    ]);
    for (const key of ['VK_DRIVER_FILES', 'VK_ICD_FILENAMES']) {
      vi.stubEnv(key, '/driver.json');
      expect(headlessGpuArgs('linux')).toEqual(base);
      vi.stubEnv(key, undefined);
    }
    exists.mockImplementation((path) => path === '/dev/nvidiactl');
    expect(headlessGpuArgs('linux')).toEqual(base);

    exists.mockImplementation(
      (path) => path === '/dev/dri' || path === '/sys/class/drm/renderD128/device/vendor',
    );
    const directory: { readdirSync(path: string): string[] } = fs;
    vi.spyOn(directory, 'readdirSync').mockReturnValue(['card0', 'renderD128']);
    const vendor = vi.spyOn(fs, 'readFileSync').mockReturnValue('0x1002\n');
    expect(headlessGpuArgs('linux')).toEqual(base);
    vendor.mockReturnValue('0x1af4\n');
    expect(headlessGpuArgs('linux')).toEqual([...base, '--use-vulkan=swiftshader']);
  });

  it('uses Vulkan ANGLE flags on Linux headless and native WebGPU flags on macOS (#259)', ({
    onTestFinished,
  }) => {
    vi.stubEnv('VK_DRIVER_FILES', '/driver.json');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(headlessGpuArgs('linux')).toEqual([
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-angle=vulkan',
    ]);
    expect(headlessGpuArgs('darwin')).toEqual(['--enable-unsafe-webgpu']);

    expect(browserLaunchOptions(true, ['--foo'], '', 'linux')).toEqual({
      headless: true,
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--foo'],
    });
    expect(browserLaunchOptions(true, [], '/opt/pw/chrome', 'linux')).toEqual({
      headless: true,
      executablePath: '/opt/pw/chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'],
    });
    expect(browserLaunchOptions(true, [], '', 'darwin')).toEqual({
      headless: true,
      channel: 'chromium',
      args: ['--enable-unsafe-webgpu'],
    });
    expect(browserLaunchOptions(false, [], '', 'linux')).toEqual({
      headless: false,
      args: HEADED_GPU_ARGS,
    });
  });

  it('forwards --headless/--headed to standalone GPU scripts and defaults darwin scripts to headless', () => {
    expect(
      standaloneScriptArgs('tools/bench/gpu-checks/render-sky.ts', { headless: true }),
    ).toEqual(['tools/bench/gpu-checks/render-sky.ts', '--headless']);
    expect(
      standaloneScriptArgs('tools/bench/gpu-checks/render-sky.ts', {
        headless: false,
        durationS: 8.4,
      }),
    ).toEqual(['tools/bench/gpu-checks/render-sky.ts', '--headed', '--seconds=8']);

    expect(resolveGpuScriptHeadless(new Map(), 'darwin')).toBe(true);
    expect(resolveGpuScriptHeadless(new Map([['headed', '1']]), 'darwin')).toBe(false);
    expect(resolveGpuScriptHeadless(new Map(), 'linux')).toBe(false);
    expect(resolveGpuScriptHeadless(new Map([['headless', '1']]), 'linux')).toBe(true);
  });

  it('waits for __arcwardShotReady via waitForFunction before evaluating (#625)', async () => {
    const events: string[] = [];
    const expected: ShotReadyResult = {
      adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
      isSoftwareAdapter: false,
      firstFrameMs: 80,
      errors: [],
    };
    const fakePage = {
      async waitForFunction(_fn: () => unknown, _arg?: unknown, options?: { timeout?: number }) {
        events.push(`wait:${options?.timeout}`);
      },
      async evaluate<R>() {
        events.push('evaluate');
        return expected as unknown as R;
      },
    };

    const res = await awaitShotReady(fakePage, 12_345);
    expect(events).toEqual(['wait:12345', 'evaluate']);
    expect(res).toEqual(expected);

    const failingPage = {
      async waitForFunction() {
        throw new Error('Timeout 5000ms exceeded');
      },
      async evaluate<R>() {
        events.push('unexpected-evaluate');
        return undefined as unknown as R;
      },
    };
    await expect(awaitShotReady(failingPage, 5_000)).rejects.toThrow(/Timeout 5000ms/);
    expect(events).not.toContain('unexpected-evaluate');
  });

  it('cleans up partial .webm recording and closes page/context when capture throws (#625)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-bench-video-'));
    const partialPath = join(dir, 'partial-capture.webm');
    writeFileSync(partialPath, 'partial-webm');
    const calls: string[] = [];
    try {
      const fakeCtx = {
        async newPage() {
          return {
            video() {
              return {
                async path() {
                  return partialPath;
                },
              };
            },
            async close() {
              calls.push('page.close');
            },
          };
        },
        async close() {
          calls.push('ctx.close');
        },
      };

      await expect(
        runCaptureWithVideoCleanup(fakeCtx, async () => {
          throw new Error('goto failed');
        }),
      ).rejects.toThrow('goto failed');
      expect(calls).toEqual(['page.close', 'ctx.close']);
      expect(existsSync(partialPath)).toBe(false);

      // Success path preserves the finalized video file and returns its path.
      writeFileSync(partialPath, 'complete-webm');
      calls.length = 0;
      const ok = await runCaptureWithVideoCleanup(fakeCtx, async () => 'done');
      expect(ok).toEqual({ result: 'done', videoPath: partialPath });
      expect(calls).toEqual(['page.close', 'ctx.close']);
      expect(existsSync(partialPath)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('closes context when ctx.newPage rejects in runCaptureWithVideoCleanup (#1034)', async () => {
    const calls: string[] = [];
    const failingCtx = {
      async newPage() {
        calls.push('newPage');
        throw new Error('newPage crashed');
      },
      async close() {
        calls.push('ctx.close');
      },
    };
    await expect(runCaptureWithVideoCleanup(failingCtx, async () => 'never')).rejects.toThrow(
      'newPage crashed',
    );
    expect(calls).toEqual(['newPage', 'ctx.close']);
  });

  it('times out awaitShotReady when page.evaluate never settles (#1034)', async () => {
    const hangingPage = {
      async waitForFunction() {},
      evaluate<R>() {
        return new Promise<R>(() => {});
      },
    };
    await expect(awaitShotReady(hangingPage, 25)).rejects.toThrow(/timed out/i);
  });

  it('clamps sub-second durationS and ignores invalid durationS in standaloneScriptArgs (#1034)', () => {
    expect(
      standaloneScriptArgs('tools/bench/gpu-checks/render-sky.ts', {
        headless: true,
        durationS: 0.4,
      }),
    ).toEqual(['tools/bench/gpu-checks/render-sky.ts', '--headless', '--seconds=1']);
    expect(
      standaloneScriptArgs('tools/bench/gpu-checks/render-sky.ts', {
        headless: true,
        durationS: Number.NaN,
      }),
    ).toEqual(['tools/bench/gpu-checks/render-sky.ts', '--headless']);
    expect(
      standaloneScriptArgs('tools/bench/gpu-checks/render-sky.ts', {
        headless: true,
        durationS: -5,
      }),
    ).toEqual(['tools/bench/gpu-checks/render-sky.ts', '--headless']);
    expect(
      standaloneScriptArgs('tools/bench/gpu-checks/render-sky.ts', {
        headless: true,
        durationS: Number.POSITIVE_INFINITY,
      }),
    ).toEqual(['tools/bench/gpu-checks/render-sky.ts', '--headless']);
  });

  it('guards baseline traversal, malformed JSON, whitespace executablePath, invalid durationS, timeout overflow, and malformed reports', async () => {
    // resolveBaselinePath rejects path-traversal bare names and empty/NUL strings.
    expect(() => resolveBaselinePath('../escape')).toThrow(/invalid baseline name/);
    expect(() => resolveBaselinePath('sub/name')).toThrow(/invalid baseline name/);
    expect(() => resolveBaselinePath('   ')).toThrow(/invalid baseline name/);

    // readBaselineBeforeSave wraps corrupt JSON with file path context.
    const dir = mkdtempSync(join(tmpdir(), 'arcward-bench-badjson-'));
    try {
      writeFileSync(join(dir, 'corrupt.json'), '{not-valid-json');
      await expect(readBaselineBeforeSave('corrupt', dir)).rejects.toThrow(
        /invalid JSON in benchmark baseline/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Whitespace-only executablePath falls back to native channel on macOS.
    expect(browserLaunchOptions(true, [], '   ', 'darwin')).toEqual({
      headless: true,
      channel: 'chromium',
      args: ['--enable-unsafe-webgpu'],
    });

    // Non-finite/non-positive durationS is omitted from buildRunnerUrl.
    expect(
      buildRunnerUrl('http://localhost:5173', sampleScene, { durationS: Number.NaN }),
    ).not.toContain('benchDuration=');
    expect(buildRunnerUrl('http://localhost:5173', sampleScene, { durationS: -2 })).not.toContain(
      'benchDuration=',
    );

    // awaitWithTimeout clamps huge finite timeouts (> 2^31-1 ms) so setTimeout never overflows and fires immediately.
    await expect(
      awaitWithTimeout(
        new Promise<string>((resolve) => setTimeout(() => resolve('ok'), 15)),
        1e12,
        'huge-timeout',
      ),
    ).resolves.toBe('ok');

    // Malformed / null reports and non-array errors throw structured errors instead of TypeError.
    expect(() => assertHealthySceneReport(null as unknown as SceneReport)).toThrow(
      /missing benchmark report/,
    );
    expect(() =>
      assertHealthySceneReport(makeSceneReport({ errors: null as unknown as string[] })),
    ).not.toThrow();
    expect(() =>
      validateShotReady('noon', {
        adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
        isSoftwareAdapter: false,
        firstFrameMs: Number.NaN,
        errors: null as unknown as string[],
      }),
    ).toThrow(/before first frame/);
  });
});
