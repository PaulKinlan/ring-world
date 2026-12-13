import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { type Browser, type BrowserContext, chromium, type LaunchOptions } from 'playwright';
import { decodePng } from '../visual/png.ts';
import {
  compareReports,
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
import {
  analyzeRgbaFlashFrames,
  type FlashCheckReport,
  type FlashSceneCheckResult,
  type RgbaFlashFrame,
} from './flash.ts';
import { type BenchServer, startBenchServer, startPrebundledBenchServer } from './server.ts';
import { buildBenchSummary, formatResolution } from './summary.ts';
import type {
  AdapterInfo,
  BenchJsonSummary,
  BenchRunReport,
  BenchScene,
  CompareResult,
  GpuCheckCapture,
  GpuCheckShot,
  SceneReport,
} from './types.ts';

// Mirror testkit's detectLinuxHardwareRenderDevice without a cross-package import
// in the standalone bench CLI. Virtio and software DRM nodes aren't hardware GPUs.
function detectLinuxHardwareRenderDevice(): boolean {
  try {
    if (fs.existsSync('/dev/nvidiactl')) return true;
    if (!fs.existsSync('/dev/dri')) return false;
    for (const entry of fs.readdirSync('/dev/dri')) {
      if (!entry.startsWith('renderD')) continue;
      const path = join('/sys/class/drm', entry, 'device/vendor');
      if (!fs.existsSync(path)) continue;
      const vendor = fs.readFileSync(path, 'utf8').trim().toLowerCase();
      if (vendor && vendor !== '0x0000' && vendor !== '0x1af4') return true;
    }
  } catch {
    // Device nodes may be inaccessible in containers.
  }
  return false;
}

/**
 * Headless Chromium WebGPU flags per host OS (matching `@arcward/testkit` `webgpuLaunchArgs`):
 * - Linux uses ANGLE on Vulkan (SwiftShader when no hardware GPU exists, issue #24/#259);
 *   passing `--use-vulkan=swiftshader --use-webgpu-adapter=swiftshader` drops the adapter on
 *   newer Linux Chromium builds (`chromium-1243`, issue #259).
 * - macOS and other non-Linux hosts use their native backend (`--enable-unsafe-webgpu` only,
 *   issue #141).
 */
export function headlessGpuArgs(
  platform: string = process.platform,
  extraArgs: readonly string[] = [],
): string[] {
  if (platform === 'linux') {
    const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'];
    // Chromium 1255 can submit frames but capture solid black when Dawn and
    // the compositor use different Vulkan drivers (#5616).
    if (
      !extraArgs.some((arg) => arg === '--use-vulkan' || arg.startsWith('--use-vulkan=')) &&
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

/** WebGPU launch flags for headless Chrome on the current platform. */
export const HEADLESS_GPU_ARGS: readonly string[] = headlessGpuArgs();

/** Headed Chrome: uses the machine's real hardware GPU. */
export const HEADED_GPU_ARGS = ['--enable-unsafe-webgpu'];

export interface RunOptions {
  headless: boolean;
  /** Open `/r/...?bench=<scene>` directly instead of `/src/bench/runner.html` (for deployed URLs that wire `attachBench`). */
  direct?: boolean;
  chromeArgs?: readonly string[];
  url?: string;
  durationS?: number;
  viewport?: { width: number; height: number; deviceScaleFactor?: number };
  /** Pre-loaded baseline report compared against `--gpu-check` scene histograms (#286). */
  baseline?: { label: string; report: BenchRunReport };
  /** Percentage threshold above which p50/p95 deltas count as regressions (default 10). */
  regressionThresholdPct?: number;
  repoRoot?: string;
  log?: (line: string) => void;
}

export interface ShotReadyResult {
  adapter: AdapterInfo;
  isSoftwareAdapter: boolean;
  firstFrameMs: number | null;
  errors: string[];
}

export function browserLaunchOptions(
  headless: boolean,
  extraArgs: readonly string[] = [],
  executablePath: string | undefined = process.env.ARCWARD_CHROMIUM,
  platform: string = process.platform,
  channel?: string,
): LaunchOptions {
  const opts: LaunchOptions = {
    headless,
    args: [...(headless ? headlessGpuArgs(platform, extraArgs) : HEADED_GPU_ARGS), ...extraArgs],
  };
  const trimmedChannel = typeof channel === 'string' ? channel.trim() : '';
  const trimmedExecutable = typeof executablePath === 'string' ? executablePath.trim() : '';
  if (trimmedChannel) opts.channel = trimmedChannel;
  else if (trimmedExecutable) opts.executablePath = trimmedExecutable;
  // On macOS without ARCWARD_CHROMIUM, full Chrome for Testing preserves worker WebGPU timestamps (#141).
  else if (headless && platform === 'darwin') opts.channel = 'chromium';
  return opts;
}

/**
 * Resolves whether a standalone GPU-check script runs headless:
 * `--headless` forces headless, `--headed` forces headed, and `darwin` defaults to headless
 * Chrome for Testing (`channel: 'chromium'`) so real-GPU checks never steal desktop focus.
 */
export function resolveGpuScriptHeadless(
  args: ReadonlyMap<string, string>,
  platform: string = process.platform,
): boolean {
  if (args.has('headless')) return true;
  if (args.has('headed')) return false;
  return platform === 'darwin';
}

/** CLI arguments forwarded from `pnpm bench --gpu-check <task>` to standalone scripts. */
export function standaloneScriptArgs(
  file: string,
  opts: { headless: boolean; durationS?: number },
): string[] {
  const args = [file, opts.headless ? '--headless' : '--headed'];
  if (opts.durationS !== undefined && Number.isFinite(opts.durationS) && opts.durationS > 0) {
    args.push(`--seconds=${Math.max(1, Math.round(opts.durationS))}`);
  }
  return args;
}

/** Shared Chromium launch options for standalone `tools/bench/gpu-checks/*.ts` scripts. */
export function standaloneBrowserLaunchOptions(
  headless: boolean,
  channel?: string,
  extraHeadedArgs: readonly string[] = ['--disable-gpu-vsync', '--disable-frame-rate-limit'],
): LaunchOptions {
  return browserLaunchOptions(
    headless,
    headless ? [] : extraHeadedArgs,
    process.env.ARCWARD_CHROMIUM,
    process.platform,
    channel,
  );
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

/**
 * Builds the navigation URL for a benchmark scene.
 * Uses `/src/bench/runner.html` by default (including with `--url http://localhost:5173`)
 * so the standalone bench harness always mounts; pass `direct: true` (`--direct`) to open
 * `/r/...?bench=<scene>` directly on a deployed page that wires `attachBench`.
 */
export function buildRunnerUrl(
  baseUrl: string,
  scene: BenchScene,
  opts: { direct?: boolean; durationS?: number; extraFlags?: readonly string[] } = {},
): string {
  const flags = mergeFlags(scene.flags, opts.extraFlags);
  const safeDurationS =
    opts.durationS !== undefined && Number.isFinite(opts.durationS) && opts.durationS > 0
      ? opts.durationS
      : undefined;
  if (!opts.direct) {
    const u = new URL('/src/bench/runner.html', baseUrl);
    u.searchParams.set('bench', scene.id);
    u.searchParams.set('address', scene.address);
    u.searchParams.set('quality', scene.quality);
    if (safeDurationS !== undefined) u.searchParams.set('benchDuration', String(safeDurationS));
    if (flags.length > 0) u.searchParams.set('flags', flags.join(','));
    return u.toString();
  }
  const u = new URL(scene.address, baseUrl);
  u.searchParams.set('bench', scene.id);
  u.searchParams.set('quality', scene.quality);
  if (safeDurationS !== undefined) u.searchParams.set('benchDuration', String(safeDurationS));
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
  const flags = mergeFlags(shot.flags, extraFlags);
  if (flags.length > 0) u.searchParams.set('flags', flags.join(','));
  return u.toString();
}

/**
 * Validates that a scene report actually rendered frames without errors (and, when
 * `requireHardwareGpu` is true, ran on a real hardware WebGPU adapter).
 */
export function assertHealthySceneReport(
  report: SceneReport,
  opts: { requireHardwareGpu?: boolean; label?: string } = {},
): void {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const label = safeOpts.label ?? `scene "${report?.scene ?? 'unknown'}"`;
  if (!report || typeof report !== 'object') {
    throw new Error(`${label} failed: missing benchmark report`);
  }
  const errors = Array.isArray(report.errors) ? report.errors : [];
  if (errors.length > 0) {
    throw new Error(`${label} failed with errors: ${errors.join('; ')}`);
  }
  if (report.firstFrameMs === null || !Number.isFinite(report.firstFrameMs)) {
    throw new Error(`${label} failed: renderer never produced a first frame`);
  }
  if (
    safeOpts.requireHardwareGpu &&
    (report.isSoftwareAdapter || isSoftwareAdapter(report.adapter))
  ) {
    throw new Error(
      `--gpu-check aborted: ${label} ran on a software adapter (${formatAdapter(report.adapter)})`,
    );
  }
}

/** Minimal Playwright Page surface needed by `awaitShotReady`. */
export interface ShotReadyPageLike {
  waitForFunction(
    fn: () => unknown,
    arg?: unknown,
    options?: { timeout?: number },
  ): Promise<unknown>;
  evaluate<R>(fn: () => Promise<R> | R): Promise<R>;
}

const DEFAULT_SHOT_READY_TIMEOUT_MS = 30_000;
const BENCH_PROMISE_SLACK_MS = 60_000;
const MIN_BENCH_PROMISE_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Races `promise` against a positive finite timeout, clearing the timer as soon as it settles. */
export async function awaitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const safeTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(Math.floor(timeoutMs), MAX_TIMEOUT_MS)
      : DEFAULT_SHOT_READY_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(safeTimeoutMs)}ms`));
        }, safeTimeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function benchPromiseTimeoutMs(durationS: number): number {
  const safeDurationS = Number.isFinite(durationS) && durationS > 0 ? durationS : 0;
  return Math.max(
    MIN_BENCH_PROMISE_TIMEOUT_MS,
    Math.ceil(safeDurationS * 1_000) + BENCH_PROMISE_SLACK_MS,
  );
}

/**
 * Waits for `entry.ts`'s async ES module to install `window.__arcwardShotReady` before awaiting it,
 * preventing races against `domcontentloaded` during cold Vite module transforms (#625) and
 * bounding `page.evaluate` so an unsettled promise never hangs forever (#1034).
 */
export async function awaitShotReady(
  page: ShotReadyPageLike,
  timeoutMs = DEFAULT_SHOT_READY_TIMEOUT_MS,
): Promise<ShotReadyResult | undefined> {
  const safeTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_SHOT_READY_TIMEOUT_MS;
  const deadline = Date.now() + safeTimeoutMs;
  await page.waitForFunction(
    () => Boolean((globalThis as { __arcwardShotReady?: unknown }).__arcwardShotReady),
    undefined,
    { timeout: safeTimeoutMs },
  );
  const remainingMs = Math.max(1, deadline - Date.now());
  return awaitWithTimeout(
    page.evaluate(async () => {
      const p = (globalThis as { __arcwardShotReady?: Promise<ShotReadyResult> })
        .__arcwardShotReady;
      if (!p) return undefined;
      return p;
    }),
    remainingMs,
    'window.__arcwardShotReady',
  );
}

/** Minimal Playwright Page/Context surface needed by `runCaptureWithVideoCleanup`. */
export interface VideoCapturePageLike {
  video(): { path(): Promise<string> } | null;
  close(): Promise<void>;
}

export interface VideoCaptureContextLike {
  newPage(): Promise<VideoCapturePageLike>;
  close(): Promise<void>;
}

/**
 * Runs a Playwright video capture inside `ctx`, guaranteeing `page.close()` + `ctx.close()` and
 * deleting any partial `.webm` file written by Playwright if `run()` throws (#625).
 */
export async function runCaptureWithVideoCleanup<T>(
  ctx: VideoCaptureContextLike,
  run: (page: VideoCapturePageLike) => Promise<T>,
  removeFile: (path: string) => Promise<void> = (p) => unlink(p),
): Promise<{ result: T; videoPath: string | null }> {
  let page: VideoCapturePageLike | undefined;
  let video: { path(): Promise<string> } | null = null;
  try {
    page = await ctx.newPage();
    video = page.video();
    const result = await run(page);
    await page.close();
    const videoPath = video ? await video.path().catch(() => null) : null;
    await ctx.close();
    return { result, videoPath };
  } catch (err) {
    await page?.close().catch(() => {});
    const videoPath = video ? await video.path().catch(() => null) : null;
    await ctx.close().catch(() => {});
    if (videoPath) await removeFile(videoPath).catch(() => {});
    throw err;
  }
}

/** Validates the readiness payload returned by `window.__arcwardShotReady` before saving a PNG. */
export function validateShotReady(shotName: string, result: ShotReadyResult | undefined): void {
  if (!result || typeof result !== 'object') {
    throw new Error(
      `--gpu-check screenshot "${shotName}" failed: window.__arcwardShotReady was not initialised`,
    );
  }
  const errors = Array.isArray(result.errors) ? result.errors : [];
  if (errors.length > 0) {
    throw new Error(
      `--gpu-check screenshot "${shotName}" failed with renderer errors: ${errors.join('; ')}`,
    );
  }
  if (result.firstFrameMs === null || !Number.isFinite(result.firstFrameMs)) {
    throw new Error(
      `--gpu-check screenshot "${shotName}" failed: renderer timed out before first frame`,
    );
  }
  if (result.isSoftwareAdapter || isSoftwareAdapter(result.adapter)) {
    throw new Error(
      `--gpu-check screenshot "${shotName}" refused: software GPU adapter detected (${formatAdapter(result.adapter)})`,
    );
  }
}

/** Parses `- Adapter:` and `- Browser:` metadata printed by standalone GPU-check scripts. */
export function parseStandaloneScriptMetadata(scriptOutput: string): {
  adapterText: string;
  adapter: AdapterInfo;
  browserVersion: string | null;
  timestamps: boolean;
} {
  const adapterMatch = /^-\s*Adapter:\s*(.+)$/im.exec(scriptOutput);
  const browserMatch = /^-\s*Browser:\s*(.+)$/im.exec(scriptOutput);
  const adapterText = adapterMatch?.[1]?.trim() ?? '';
  const cleanedAdapter =
    adapterText === 'none' || adapterText === '(no description)' ? '' : adapterText;
  const adapter: AdapterInfo = {
    vendor: '',
    architecture: '',
    description: cleanedAdapter,
  };
  const noTimestamps = /no `timestamp-query`|no gpu\.\* histograms/i.test(scriptOutput);
  return {
    adapterText: cleanedAdapter,
    adapter,
    browserVersion: browserMatch?.[1]?.trim() ?? null,
    timestamps: !noTimestamps && /\|\s*gpu\./m.test(scriptOutput),
  };
}

async function runSceneInContext(
  context: BrowserContext,
  baseUrl: string,
  scene: BenchScene,
  opts: {
    direct?: boolean;
    durationS?: number;
    extraFlags?: readonly string[];
    requireHardwareGpu?: boolean;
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

    const report = await awaitWithTimeout(
      page.evaluate(async () => {
        const api = (globalThis as { __arcwardBench?: { promise: Promise<SceneReport> } })
          .__arcwardBench;
        if (!api) throw new Error('window.__arcwardBench was not initialised');
        return api.promise;
      }),
      benchPromiseTimeoutMs(effectiveDur),
      `scene "${scene.id}"`,
    );

    if (pageErrors.length > 0) {
      report.errors.push(...pageErrors.map((e) => `[pageerror] ${e}`));
    }
    assertHealthySceneReport(report, {
      ...(opts.requireHardwareGpu ? { requireHardwareGpu: true } : {}),
    });
    return report;
  } finally {
    await page.close().catch(() => {});
  }
}

async function startBenchServerWithFallback(
  repoRoot: string,
  prebundled: boolean,
  log: (line: string) => void,
): Promise<BenchServer> {
  if (!prebundled) {
    return startBenchServer(repoRoot);
  }
  try {
    return await startPrebundledBenchServer(repoRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`prebundled bench server unavailable (${msg}); falling back to Vite dev server`);
    return startBenchServer(repoRoot);
  }
}

async function startServerAndBrowser(
  repoRoot: string,
  opts: Pick<RunOptions, 'url' | 'headless' | 'chromeArgs'>,
  prebundled: boolean,
  log: (line: string) => void,
): Promise<{ baseUrl: string; server?: BenchServer; browser: Browser }> {
  const launchOpts = browserLaunchOptions(opts.headless, opts.chromeArgs);
  if (opts.url) {
    const browser = await chromium.launch(launchOpts);
    return { baseUrl: opts.url, browser };
  }
  const [serverRes, browserRes] = await Promise.allSettled([
    startBenchServerWithFallback(repoRoot, prebundled, log),
    chromium.launch(launchOpts),
  ]);
  const server = serverRes.status === 'fulfilled' ? serverRes.value : undefined;
  const browser = browserRes.status === 'fulfilled' ? browserRes.value : undefined;
  if (serverRes.status === 'rejected' || browserRes.status === 'rejected') {
    await Promise.allSettled([browser?.close(), server?.close()]);
    if (serverRes.status === 'rejected') throw serverRes.reason;
    if (browserRes.status === 'rejected') throw browserRes.reason;
  }
  if (!server || !browser) {
    await Promise.allSettled([browser?.close(), server?.close()]);
    throw new Error('bench server or browser failed to initialize');
  }
  return { baseUrl: server.url, server, browser };
}

/** Runs one or more benchmark scenes in Playwright Chromium and returns the report. */
export async function runBenchmarks(
  scenes: readonly BenchScene[],
  opts: RunOptions,
): Promise<BenchRunReport> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const log = opts.log ?? (() => {});
  const git = gitInfo(repoRoot);

  let server: BenchServer | undefined;
  let browser: Browser | undefined;
  try {
    const started = await startServerAndBrowser(repoRoot, opts, !opts.direct, log);
    server = started.server;
    browser = started.browser;
    const baseUrl = started.baseUrl;
    const chromeVersion = browser.version();
    log(`chrome ${chromeVersion} (${opts.headless ? 'headless' : 'headed'}) at ${baseUrl}`);

    const defaultViewport = opts.viewport ?? { width: 1280, height: 720 };
    const results: SceneReport[] = [];
    let activeKey = '';
    let context: BrowserContext | undefined;
    try {
      for (const scene of scenes) {
        const vp = opts.viewport ?? scene.viewport ?? defaultViewport;
        const dpr =
          vp.deviceScaleFactor !== undefined &&
          Number.isFinite(vp.deviceScaleFactor) &&
          vp.deviceScaleFactor > 0
            ? vp.deviceScaleFactor
            : undefined;
        const key = `${vp.width}x${vp.height}@${dpr ?? 1}`;
        if (!context || key !== activeKey) {
          await context?.close().catch(() => {});
          context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
            ...(dpr !== undefined ? { deviceScaleFactor: dpr } : {}),
          });
          activeKey = key;
        }
        const runOpts: {
          direct?: boolean;
          durationS?: number;
          extraFlags?: readonly string[];
          log: (s: string) => void;
        } = { log };
        if (opts.direct) runOpts.direct = true;
        if (opts.durationS !== undefined) runOpts.durationS = opts.durationS;
        const r = await runSceneInContext(context, baseUrl, scene, runOpts);
        results.push(r);
      }
    } finally {
      await context?.close().catch(() => {});
    }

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
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}

interface ProbeResult {
  adapter: AdapterInfo;
  timestamps: boolean;
}

async function probeWebGpuAdapter(browser: Browser, baseUrl: string): Promise<ProbeResult | null> {
  const context = await browser.newContext({ viewport: { width: 320, height: 200 } });
  let page: Awaited<ReturnType<BrowserContext['newPage']>> | undefined;
  try {
    page = await context.newPage();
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
    await page?.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

export interface GpuCheckRunResult {
  logFile: string;
  /** Companion machine-readable summary JSON written beside `logFile` (#286). */
  jsonFile: string;
  assetDir: string;
  adapter: AdapterInfo;
  timestamps: boolean;
  scenes: SceneReport[];
  artifacts: GpuCheckArtifact[];
  summary: BenchJsonSummary;
  comparison?: CompareResult;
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
    const started = await startServerAndBrowser(
      repoRoot,
      opts,
      loaded.kind === 'spec' && !opts.direct,
      log,
    );
    server = started.server;
    browser = started.browser;
    const baseUrl = started.baseUrl;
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
    const jsonFile = join(gpuLogDir, `${date}-${taskId}.json`);
    const summaryFile = relative(gpuLogDir, jsonFile).replace(/\\/g, '/');
    const resolution = formatResolution(opts.viewport);
    await mkdir(gpuLogDir, { recursive: true });

    if (loaded.kind === 'script') {
      // Standalone executable check script (e.g. render-core.ts): close the probe browser,
      // run the script directly, and validate the adapter ACTUALLY used by the script.
      await browser.close();
      browser = undefined;
      await server?.close();
      server = undefined;
      const scriptArgs = standaloneScriptArgs(loaded.file, opts);
      log(`running standalone GPU check script ${relative(repoRoot, loaded.file)} ...`);
      const scriptOut = execFileSync(process.execPath, scriptArgs, {
        cwd: repoRoot,
        encoding: 'utf8',
      }).trim();
      const parsedMeta = parseStandaloneScriptMetadata(scriptOut);
      if (!parsedMeta.adapterText || isSoftwareAdapter(parsedMeta.adapter)) {
        throw new Error(
          `--gpu-check refused: standalone script reported software or missing adapter (${parsedMeta.adapterText || 'none'})`,
        );
      }
      const actualBrowser = parsedMeta.browserVersion ?? chromeVersion;
      const git = gitInfo(repoRoot);
      const summary = buildBenchSummary({
        commit: git.sha,
        adapter: parsedMeta.adapter,
        timestamps: parsedMeta.timestamps,
        timestamp: new Date().toISOString(),
        resolution,
        taskId,
        scenes: [],
      });
      const md = [
        `# ${date}: real GPU check — \`${taskId}\``,
        '',
        `- **Commit:** \`${git.sha}\``,
        `- **Adapter:** ${formatAdapter(parsedMeta.adapter)}`,
        `- **GPU timestamp queries:** ${parsedMeta.timestamps ? 'supported' : 'not supported'}`,
        `- **Platform:** \`${process.platform}-${process.arch}\` · **Chrome:** \`${actualBrowser}\``,
        `- **JSON summary:** \`${summaryFile}\``,
        '',
        '## Task checklist ("Needs a real GPU")',
        '',
        needsGpuChecklist,
        '',
        scriptOut,
        '',
      ].join('\n');
      await writeFile(jsonFile, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
      await writeFile(logFile, md, 'utf8');
      log(`wrote ${relative(repoRoot, logFile)} and ${relative(repoRoot, jsonFile)}`);
      return {
        logFile,
        jsonFile,
        assetDir,
        adapter: parsedMeta.adapter,
        timestamps: parsedMeta.timestamps,
        scenes: [],
        artifacts: [],
        summary,
      };
    }

    const spec = loaded.spec;
    await mkdir(assetDir, { recursive: true });

    const sceneReports: SceneReport[] = [];
    const artifacts: GpuCheckArtifact[] = [];
    const measuredResolutions = new Set<string>();

    // 1. Measured scenes — honor per-scene viewport overrides (matching runBenchmarks).
    if (spec.scenes && spec.scenes.length > 0) {
      const defaultViewport = opts.viewport ?? { width: 1920, height: 1080 };
      let activeKey = '';
      let ctx: BrowserContext | undefined;
      try {
        for (const ref of spec.scenes) {
          const scene = resolveScene(ref);
          const vp = opts.viewport ?? scene.viewport ?? defaultViewport;
          const dpr =
            vp.deviceScaleFactor !== undefined &&
            Number.isFinite(vp.deviceScaleFactor) &&
            vp.deviceScaleFactor > 0
              ? vp.deviceScaleFactor
              : undefined;
          const key = `${vp.width}x${vp.height}@${dpr ?? 1}`;
          measuredResolutions.add(formatResolution(vp));
          if (!ctx || key !== activeKey) {
            await ctx?.close().catch(() => {});
            ctx = await browser.newContext({
              viewport: { width: vp.width, height: vp.height },
              ...(dpr !== undefined ? { deviceScaleFactor: dpr } : {}),
            });
            activeKey = key;
          }
          const runOpts: {
            direct?: boolean;
            durationS?: number;
            extraFlags?: readonly string[];
            requireHardwareGpu: boolean;
            log: (s: string) => void;
          } = {
            requireHardwareGpu: true,
            log,
          };
          if (opts.direct) runOpts.direct = true;
          if (opts.durationS !== undefined) runOpts.durationS = opts.durationS;
          if (spec.flags) runOpts.extraFlags = spec.flags;
          const report = await runSceneInContext(ctx, baseUrl, scene, runOpts);
          sceneReports.push(report);
        }
      } finally {
        await ctx?.close().catch(() => {});
      }
    }

    await spec.validate?.(sceneReports, async (scenes, options) => {
      const report = await captureFlashCheck(
        started.browser,
        baseUrl,
        scenes,
        { ...opts, ...options },
        true,
      );
      return report.passed;
    });

    // 2. Full-resolution screenshots
    for (const shot of spec.screenshots ?? []) {
      const vp = shot.viewport ?? { width: 1920, height: 1080 };
      const ctx = await browser.newContext({ viewport: vp });
      let page: Awaited<ReturnType<BrowserContext['newPage']>> | undefined;
      try {
        page = await ctx.newPage();
        const pageErrors: string[] = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));
        log(`capturing screenshot "${shot.name}" (${vp.width}x${vp.height}) ...`);
        await page.goto(buildShotUrl(baseUrl, shot, spec.flags), {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
        const readyResult = await awaitShotReady(page, 30_000);
        if (readyResult && pageErrors.length > 0) {
          readyResult.errors.push(...pageErrors.map((e) => `[pageerror] ${e}`));
        }
        validateShotReady(shot.name, readyResult);
        const pngFile = join(assetDir, `${shot.name}.png`);
        await page.screenshot({
          path: pngFile,
          type: 'png',
          fullPage: false,
          animations: 'disabled',
          timeout: 60_000,
        });
        artifacts.push({
          kind: 'screenshot',
          name: shot.name,
          relativePath: relative(gpuLogDir, pngFile).replace(/\\/g, '/'),
          ...(shot.caption ? { caption: shot.caption } : {}),
        });
      } finally {
        await page?.close().catch(() => {});
        await ctx.close().catch(() => {});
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
      const pageErrors: string[] = [];
      const { result: captureReport, videoPath } = await runCaptureWithVideoCleanup(
        ctx,
        async (rawPage) => {
          const page = rawPage as Awaited<ReturnType<BrowserContext['newPage']>>;
          page.on('pageerror', (err) => pageErrors.push(err.message));
          await page.addInitScript((cfg: BenchScene) => {
            (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
          }, scene);
          const capDuration = cap.durationS ?? opts.durationS ?? scene.durationS;
          const targetUrl = buildRunnerUrl(baseUrl, scene, {
            ...(opts.direct ? { direct: true } : {}),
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
          return awaitWithTimeout(
            page.evaluate(async () => {
              const api = (globalThis as { __arcwardBench?: { promise: Promise<SceneReport> } })
                .__arcwardBench;
              if (!api) throw new Error('window.__arcwardBench was not initialised');
              return api.promise;
            }),
            benchPromiseTimeoutMs(capDuration),
            `capture "${cap.name}"`,
          );
        },
      );

      if (captureReport && pageErrors.length > 0) {
        captureReport.errors.push(...pageErrors.map((e) => `[pageerror] ${e}`));
      }
      try {
        if (!captureReport) {
          throw new Error(`--gpu-check capture "${cap.name}" returned no benchmark report`);
        }
        assertHealthySceneReport(captureReport, {
          requireHardwareGpu: true,
          label: `capture "${cap.name}"`,
        });
      } catch (err) {
        if (videoPath) await unlink(videoPath).catch(() => {});
        throw err;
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
    const timestamp = new Date().toISOString();
    const platform = `${process.platform}-${process.arch}`;
    const effectiveResolution =
      measuredResolutions.size > 0 ? [...measuredResolutions].join(', ') : resolution;
    const summary = buildBenchSummary({
      commit: git.sha,
      adapter: probed.adapter,
      timestamps: probed.timestamps,
      timestamp,
      resolution: effectiveResolution,
      taskId,
      scenes: sceneReports,
      ...(spec.budgetsMs ? { budgetsMs: spec.budgetsMs } : {}),
    });
    let comparison: CompareResult | undefined;
    if (opts.baseline && sceneReports.length > 0) {
      const currentReport: BenchRunReport = {
        v: 1,
        timestamp,
        gitSha: git.sha,
        branch: git.branch,
        platform,
        chromeVersion,
        gpuMode: opts.headless ? 'headless' : 'hardware',
        scenes: sceneReports,
      };
      comparison = compareReports(
        currentReport,
        opts.baseline.report,
        opts.baseline.label,
        opts.regressionThresholdPct ?? 10,
      );
    }
    const md = formatGpuCheckMarkdown({
      taskId,
      date,
      gitSha: git.sha,
      platform,
      chromeVersion,
      adapter: probed.adapter,
      timestamps: probed.timestamps,
      needsGpuChecklist,
      scenes: sceneReports,
      artifacts,
      summaryFile,
      ...(spec.budgetsMs ? { budgetsMs: spec.budgetsMs } : {}),
      ...(comparison ? { comparison } : {}),
    });
    await writeFile(jsonFile, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    await writeFile(logFile, md, 'utf8');
    log(`wrote ${relative(repoRoot, logFile)} and ${relative(repoRoot, jsonFile)}`);

    return {
      logFile,
      jsonFile,
      assetDir,
      adapter: probed.adapter,
      timestamps: probed.timestamps,
      scenes: sceneReports,
      artifacts,
      summary,
      ...(comparison ? { comparison } : {}),
    };
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}

export interface FlashCheckRunOptions extends RunOptions {
  /** Frame sampling interval in ms during `--flash-check` (default `100` ms = 10 Hz Nyquist above 3 Hz). */
  sampleIntervalMs?: number;
}

/**
 * Captures periodic frames across each selected scene and verifies WCAG 2.2 SC 2.3.1
 * (<= 3 general or saturated-red flashes in any 1-second window across the viewport or
 * across >= 25% of grid cells, issue #184).
 */
export async function runFlashCheck(
  scenes: readonly BenchScene[],
  opts: FlashCheckRunOptions,
): Promise<FlashCheckReport> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const log = opts.log ?? (() => {});
  const { browser, server, baseUrl } = await startServerAndBrowser(
    repoRoot,
    opts,
    !opts.direct,
    log,
  );
  try {
    return await captureFlashCheck(browser, baseUrl, scenes, opts, false);
  } finally {
    await browser.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}

async function captureFlashCheck(
  browser: Browser,
  baseUrl: string,
  scenes: readonly BenchScene[],
  opts: FlashCheckRunOptions,
  requireHardwareGpu: boolean,
): Promise<FlashCheckReport> {
  const log = opts.log ?? (() => {});
  const viewport = opts.viewport ?? { width: 320, height: 180 };
  const sampleIntervalMs =
    opts.sampleIntervalMs !== undefined &&
    Number.isFinite(opts.sampleIntervalMs) &&
    opts.sampleIntervalMs > 0
      ? Math.min(opts.sampleIntervalMs, 60_000)
      : 100;

  const context = await browser.newContext({ viewport });
  const results: FlashSceneCheckResult[] = [];
  try {
    for (const scene of scenes) {
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      try {
        const rawDurationS = opts.durationS ?? Math.min(scene.durationS, 4);
        const durationS = Number.isFinite(rawDurationS) && rawDurationS > 0 ? rawDurationS : 4;
        await page.addInitScript((cfg: BenchScene) => {
          (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
        }, scene);
        const targetUrl = buildRunnerUrl(baseUrl, scene, {
          ...(opts.direct ? { direct: true } : {}),
          durationS,
        });
        log(
          `flash-checking "${scene.id}" (${durationS}s, ${viewport.width}x${viewport.height}) ...`,
        );
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        await page.waitForFunction(
          () => Boolean((globalThis as { __arcwardBench?: unknown }).__arcwardBench),
          undefined,
          { timeout: 30_000 },
        );
        const benchPromise = page.evaluate(async () => {
          const api = (globalThis as { __arcwardBench?: { promise: Promise<SceneReport> } })
            .__arcwardBench;
          if (!api) throw new Error('window.__arcwardBench was not initialised');
          return api.promise;
        });
        let done = false;
        void benchPromise.then(
          () => {
            done = true;
          },
          () => {
            done = true;
          },
        );
        const frames: RgbaFlashFrame[] = [];
        const tStart = Date.now();
        const maxCaptureMs = durationS * 1_000 + 2_000;
        while (!done && Date.now() - tStart < maxCaptureMs) {
          const shotStartMs = Date.now();
          const atMs = shotStartMs - tStart;
          const png = await page.screenshot({
            type: 'png',
            animations: 'disabled',
            timeout: 30_000,
          });
          const decoded = decodePng(new Uint8Array(png));
          frames.push({ atMs, width: decoded.width, height: decoded.height, data: decoded.data });
          const remainingWait = sampleIntervalMs - (Date.now() - shotStartMs);
          if (!done && remainingWait > 0) {
            await new Promise((r) => setTimeout(r, remainingWait));
          }
        }
        const report = await awaitWithTimeout(
          benchPromise,
          benchPromiseTimeoutMs(durationS),
          `flash-check "${scene.id}"`,
        );
        if (pageErrors.length > 0) report.errors.push(...pageErrors.map((e) => `[pageerror] ${e}`));
        assertHealthySceneReport(report, {
          requireHardwareGpu,
          label: `flash-check "${scene.id}"`,
        });
        const analysis = analyzeRgbaFlashFrames(frames);
        results.push({ scene: scene.id, address: scene.address, ...analysis });
      } finally {
        await page.close().catch(() => {});
      }
    }
    return {
      v: 1,
      timestamp: new Date().toISOString(),
      passed: results.every((r) => r.passed),
      scenes: results,
    };
  } finally {
    await context.close().catch(() => {});
  }
}
