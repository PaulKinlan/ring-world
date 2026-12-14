import { execFileSync } from 'node:child_process';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { formatAdapter, isSoftwareAdapter } from '../compare.ts';
import { discoverScenes, REPO_ROOT } from '../discover.ts';
import { awaitWithTimeout, browserLaunchOptions, buildRunnerUrl } from '../runner.ts';
import { type BenchServer, startBenchServer, startPrebundledBenchServer } from '../server.ts';
import type { AdapterInfo, BenchQuality, BenchScene } from '../types.ts';
import { resolveFeatureProfile } from './profiles.ts';
import { buildAlternatingSchedule, finiteOrNull } from './stats.ts';
import type {
  AttributionFeatureProfile,
  AttributionTrialRecord,
  ColdBootPhaseMetrics,
  FirstUsePhaseMetrics,
  ResidencyPointMetrics,
  ResidencyStepSample,
  SteadyPlayPhaseMetrics,
  TrialEnvironment,
  TrialEvidence,
} from './types.ts';

interface InPageProbeState {
  loafs: Array<{ startMs: number; durationMs: number; blockingMs: number }>;
  longTasks: Array<{ startMs: number; durationMs: number }>;
  marks: Record<string, number>;
  firstFrameAtMs: number | null;
}

interface RawPageTelemetrySnapshot {
  nav: {
    responseEndMs: number | null;
    domContentLoadedMs: number | null;
    loadEventMs: number | null;
    transferBytes: number | null;
  } | null;
  resources: Array<{
    name: string;
    initiatorType: string;
    transferSize: number;
    encodedBodySize: number;
    duration: number;
  }>;
  probe: InPageProbeState;
  jsHeapUsedBytes: number | null;
  uaMemoryBytes: number | null;
  skeletonFlags: string[];
  firstMovementMs: number | null;
}

interface BrowserSceneResultPayload {
  scene: string;
  address: string;
  quality: BenchQuality;
  durationS: number;
  elapsedMs: number;
  firstFrameMs: number | null;
  adapter: AdapterInfo;
  isSoftwareAdapter: boolean;
  timestamps: boolean;
  threads: Record<string, { count: number; p50: number; p95: number; p99: number; max: number }>;
  passes: Record<string, { count: number; p50: number; p95: number; p99: number; max: number }>;
  counts: Record<string, number>;
  errors: string[];
  gpuSumP50Ms?: number;
  gpuSumP95Ms?: number;
  coalescedGpuPasses?: Record<string, string[]>;
}

const DEFAULT_VIEWPORT = { width: 1280, height: 720, deviceScaleFactor: 1 } as const;

function gitRevision(repoRoot: string): { sha: string; branch: string } {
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

function resolveEffectiveDefaultFlags(
  requestedFlags: readonly string[],
  quality: BenchQuality,
): string[] {
  const req = new Set(requestedFlags);
  const defaults = new Set<string>([
    'render-sky',
    'render-atmosphere',
    'render-terrain',
    'surfaces',
    'render-shadows',
    'render-water',
    'render-reflections',
    'render-trees',
    'render-ground-cover',
    'render-clouds',
    'render-ambient',
    'render-waterfalls',
    'overview-skirt',
    'taa',
    'render-post',
    'atmo-hifi',
    'render-hifi',
    ...(quality === 'high'
      ? [
          'fauna',
          'ecology',
          'weather',
          'weather-precip',
          'weather-coupled',
          'underground-caves',
          'caves-lighting',
          'habitat-lights',
          'hero-landmarks',
          'models',
          'world-markings',
          'echo-stones',
          'building',
          'lore-decoder',
        ]
      : []),
  ]);
  for (const f of req) {
    if (f.startsWith('no-')) defaults.delete(f.slice(3));
    else if (f.startsWith('-')) defaults.delete(f.slice(1));
    else defaults.add(f);
  }
  return [...defaults].sort();
}

async function installPerfInitScript(page: Page, scene?: BenchScene): Promise<void> {
  await page.addInitScript((cfg?: BenchScene) => {
    if (cfg) {
      (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
    }
    const state: InPageProbeState = {
      loafs: [],
      longTasks: [],
      marks: {},
      firstFrameAtMs: null,
    };
    (globalThis as { __arcwardAttributionProbe?: InPageProbeState }).__arcwardAttributionProbe =
      state;

    if (typeof PerformanceObserver !== 'function') return;
    const watch = (type: string, cb: (list: PerformanceObserverEntryList) => void) => {
      try {
        const obs = new PerformanceObserver(cb);
        obs.observe({ type, buffered: true } as PerformanceObserverInit);
      } catch {
        // Ignore unsupported entryTypes cleanly.
      }
    };
    watch('long-animation-frame', (list) => {
      for (const entry of list.getEntries()) {
        const rec = entry as PerformanceEntry & { blockingDuration?: number };
        if (state.loafs.length < 512) {
          state.loafs.push({
            startMs: entry.startTime,
            durationMs: entry.duration,
            blockingMs: typeof rec.blockingDuration === 'number' ? rec.blockingDuration : 0,
          });
        }
      }
    });
    watch('longtask', (list) => {
      for (const entry of list.getEntries()) {
        if (state.longTasks.length < 512) {
          state.longTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
        }
      }
    });
  }, scene);
}

async function collectInPageMetrics(page: Page): Promise<RawPageTelemetrySnapshot> {
  return await page.evaluate(async () => {
    const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    const nav0 = navEntries[0];
    const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map(
      (r) => ({
        name: r.name,
        initiatorType: r.initiatorType,
        transferSize: Number.isFinite(r.transferSize) ? r.transferSize : 0,
        encodedBodySize: Number.isFinite(r.encodedBodySize) ? r.encodedBodySize : 0,
        duration: Number.isFinite(r.duration) ? r.duration : 0,
      }),
    );
    const probe: InPageProbeState = (globalThis as { __arcwardAttributionProbe?: InPageProbeState })
      .__arcwardAttributionProbe ?? {
      loafs: [],
      longTasks: [],
      marks: {},
      firstFrameAtMs: null,
    };

    const perfWithMem = performance as Performance & {
      memory?: { usedJSHeapSize?: number };
      measureUserAgentSpecificMemory?: () => Promise<{ bytes?: number }>;
    };
    const rawHeap = perfWithMem.memory?.usedJSHeapSize;
    const jsHeapUsedBytes =
      typeof rawHeap === 'number' && Number.isFinite(rawHeap) ? rawHeap : null;

    let uaMemoryBytes: number | null = null;
    if (
      globalThis.crossOriginIsolated &&
      typeof perfWithMem.measureUserAgentSpecificMemory === 'function'
    ) {
      try {
        const ua = await perfWithMem.measureUserAgentSpecificMemory();
        if (typeof ua?.bytes === 'number' && Number.isFinite(ua.bytes)) {
          uaMemoryBytes = ua.bytes;
        }
      } catch {
        // Leave null when UA memory measurement fails.
      }
    }

    const sk = (globalThis as { __arcwardSkeleton?: { flags?: Array<{ name?: string }> } })
      .__arcwardSkeleton;
    const skeletonFlags = Array.isArray(sk?.flags)
      ? sk.flags.map((f) => (typeof f?.name === 'string' ? f.name : '')).filter(Boolean)
      : [];

    return {
      nav: nav0
        ? {
            responseEndMs: Number.isFinite(nav0.responseEnd) ? nav0.responseEnd : null,
            domContentLoadedMs: Number.isFinite(nav0.domContentLoadedEventEnd)
              ? nav0.domContentLoadedEventEnd
              : null,
            loadEventMs: Number.isFinite(nav0.loadEventEnd) ? nav0.loadEventEnd : null,
            transferBytes: Number.isFinite(nav0.transferSize) ? nav0.transferSize : null,
          }
        : null,
      resources,
      probe,
      jsHeapUsedBytes,
      uaMemoryBytes,
      skeletonFlags,
      firstMovementMs: null,
    };
  });
}

function summarizeTransferredBytes(snap: RawPageTelemetrySnapshot): {
  jsBytes: number | null;
  wasmBytes: number | null;
  totalBytes: number | null;
} {
  if (!snap.nav && snap.resources.length === 0) {
    return { jsBytes: null, wasmBytes: null, totalBytes: null };
  }
  let jsBytes = 0;
  let wasmBytes = 0;
  let totalBytes = snap.nav?.transferBytes ?? 0;
  for (const r of snap.resources) {
    const sz = r.transferSize > 0 ? r.transferSize : r.encodedBodySize;
    totalBytes += sz;
    if (/\.wasm(?:$|\?)/i.test(r.name)) wasmBytes += sz;
    else if (r.initiatorType === 'script' || /\.(?:m?js)(?:$|\?)/i.test(r.name)) jsBytes += sz;
  }
  return {
    jsBytes,
    wasmBytes,
    totalBytes,
  };
}

function buildMetricsFromBenchPayload(opts: {
  readonly profile: AttributionFeatureProfile;
  readonly bench: BrowserSceneResultPayload;
  readonly snap: RawPageTelemetrySnapshot;
}): {
  readonly coldBoot: ColdBootPhaseMetrics;
  readonly firstUse: FirstUsePhaseMetrics;
  readonly steadyPlay: SteadyPlayPhaseMetrics;
  readonly residencyPoint: ResidencyPointMetrics;
  readonly evidence: TrialEvidence;
} {
  const { profile, bench, snap } = opts;
  const xfer = summarizeTransferredBytes(snap);
  const firstFrameMs = finiteOrNull(bench.firstFrameMs);
  const parseCompileMs =
    snap.nav?.domContentLoadedMs !== null &&
    snap.nav?.domContentLoadedMs !== undefined &&
    snap.nav?.responseEndMs !== null &&
    snap.nav?.responseEndMs !== undefined
      ? Math.max(
          0,
          Math.round((snap.nav.domContentLoadedMs - snap.nav.responseEndMs) * 1000) / 1000,
        )
      : null;

  const coldCutoffMs = firstFrameMs ?? 3000;
  const firstUseEndMs = coldCutoffMs + 1500;
  const coldLoafs = snap.probe.loafs.filter((l) => l.startMs <= coldCutoffMs);
  const firstUseLoafs = snap.probe.loafs.filter(
    (l) => l.startMs > coldCutoffMs && l.startMs <= firstUseEndMs,
  );
  const coldLongTasks = snap.probe.longTasks.filter((t) => t.startMs <= coldCutoffMs);

  const renderFrame = bench.threads['render.frame'];
  const renderInterval = bench.threads['render.interval'];
  const simTick = bench.threads['sim.tickMs'];
  const renderEncode = bench.passes['render.encode'];
  const primaryFrame = renderInterval ?? renderFrame;
  const loafHist = bench.threads['main.loaf'];

  const gpuPassesP50: Record<string, number> = {};
  const gpuPassesP95: Record<string, number> = {};
  if (!bench.isSoftwareAdapter) {
    for (const [k, v] of Object.entries(bench.passes)) {
      if (!k.startsWith('gpu.')) continue;
      gpuPassesP50[k] = v.p50;
      gpuPassesP95[k] = v.p95;
    }
  }

  let targetPassP50Ms: number | null = null;
  let targetPassP95Ms: number | null = null;
  if (!bench.isSoftwareAdapter) {
    for (const key of profile.expectedPassMetrics) {
      const hit = bench.passes[key];
      if (hit && hit.count > 0) {
        targetPassP50Ms = hit.p50;
        targetPassP95Ms = hit.p95;
        break;
      }
    }
  }

  const gpuMemCount = finiteOrNull(bench.counts['render:mem.gpu.est']);
  const gpuResCount = finiteOrNull(bench.counts['render:gpu.resources']);
  const workers = new Set<string>();
  for (const key of Object.keys(bench.counts)) {
    const colon = key.indexOf(':');
    if (colon > 0) workers.add(key.slice(0, colon));
  }

  return {
    coldBoot: {
      transferredJsBytes: xfer.jsBytes,
      transferredWasmBytes: xfer.wasmBytes,
      totalTransferredBytes: xfer.totalBytes,
      parseCompileMs,
      workerReadinessMs: finiteOrNull(bench.counts['main:boot.workerReadyMs'] ?? null),
      firstFrameMs,
      firstMovementMs: snap.firstMovementMs,
      coldLoafMaxMs:
        coldLoafs.length > 0
          ? Math.max(...coldLoafs.map((l) => l.durationMs))
          : (loafHist?.max ?? null),
      coldLongTaskCount: coldLongTasks.length,
    },
    firstUse: {
      pipelineOrShaderStallMs:
        firstUseLoafs.length > 0 ? Math.max(...firstUseLoafs.map((l) => l.durationMs)) : null,
      firstUseLongestFrameMs: finiteOrNull(primaryFrame?.max),
      firstUseLoafCount: firstUseLoafs.length,
      firstUseRenderMaxMs: finiteOrNull(renderFrame?.max),
    },
    steadyPlay: {
      frameTimeP50Ms: finiteOrNull(primaryFrame?.p50),
      frameTimeP95Ms: finiteOrNull(primaryFrame?.p95),
      frameTimeP99Ms: finiteOrNull(primaryFrame?.p99),
      frameTimeMaxMs: finiteOrNull(primaryFrame?.max),
      longFrameCount: finiteOrNull(loafHist?.count ?? null),
      simTickP50Ms: finiteOrNull(simTick?.p50),
      simTickP95Ms: finiteOrNull(simTick?.p95),
      renderEncodeP50Ms: finiteOrNull(renderEncode?.p50),
      renderEncodeP95Ms: finiteOrNull(renderEncode?.p95),
      gpuSumP50Ms: bench.isSoftwareAdapter ? null : finiteOrNull(bench.gpuSumP50Ms),
      gpuSumP95Ms: bench.isSoftwareAdapter ? null : finiteOrNull(bench.gpuSumP95Ms),
      targetPassP50Ms,
      targetPassP95Ms,
      gpuPassesP50,
      gpuPassesP95,
    },
    residencyPoint: {
      workerWasmMemoryBytes: snap.uaMemoryBytes,
      workerWasmMemoryMethod: snap.uaMemoryBytes !== null ? 'ua-memory' : 'unavailable',
      jsHeapUsedBytes: snap.jsHeapUsedBytes,
      gpuMemoryEstBytes: gpuMemCount,
      gpuResourceCount: gpuResCount,
      resourceCount: snap.resources.length,
    },
    evidence: {
      requestedFlags: [],
      effectiveFlags: [],
      observedPasses: Object.keys(bench.passes).sort(),
      observedCoalescedPasses: bench.coalescedGpuPasses ?? {},
      observedCounts: bench.counts,
      observedWorkers: [...workers].sort(),
    },
  };
}

export interface BrowserAttributionOptions {
  readonly feature: string;
  readonly activeSceneId?: string;
  readonly dormantSceneId?: string;
  readonly onFlags?: readonly string[];
  readonly offFlags?: readonly string[];
  readonly quality?: BenchQuality;
  readonly durationS?: number;
  readonly pairs?: number;
  readonly order?: 'abba' | 'baab';
  readonly includeAa?: boolean;
  readonly includeDormant?: boolean;
  readonly includeResidency?: boolean;
  readonly residencyCycles?: number;
  readonly ringAAddress?: string;
  readonly ringBAddress?: string;
  readonly headless?: boolean;
  readonly url?: string;
  readonly direct?: boolean;
  readonly chromeArgs?: readonly string[];
  readonly throttling?: string;
  readonly repoRoot?: string;
  readonly log?: (line: string) => void;
}

async function runSingleBrowserTrial(opts: {
  readonly browser: Browser;
  readonly baseUrl: string;
  readonly scene: BenchScene;
  readonly flags: readonly string[];
  readonly profile: AttributionFeatureProfile;
  readonly runIndex: number;
  readonly arm: AttributionTrialRecord['arm'];
  readonly controlKind: AttributionTrialRecord['controlKind'];
  readonly revision: string;
  readonly branch: string;
  readonly durationS: number;
  readonly direct: boolean;
  readonly throttling: string;
}): Promise<AttributionTrialRecord> {
  const vp = {
    width: opts.scene.viewport?.width ?? DEFAULT_VIEWPORT.width,
    height: opts.scene.viewport?.height ?? DEFAULT_VIEWPORT.height,
    deviceScaleFactor: opts.scene.viewport?.deviceScaleFactor ?? DEFAULT_VIEWPORT.deviceScaleFactor,
  };
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  const chromeVersion = opts.browser.version();
  const baseEnv: TrialEnvironment = {
    revision: opts.revision,
    branch: opts.branch,
    platform: `${process.platform}-${process.arch}`,
    chromeVersion,
    adapter: { vendor: '', architecture: '', description: '' },
    adapterLabel: 'unknown',
    isSoftwareAdapter: true,
    timestamps: false,
    quality: opts.scene.quality,
    viewport: vp,
    inputPath: opts.direct ? 'direct-page' : 'scripted-followPath',
    samplingWindowS: opts.durationS,
    throttling: opts.throttling,
    cacheState: 'cold-fresh-context',
  };

  try {
    context = await opts.browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor,
    });
    page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installPerfInitScript(page, opts.scene);
    const targetUrl = buildRunnerUrl(opts.baseUrl, opts.scene, {
      direct: opts.direct,
      durationS: opts.durationS,
      extraFlags: opts.flags,
    });
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForFunction(
      () => Boolean((globalThis as { __arcwardBench?: unknown }).__arcwardBench),
      undefined,
      { timeout: 30_000 },
    );
    const bench = await awaitWithTimeout(
      page.evaluate(async () => {
        const api = (
          globalThis as { __arcwardBench?: { promise: Promise<BrowserSceneResultPayload> } }
        ).__arcwardBench;
        if (!api) throw new Error('window.__arcwardBench was not initialised');
        return api.promise;
      }),
      Math.max(30_000, Math.ceil(opts.durationS * 1000) + 60_000),
      `attribution trial ${opts.arm} #${opts.runIndex}`,
    );
    const snap = await collectInPageMetrics(page);
    const allErrors = [...bench.errors, ...pageErrors.map((m) => `[pageerror] ${m}`)];
    const ok = allErrors.length === 0 && bench.firstFrameMs !== null;
    const metrics = buildMetricsFromBenchPayload({ profile: opts.profile, bench, snap });
    const effective =
      snap.skeletonFlags.length > 0
        ? [...new Set(snap.skeletonFlags)].sort()
        : resolveEffectiveDefaultFlags(opts.flags, opts.scene.quality);

    return {
      runIndex: opts.runIndex,
      arm: opts.arm,
      controlKind: opts.controlKind,
      sceneId: opts.scene.id,
      address: opts.scene.address,
      ok,
      error: allErrors.length > 0 ? allErrors.join('; ') : null,
      elapsedMs: finiteOrNull(bench.elapsedMs),
      coldBoot: metrics.coldBoot,
      firstUse: metrics.firstUse,
      steadyPlay: metrics.steadyPlay,
      residencyPoint: metrics.residencyPoint,
      evidence: {
        ...metrics.evidence,
        requestedFlags: [...opts.flags],
        effectiveFlags: effective,
      },
      environment: {
        ...baseEnv,
        adapter: bench.adapter,
        adapterLabel: formatAdapter(bench.adapter),
        isSoftwareAdapter: bench.isSoftwareAdapter || isSoftwareAdapter(bench.adapter),
        timestamps: bench.timestamps,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      runIndex: opts.runIndex,
      arm: opts.arm,
      controlKind: opts.controlKind,
      sceneId: opts.scene.id,
      address: opts.scene.address,
      ok: false,
      error: msg,
      elapsedMs: null,
      coldBoot: {
        transferredJsBytes: null,
        transferredWasmBytes: null,
        totalTransferredBytes: null,
        parseCompileMs: null,
        workerReadinessMs: null,
        firstFrameMs: null,
        firstMovementMs: null,
        coldLoafMaxMs: null,
        coldLongTaskCount: null,
      },
      firstUse: {
        pipelineOrShaderStallMs: null,
        firstUseLongestFrameMs: null,
        firstUseLoafCount: null,
        firstUseRenderMaxMs: null,
      },
      steadyPlay: {
        frameTimeP50Ms: null,
        frameTimeP95Ms: null,
        frameTimeP99Ms: null,
        frameTimeMaxMs: null,
        longFrameCount: null,
        simTickP50Ms: null,
        simTickP95Ms: null,
        renderEncodeP50Ms: null,
        renderEncodeP95Ms: null,
        gpuSumP50Ms: null,
        gpuSumP95Ms: null,
        targetPassP50Ms: null,
        targetPassP95Ms: null,
        gpuPassesP50: {},
        gpuPassesP95: {},
      },
      residencyPoint: {
        workerWasmMemoryBytes: null,
        workerWasmMemoryMethod: 'unavailable',
        jsHeapUsedBytes: null,
        gpuMemoryEstBytes: null,
        gpuResourceCount: null,
        resourceCount: null,
      },
      evidence: {
        requestedFlags: [...opts.flags],
        effectiveFlags: [],
        observedPasses: [],
        observedCoalescedPasses: {},
        observedCounts: {},
        observedWorkers: [],
      },
      environment: baseEnv,
    };
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
  }
}

async function runResidencySwitchSequence(opts: {
  readonly browser: Browser;
  readonly repoRoot: string;
  readonly profile: AttributionFeatureProfile;
  readonly quality: BenchQuality;
  readonly ringAAddress: string;
  readonly ringBAddress: string;
  readonly cycles: number;
  readonly log: (line: string) => void;
}): Promise<ResidencyStepSample[]> {
  // Residency A -> B -> A must switch rings inside one live App session via Vite dev server
  // so workers stay alive across ring transitions instead of resetting JS memory per document load.
  let server: BenchServer | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  const steps: ResidencyStepSample[] = [];
  const sequence: Array<{ role: 'A' | 'B'; address: string }> = [
    { role: 'A', address: opts.ringAAddress },
  ];
  for (let c = 0; c < opts.cycles; c++) {
    sequence.push({ role: 'B', address: opts.ringBAddress });
    sequence.push({ role: 'A', address: opts.ringAAddress });
  }

  try {
    const startedServer = await startBenchServer(opts.repoRoot);
    server = startedServer;
    context = await opts.browser.newContext({ viewport: { width: 1280, height: 720 } });
    page = await context.newPage();
    await installPerfInitScript(page);
    const sep = opts.ringAAddress.includes('?') ? '&' : '?';
    const initialFlags = [...new Set([...opts.profile.onFlags, 'instant-class-switch'])].join(',');
    const initialUrl = `${startedServer.url}${opts.ringAAddress}${sep}q=${opts.quality}&flags=${initialFlags}`;
    opts.log(`residency init ${initialUrl}`);
    await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForFunction(
      () =>
        Boolean(
          (globalThis as { __arcwardSkeleton?: { app?: { firstFrame?: Promise<unknown> } } })
            .__arcwardSkeleton?.app,
        ),
      undefined,
      { timeout: 30_000 },
    );
    await page.evaluate(async () => {
      const sk = (
        globalThis as {
          __arcwardSkeleton?: {
            applied?: Promise<boolean>;
            app?: { firstFrame?: Promise<unknown> };
          };
        }
      ).__arcwardSkeleton;
      await sk?.app?.firstFrame;
      await sk?.applied;
    });

    for (let i = 0; i < sequence.length; i++) {
      const item = sequence[i] as { role: 'A' | 'B'; address: string };
      const t0 = Date.now();
      try {
        if (i > 0) {
          // Use real in-app `instant-class-switch` hotkeys (`Digit1` vs `Digit3`) so workers stay alive
          // across ring switches without cross-document reloads resetting JS/WASM residency.
          await page.keyboard.press(item.role === 'B' ? 'Digit3' : 'Digit1');
        }
        await page.waitForTimeout(1500);
        const snap = await collectInPageMetrics(page);
        const liveHref = await page.evaluate(
          () => globalThis.location.pathname + globalThis.location.search,
        );
        steps.push({
          stepIndex: i,
          ringLabel: item.role,
          ringId: item.role === 'A' ? 'preset-A' : 'preset-B',
          address: liveHref || item.address,
          settledAfterMs: Date.now() - t0,
          metrics: {
            workerWasmMemoryBytes: snap.uaMemoryBytes,
            workerWasmMemoryMethod: snap.uaMemoryBytes !== null ? 'ua-memory' : 'unavailable',
            jsHeapUsedBytes: snap.jsHeapUsedBytes,
            gpuMemoryEstBytes: null,
            gpuResourceCount: null,
            resourceCount: snap.resources.length,
          },
          ok: true,
          error: null,
        });
      } catch (err) {
        steps.push({
          stepIndex: i,
          ringLabel: item.role,
          ringId: item.address.split('?')[0] ?? item.address,
          address: item.address,
          settledAfterMs: Date.now() - t0,
          metrics: {
            workerWasmMemoryBytes: null,
            workerWasmMemoryMethod: 'unavailable',
            jsHeapUsedBytes: null,
            gpuMemoryEstBytes: null,
            gpuResourceCount: null,
            resourceCount: null,
          },
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return steps;
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}

export interface LiveCollectionBundle {
  readonly profile: AttributionFeatureProfile;
  readonly activeRuns: AttributionTrialRecord[];
  readonly dormantRuns: AttributionTrialRecord[];
  readonly aaRuns: AttributionTrialRecord[];
  readonly residencySteps: ResidencyStepSample[];
}

/** Collects paired ON/OFF, dormant control, A/A noise control, and A->B->A residency runs in Chromium. */
export async function collectFeatureAttributionRuns(
  opts: BrowserAttributionOptions,
): Promise<LiveCollectionBundle> {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const log = opts.log ?? (() => {});
  const git = gitRevision(repoRoot);
  const profile = resolveFeatureProfile(opts.feature, {
    ...(opts.activeSceneId ? { activeSceneId: opts.activeSceneId } : {}),
    ...(opts.dormantSceneId ? { dormantSceneId: opts.dormantSceneId } : {}),
    ...(opts.onFlags ? { onFlags: opts.onFlags } : {}),
    ...(opts.offFlags ? { offFlags: opts.offFlags } : {}),
  });

  const scenes = await discoverScenes();
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const baseActive = byId.get(profile.activeSceneId);
  if (!baseActive) {
    throw new Error(`Unknown active scene "${profile.activeSceneId}"`);
  }
  const baseDormant = byId.get(profile.dormantSceneId) ?? baseActive;
  const quality: BenchQuality = opts.quality ?? 'high';
  const durationS = opts.durationS ?? 6;
  const pairs = opts.pairs ?? 2;
  const order = opts.order ?? 'abba';
  const schedule = buildAlternatingSchedule(pairs, order);
  const activeScene: BenchScene = { ...baseActive, quality };
  const dormantScene: BenchScene = { ...baseDormant, quality };

  const headless = opts.headless ?? true;
  const launchOpts = browserLaunchOptions(headless, opts.chromeArgs);
  let server: BenchServer | undefined;
  let browser: Browser | undefined;

  try {
    if (opts.url) {
      browser = await chromium.launch(launchOpts);
    } else {
      const [srv, br] = await Promise.all([
        opts.direct ? startBenchServer(repoRoot) : startPrebundledBenchServer(repoRoot),
        chromium.launch(launchOpts),
      ]);
      server = srv;
      browser = br;
    }
    const baseUrl = opts.url ?? server?.url;
    if (!baseUrl || !browser) {
      throw new Error('Failed to launch attribution browser or server');
    }

    const activeRuns: AttributionTrialRecord[] = [];
    for (let i = 0; i < schedule.length; i++) {
      const arm = schedule[i] ?? 'off';
      const flags = arm === 'on' ? profile.onFlags : profile.offFlags;
      log(`active ${profile.feature} [${arm}] #${i + 1}/${schedule.length} (${activeScene.id})`);
      activeRuns.push(
        await runSingleBrowserTrial({
          browser,
          baseUrl,
          scene: activeScene,
          flags,
          profile,
          runIndex: i,
          arm,
          controlKind: 'active',
          revision: git.sha,
          branch: git.branch,
          durationS,
          direct: opts.direct === true,
          throttling: opts.throttling ?? 'none',
        }),
      );
    }

    const dormantRuns: AttributionTrialRecord[] = [];
    if (opts.includeDormant !== false) {
      for (const arm of ['off', 'on'] as const) {
        const flags = arm === 'on' ? profile.onFlags : profile.offFlags;
        log(`dormant ${profile.feature} [${arm}] (${dormantScene.id})`);
        dormantRuns.push(
          await runSingleBrowserTrial({
            browser,
            baseUrl,
            scene: dormantScene,
            flags,
            profile,
            runIndex: dormantRuns.length,
            arm,
            controlKind: 'dormant',
            revision: git.sha,
            branch: git.branch,
            durationS,
            direct: opts.direct === true,
            throttling: opts.throttling ?? 'none',
          }),
        );
      }
    }

    const aaRuns: AttributionTrialRecord[] = [];
    if (opts.includeAa !== false) {
      const aaTotal = Math.max(2, pairs);
      for (let i = 0; i < aaTotal * 2; i++) {
        const arm = i % 2 === 0 ? 'aa-a' : 'aa-b';
        log(`A/A control ${profile.feature} [${arm}] #${i + 1}/${aaTotal * 2}`);
        aaRuns.push(
          await runSingleBrowserTrial({
            browser,
            baseUrl,
            scene: activeScene,
            flags: profile.offFlags,
            profile,
            runIndex: i,
            arm,
            controlKind: 'aa',
            revision: git.sha,
            branch: git.branch,
            durationS,
            direct: opts.direct === true,
            throttling: opts.throttling ?? 'none',
          }),
        );
      }
    }

    let residencySteps: ResidencyStepSample[] = [];
    if (opts.includeResidency !== false) {
      residencySteps = await runResidencySwitchSequence({
        browser,
        repoRoot,
        profile,
        quality,
        ringAAddress: opts.ringAAddress ?? '/r/amber-hollow?class=great&t=0.5',
        ringBAddress: opts.ringBAddress ?? '/r/cobalt-tide?class=small&t=0.5',
        cycles: opts.residencyCycles ?? 2,
        log,
      });
    }

    return {
      profile,
      activeRuns,
      dormantRuns,
      aaRuns,
      residencySteps,
    };
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}
