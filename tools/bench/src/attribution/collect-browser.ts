import { execFileSync } from 'node:child_process';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { formatAdapter, isSoftwareAdapter } from '../compare.ts';
import { discoverScenes, REPO_ROOT } from '../discover.ts';
import { awaitWithTimeout, browserLaunchOptions, buildRunnerUrl } from '../runner.ts';
import { type BenchServer, startBenchServer, startPrebundledBenchServer } from '../server.ts';
import type { BenchQuality, BenchScene } from '../types.ts';
import { buildAlternatingSchedule, finiteOrNull } from './metrics.ts';
import {
  type BrowserSceneResultPayload,
  buildMetricsFromBenchPayload,
  createEmptyPhaseRecords,
  type InPageProbeState,
  type RawPageTelemetrySnapshot,
  resolveEffectiveDefaultFlags,
} from './probe-helpers.ts';
import { resolveFeatureProfile } from './profiles.ts';
import type {
  AttributionFeatureProfile,
  AttributionTrialRecord,
  ResidencyStepSample,
  TrialEnvironment,
} from './types.ts';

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

async function installPerfInitScript(page: Page, scene?: BenchScene): Promise<void> {
  await page.addInitScript((cfg?: BenchScene) => {
    if (cfg) (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
    const state: InPageProbeState = { loafs: [], longTasks: [], marks: {}, firstFrameAtMs: null };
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
    const nav0 = (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[])[0];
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
      .__arcwardAttributionProbe ?? { loafs: [], longTasks: [], marks: {}, firstFrameAtMs: null };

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
        if (typeof ua?.bytes === 'number' && Number.isFinite(ua.bytes)) uaMemoryBytes = ua.bytes;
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

interface BrowserAttributionOptions {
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
  const baseEnv: TrialEnvironment = {
    revision: opts.revision,
    branch: opts.branch,
    platform: `${process.platform}-${process.arch}`,
    chromeVersion: opts.browser.version(),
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
      evidence: { ...metrics.evidence, requestedFlags: [...opts.flags], effectiveFlags: effective },
      environment: {
        ...baseEnv,
        adapter: bench.adapter,
        adapterLabel: formatAdapter(bench.adapter),
        isSoftwareAdapter: bench.isSoftwareAdapter || isSoftwareAdapter(bench.adapter),
        timestamps: bench.timestamps,
      },
    };
  } catch (err) {
    return {
      runIndex: opts.runIndex,
      arm: opts.arm,
      controlKind: opts.controlKind,
      sceneId: opts.scene.id,
      address: opts.scene.address,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      elapsedMs: null,
      ...createEmptyPhaseRecords(),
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
  readonly baseUrl: string;
  readonly direct: boolean;
  readonly profile: AttributionFeatureProfile;
  readonly quality: BenchQuality;
  readonly ringAAddress: string;
  readonly ringBAddress: string;
  readonly cycles: number;
  readonly log: (line: string) => void;
}): Promise<ResidencyStepSample[]> {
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
    context = await opts.browser.newContext({ viewport: { width: 1280, height: 720 } });
    page = await context.newPage();
    await installPerfInitScript(page);

    const addrUrl = new URL(opts.ringAAddress, opts.baseUrl);
    const existingFlags = addrUrl.searchParams.get('flags')?.split(',').filter(Boolean) ?? [];
    const initialFlags = [
      ...new Set([...existingFlags, ...opts.profile.onFlags, 'instant-class-switch']),
    ].join(',');
    addrUrl.searchParams.set('q', opts.quality);
    addrUrl.searchParams.set('flags', initialFlags);

    let initialUrl: string;
    if (opts.direct) {
      initialUrl = addrUrl.toString();
    } else {
      const runnerUrl = new URL('/src/bench/runner.html', opts.baseUrl);
      runnerUrl.searchParams.set('address', `${addrUrl.pathname}${addrUrl.search}`);
      initialUrl = runnerUrl.toString();
    }

    opts.log(`residency init ${initialUrl}`);
    await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForFunction(
      () => {
        const ui = document.querySelector('#arcward-ui');
        const canvas = document.getElementById('game') as HTMLCanvasElement | null;
        return Boolean(ui && canvas && canvas.width > 0);
      },
      undefined,
      { timeout: 45_000 },
    );

    for (let i = 0; i < sequence.length; i++) {
      const item = sequence[i] as { role: 'A' | 'B'; address: string };
      const t0 = Date.now();
      try {
        if (i > 0) await page.keyboard.press(item.role === 'B' ? 'Digit3' : 'Digit1');
        await page.waitForTimeout(1500);
        const snap = await collectInPageMetrics(page);
        const liveStatus = await page.evaluate(
          () => document.querySelector('#skeleton-status')?.textContent?.trim() ?? '',
        );
        steps.push({
          stepIndex: i,
          ringLabel: item.role,
          ringId: item.role === 'A' ? 'preset-A' : 'preset-B',
          address: liveStatus ? `${item.address} (${liveStatus.slice(0, 64)})` : item.address,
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
          ringId: item.role === 'A' ? 'preset-A' : 'preset-B',
          address: item.address,
          settledAfterMs: Date.now() - t0,
          metrics: createEmptyPhaseRecords().residencyPoint,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return steps;
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
  }
}

export interface LiveCollectionBundle {
  readonly profile: AttributionFeatureProfile;
  readonly activeRuns: AttributionTrialRecord[];
  readonly dormantRuns: AttributionTrialRecord[];
  readonly aaRuns: AttributionTrialRecord[];
  readonly residencySteps: ResidencyStepSample[];
}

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
  if (!baseActive) throw new Error(`Unknown active scene "${profile.activeSceneId}"`);
  const baseDormant = byId.get(profile.dormantSceneId) ?? baseActive;
  const quality: BenchQuality = opts.quality ?? 'high';
  const durationS = opts.durationS ?? 6;
  const pairs = opts.pairs ?? 2;
  const schedule = buildAlternatingSchedule(pairs, opts.order ?? 'abba');
  const activeScene: BenchScene = { ...baseActive, quality };
  const dormantScene: BenchScene = { ...baseDormant, quality };

  const launchOpts = browserLaunchOptions(opts.headless ?? true, opts.chromeArgs);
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
    if (!baseUrl || !browser) throw new Error('Failed to launch attribution browser or server');

    const activeRuns: AttributionTrialRecord[] = [];
    for (let i = 0; i < schedule.length; i++) {
      const arm = schedule[i] ?? 'off';
      log(`active ${profile.feature} [${arm}] #${i + 1}/${schedule.length} (${activeScene.id})`);
      activeRuns.push(
        await runSingleBrowserTrial({
          browser,
          baseUrl,
          scene: activeScene,
          flags: arm === 'on' ? profile.onFlags : profile.offFlags,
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
        log(`dormant ${profile.feature} [${arm}] (${dormantScene.id})`);
        dormantRuns.push(
          await runSingleBrowserTrial({
            browser,
            baseUrl,
            scene: dormantScene,
            flags: arm === 'on' ? profile.onFlags : profile.offFlags,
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

    const residencySteps =
      opts.includeResidency !== false
        ? await runResidencySwitchSequence({
            browser,
            baseUrl,
            direct: opts.direct === true,
            profile,
            quality,
            ringAAddress: opts.ringAAddress ?? '/r/amber-hollow?class=great&t=0.5',
            ringBAddress: opts.ringBAddress ?? '/r/cobalt-tide?class=small&t=0.5',
            cycles: opts.residencyCycles ?? 2,
            log,
          })
        : [];

    return { profile, activeRuns, dormantRuns, aaRuns, residencySteps };
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }
}
