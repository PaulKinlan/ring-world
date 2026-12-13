// Paired live WebGPU + on-device Prompt API (`LanguageModel`) contention runner (#4882).
// Measures real Metal 3 / desktop GPU frame pacing & `captureForSidekick`-sized WebP readback
// alongside `LanguageModel` plans using `startBenchServer` and `apps/web` (`Layer 8` compliant).
//
// Usage:
//   node tools/bench/src/sidekick/run.ts --tier=all --allow-no-model --out=docs/perf/sidekick-gpu-contention.md
//   node tools/bench/src/sidekick/run.ts --headed --channel=chrome --tier=all

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright';
import { isSoftwareAdapter } from '../compare.ts';
import { REPO_ROOT } from '../discover.ts';
import { browserLaunchOptions, resolveGpuScriptHeadless } from '../runner.ts';
import { startBenchServer } from '../server.ts';
import type { AdapterInfo } from '../types.ts';
import {
  type ContentionArmMode,
  type ContentionArmRun,
  type ContentionTierId,
  evaluateContentionPair,
  type FrameIntervalSample,
  formatSidekickContentionMarkdown,
  type ModelAvailabilityStatus,
  type PairedContentionResult,
  type PlanWindow,
  recommendSidekickDefaults,
} from './stats.ts';

interface CliConfig {
  readonly headless: boolean;
  readonly channel?: string;
  readonly address: string;
  readonly tiers: readonly ContentionTierId[];
  readonly captureDims: readonly (256 | 512)[];
  readonly allowNoModel: boolean;
  readonly outPath?: string;
}

interface ProbeHistogram {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
}

interface PageArmCapture {
  readonly adapter: AdapterInfo;
  readonly timestampsAvailable: boolean;
  readonly modelStatus: ModelAvailabilityStatus;
  readonly frames: readonly FrameIntervalSample[];
  readonly planWindows: readonly PlanWindow[];
  readonly gpuFrameP50Ms: number | null;
  readonly gpuFrameP95Ms: number | null;
}

function parseArgs(argv: readonly string[]): CliConfig {
  const map = new Map<string, string>();
  for (const raw of argv) {
    const stripped = raw.replace(/^--/, '');
    const eq = stripped.indexOf('=');
    if (eq >= 0) map.set(stripped.slice(0, eq), stripped.slice(eq + 1));
    else if (stripped.length > 0) map.set(stripped, '1');
  }
  const tierArg = map.get('tier') ?? 'all';
  const tiers: readonly ContentionTierId[] =
    tierArg === 'laptop' ? ['laptop'] : tierArg === 'hero' ? ['hero'] : ['laptop', 'hero'];
  const dimArg = map.get('capture-dim') ?? '256,512';
  const captureDims = dimArg
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v): v is 256 | 512 => v === 256 || v === 512);
  return {
    headless: resolveGpuScriptHeadless(map),
    channel: map.get('channel'),
    address: map.get('address') ?? '/r/amber-hollow?class=great&t=0.5',
    tiers,
    captureDims: captureDims.length > 0 ? captureDims : [256, 512],
    allowNoModel: map.has('allow-no-model'),
    outPath: map.get('out') ? resolve(REPO_ROOT, map.get('out') ?? '') : undefined,
  };
}

function gitShortSha(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=9', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}

function parseAdapterText(raw: string): AdapterInfo {
  const parts = raw.split('·').map((s) => s.trim());
  if (parts.length >= 2) {
    return {
      vendor: parts[0] ?? 'unknown',
      architecture: parts[1] ?? '',
      description: parts[2] ?? '',
    };
  }
  return { vendor: raw.trim() || 'unknown', architecture: '', description: raw.trim() };
}

async function installContentionProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    interface ProbeState {
      adapterInfo: { vendor: string; architecture: string; description: string } | null;
      firstFramePromise: Promise<number> | null;
      hists: Record<string, ProbeHistogram>;
      fatal: string;
    }
    const state: ProbeState = {
      adapterInfo: null,
      firstFramePromise: null,
      hists: {},
      fatal: '',
    };
    (globalThis as unknown as { __sidekickProbe?: ProbeState }).__sidekickProbe = state;
    let held: unknown;
    Object.defineProperty(globalThis, '__arcwardSkeleton', {
      configurable: true,
      get() {
        return held;
      },
      set(sk: {
        app?: {
          firstFrame?: Promise<number>;
          render?: {
            on(
              t: string,
              f: (m: {
                adapter?: { vendor: string; architecture: string; description: string };
                reason?: string;
              }) => void,
            ): void;
          };
          hub?: {
            addSink(s: {
              name: string;
              write(
                records: ReadonlyArray<{
                  readonly k?: string;
                  readonly n?: string;
                  readonly p50?: number;
                  readonly p95?: number;
                  readonly count?: number;
                }>,
              ): void;
            }): void;
          };
        };
      }) {
        held = sk;
        const app = sk?.app;
        if (!app) return;
        state.firstFramePromise = app.firstFrame ?? null;
        app.render?.on('ready', (m) => {
          if (m.adapter) state.adapterInfo = m.adapter;
        });
        app.render?.on('fatal', (m) => {
          state.fatal = m.reason ?? 'render fatal';
        });
        app.hub?.addSink({
          name: 'sidekick-gpu-contention',
          write(records) {
            if (!Array.isArray(records)) return;
            for (const r of records) {
              if (r.k === 'hist' && r.n && typeof r.p50 === 'number' && typeof r.p95 === 'number') {
                state.hists[r.n] = { count: r.count ?? 0, p50: r.p50, p95: r.p95 };
              }
            }
          },
        });
      },
    });
  });
}

async function runBrowserArm(
  page: Page,
  mode: ContentionArmMode,
  captureDim: number | null,
): Promise<PageArmCapture> {
  const raw = await page.evaluate(
    async ({ armMode, maxDim }: { armMode: ContentionArmMode; maxDim: number | null }) => {
      interface ProbeRef {
        adapterInfo: { vendor: string; architecture: string; description: string } | null;
        hists: Record<string, { count: number; p50: number; p95: number }>;
        fatal: string;
      }
      const probe = (globalThis as unknown as { __sidekickProbe?: ProbeRef }).__sidekickProbe;
      if (!probe) throw new Error('Missing __sidekickProbe');
      if (probe.fatal) throw new Error(`App boot fatal: ${probe.fatal}`);

      // Probe real browser Built-in AI Prompt API without synthetic delays.
      type LmApi = {
        availability?: () => Promise<string>;
        capabilities?: () => Promise<{ available?: string }>;
        create?: (opts?: Record<string, unknown>) => Promise<{
          prompt: (input: unknown) => Promise<string>;
          destroy?: () => void;
        }>;
      };
      const g = globalThis as unknown as {
        LanguageModel?: LmApi;
        ai?: { languageModel?: LmApi };
      };
      const lmApi = g.LanguageModel ?? g.ai?.languageModel;
      let modelStatus: ModelAvailabilityStatus = 'unavailable';
      if (lmApi) {
        try {
          const av = lmApi.availability
            ? await lmApi.availability()
            : (await lmApi.capabilities?.())?.available;
          if (av === 'available' || av === 'readily') modelStatus = 'available';
          else if (av === 'downloadable' || av === 'after-download') modelStatus = 'downloadable';
          else if (av === 'downloading') modelStatus = 'downloading';
        } catch {
          modelStatus = 'unavailable';
        }
      }

      const canvas = document.getElementById('game') as HTMLCanvasElement | null;
      if (!canvas) throw new Error('Missing #game canvas');

      async function captureCanvasWebp(
        dim: number,
      ): Promise<{ ms: number; bytes: number; blob: Blob }> {
        const t0 = performance.now();
        const scale = Math.min(1, dim / Math.max(1, canvas?.width ?? 1, canvas?.height ?? 1));
        const w = Math.max(1, Math.round((canvas?.width ?? dim) * scale));
        const h = Math.max(1, Math.round((canvas?.height ?? dim) * scale));
        const oc = new OffscreenCanvas(w, h);
        const ctx = oc.getContext('2d');
        if (!ctx || !canvas) throw new Error('2D OffscreenCanvas unavailable');
        ctx.drawImage(canvas, 0, 0, w, h);
        const blob = await oc.convertToBlob({ type: 'image/webp', quality: 0.82 });
        const dt = performance.now() - t0;
        return { ms: dt, bytes: blob.size, blob };
      }

      const frames: Array<{ atMs: number; intervalMs: number; gpuFrameMs: number | null }> = [];
      let active = true;
      let lastTs = -1;
      const startTime = performance.now();
      const rafLoop = (ts: number) => {
        if (!active) return;
        if (lastTs >= 0) {
          frames.push({
            atMs: ts - startTime,
            intervalMs: ts - lastTs,
            gpuFrameMs: probe.hists['gpu.frame']?.p50 ?? null,
          });
        }
        lastTs = ts;
        requestAnimationFrame(rafLoop);
      };
      requestAnimationFrame(rafLoop);

      const planWindows: PlanWindow[] = [];
      const BURST_COUNT = 5;
      const BURST_GAP_MS = 700;

      if (armMode === 'idle') {
        await new Promise((r) => setTimeout(r, 3800));
      } else {
        let session: { prompt: (input: unknown) => Promise<string>; destroy?: () => void } | null =
          null;
        if (
          (armMode === 'text-plan' || armMode === 'vision-plan') &&
          modelStatus === 'available' &&
          lmApi?.create
        ) {
          session = await lmApi.create({
            expectedInputs:
              armMode === 'vision-plan'
                ? [{ type: 'text' }, { type: 'image' }]
                : [{ type: 'text' }],
          });
        }
        try {
          for (let i = 0; i < BURST_COUNT; i += 1) {
            await new Promise((r) => setTimeout(r, BURST_GAP_MS));
            const winStart = performance.now() - startTime;
            let capMs: number | null = null;
            let capBytes: number | null = null;
            let capBlob: Blob | null = null;
            if ((armMode === 'capture-only' || armMode === 'vision-plan') && maxDim) {
              const cap = await captureCanvasWebp(maxDim);
              capMs = Math.round(cap.ms * 1000) / 1000;
              capBytes = cap.bytes;
              capBlob = cap.blob;
            }
            let tokens: number | null = null;
            if (session) {
              const reply = await session.prompt(
                capBlob
                  ? [
                      {
                        role: 'user',
                        content: [
                          { type: 'text', value: 'Next safe 1-sentence dig step?' },
                          { type: 'image', value: capBlob },
                        ],
                      },
                    ]
                  : 'Next safe 1-sentence dig step?',
              );
              tokens = Math.max(1, Math.ceil(String(reply).length / 4));
            }
            const winEnd = performance.now() - startTime;
            planWindows.push({
              startMs: winStart,
              endMs: winEnd,
              planMs: Math.round((winEnd - winStart) * 1000) / 1000,
              tokens,
              captureMs: capMs,
              captureBytes: capBytes,
            });
          }
          await new Promise((r) => setTimeout(r, 350));
        } finally {
          session?.destroy?.();
        }
      }

      active = false;
      const gpuHist = probe.hists['gpu.frame'];
      return {
        adapterInfo: probe.adapterInfo,
        timestampsAvailable: Boolean(gpuHist && gpuHist.count > 0),
        modelStatus,
        frames,
        planWindows,
        gpuFrameP50Ms: gpuHist ? Math.round(gpuHist.p50 * 1000) / 1000 : null,
        gpuFrameP95Ms: gpuHist ? Math.round(gpuHist.p95 * 1000) / 1000 : null,
      };
    },
    { armMode: mode, maxDim: captureDim },
  );

  return {
    adapter: raw.adapterInfo ?? parseAdapterText('unknown'),
    timestampsAvailable: raw.timestampsAvailable,
    modelStatus: raw.modelStatus,
    frames: raw.frames,
    planWindows: raw.planWindows,
    gpuFrameP50Ms: raw.gpuFrameP50Ms,
    gpuFrameP95Ms: raw.gpuFrameP95Ms,
  };
}

async function runCli(): Promise<void> {
  const cfg = parseArgs(process.argv.slice(2));
  const server = await startBenchServer(REPO_ROOT);
  const browser = await chromium.launch(
    browserLaunchOptions(cfg.headless, [], undefined, process.platform, cfg.channel),
  );

  const pairs: PairedContentionResult[] = [];
  let observedAdapter: AdapterInfo = { vendor: 'unknown', architecture: '', description: '' };
  let observedTimestamps = false;
  let observedModel: ModelAvailabilityStatus = 'unavailable';

  try {
    for (const tier of cfg.tiers) {
      const quality = tier === 'laptop' ? 'low' : 'high';
      const viewport =
        tier === 'laptop'
          ? { width: 1280, height: 720, deviceScaleFactor: 1 }
          : { width: 2560, height: 1440, deviceScaleFactor: 1 };
      const resolution = `${viewport.width}x${viewport.height}`;
      const page = await browser.newPage({
        viewport,
        deviceScaleFactor: viewport.deviceScaleFactor,
      });
      await installContentionProbe(page);
      const joinChar = cfg.address.includes('?') ? '&' : '?';
      const url = `${server.url}${cfg.address}${joinChar}q=${quality}&flags=sidekick,no-first-light,no-app-sector-link-landing,no-onboarding-overlay&telemetry=off`;
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        async () => {
          const p = (
            globalThis as {
              __sidekickProbe?: {
                firstFramePromise: Promise<number> | null;
                adapterInfo: unknown;
                fatal: string;
              };
            }
          ).__sidekickProbe;
          if (!p) return false;
          if (p.fatal) return true;
          if (!p.firstFramePromise || !p.adapterInfo) return false;
          await p.firstFramePromise;
          return true;
        },
        undefined,
        { timeout: 60_000 },
      );
      await page.waitForTimeout(5_500);

      const idleRaw = await runBrowserArm(page, 'idle', null);
      observedAdapter = idleRaw.adapter;
      observedTimestamps = idleRaw.timestampsAvailable;
      observedModel = idleRaw.modelStatus;

      if (isSoftwareAdapter(idleRaw.adapter)) {
        throw new Error(
          `Software GPU rejected for #4882 contention bench: ${JSON.stringify(idleRaw.adapter)}`,
        );
      }
      if (!cfg.allowNoModel && idleRaw.modelStatus !== 'available') {
        throw new Error(
          `On-device Prompt API model unavailable (${idleRaw.modelStatus}); rerun with Chrome Prompt API weights or pass --allow-no-model for capture-only GPU contention`,
        );
      }

      const idleArm: ContentionArmRun = {
        scene: cfg.address,
        tier,
        quality,
        resolution,
        mode: 'idle',
        captureDim: null,
        adapter: idleRaw.adapter,
        gpuTimestampsAvailable: idleRaw.timestampsAvailable,
        modelStatus: idleRaw.modelStatus,
        completedPlans: 0,
        frames: idleRaw.frames,
        planWindows: [],
        sessionGpuFrameP50Ms: idleRaw.gpuFrameP50Ms,
        sessionGpuFrameP95Ms: idleRaw.gpuFrameP95Ms,
      };

      const dimsToRun = tier === 'laptop' ? [256] : cfg.captureDims;
      for (const dim of dimsToRun) {
        const mode: ContentionArmMode =
          idleRaw.modelStatus === 'available' ? 'vision-plan' : 'capture-only';
        const activeRaw = await runBrowserArm(page, mode, dim);
        const activeArm: ContentionArmRun = {
          scene: cfg.address,
          tier,
          quality,
          resolution,
          mode,
          captureDim: dim,
          adapter: activeRaw.adapter,
          gpuTimestampsAvailable: activeRaw.timestampsAvailable,
          modelStatus: activeRaw.modelStatus,
          completedPlans: activeRaw.planWindows.length,
          frames: activeRaw.frames,
          planWindows: activeRaw.planWindows,
          sessionGpuFrameP50Ms: activeRaw.gpuFrameP50Ms,
          sessionGpuFrameP95Ms: activeRaw.gpuFrameP95Ms,
        };
        pairs.push(evaluateContentionPair(idleArm, activeArm, { requireModel: !cfg.allowNoModel }));
      }
      await page.close();
    }

    const recommendations = recommendSidekickDefaults(pairs);
    const notes: string[] = [];
    if (observedModel !== 'available') {
      notes.push(
        `On-device Prompt API (\`LanguageModel\`) reported \`${observedModel}\` in this Chromium session; capture-side GPU contention was measured on real WebGPU, while full Nano inference contention remains open (\`needs-gpu-check\`).`,
      );
    }
    notes.push('Mid-PC Windows/Linux hardware GPU report remains pending (`needs-gpu-check`).');

    const markdown = formatSidekickContentionMarkdown({
      commit: gitShortSha(),
      recordedAt: new Date().toISOString(),
      os: `${process.platform}-${process.arch}`,
      hostLabel: process.platform === 'darwin' ? 'Apple Silicon MacBook' : 'Desktop Host',
      browserVersion: `${cfg.channel ?? 'chromium'} ${browser.version()}`,
      adapter: observedAdapter,
      gpuTimestampsAvailable: observedTimestamps,
      modelStatus: observedModel,
      pairs,
      recommendations,
      unavailableNotes: notes,
    });

    if (cfg.outPath) {
      mkdirSync(dirname(cfg.outPath), { recursive: true });
      writeFileSync(cfg.outPath, markdown, 'utf8');
      process.stdout.write(`Wrote ${cfg.outPath}\n`);
    } else {
      process.stdout.write(markdown);
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    process.stderr.write(`${String(err)}\n`);
    process.exitCode = 1;
  });
}
