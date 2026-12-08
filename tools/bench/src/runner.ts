import { execFileSync } from 'node:child_process';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { type Browser, type BrowserContext, chromium, type LaunchOptions } from 'playwright';
import {
  formatAdapter,
  formatGpuCheckMarkdown,
  type GpuCheckArtifact,
  isSoftwareAdapter,
} from './compare.ts';
import {
  discoverScenes,
  loadGpuCheckSpec,
  REPO_ROOT,
  readNeedsRealGpuSection,
} from './discover.ts';
import { type BenchServer, startBenchServer } from './server.ts';
import type {
  AdapterInfo,
  BenchRunReport,
  BenchScene,
  GpuCheckCapture,
  GpuCheckShot,
  SceneReport,
} from './types.ts';

/** WebGPU in headless Chrome without a GPU: SwiftShader over Vulkan. */
export const HEADLESS_GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader',
];

/** Headed Chrome: uses the machine's real hardware GPU. */
export const HEADED_GPU_ARGS = ['--enable-unsafe-webgpu'];

export interface RunOptions {
  headless: boolean;
  chromeArgs?: readonly string[];
  url?: string;
  durationS?: number;
  viewport?: { width: number; height: number };
  repoRoot?: string;
  log?: (line: string) => void;
}

export function browserLaunchOptions(
  headless: boolean,
  extraArgs: readonly string[] = [],
): LaunchOptions {
  const opts: LaunchOptions = {
    headless,
    args: [...(headless ? HEADLESS_GPU_ARGS : HEADED_GPU_ARGS), ...extraArgs],
  };
  if (headless) opts.channel = 'chromium';
  return opts;
}

function gitInfo(repoRoot: string): { sha: string; branch: string } {
  const run = (...args: string[]): string => {
    try {
      return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
    } catch {
      return 'unknown';
    }
  };
  return {
    sha: run('rev-parse', '--short=12', 'HEAD'),
    branch: run('rev-parse', '--abbrev-ref', 'HEAD'),
  };
}

function mergeFlags(a?: readonly string[], b?: readonly string[]): string[] {
  return [...new Set([...(a ?? []), ...(b ?? [])])].filter(Boolean);
}

function buildRunnerUrl(
  baseUrl: string,
  scene: BenchScene,
  opts: { useRunnerPage: boolean; durationS?: number; extraFlags?: readonly string[] },
): string {
  const flags = mergeFlags(scene.flags, opts.extraFlags);
  if (opts.useRunnerPage) {
    const u = new URL('/src/bench/runner.html', baseUrl);
    u.searchParams.set('bench', scene.id);
    u.searchParams.set('address', scene.address);
    u.searchParams.set('quality', scene.quality);
    if (opts.durationS !== undefined) u.searchParams.set('benchDuration', String(opts.durationS));
    if (flags.length > 0) u.searchParams.set('flags', flags.join(','));
    return u.toString();
  }
  const u = new URL(scene.address, baseUrl);
  u.searchParams.set('bench', scene.id);
  u.searchParams.set('quality', scene.quality);
  if (opts.durationS !== undefined) u.searchParams.set('benchDuration', String(opts.durationS));
  if (flags.length > 0) {
    const existing = u.searchParams.get('flags')?.split(',').filter(Boolean) ?? [];
    u.searchParams.set('flags', mergeFlags(existing, flags).join(','));
  }
  return u.toString();
}

function buildShotUrl(baseUrl: string, shot: GpuCheckShot, extraFlags?: readonly string[]): string {
  const u = new URL('/src/bench/runner.html', baseUrl);
  u.searchParams.set('benchShot', '1');
  u.searchParams.set('address', shot.address);
  u.searchParams.set('quality', shot.quality ?? 'high');
  if (shot.settleMs !== undefined) u.searchParams.set('settleMs', String(shot.settleMs));
  const flags = mergeFlags(undefined, extraFlags);
  if (flags.length > 0) u.searchParams.set('flags', flags.join(','));
  return u.toString();
}

async function runSceneInContext(
  context: BrowserContext,
  baseUrl: string,
  scene: BenchScene,
  opts: {
    useRunnerPage: boolean;
    durationS?: number;
    extraFlags?: readonly string[];
    log: (s: string) => void;
  },
): Promise<SceneReport> {
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    await page.addInitScript((cfg: BenchScene) => {
      (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
    }, scene);

    const targetUrl = buildRunnerUrl(baseUrl, scene, opts);
    const effectiveDur = opts.durationS ?? scene.durationS;
    opts.log(`running scene "${scene.id}" (${scene.quality}, ${effectiveDur}s) ...`);

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForFunction(
      () => Boolean((globalThis as { __arcwardBench?: unknown }).__arcwardBench),
      undefined,
      { timeout: 30_000 },
    );

    const report = await page.evaluate(async () => {
      const api = (globalThis as { __arcwardBench?: { promise: Promise<SceneReport> } })
        .__arcwardBench;
      if (!api) throw new Error('window.__arcwardBench was not initialised');
      return api.promise;
    });

    if (pageErrors.length > 0) {
      report.errors.push(...pageErrors.map((e) => `[pageerror] ${e}`));
    }
    return report;
  } finally {
    await page.close();
  }
}

/** Runs one or more benchmark scenes in Playwright Chromium and returns the report. */
export async function runBenchmarks(
  scenes: readonly BenchScene[],
  opts: RunOptions,
): Promise<BenchRunReport> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const log = opts.log ?? (() => {});
  const git = gitInfo(repoRoot);
  const viewport = opts.viewport ?? { width: 1280, height: 720 };

  let server: BenchServer | undefined;
  let browser: Browser | undefined;
  try {
    let baseUrl = opts.url;
    if (!baseUrl) {
      server = await startBenchServer(repoRoot);
      baseUrl = server.url;
    }
    const useRunnerPage = !opts.url;
    browser = await chromium.launch(browserLaunchOptions(opts.headless, opts.chromeArgs));
    const chromeVersion = browser.version();
    log(`chrome ${chromeVersion} (${opts.headless ? 'headless' : 'headed'}) at ${baseUrl}`);

    const context = await browser.newContext({ viewport });
    const results: SceneReport[] = [];
    for (const scene of scenes) {
      const runOpts: {
        useRunnerPage: boolean;
        durationS?: number;
        extraFlags?: readonly string[];
        log: (s: string) => void;
      } = { useRunnerPage, log };
      if (opts.durationS !== undefined) runOpts.durationS = opts.durationS;
      const r = await runSceneInContext(context, baseUrl, scene, runOpts);
      results.push(r);
    }
    await context.close();

    const anyHardware = results.some((r) => !r.isSoftwareAdapter);
    const gpuMode: BenchRunReport['gpuMode'] = anyHardware
      ? 'hardware'
      : opts.headless
        ? 'headless'
        : 'software';

    return {
      v: 1,
      timestamp: new Date().toISOString(),
      gitSha: git.sha,
      branch: git.branch,
      platform: `${process.platform}-${process.arch}`,
      chromeVersion,
      gpuMode,
      scenes: results,
    };
  } finally {
    await browser?.close();
    await server?.close();
  }
}

interface ProbeResult {
  adapter: AdapterInfo;
  timestamps: boolean;
}

async function probeWebGpuAdapter(browser: Browser, baseUrl: string): Promise<ProbeResult | null> {
  const context = await browser.newContext({ viewport: { width: 320, height: 200 } });
  const page = await context.newPage();
  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    return await page.evaluate(async () => {
      const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
      if (!gpu) return null;
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const info = adapter.info;
      return {
        adapter: {
          vendor: info.vendor ?? '',
          architecture: info.architecture ?? '',
          description: info.description ?? '',
          ...(info.device ? { device: info.device } : {}),
        },
        timestamps: adapter.features.has('timestamp-query'),
      };
    });
  } finally {
    await page.close();
    await context.close();
  }
}

export interface GpuCheckRunResult {
  logFile: string;
  assetDir: string;
  adapter: AdapterInfo;
  timestamps: boolean;
  scenes: SceneReport[];
  artifacts: GpuCheckArtifact[];
}

/**
 * Runs `pnpm bench --gpu-check <task-id>` (decision `2026-12-08-rr4-real-gpu-checks`):
 * reads `docs/tasks/<task-id>.md` ("Needs a real GPU"), refuses software adapters,
 * runs the task's `tools/bench/gpu-checks/<task-id>.ts`, and writes
 * `docs/log/gpu/<YYYY-MM-DD>-<task-id>.md` plus full-resolution screenshots & captures.
 */
export async function runGpuCheck(taskId: string, opts: RunOptions): Promise<GpuCheckRunResult> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const log = opts.log ?? (() => {});
  const needsGpuChecklist = readNeedsRealGpuSection(taskId, repoRoot);
  const loaded = await loadGpuCheckSpec(taskId);
  const allScenes = await discoverScenes();
  const sceneMap = new Map(allScenes.map((s) => [s.id, s]));

  const resolveScene = (ref: string | BenchScene): BenchScene => {
    if (typeof ref !== 'string') return ref;
    const found = sceneMap.get(ref);
    if (!found) throw new Error(`unknown scene "${ref}" referenced by gpu-check "${taskId}"`);
    return found;
  };

  let server: BenchServer | undefined;
  let browser: Browser | undefined;
  try {
    let baseUrl = opts.url;
    if (!baseUrl) {
      server = await startBenchServer(repoRoot);
      baseUrl = server.url;
    }
    browser = await chromium.launch(browserLaunchOptions(opts.headless, opts.chromeArgs));
    const chromeVersion = browser.version();

    const probed = await probeWebGpuAdapter(browser, baseUrl);
    if (!probed) {
      throw new Error(
        `--gpu-check refused: WebGPU adapter unavailable in Chrome ${chromeVersion}. Run headed on a machine with a real hardware GPU.`,
      );
    }
    if (isSoftwareAdapter(probed.adapter)) {
      throw new Error(
        `--gpu-check refused: software GPU adapter detected (${formatAdapter(probed.adapter)}). Numbers from software rendering are never reported as performance; run on a real GPU.`,
      );
    }
    log(`real GPU verified: ${formatAdapter(probed.adapter)} (timestamps: ${probed.timestamps})`);

    const date = new Date().toISOString().slice(0, 10);
    const gpuLogDir = resolve(repoRoot, 'docs/log/gpu');
    const assetFolderName = `${date}-${taskId}`;
    const assetDir = join(gpuLogDir, assetFolderName);
    const logFile = join(gpuLogDir, `${date}-${taskId}.md`);
    await mkdir(gpuLogDir, { recursive: true });

    if (loaded.kind === 'script') {
      // Standalone executable check script (e.g. render-core.ts): close our probe browser
      // and run the script directly, capturing its Markdown report into docs/log/gpu/.
      await browser.close();
      browser = undefined;
      await server?.close();
      server = undefined;
      const scriptArgs = [loaded.file];
      if (opts.durationS !== undefined) scriptArgs.push(`--seconds=${Math.round(opts.durationS)}`);
      log(`running standalone GPU check script ${relative(repoRoot, loaded.file)} ...`);
      const scriptOut = execFileSync(process.execPath, scriptArgs, {
        cwd: repoRoot,
        encoding: 'utf8',
      }).trim();
      const git = gitInfo(repoRoot);
      const md = [
        `# ${date}: real GPU check — \`${taskId}\``,
        '',
        `- **Commit:** \`${git.sha}\``,
        `- **Adapter:** ${formatAdapter(probed.adapter)}`,
        `- **GPU timestamp queries:** ${probed.timestamps ? 'supported' : 'not supported'}`,
        `- **Platform:** \`${process.platform}-${process.arch}\` · **Chrome:** \`${chromeVersion}\``,
        '',
        '## Task checklist ("Needs a real GPU")',
        '',
        needsGpuChecklist,
        '',
        scriptOut,
        '',
      ].join('\n');
      await writeFile(logFile, md, 'utf8');
      log(`wrote ${relative(repoRoot, logFile)}`);
      return {
        logFile,
        assetDir,
        adapter: probed.adapter,
        timestamps: probed.timestamps,
        scenes: [],
        artifacts: [],
      };
    }

    const spec = loaded.spec;
    await mkdir(assetDir, { recursive: true });

    const sceneReports: SceneReport[] = [];
    const artifacts: GpuCheckArtifact[] = [];

    // 1. Measured scenes
    if (spec.scenes && spec.scenes.length > 0) {
      const ctx = await browser.newContext({
        viewport: opts.viewport ?? { width: 1920, height: 1080 },
      });
      for (const ref of spec.scenes) {
        const scene = resolveScene(ref);
        const runOpts: {
          useRunnerPage: boolean;
          durationS?: number;
          extraFlags?: readonly string[];
          log: (s: string) => void;
        } = {
          useRunnerPage: !opts.url,
          log,
        };
        if (opts.durationS !== undefined) runOpts.durationS = opts.durationS;
        if (spec.flags) runOpts.extraFlags = spec.flags;
        const report = await runSceneInContext(ctx, baseUrl, scene, runOpts);
        if (report.isSoftwareAdapter) {
          throw new Error(
            `--gpu-check aborted: scene "${scene.id}" fell back to software adapter (${formatAdapter(report.adapter)})`,
          );
        }
        sceneReports.push(report);
      }
      await ctx.close();
    }

    // 2. Full-resolution screenshots
    for (const shot of spec.screenshots ?? []) {
      const vp = shot.viewport ?? { width: 1920, height: 1080 };
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      try {
        log(`capturing screenshot "${shot.name}" (${vp.width}x${vp.height}) ...`);
        await page.goto(buildShotUrl(baseUrl, shot, spec.flags), {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
        await page.evaluate(async () => {
          const p = (globalThis as { __arcwardShotReady?: Promise<unknown> }).__arcwardShotReady;
          if (p) await p;
        });
        const pngFile = join(assetDir, `${shot.name}.png`);
        await page.screenshot({ path: pngFile, type: 'png', fullPage: false });
        artifacts.push({
          kind: 'screenshot',
          name: shot.name,
          relativePath: relative(gpuLogDir, pngFile).replace(/\\/g, '/'),
          ...(shot.caption ? { caption: shot.caption } : {}),
        });
      } finally {
        await page.close();
        await ctx.close();
      }
    }

    // 3. Short video captures
    for (const cap of (spec.captures ?? []) as readonly GpuCheckCapture[]) {
      const scene = resolveScene(cap.scene);
      const vp = cap.viewport ?? { width: 1920, height: 1080 };
      const ctx = await browser.newContext({
        viewport: vp,
        recordVideo: { dir: assetDir, size: vp },
      });
      let videoPath: string | null = null;
      try {
        const page = await ctx.newPage();
        await page.addInitScript((cfg: BenchScene) => {
          (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
        }, scene);
        const capDuration = cap.durationS ?? opts.durationS ?? scene.durationS;
        const targetUrl = buildRunnerUrl(baseUrl, scene, {
          useRunnerPage: !opts.url,
          durationS: capDuration,
          ...(spec.flags ? { extraFlags: spec.flags } : {}),
        });
        log(`recording capture "${cap.name}" (${vp.width}x${vp.height}, ${capDuration}s) ...`);
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        await page.waitForFunction(
          () => Boolean((globalThis as { __arcwardBench?: unknown }).__arcwardBench),
          undefined,
          { timeout: 30_000 },
        );
        await page.evaluate(async () => {
          const api = (globalThis as { __arcwardBench?: { promise: Promise<unknown> } })
            .__arcwardBench;
          if (api) await api.promise;
        });
        const video = page.video();
        await page.close();
        videoPath = video ? await video.path() : null;
      } finally {
        await ctx.close();
      }
      if (videoPath) {
        const finalPath = join(assetDir, `${cap.name}.webm`);
        await rename(videoPath, finalPath);
        artifacts.push({
          kind: 'capture',
          name: cap.name,
          relativePath: relative(gpuLogDir, finalPath).replace(/\\/g, '/'),
          ...(cap.caption ? { caption: cap.caption } : {}),
        });
      }
    }

    const git = gitInfo(repoRoot);
    const md = formatGpuCheckMarkdown({
      taskId,
      date,
      gitSha: git.sha,
      platform: `${process.platform}-${process.arch}`,
      chromeVersion,
      adapter: probed.adapter,
      timestamps: probed.timestamps,
      needsGpuChecklist,
      scenes: sceneReports,
      artifacts,
      ...(spec.budgetsMs ? { budgetsMs: spec.budgetsMs } : {}),
    });
    await writeFile(logFile, md, 'utf8');
    log(`wrote ${relative(repoRoot, logFile)}`);

    return {
      logFile,
      assetDir,
      adapter: probed.adapter,
      timestamps: probed.timestamps,
      scenes: sceneReports,
      artifacts,
    };
  } finally {
    await browser?.close();
    await server?.close();
  }
}
