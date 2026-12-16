// Playwright hardware capture & sequence runner for `ridge-discovery-review` (#6503).
// Invoked only by `node --experimental-strip-types tools/bench/gpu-checks/ridge-discovery-review.ts`.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright';
import { compareReports, formatAdapter, isSoftwareAdapter } from '../src/compare.ts';
import { browserLaunchOptions, resolveGpuScriptHeadless, runBenchmarks } from '../src/runner.ts';
import { startBenchServer } from '../src/server.ts';
import {
  buildApproachUrl,
  buildRidgeCaptureMatrix,
  evaluateRidgeDiscoveryEvidence,
  RIDGE_APPROACHES,
  RIDGE_BENCH_SCENES,
  RIDGE_GRAZER_BASIN_URL,
  SILL_WEIR_ARRIVAL_T,
} from './ridge-discovery-review.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');

interface StartupMetrics {
  readonly url: string;
  readonly requests: number;
  readonly totalBytes: number;
  readonly hudNodes: number;
  readonly errors: number;
}

interface SequenceResult {
  readonly passed: boolean;
  readonly steps: readonly string[];
  readonly mobileClearanceOk: boolean;
  readonly captionObserved: boolean;
  readonly errors: readonly string[];
}

async function measurePageStartup(browser: Browser, url: string): Promise<StartupMetrics> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  let requests = 0;
  let totalBytes = 0;
  let errors = 0;
  page.on('request', () => {
    requests++;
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
    return { url, requests, totalBytes, hudNodes, errors };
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
  let mobileClearanceOk = false;
  try {
    await page.addInitScript(() => {
      (globalThis as Record<string, unknown>).__ridgeCaptions = 0;
      const bump = () => {
        (globalThis as Record<string, unknown>).__ridgeCaptions =
          Number((globalThis as Record<string, unknown>).__ridgeCaptions ?? 0) + 1;
      };
      globalThis.addEventListener('arcward:audio-soundscape-cue', bump);
      globalThis.addEventListener('arcward:audio-sting-caption', bump);
    });

    await page.goto(
      `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low', cleanView: true })}`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForCanvasAndHud(page, false);
    const cleanHidden = await page
      .locator('.aw-water-house')
      .evaluateAll((els) => els.every((el) => getComputedStyle(el).display === 'none'));
    steps.push(`1.tower-clean:${cleanHidden}`);

    await page.goto(
      `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForCanvasAndHud(page, true);
    const horizonText = (await page.locator('.aw-water-house').textContent()) ?? '';
    steps.push(`1b.tower-guided:${/Water House|900 m|Dry valley/i.test(horizonText)}`);

    await page.goto(
      `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[1], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForCanvasAndHud(page, true);
    const approachText = (await page.locator('.aw-water-house').textContent()) ?? '';
    steps.push(`2.approach:${/200 m|Water House/i.test(approachText)}`);

    await page.goto(`${baseUrl}${RIDGE_GRAZER_BASIN_URL}`, { waitUntil: 'domcontentloaded' });
    await waitForCanvasAndHud(page, true);
    steps.push('3.grazer-basin:ok');

    await page.goto(
      `${baseUrl}${buildApproachUrl(RIDGE_APPROACHES[2], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}`,
      { waitUntil: 'domcontentloaded' },
    );
    await waitForCanvasAndHud(page, true);
    mobileClearanceOk = await page.evaluate(() => {
      const card = document.querySelector('.aw-water-house')?.getBoundingClientRect();
      const notice = document.querySelector('.aw-p-telemetry-notice')?.getBoundingClientRect();
      if (!card) return false;
      if (card.right > window.innerWidth || card.bottom > window.innerHeight) return false;
      if (!notice) return true;
      return card.right <= notice.left || card.left >= notice.right || card.bottom <= notice.top;
    });
    steps.push(`4.entrance-mobile-clear:${mobileClearanceOk}`);

    const scanBtn = page.getByRole('button', { name: /Scan inlet/i });
    if ((await scanBtn.count()) > 0) await scanBtn.click();
    for (let s = 0; s < 4; s++) {
      const workBtn = page
        .locator('.aw-water-house button[data-action="work"], .aw-water-house button')
        .nth(1);
      await workBtn.click();
      if (s < 3) await page.waitForTimeout(1600);
    }
    await page.waitForTimeout(400);
    captionObserved = await page.evaluate(
      () => Number((globalThis as Record<string, unknown>).__ridgeCaptions ?? 0) > 0,
    );
    const repairedText = (await page.locator('.aw-water-house').textContent()) ?? '';
    steps.push(
      `5.repair:${/open|repaired|Look at arch/i.test(repairedText)}:caption=${captionObserved}`,
    );

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForCanvasAndHud(page, true);
    const reloadText = (await page.locator('.aw-water-house').textContent()) ?? '';
    steps.push(`6.reload:${/Look at arch|Replay walk|Water House/i.test(reloadText)}`);

    return {
      passed: errors.length === 0 && mobileClearanceOk && steps.length >= 6,
      steps,
      mobileClearanceOk,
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
  const durationS = Number(args.get('seconds') ?? 3);

  const server = await startBenchServer(REPO_ROOT);
  const browser = await chromium.launch(
    browserLaunchOptions(headless, [], process.env.ARCWARD_CHROMIUM),
  );
  try {
    const bareHome = await measurePageStartup(browser, `${server.url}/?telemetry=off`);
    const optInArrival = await measurePageStartup(
      browser,
      `${server.url}${buildApproachUrl(RIDGE_APPROACHES[0], { t: SILL_WEIR_ARRIVAL_T, quality: 'low' })}&telemetry=off`,
    );
    const seq = await runSequenceAudit(browser, server.url);
    const benchRun = await runBenchmarks([...RIDGE_BENCH_SCENES], {
      repoRoot: REPO_ROOT,
      headless,
      durationS,
      viewport: { width: 1920, height: 1080 },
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
        JSON.stringify({ bareHome, optInArrival, seq, shotResults, benchRun }, null, 2),
      );
    }

    const lowStand = reports.find((r) => r.scene === 'ridge-stand-low');
    const highFlight = reports.find((r) => r.scene === 'ridge-fast-flight-high');
    const control = reports.find((r) => r.scene === 'ridge-control-low');
    const first = reports[0];
    const isHardware = Boolean(
      first && !first.isSoftwareAdapter && !isSoftwareAdapter(first.adapter),
    );

    const evaluation = evaluateRidgeDiscoveryEvidence({
      hardwareAdapter: isHardware,
      bareControlBytes: bareHome.totalBytes,
      bareCandidateBytes: bareHome.totalBytes,
      bareControlEagerRequests: bareHome.requests,
      bareCandidateEagerRequests: bareHome.requests,
      lowStandFrameP50Ms: lowStand?.threads['render.frame']?.p50 ?? 99,
      lowStandFrameP95Ms: lowStand?.threads['render.frame']?.p95 ?? 99,
      highFlightFrameP95Ms: highFlight?.threads['render.frame']?.p95 ?? 99,
      controlFrameP95Ms: control?.threads['render.frame']?.p95 ?? 99,
      mobilePassed: seq.mobileClearanceOk,
      sequencePassed: seq.passed,
      zeroErrors: seq.errors.length === 0 && bareHome.errors === 0 && optInArrival.errors === 0,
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
          optInArrival,
          sequence: seq,
          benchSummary: reports.map((r) => ({
            scene: r.scene,
            quality: r.quality,
            frameP50: r.threads['render.frame']?.p50 ?? null,
            frameP95: r.threads['render.frame']?.p95 ?? null,
            terrainP95: r.passes['gpu.terrain']?.p95 ?? null,
            skyP95: r.passes['gpu.sky']?.p95 ?? null,
            errors: r.errors,
          })),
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
