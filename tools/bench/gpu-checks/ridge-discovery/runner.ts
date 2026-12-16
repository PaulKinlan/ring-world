// Playwright hardware capture & sequence runner for `ridge-discovery-review` (#6503).
// Lives inside `tools/bench/gpu-checks/ridge-discovery/` so `discoverGpuCheckFiles` does not expose a helper as a task ID.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright';
import { compareReports, formatAdapter, isSoftwareAdapter } from '../../src/compare.ts';
import { browserLaunchOptions, resolveGpuScriptHeadless, runBenchmarks } from '../../src/runner.ts';
import type { SceneReport } from '../../src/types.ts';
import { startWebDistServer } from './dist-server.ts';
import {
  buildApproachUrl,
  buildRidgeCaptureMatrix,
  evaluateRidgeDiscoveryEvidence,
  RIDGE_APPROACHES,
  RIDGE_BENCH_SCENES,
  RIDGE_CONTROL_URL,
  RIDGE_GRAZER_BASIN_URL,
  SILL_WEIR_ARRIVAL_T,
} from './spec.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../..');

interface StartupMetrics {
  readonly url: string;
  readonly requests: number;
  readonly totalBytes: number;
  readonly waterHouseRequests: number;
  readonly hudNodes: number;
  readonly errors: number;
}

interface SequenceResult {
  readonly passed: boolean;
  readonly steps: readonly string[];
  readonly landscapeClearanceOk: boolean;
  readonly mobilePortraitTelemetryOffOk: boolean;
  readonly mobilePortraitDefaultOk: boolean;
  readonly mobilePortraitOk: boolean;
  readonly captionObserved: boolean;
  readonly errors: readonly string[];
}

function readSceneCount(counts: Readonly<Record<string, number>>, metric: string): number | null {
  if (typeof counts[metric] === 'number' && Number.isFinite(counts[metric])) {
    return counts[metric];
  }
  const suffix = `:${metric}`;
  for (const [k, v] of Object.entries(counts)) {
    if (k.endsWith(suffix) && typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

function summarizeScene(r: SceneReport) {
  const gpuFrame = r.threads['gpu.frame'] ?? r.hists['render:gpu.frame'];
  return {
    scene: r.scene,
    quality: r.quality,
    frameP50: r.threads['render.frame']?.p50 ?? null,
    frameP95: r.threads['render.frame']?.p95 ?? null,
    gpuFrameP50: gpuFrame?.p50 ?? null,
    gpuFrameP95: gpuFrame?.p95 ?? null,
    gpuSumP95Ms: r.gpuSumP95Ms ?? null,
    terrainP95: r.passes['gpu.terrain']?.p95 ?? null,
    skyP95: r.passes['gpu.atmosphere-hifi']?.p95 ?? null,
    draws: readSceneCount(r.counts, 'render.draws'),
    terrainDrawn: readSceneCount(r.counts, 'render.terrain.drawn'),
    gpuMemBytes: readSceneCount(r.counts, 'mem.gpu.est'),
    memTerrainBytes: readSceneCount(r.counts, 'mem.terrain'),
    memTreesBytes: readSceneCount(r.counts, 'mem.trees'),
    errors: r.errors,
  };
}

async function measurePageStartup(browser: Browser, url: string): Promise<StartupMetrics> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  let requests = 0;
  let totalBytes = 0;
  let waterHouseRequests = 0;
  let errors = 0;
  page.on('request', (req) => {
    requests++;
    if (/water-house|ring-repairs/i.test(req.url())) waterHouseRequests++;
  });
  page.on('response', async (res) => {
    try {
      const cl = Number(res.headers()['content-length'] ?? '0');
      if (cl > 0) totalBytes += cl;
      else {
        const body = await res.body();
        totalBytes += body.byteLength;
      }
    } catch {
      // ignore closed/streaming body
    }
  });
  page.on('pageerror', () => {
    errors++;
  });
  page.on('console', (m) => {
    if (m.type() === 'error') errors++;
  });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForSelector('canvas', { timeout: 20_000 });
    await page.waitForTimeout(1500);
    const hudNodes = await page.locator('.aw-water-house').count();
    return { url, requests, totalBytes, waterHouseRequests, hudNodes, errors };
  } finally {
    await ctx.close();
  }
}

async function waitForCanvasAndHud(page: Page, expectHud: boolean): Promise<void> {
  await page.waitForSelector('canvas', { timeout: 20_000 });
  if (expectHud) {
    await page.waitForSelector('.aw-water-house', { timeout: 20_000 });
  }
}

async function checkCardViewportClearance(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const card = document.querySelector('.aw-water-house')?.getBoundingClientRect();
    const notice = document.querySelector('.aw-p-telemetry-notice')?.getBoundingClientRect();
    if (!card || card.width <= 0 || card.height <= 0) return false;
    if (card.left < 0 || card.top < 0) return false;
    if (card.right > window.innerWidth || card.bottom > window.innerHeight) return false;
    if (!notice || notice.width <= 0 || notice.height <= 0) return true;
    return (
      card.right <= notice.left ||
      card.left >= notice.right ||
      card.bottom <= notice.top ||
      card.top >= notice.bottom
    );
  });
}

async function checkFirstVisitPortraitClearance(
  browser: Browser,
  doorUrlNoTelemetryFlag: string,
): Promise<boolean> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    await page.goto(doorUrlNoTelemetryFlag, { waitUntil: 'domcontentloaded' });
    await waitForCanvasAndHud(page, true);
    await page.waitForTimeout(300);
    return await checkCardViewportClearance(page);
  } finally {
    await ctx.close();
  }
}

async function runSequenceAudit(browser: Browser, baseUrl: string): Promise<SequenceResult> {
  const ctx = await browser.newContext({ viewport: { width: 768, height: 432 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  const steps: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  let captionObserved = false;
  let landscapeClearanceOk = false;
  let mobilePortraitTelemetryOffOk = false;
  let mobilePortraitDefaultOk = false;
  try {
    await page.addInitScript(() => {
      (globalThis as Record<string, unknown>).__ridgeCaptions = 0;
      const bump = () => {
        (globalThis as Record<string, unknown>).__ridgeCaptions =
          Number((globalThis as Record<string, unknown>).__ridgeCaptions ?? 0) + 1;
      };
      document.addEventListener('arcward:audio-soundscape-cue', bump);
      document.addEventListener('arcward:audio-sting-caption', bump);
    });

    // 1. Prompts hidden via Clean View hotkey (`KeyH`) first, then guided guidance on ridge horizon
    await page.goto(
      `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}&telemetry=off`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForCanvasAndHud(page, true);
    await page.keyboard.press('KeyH');
    await page.waitForTimeout(150);
    const cleanHidden = await page
      .locator('.aw-water-house')
      .evaluateAll((els) => els.every((el) => getComputedStyle(el).display === 'none'));
    steps.push(`1.tower-clean:${cleanHidden}`);

    await page.keyboard.press('KeyH');
    await page.waitForTimeout(150);
    const horizonText = (await page.locator('.aw-water-house').textContent()) ?? '';
    const towerGuidedOk = /Water House|900 m|Dry valley/i.test(horizonText);
    steps.push(`1b.tower-guided:${towerGuidedOk}`);

    // 2. Mid-channel approach (+200 m) & 3. Grazer basin (+120 m)
    await page.goto(
      `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[1], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}&telemetry=off`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForCanvasAndHud(page, true);
    const approachText = (await page.locator('.aw-water-house').textContent()) ?? '';
    const approachOk = /200 m|Water House/i.test(approachText);
    steps.push(`2.approach:${approachOk}`);

    await page.goto(`${baseUrl}${RIDGE_GRAZER_BASIN_URL}&telemetry=off`, {
      waitUntil: 'domcontentloaded',
    });
    await waitForCanvasAndHud(page, true);
    const grazerOk = ((await page.locator('.aw-water-house').textContent()) ?? '').length > 0;
    steps.push(`3.grazer-basin:${grazerOk}`);

    // 4. Doorway threshold (+4.6 m) at 768x432 AND 390x844 portrait (with & without telemetry=off)
    const doorRawUrl = `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[2], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}`;
    await page.goto(`${doorRawUrl}&telemetry=off`, { waitUntil: 'domcontentloaded' });
    await waitForCanvasAndHud(page, true);
    landscapeClearanceOk = await checkCardViewportClearance(page);
    steps.push(`4a.entrance-768x432:${landscapeClearanceOk}`);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    mobilePortraitTelemetryOffOk = await checkCardViewportClearance(page);
    steps.push(`4b.entrance-390x844-telemetry-off:${mobilePortraitTelemetryOffOk}`);
    await page.setViewportSize({ width: 768, height: 432 });

    mobilePortraitDefaultOk = await checkFirstVisitPortraitClearance(browser, doorRawUrl);
    steps.push(`4c.entrance-390x844-first-visit:${mobilePortraitDefaultOk}`);

    // 5. Scan inlet + 4 repair steps using exact `button[data-action="wh-work"]` + caption check
    const scanBtn = page.locator('.aw-water-house button[data-action="wh-scan"]');
    if ((await scanBtn.count()) > 0) await scanBtn.click();
    const workBtn = page.locator('.aw-water-house button[data-action="wh-work"]');
    for (let s = 0; s < 4; s++) {
      await workBtn.click();
      if (s < 3) await page.waitForTimeout(1600);
    }
    await page.waitForTimeout(400);
    captionObserved = await page.evaluate(
      () => Number((globalThis as Record<string, unknown>).__ridgeCaptions ?? 0) > 0,
    );
    const replayAfterRepair = await page
      .locator('.aw-water-house [data-action="wh-replay"]')
      .isVisible();
    const repairedText = (await page.locator('.aw-water-house').textContent()) ?? '';
    const repairOk =
      replayAfterRepair && /Inlet open|Look at arch|Replay approach/i.test(repairedText);
    steps.push(`5.repair:${repairOk}:caption=${captionObserved}`);

    // 6. Return after reload -> strict post-repair assertion (Replay approach + Look at arch visible)
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForCanvasAndHud(page, true);
    const replayVisible = await page
      .locator('.aw-water-house [data-action="wh-replay"]')
      .isVisible();
    const lookArchVisible = await page
      .locator('.aw-water-house button[data-action="wh-look-arch"]')
      .isVisible();
    const reloadOk = replayVisible && lookArchVisible;
    steps.push(`6.reload:${reloadOk}`);

    const mobilePortraitOk = mobilePortraitTelemetryOffOk && mobilePortraitDefaultOk;
    const allStepsPassed =
      cleanHidden &&
      towerGuidedOk &&
      approachOk &&
      grazerOk &&
      landscapeClearanceOk &&
      mobilePortraitOk &&
      repairOk &&
      captionObserved &&
      reloadOk;

    return {
      passed: errors.length === 0 && allStepsPassed,
      steps,
      landscapeClearanceOk,
      mobilePortraitTelemetryOffOk,
      mobilePortraitDefaultOk,
      mobilePortraitOk,
      captionObserved,
      errors,
    };
  } finally {
    await ctx.close();
  }
}

export async function runRidgeDiscoveryReviewCli(argv: readonly string[]): Promise<void> {
  const args = new Map(
    argv.map((a) => {
      const [k, v] = a.replace(/^--/, '').split('=');
      return [k ?? '', v ?? '1'] as const;
    }),
  );
  const headless = resolveGpuScriptHeadless(args);
  const outArg = args.get('out');
  const outDir = outArg ? resolve(outArg) : null;
  const controlOrigin = args.get('control-url');
  const durationS = Number(args.get('seconds') ?? 3);

  const server = await startWebDistServer(REPO_ROOT);
  const browser = await chromium.launch(
    browserLaunchOptions(headless, [], process.env.ARCWARD_CHROMIUM),
  );
  try {
    const bareHome = await measurePageStartup(browser, `${server.url}/?telemetry=off`);
    const bareControl = controlOrigin
      ? await measurePageStartup(browser, `${controlOrigin.replace(/\/$/, '')}/?telemetry=off`)
      : await measurePageStartup(browser, `${server.url}${RIDGE_CONTROL_URL}&telemetry=off`);
    const optInArrival = await measurePageStartup(
      browser,
      `${server.url}${buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}&telemetry=off`,
    );
    const seq = await runSequenceAudit(browser, server.url);
    const benchRun = await runBenchmarks([...RIDGE_BENCH_SCENES], {
      repoRoot: REPO_ROOT,
      headless,
      durationS,
      log: (line) => console.error(`[ridge-bench] ${line}`),
    });
    const reports = benchRun.scenes;

    if (outDir) {
      await mkdir(outDir, { recursive: true });
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      const shotResults: { name: string; kind: string; hudNodes: number; errors: number }[] = [];
      try {
        for (const shot of buildRidgeCaptureMatrix()) {
          let shotErrors = 0;
          const onErr = () => {
            shotErrors++;
          };
          page.on('pageerror', onErr);
          await page.setViewportSize(shot.viewport);
          await page.goto(`${server.url}${shot.address}&telemetry=off`, {
            waitUntil: 'domcontentloaded',
          });
          await page.waitForSelector('canvas', { timeout: 20_000 });
          await page.waitForTimeout(1000);
          const hudNodes = await page.locator('.aw-water-house').count();
          await page.screenshot({ path: join(outDir, `${shot.name}.png`) });
          page.off('pageerror', onErr);
          shotResults.push({ name: shot.name, kind: shot.kind, hudNodes, errors: shotErrors });
        }
      } finally {
        await ctx.close();
      }
      await writeFile(
        join(outDir, 'summary.json'),
        JSON.stringify(
          { bareHome, bareControl, optInArrival, seq, shotResults, benchRun },
          null,
          2,
        ),
      );
    }

    const lowStand = reports.find((r) => r.scene === 'ridge-stand-low');
    const highFlight = reports.find((r) => r.scene === 'ridge-fast-flight-high');
    const control = reports.find((r) => r.scene === 'ridge-control-low');
    const mobile = reports.find((r) => r.scene === 'ridge-mobile-low');
    const first = reports[0];
    const isHardware = Boolean(
      first && !first.isSoftwareAdapter && !isSoftwareAdapter(first.adapter),
    );

    const evaluation = evaluateRidgeDiscoveryEvidence({
      hardwareAdapter: isHardware,
      bareZeroWaterHouseRequests: bareHome.hudNodes === 0 && bareHome.waterHouseRequests === 0,
      bareControlBytes: controlOrigin ? bareControl.totalBytes : null,
      bareCandidateBytes: bareHome.totalBytes,
      bareControlEagerRequests: controlOrigin ? bareControl.requests : null,
      bareCandidateEagerRequests: bareHome.requests,
      lowStandFrameP50Ms: lowStand?.threads['render.frame']?.p50 ?? 99,
      lowStandFrameP95Ms: lowStand?.threads['render.frame']?.p95 ?? 99,
      highFlightFrameP95Ms: highFlight?.threads['render.frame']?.p95 ?? 99,
      controlFrameP95Ms: control?.threads['render.frame']?.p95 ?? 99,
      mobilePassed:
        seq.mobilePortraitOk &&
        seq.landscapeClearanceOk &&
        Boolean(mobile && mobile.errors.length === 0),
      sequencePassed: seq.passed,
      zeroErrors:
        seq.errors.length === 0 &&
        bareHome.errors === 0 &&
        bareControl.errors === 0 &&
        optInArrival.errors === 0,
      humanTrialsTotal: 0,
      humanRecognizedWithin10s: 0,
      humanUnderstoodChange: 0,
    });

    console.log(
      JSON.stringify(
        {
          adapter: first ? formatAdapter(first.adapter) : 'unknown',
          isHardware,
          bareHome,
          bareControl,
          optInArrival,
          sequence: seq,
          benchSummary: reports.map(summarizeScene),
          evaluation,
          compareReady: typeof compareReports === 'function',
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    await server.close();
  }
}
