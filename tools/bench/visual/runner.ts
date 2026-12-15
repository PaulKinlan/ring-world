import { existsSync } from 'node:fs';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { formatAdapter, isSoftwareAdapter } from '../src/compare.ts';
import { discoverScenes, REPO_ROOT } from '../src/discover.ts';
import { browserLaunchOptions, type ShotReadyResult } from '../src/runner.ts';
import { type BenchServer, startBenchServer } from '../src/server.ts';
import type { BenchQuality, BenchScene } from '../src/types.ts';
import { assertNonUniformCapture, compareRgba, decodePng, encodePng } from './png.ts';
import { buildComparisonHtml, type VisualRunReport, type VisualViewReport } from './report.ts';
import { startVisualServer } from './server.ts';

export type VisualMode = 'software' | 'hardware';

/** Match setup-webgpu's SwiftShader wrapper only on explicitly software Linux runs.
 * Dawn and the compositor must use the same Vulkan backend to share the rendered frame (#333).
 * A single page keeps two software rasterizers from competing for the first-frame budget.
 */
export function visualLaunchSettings(
  mode: VisualMode,
  platform: string = process.platform,
  software = process.env.ARCWARD_WEBGPU_SOFTWARE,
) {
  const requested = (software ?? '').trim().toLowerCase();
  const swiftShader =
    mode === 'software' && platform === 'linux' && !['', '0', 'false'].includes(requested);
  return {
    args: swiftShader ? ['--use-vulkan=swiftshader', '--enable-unsafe-swiftshader'] : [],
    concurrency: swiftShader ? 1 : undefined,
    requireSoftware: swiftShader,
  };
}

export interface VisualRunOptions {
  /** 'software' renders low-res (320x180) headless; 'hardware' renders full-res (1920x1080) on a real GPU (headless Metal on macOS). */
  mode?: VisualMode;
  /** Regenerate baseline PNGs instead of failing on diffs. */
  updateBaselines?: boolean;
  /** Allow `--software --update` when the host resolves a hardware adapter (e.g. bootstrapping low-res baselines on macOS). Default: false. */
  allowHardwareForSoftware?: boolean;
  /** Subset of scene IDs (e.g. ['ref-first-light']) to run; defaults to all discovered ref-* scenes. */
  shots?: readonly string[];
  /** Output directory for current screenshots, diff images, report.json and index.html. */
  outDir?: string;
  /** Directory containing software/ and hardware/ baseline subdirectories. */
  baselinesDir?: string;
  /** Per-channel tolerance (0-255). Default: 16. */
  channelThreshold?: number;
  /** Allowed fraction of pixels exceeding channelThreshold. Default: 0.025 (2.5%). */
  maxDiffRatio?: number;
  /** Milliseconds to wait after first frame before capturing. */
  settleMs?: number;
  /** Milliseconds to wait for the renderer's first frame (`software` defaults to `90_000`; `hardware` defaults to `30_000`). */
  firstFrameTimeoutMs?: number;
  /** Repo root override for server/discovery. */
  repoRoot?: string;
  /** Return skippedReason instead of failing when headless Chromium lacks a WebGPU adapter. Default: false. */
  skipIfNoWebGpu?: boolean;
  /** Concurrent pages: one for hardware or explicitly requested Linux SwiftShader, otherwise up to two. */
  concurrency?: number;
  /** Optional logger callback. */
  log?: (line: string) => void;
}

export interface VisualSuiteResult {
  report: VisualRunReport;
  htmlPath: string;
  jsonPath: string;
  allPassed: boolean;
  /** Populated only when `skipIfNoWebGpu` is true and no WebGPU adapter/device is available. */
  skippedReason?: string;
}

const DEFAULT_CHANNEL_THRESHOLD = 16;
const DEFAULT_MAX_DIFF_RATIO = 0.025;
/** Generous navigation timeout covering Vite/SwiftShader warmup under concurrent CI. */
export const VISUAL_GOTO_TIMEOUT_MS = 90_000;
/** Generous first-frame timeout covering SwiftShader cold shader compilation under 2-way parallel CI (#2310). */
export const VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS = 90_000;
/** Default first-frame timeout for hardware GPU visual captures (#2310). */
export const VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS = 30_000;
/** Single isolated retry allowed when a software visual capture hits a transient first-frame timeout (#2310). */
export const VISUAL_SOFTWARE_FIRST_FRAME_RETRIES = 1;
/** Generous frame readback timeout covering SwiftShader screenshot capture under concurrent CI (#594). */
export const VISUAL_SCREENSHOT_TIMEOUT_MS = 120_000;
/** Playwright screenshot options shared by every visual scene capture (#594). */
export const VISUAL_SCREENSHOT_OPTIONS: { type: 'png'; timeout: number } = {
  type: 'png',
  timeout: VISUAL_SCREENSHOT_TIMEOUT_MS,
};

/**
 * Budget for one scene's terrain settle wait before a stall is judged: the page waits this long
 * for uploads, then keeps waiting only while uploads progress (`SHOT_SETTLE_BASE_MS` in
 * `apps/web/src/bench/settle.ts`).
 */
export const VISUAL_SETTLE_BUDGET_MS = 120_000;

/**
 * Work-derived ceiling for a whole visual suite run: scenes are captured `concurrency` at a time,
 * and one scene takes at most its first-frame wait, its settle budget and its screenshot readback.
 * A slow runner therefore gets time proportional to the scenes it has to capture, while a genuine
 * stall still fails inside the page at its own stall window.
 */
export function visualSuiteTimeoutMs(
  mode: VisualMode,
  sceneCount: number,
  requestedConcurrency?: number,
): number {
  const concurrency = resolveVisualConcurrency(mode, sceneCount, requestedConcurrency);
  const rounds = Math.ceil(Math.max(1, sceneCount) / concurrency);
  const perSceneMs =
    resolveVisualFirstFrameTimeoutMs(mode) + VISUAL_SETTLE_BUDGET_MS + VISUAL_SCREENSHOT_TIMEOUT_MS;
  return rounds * perSceneMs;
}

export function defaultBaselinesDir(repoRoot: string = REPO_ROOT): string {
  return resolve(repoRoot, 'tools/bench/visual/baselines');
}

export function defaultVisualOutDir(repoRoot: string = REPO_ROOT): string {
  return resolve(repoRoot, '.logs/bench/visual');
}

export function modeSettings(
  mode: VisualMode,
  platform: string = process.platform,
): {
  headless: boolean;
  quality: BenchQuality;
  viewport: { width: number; height: number };
  settleMs: number;
  requireHardwareGpu: boolean;
} {
  if (mode === 'hardware') {
    return {
      // On macOS, full Chrome for Testing in --headless=new acquires the real Apple Metal 3 GPU
      // silently without opening a window or stealing desktop focus.
      headless: platform === 'darwin',
      quality: 'high',
      viewport: { width: 1920, height: 1080 },
      settleMs: 3000,
      requireHardwareGpu: true,
    };
  }
  return {
    headless: true,
    quality: 'low',
    viewport: { width: 320, height: 180 },
    settleMs: 1200,
    requireHardwareGpu: false,
  };
}

/**
 * Resolves the post-firstFrame settle delay before `createShotSettleTracker` checks tile
 * completion. On software WebGPU renderers, tile streaming takes over immediately after `200 ms`,
 * whereas hardware adapters retain `1200 ms` so TAA and M1.5 foliage settle within baseline diffs.
 */
export function resolveVisualSettleMs(
  mode: VisualMode,
  requestedSettleMs?: number,
  probeIsSoftware?: boolean,
): number {
  if (
    requestedSettleMs !== undefined &&
    Number.isFinite(requestedSettleMs) &&
    requestedSettleMs >= 0
  ) {
    return requestedSettleMs;
  }
  if (mode === 'software' && probeIsSoftware === true) {
    return 200;
  }
  return modeSettings(mode).settleMs;
}

/**
 * Resolves bounded scene capture concurrency: hardware runs serialize (`1`) to avoid GPU
 * contention, while software CI captures run up to `2` pooled pages on 4-core runners.
 */
export function resolveVisualConcurrency(
  mode: VisualMode,
  sceneCount: number,
  requested?: number,
): number {
  const safeCount = Number.isFinite(sceneCount) && sceneCount > 0 ? Math.floor(sceneCount) : 1;
  if (requested !== undefined && Number.isFinite(requested) && requested >= 1) {
    return Math.max(1, Math.min(safeCount, Math.floor(requested)));
  }
  if (mode === 'hardware') return 1;
  return Math.max(1, Math.min(safeCount, 2));
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function discoverReferenceScenes(
  repoRoot: string = REPO_ROOT,
  shots?: readonly string[],
): Promise<BenchScene[]> {
  const scenesDir = resolve(repoRoot, 'tools/bench/scenes');
  const all = await discoverScenes(scenesDir);
  const refs = all.filter((s) => s.id.startsWith('ref-'));
  if (!shots || shots.length === 0) return refs;
  const wanted = new Set(shots);
  const selected = refs.filter((s) => wanted.has(s.id));
  if (selected.length !== wanted.size) {
    const found = new Set(selected.map((s) => s.id));
    const missing = [...wanted].filter((id) => !found.has(id));
    throw new Error(`Unknown reference view(s): ${missing.join(', ')}`);
  }
  return selected;
}

/** Core M1 reference views guaranteed to carry committed software + hardware baselines. */
export const CORE_REFERENCE_VIEW_IDS = [
  'ref-first-light',
  'ref-from-the-ridge',
  'ref-into-the-star',
  'ref-long-dusk',
] as const;

const CORE_REFERENCE_VIEW_SET = new Set<string>(CORE_REFERENCE_VIEW_IDS);

export function filterRunnableReferenceScenes(
  scenes: readonly BenchScene[],
  opts: {
    updateBaselines: boolean;
    shots?: readonly string[] | undefined;
    baselinesDir: string;
    mode?: VisualMode | undefined;
    probeIsSoftware?: boolean | undefined;
    baselineIsSoftware?: boolean | undefined;
    log?: ((line: string) => void) | undefined;
  },
): BenchScene[] {
  if (opts.shots && opts.shots.length > 0) {
    const wanted = new Set(opts.shots);
    return scenes.filter((s) => wanted.has(s.id));
  }
  if (opts.updateBaselines) {
    return [...scenes];
  }
  const skipCrossDriverHifi =
    (opts.mode ?? 'software') === 'software' &&
    opts.probeIsSoftware === true &&
    opts.baselineIsSoftware === false;
  const runnable: BenchScene[] = [];
  for (const scene of scenes) {
    if (skipCrossDriverHifi && !CORE_REFERENCE_VIEW_SET.has(scene.id)) {
      opts.log?.(
        `skipping ${scene.id} (cross-driver M1.5 software comparison skipped: baselines captured on hardware GPU)`,
      );
      continue;
    }
    if (
      CORE_REFERENCE_VIEW_SET.has(scene.id) ||
      existsSync(join(opts.baselinesDir, `${scene.id}.png`))
    ) {
      runnable.push(scene);
    } else {
      opts.log?.(`skipping ${scene.id} (no committed baseline yet)`);
    }
  }
  return runnable;
}

/**
 * Resolves the first-frame wait timeout passed to `runner.html` (`?firstFrameTimeoutMs=...`, #2310):
 * software WebGPU runs grant `90 s` for parallel SwiftShader shader compilation, while hardware
 * runs keep `30 s`. Explicit positive overrides are clamped to `[1 s, 240 s]`.
 */
export function resolveVisualFirstFrameTimeoutMs(mode: VisualMode, requested?: number): number {
  if (requested !== undefined && Number.isFinite(requested) && requested > 0) {
    return Math.max(1_000, Math.min(240_000, Math.round(requested)));
  }
  return mode === 'software'
    ? VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS
    : VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS;
}

/**
 * Returns true when a failed visual capture should be retried once on a clean page:
 * restricted strictly to software-mode first-frame timeout flakes (#2310), never hardware
 * runs, page errors, or pixel-diff regressions.
 */
export function shouldRetryVisualCapture(
  mode: VisualMode,
  attempt: number,
  errorMessage: string,
  maxRetries: number = VISUAL_SOFTWARE_FIRST_FRAME_RETRIES,
): boolean {
  if (mode !== 'software') return false;
  const safeMax = Number.isFinite(maxRetries) && maxRetries > 0 ? Math.floor(maxRetries) : 0;
  if (!Number.isFinite(attempt) || attempt < 0 || attempt >= safeMax) return false;
  return errorMessage.includes('renderer timed out waiting for first frame');
}

export function buildShotUrl(
  baseUrl: string,
  scene: BenchScene,
  quality: BenchQuality,
  settleMs: number,
  fullSettle = false,
  firstFrameTimeoutMs?: number,
): string {
  const u = new URL('/src/bench/runner.html', baseUrl);
  u.searchParams.set('benchShot', '1');
  u.searchParams.set('address', scene.address);
  u.searchParams.set('quality', quality);
  u.searchParams.set('settleMs', String(settleMs));
  if (fullSettle) {
    u.searchParams.set('fullSettle', '1');
  }
  if (
    firstFrameTimeoutMs !== undefined &&
    Number.isFinite(firstFrameTimeoutMs) &&
    firstFrameTimeoutMs > 0
  ) {
    u.searchParams.set('firstFrameTimeoutMs', String(Math.round(firstFrameTimeoutMs)));
  }
  if (scene.flags && scene.flags.length > 0) {
    u.searchParams.set('flags', [...new Set(scene.flags)].filter(Boolean).join(','));
  }
  return u.toString();
}

export interface WebGpuProbeResult {
  canPresent: boolean;
  isSoftware: boolean;
  adapterLabel: string;
}

/**
 * Decides whether a Vitest (`skipIfNoWebGpu: true`) visual comparison run should skip on the
 * current host: either headless worker OffscreenCanvas presentation is unavailable, or a
 * `software` mode run resolved a hardware GPU adapter (e.g. Apple Metal 3 on macOS, #141)
 * against baselines captured on a real software WebGPU renderer (e.g. Linux SwiftShader, #333).
 */
export function softwareBaselineSkipReason(
  probe: WebGpuProbeResult,
  opts: {
    mode: VisualMode;
    updateBaselines: boolean;
    baselineIsSoftware: boolean | undefined;
  },
): string | undefined {
  if (!probe.canPresent) {
    return 'WebGPU worker OffscreenCanvas present unavailable on this runner';
  }
  if (
    opts.mode === 'software' &&
    !opts.updateBaselines &&
    opts.baselineIsSoftware === true &&
    !probe.isSoftware
  ) {
    return `software baselines target a software WebGPU renderer, but this host resolved hardware adapter (${probe.adapterLabel}); verify software baselines on Linux CI or run --hardware locally`;
  }
  return undefined;
}

async function readManifestIsSoftware(
  baselinesRootDir: string,
  mode: VisualMode,
): Promise<boolean | undefined> {
  try {
    const raw = await readFile(resolve(baselinesRootDir, 'manifest.json'), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, { isSoftwareAdapter?: unknown } | undefined>;
    const val = parsed[mode]?.isSoftwareAdapter;
    return typeof val === 'boolean' ? val : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Probes whether headless Chromium can acquire a WebGPU device inside a worker and present
 * a cleared OffscreenCanvas frame without losing the device (matching `packages/render`'s
 * `canPresent()` helper in `src/frame/testing.ts`, since some Linux runners expose an adapter
 * on the main thread but lose the device on first canvas present), and reports the adapter.
 */
async function probeWorkerWebGpu(
  context: BrowserContext,
  baseUrl: string,
  existingPage?: Page,
): Promise<WebGpuProbeResult> {
  const ownsPage = existingPage === undefined;
  const page = existingPage ?? (await context.newPage());
  const probeUrl = new URL('/__webgpu_probe__', baseUrl).toString();
  try {
    await page.route(probeUrl, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }),
    );
    await page.goto(probeUrl, { waitUntil: 'domcontentloaded', timeout: VISUAL_GOTO_TIMEOUT_MS });
    const res = await page.evaluate(async () => {
      const probeSource = `
        self.onmessage = async () => {
          try {
            const gpu = self.navigator && self.navigator.gpu;
            if (!gpu) return self.postMessage({ ok: false });
            const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
            if (!adapter) return self.postMessage({ ok: false });
            const info = {
              vendor: adapter.info.vendor || '',
              architecture: adapter.info.architecture || '',
              description: adapter.info.description || '',
              device: adapter.info.device || '',
            };
            const device = await adapter.requestDevice();
            let lost = false;
            device.lost.then(() => { lost = true; });
            try {
              const canvas = new OffscreenCanvas(4, 4);
              const ctx = canvas.getContext('webgpu');
              if (!ctx) return self.postMessage({ ok: false, info });
              ctx.configure({ device, format: gpu.getPreferredCanvasFormat() });
              const enc = device.createCommandEncoder();
              enc.beginRenderPass({
                colorAttachments: [
                  { view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' },
                ],
              }).end();
              device.queue.submit([enc.finish()]);
              await device.queue.onSubmittedWorkDone();
              self.postMessage({ ok: !lost, info });
            } finally {
              device.destroy();
            }
          } catch {
            self.postMessage({ ok: false });
          }
        };
      `;
      const url = URL.createObjectURL(new Blob([probeSource], { type: 'text/javascript' }));
      const worker = new Worker(url);
      try {
        return await new Promise<{
          ok: boolean;
          info?: { vendor: string; architecture: string; description: string; device: string };
        }>((resolveProbe) => {
          const timer = setTimeout(() => resolveProbe({ ok: false }), 10_000);
          worker.onmessage = (ev) => {
            clearTimeout(timer);
            const data = ev.data as {
              ok?: boolean;
              info?: { vendor: string; architecture: string; description: string; device: string };
            };
            resolveProbe({ ok: data?.ok === true, ...(data?.info ? { info: data.info } : {}) });
          };
          worker.onerror = () => {
            clearTimeout(timer);
            resolveProbe({ ok: false });
          };
          worker.postMessage(null);
        });
      } finally {
        worker.terminate();
        URL.revokeObjectURL(url);
      }
    });
    const info = res.info ?? { vendor: '', architecture: '', description: '' };
    return {
      canPresent: res.ok,
      isSoftware: isSoftwareAdapter(info),
      adapterLabel: formatAdapter(info),
    };
  } catch {
    return { canPresent: false, isSoftware: false, adapterLabel: 'unknown' };
  } finally {
    if (ownsPage) {
      await page.close();
    } else {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    }
  }
}

async function startVisualServerWithFallback(
  repoRoot: string,
  log: (line: string) => void,
): Promise<BenchServer> {
  try {
    return await startVisualServer(repoRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`static visual bundle unavailable (${msg}); falling back to Vite dev bench server`);
    return startBenchServer(repoRoot);
  }
}

interface SceneCaptureParams {
  readonly serverUrl: string;
  readonly scene: BenchScene;
  readonly mode: VisualMode;
  readonly quality: BenchQuality;
  readonly viewport: { width: number; height: number };
  readonly settleMs: number;
  readonly firstFrameTimeoutMs: number;
  readonly requireHardwareGpu: boolean;
  readonly updateBaselines: boolean;
  readonly allowHardwareForSoftware: boolean;
  readonly baselinesDir: string;
  readonly outDir: string;
  readonly channelThreshold: number;
  readonly maxDiffRatio: number;
  readonly log: (line: string) => void;
}

// Shot readiness tracks terrain, not late cloud/vegetation changes (#6441). For the
// low-res high-day view require two quiet intervals in the composited image. Never
// consult the baseline here: even a stable regression must reach the comparison.
export async function captureSettledShot(
  id: string,
  adapter: string,
  capture: (timeout: number) => Promise<Uint8Array>,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 500)),
): Promise<Uint8Array> {
  const deadline = performance.now() + VISUAL_SCREENSHOT_TIMEOUT_MS;
  const first = await capture(VISUAL_SCREENSHOT_TIMEOUT_MS);
  if (id !== 'ref-high-day') return first;

  let previous = decodePng(first);
  assertNonUniformCapture(previous, id, adapter);
  let quiet = 0;
  let drift = 0;
  for (let sample = 0; sample < 12; sample++) {
    await pause();
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) break;
    const bytes = await capture(remaining);
    const current = decodePng(bytes);
    assertNonUniformCapture(current, id, adapter);
    const diff = compareRgba(previous, current, {
      channelThreshold: DEFAULT_CHANNEL_THRESHOLD,
      maxDiffRatio: 0.01,
    });
    drift = diff.diffRatio;
    quiet = diff.passed ? quiet + 1 : 0;
    if (quiet === 2) return bytes;
    previous = current;
  }
  throw new Error(`${id} did not settle (last frame drift ${(100 * drift).toFixed(2)}%)`);
}

async function captureSceneOnPage(
  page: Page,
  p: SceneCaptureParams,
): Promise<{ view: VisualViewReport; updatedIsSoftware?: boolean }> {
  const pageErrors: string[] = [];
  const onPageError = (err: Error) => pageErrors.push(err.message);
  page.on('pageerror', onPageError);

  const startedAt = performance.now();
  const currentName = `${p.scene.id}.current.png`;
  const baselineName = `${p.scene.id}.baseline.png`;
  const diffName = `${p.scene.id}.diff.png`;
  const currentOutPath = join(p.outDir, currentName);
  const baselineRepoPath = join(p.baselinesDir, `${p.scene.id}.png`);
  let wroteCurrent = false;

  try {
    const targetUrl = buildShotUrl(
      p.serverUrl,
      p.scene,
      p.quality,
      p.settleMs,
      p.updateBaselines,
      p.firstFrameTimeoutMs,
    );
    p.log(`capturing ${p.scene.id} (${p.mode}, ${p.viewport.width}x${p.viewport.height}) ...`);
    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: VISUAL_GOTO_TIMEOUT_MS,
    });
    await page.waitForFunction(
      () => Boolean((globalThis as { __arcwardShotReady?: unknown }).__arcwardShotReady),
      undefined,
      { timeout: VISUAL_GOTO_TIMEOUT_MS },
    );
    const ready = await page.evaluate(
      () => (globalThis as { __arcwardShotReady?: Promise<ShotReadyResult> }).__arcwardShotReady,
    );

    if (!ready) {
      throw new Error(`window.__arcwardShotReady was not initialized for ${p.scene.id}`);
    }
    if (ready.errors.length > 0 || pageErrors.length > 0) {
      throw new Error([...ready.errors, ...pageErrors].join('; '));
    }
    if (ready.firstFrameMs === null) {
      throw new Error(`renderer timed out waiting for first frame on ${p.scene.id}`);
    }
    const resolvedSoftware = ready.isSoftwareAdapter || isSoftwareAdapter(ready.adapter);
    if (p.requireHardwareGpu && resolvedSoftware) {
      throw new Error(
        `hardware visual capture refused software GPU adapter (${formatAdapter(ready.adapter)})`,
      );
    }
    if (
      p.updateBaselines &&
      p.mode === 'software' &&
      !resolvedSoftware &&
      !p.allowHardwareForSoftware
    ) {
      throw new Error(
        `refused to overwrite software baselines using hardware adapter (${formatAdapter(ready.adapter)}); run on a software WebGPU renderer or pass --allow-hardware-baseline explicitly`,
      );
    }

    const adapterLabel = formatAdapter(ready.adapter);
    const capture = async (timeout: number) =>
      new Uint8Array(await page.screenshot({ ...VISUAL_SCREENSHOT_OPTIONS, timeout }));
    const pngBytes =
      p.mode === 'software'
        ? await captureSettledShot(p.scene.id, adapterLabel, capture)
        : await capture(VISUAL_SCREENSHOT_TIMEOUT_MS);
    if (pageErrors.length > 0) throw new Error(pageErrors.join('; '));
    const captureMs = performance.now() - startedAt;
    await writeFile(currentOutPath, pngBytes);
    wroteCurrent = true;
    const actual = decodePng(pngBytes);
    assertNonUniformCapture(actual, p.scene.id, adapterLabel);
    if (p.updateBaselines) {
      await mkdir(dirname(baselineRepoPath), { recursive: true });
      await writeFile(baselineRepoPath, pngBytes);
      await writeFile(join(p.outDir, baselineName), pngBytes);
      p.log(`  updated baseline ${baselineRepoPath} (${captureMs.toFixed(0)} ms, ${adapterLabel})`);
      return {
        updatedIsSoftware: resolvedSoftware,
        view: {
          id: p.scene.id,
          description: p.scene.description,
          address: p.scene.address,
          quality: p.quality,
          width: actual.width,
          height: actual.height,
          adapter: adapterLabel,
          firstFrameMs: ready.firstFrameMs,
          captureMs,
          status: 'updated',
          diffPixels: 0,
          totalPixels: actual.width * actual.height,
          diffRatio: 0,
          meanAbsDiff: 0,
          maxChannelDiff: 0,
          currentPath: currentName,
          baselinePath: baselineName,
        },
      };
    }

    if (!(await fileExists(baselineRepoPath))) {
      return {
        view: {
          id: p.scene.id,
          description: p.scene.description,
          address: p.scene.address,
          quality: p.quality,
          width: actual.width,
          height: actual.height,
          adapter: adapterLabel,
          firstFrameMs: ready.firstFrameMs,
          captureMs,
          status: 'no-baseline',
          currentPath: currentName,
          error: `Baseline missing: ${baselineRepoPath} (run with --update to create it)`,
        },
      };
    }

    const expectedBytes = new Uint8Array(await readFile(baselineRepoPath));
    await writeFile(join(p.outDir, baselineName), expectedBytes);
    const expected = decodePng(expectedBytes);
    const cmp = compareRgba(actual, expected, {
      channelThreshold: p.channelThreshold,
      maxDiffRatio: p.maxDiffRatio,
    });
    await writeFile(join(p.outDir, diffName), encodePng(cmp.diffImage));

    p.log(
      `  ${cmp.passed ? 'PASS' : 'FAIL'} ${p.scene.id}: ${(cmp.diffRatio * 100).toFixed(2)}% changed (${cmp.diffPixels}/${cmp.totalPixels} px, mean Δ=${cmp.meanAbsDiff.toFixed(2)}, ${adapterLabel})`,
    );

    return {
      view: {
        id: p.scene.id,
        description: p.scene.description,
        address: p.scene.address,
        quality: p.quality,
        width: actual.width,
        height: actual.height,
        adapter: adapterLabel,
        firstFrameMs: ready.firstFrameMs,
        captureMs,
        status: cmp.passed ? 'pass' : 'fail',
        diffPixels: cmp.diffPixels,
        totalPixels: cmp.totalPixels,
        diffRatio: cmp.diffRatio,
        meanAbsDiff: cmp.meanAbsDiff,
        maxChannelDiff: cmp.maxChannelDiff,
        currentPath: currentName,
        baselinePath: baselineName,
        diffPath: diffName,
      },
    };
  } catch (err) {
    const captureMs = performance.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    p.log(formatSceneErrorLog(p.scene.id, message, captureMs));
    return {
      view: {
        id: p.scene.id,
        description: p.scene.description,
        address: p.scene.address,
        quality: p.quality,
        width: p.viewport.width,
        height: p.viewport.height,
        adapter: 'unknown',
        firstFrameMs: null,
        captureMs,
        status: 'fail',
        currentPath: wroteCurrent ? currentName : '',
        error: message,
      },
    };
  } finally {
    page.off('pageerror', onPageError);
  }
}

async function captureSceneWithRetry(
  page: Page,
  p: SceneCaptureParams,
): Promise<{ view: VisualViewReport; updatedIsSoftware?: boolean }> {
  let attempt = 0;
  for (;;) {
    const result = await captureSceneOnPage(page, p);
    if (
      result.view.status === 'fail' &&
      result.view.error !== undefined &&
      shouldRetryVisualCapture(p.mode, attempt, result.view.error)
    ) {
      attempt++;
      p.log(
        `  RETRY ${p.scene.id}: transient software first-frame timeout; resetting page for attempt ${attempt + 1}/${VISUAL_SOFTWARE_FIRST_FRAME_RETRIES + 1}`,
      );
      await page
        .goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10_000 })
        .catch(() => {});
      continue;
    }
    return result;
  }
}

export function formatSceneErrorLog(sceneId: string, error: string, captureMs: number): string {
  return `  FAIL ${sceneId}: ${error} (${captureMs.toFixed(0)} ms)`;
}

export async function runVisualSuite(options: VisualRunOptions = {}): Promise<VisualSuiteResult> {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const mode: VisualMode = options.mode ?? 'software';
  const cfg = modeSettings(mode);
  const launch = visualLaunchSettings(mode);
  let settleMs = resolveVisualSettleMs(mode, options.settleMs, undefined);
  const firstFrameTimeoutMs = resolveVisualFirstFrameTimeoutMs(mode, options.firstFrameTimeoutMs);
  const channelThreshold =
    options.channelThreshold !== undefined &&
    Number.isFinite(options.channelThreshold) &&
    options.channelThreshold >= 0
      ? options.channelThreshold
      : DEFAULT_CHANNEL_THRESHOLD;
  const maxDiffRatio =
    options.maxDiffRatio !== undefined && Number.isFinite(options.maxDiffRatio)
      ? Math.max(0, Math.min(1, options.maxDiffRatio))
      : DEFAULT_MAX_DIFF_RATIO;
  const baselinesRootDir = options.baselinesDir ?? defaultBaselinesDir(repoRoot);
  const baselinesDir = resolve(baselinesRootDir, mode);
  const outDir = options.outDir ?? resolve(defaultVisualOutDir(repoRoot), mode);
  const log = options.log ?? ((line: string) => console.log(line));

  const discovered = await discoverReferenceScenes(repoRoot, options.shots);
  if (discovered.length === 0) {
    throw new Error('No ref-*.ts reference scenes discovered under tools/bench/scenes');
  }
  let scenes = filterRunnableReferenceScenes(discovered, {
    updateBaselines: Boolean(options.updateBaselines),
    shots: options.shots,
    baselinesDir,
    log,
  });

  await mkdir(outDir, { recursive: true });
  if (options.updateBaselines) {
    await mkdir(baselinesDir, { recursive: true });
  }

  const [serverRes, browserRes] = await Promise.allSettled([
    startVisualServerWithFallback(repoRoot, log),
    chromium.launch(browserLaunchOptions(cfg.headless, launch.args)),
  ]);
  const server = serverRes.status === 'fulfilled' ? serverRes.value : undefined;
  const browser: Browser | undefined =
    browserRes.status === 'fulfilled' ? browserRes.value : undefined;
  if (serverRes.status === 'rejected' || browserRes.status === 'rejected') {
    await Promise.allSettled([browser?.close(), server?.close()]);
    if (serverRes.status === 'rejected') throw serverRes.reason;
    if (browserRes.status === 'rejected') throw browserRes.reason;
  }
  if (!server || !browser) {
    throw new Error('visual server or browser failed to initialize');
  }

  let views: VisualViewReport[] = [];
  let skippedReason: string | undefined;
  let lastUpdatedIsSoftware = false;

  try {
    const context = await browser.newContext({
      viewport: cfg.viewport,
      deviceScaleFactor: 1,
    });
    const pooledPages: Page[] = [];

    try {
      let probe: WebGpuProbeResult | undefined;
      if (options.skipIfNoWebGpu || launch.requireSoftware) {
        const reusableProbePage = await context.newPage();
        pooledPages.push(reusableProbePage);
        probe = await probeWorkerWebGpu(context, server.url, reusableProbePage);
        if (
          launch.requireSoftware &&
          (!probe.canPresent || !/swiftshader/i.test(probe.adapterLabel))
        ) {
          throw new Error(`Expected a presenting SwiftShader adapter, got ${probe.adapterLabel}`);
        }
      }
      // The CLI must probe an explicit SwiftShader request without opting into test-only skips.
      if (options.skipIfNoWebGpu && probe) {
        const baselineIsSoftware = await readManifestIsSoftware(baselinesRootDir, mode);
        skippedReason = softwareBaselineSkipReason(probe, {
          mode,
          updateBaselines: Boolean(options.updateBaselines),
          baselineIsSoftware,
        });
        if (skippedReason === undefined) {
          settleMs = resolveVisualSettleMs(mode, options.settleMs, probe.isSoftware);
          scenes = filterRunnableReferenceScenes(discovered, {
            updateBaselines: Boolean(options.updateBaselines),
            shots: options.shots,
            baselinesDir,
            mode,
            probeIsSoftware: probe.isSoftware,
            baselineIsSoftware,
            log,
          });
        }
      }

      if (skippedReason === undefined && scenes.length > 0) {
        const workerCount = resolveVisualConcurrency(
          mode,
          scenes.length,
          options.concurrency ?? launch.concurrency,
        );
        const extraNeeded = Math.max(0, workerCount - pooledPages.length);
        if (extraNeeded > 0) {
          const extraPages = await Promise.all(
            Array.from({ length: extraNeeded }, () => context.newPage()),
          );
          pooledPages.push(...extraPages);
        }

        const orderedViews = new Array<VisualViewReport>(scenes.length);
        let nextSceneIndex = 0;
        const sharedParams = {
          serverUrl: server.url,
          mode,
          quality: cfg.quality,
          viewport: cfg.viewport,
          settleMs,
          firstFrameTimeoutMs,
          requireHardwareGpu: cfg.requireHardwareGpu,
          updateBaselines: Boolean(options.updateBaselines),
          allowHardwareForSoftware: Boolean(options.allowHardwareForSoftware),
          baselinesDir,
          outDir,
          channelThreshold,
          maxDiffRatio,
          log,
        };

        await Promise.all(
          Array.from({ length: workerCount }, async (_unused, workerIdx) => {
            const page = pooledPages[workerIdx];
            if (!page) return;
            while (nextSceneIndex < scenes.length) {
              const idx = nextSceneIndex++;
              const scene = scenes[idx];
              if (!scene) continue;
              const result = await captureSceneWithRetry(page, { ...sharedParams, scene });
              orderedViews[idx] = result.view;
              if (result.updatedIsSoftware !== undefined) {
                lastUpdatedIsSoftware = result.updatedIsSoftware;
              }
            }
          }),
        );
        views = orderedViews;
      }
    } finally {
      await Promise.allSettled(pooledPages.map((p) => p.close()));
      await context.close();
    }
  } finally {
    await Promise.allSettled([browser.close(), server.close()]);
  }

  const updatedViews = views.filter((v) => v.status === 'updated');
  if (options.updateBaselines && updatedViews.length > 0) {
    const manifestPath = resolve(baselinesRootDir, 'manifest.json');
    let manifest: Record<string, unknown> = {};
    try {
      manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    } catch {
      manifest = {};
    }
    manifest[mode] = {
      adapter: updatedViews[0]?.adapter ?? 'unknown',
      isSoftwareAdapter: lastUpdatedIsSoftware,
      width: cfg.viewport.width,
      height: cfg.viewport.height,
      quality: cfg.quality,
      platform: `${process.platform}-${process.arch}`,
      updatedAt: new Date().toISOString(),
    };
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  const report: VisualRunReport = {
    generatedAt: new Date().toISOString(),
    mode,
    channelThreshold,
    maxDiffRatio,
    views,
  };
  const htmlPath = join(outDir, 'index.html');
  const jsonPath = join(outDir, 'report.json');
  await writeFile(htmlPath, buildComparisonHtml(report), 'utf8');
  await writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8');

  if (skippedReason !== undefined) {
    return { report, htmlPath, jsonPath, allPassed: false, skippedReason };
  }
  const allPassed = views.every((v) => v.status === 'pass' || v.status === 'updated');
  return { report, htmlPath, jsonPath, allPassed };
}
