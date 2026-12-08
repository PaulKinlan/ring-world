// GPU checks for render-taa (docs/tasks/render-taa.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Runs workbench/resolve.html in Chromium and prints a
// Markdown report for the pull request and the log.
//
//   pnpm bench --gpu-check render-taa
//   node tools/bench/gpu-checks/render-taa.ts
//
// Options:
//   --headless        headless Chromium (the default on macOS; never steals focus)
//   --headed          a visible window on the real GPU
//   --seconds=N       length of the walk capture and of the resolution trace (default 10)
//   --out=DIR         where screenshots and the capture go
//                     (default: docs/log/gpu/YYYY-MM-DD-render-taa)
//   --no-shots        skip the screenshots and the capture
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
//
// Checks (from docs/tasks/render-taa.md):
//   1. Resolve pass GPU time at output resolution: laptop tier 0.4 ms at 1920x1080,
//      hero tier 0.35 ms at 2560x1440, at both ends of each tier's internal resolution.
//   2. A 10 s walk capture for ghosting and shimmer, anti-aliased beside a plain upscale.
//   3. The internal resolution trace while walking, with dynamic resolution holding a
//      GPU budget the scene does not fit at full resolution.
//   4. A 10 s walk capture over `ref-first-light` with `?flags=taa,render-hifi` via the real
//      `@arcward/web` workers, checking integrated `gpu.resolve` timing and errors.
import { mkdir, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright';
import { createServer } from 'vite';
import refFirstLight from '../scenes/ref-first-light.ts';
import {
  assertHealthySceneReport,
  buildRunnerUrl,
  resolveGpuScriptHeadless,
  standaloneBrowserLaunchOptions,
} from '../src/runner.ts';
import { startBenchServer } from '../src/server.ts';
import type { BenchScene, SceneReport } from '../src/types.ts';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const seconds = Math.max(2, Number(args.get('seconds') ?? 10));
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-taa`,
);
const outDir = args.has('no-shots') ? '' : (args.get('out') ?? defaultOutDir);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface Summary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}
interface WbStats {
  ready: boolean;
  fatal: string;
  adapter: string;
  timestamps: boolean;
  frames: number;
  fps: number;
  outputWidth: number;
  outputHeight: number;
  internalWidth: number;
  internalHeight: number;
  scale: number;
  gpu: { resolve: Summary; scene: Summary };
  dynres: {
    on: boolean;
    budgetMs: number;
    steps: [number, number];
    usesGpuTime: boolean;
    trace: [number, number][];
  };
  errors: string[];
}
interface WbHandle {
  stats(): WbStats;
  set(opts: Record<string, unknown>): void;
}

/** One measurement of the resolve pass: a tier's output size at one internal scale. */
interface Config {
  tier: 'laptop' | 'hero';
  width: number;
  height: number;
  scale: number;
  budgetMs: number;
}

const CONFIGS: readonly Config[] = [
  { tier: 'laptop', width: 1920, height: 1080, scale: 0.6, budgetMs: 0.4 },
  { tier: 'laptop', width: 1920, height: 1080, scale: 0.75, budgetMs: 0.4 },
  { tier: 'hero', width: 2560, height: 1440, scale: 0.75, budgetMs: 0.35 },
  { tier: 'hero', width: 2560, height: 1440, scale: 1, budgetMs: 0.35 },
];

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'warn',
  server: {
    port: 0,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? 'http://localhost:5173/';
const url = (query: string): string => `${base}workbench/resolve.html?hud=0&${query}`;

const out: string[] = [];
const log = (s: string): void => {
  out.push(s);
  console.error(s);
};

const pageErrors = new WeakMap<Page, string[]>();

const state = async (page: Page): Promise<WbStats> => {
  const s = await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stats());
  const errs = [...(pageErrors.get(page) ?? []), ...s.errors];
  if (errs.length > 0) {
    throw new Error(`resolve workbench reported errors: ${errs.join('; ')}`);
  }
  return s;
};
const set = (page: Page, opts: Record<string, unknown>): Promise<void> =>
  page.evaluate((o) => (globalThis as unknown as { __wb: WbHandle }).__wb.set(o), opts);

async function open(browser: Browser, query: string, video?: string): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    ...(video ? { recordVideo: { dir: video, size: { width: 1920, height: 1080 } } } : {}),
  });
  const page = await context.newPage();
  const errs: string[] = [];
  pageErrors.set(page, errs);
  page.on('pageerror', (err) => {
    errs.push(`[pageerror] ${err.message}`);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[page]', m.text());
  });
  await page.goto(url(query));
  await page.waitForFunction(
    () => {
      const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
      return !!st && (st.ready || st.fatal !== '');
    },
    undefined,
    { timeout: 30_000 },
  );
  const s = await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stats());
  if (s.fatal) throw new Error(`resolve workbench failed: ${s.fatal}`);
  if (errs.length > 0 || s.errors.length > 0) {
    throw new Error(`resolve workbench reported errors: ${[...errs, ...s.errors].join('; ')}`);
  }
  return page;
}

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);
let failed = false;

try {
  let page = await open(browser, 'mode=taa&move=walk&w=1920&h=1080');
  const first = await state(page);
  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-taa GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless)' : ''}`);
  log(`- Adapter: ${gpuInfo || first.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log(
    '- Scene: the workbench test scene (`packages/render/workbench/resolve.html`), walking camera',
  );
  log('');

  // 1. Resolve pass GPU time at each tier's output size.
  log('### Resolve pass GPU time');
  log('');
  if (!first.timestamps) {
    log('No `gpu.*` times: this adapter does not expose `timestamp-query`.');
    log('');
    failed = true;
  } else {
    log(
      '| Histogram | tier | output | internal | samples | p50 ms | p95 ms | max ms | budget ms | |',
    );
    log('| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
    let size = '1920x1080';
    for (const c of CONFIGS) {
      const want = `${c.width}x${c.height}`;
      if (want !== size) {
        await page.context().close();
        page = await open(browser, `mode=taa&move=walk&w=${c.width}&h=${c.height}`);
        size = want;
      }
      await set(page, { mode: 'taa', move: 'walk', tier: c.tier, dynres: false, scale: c.scale });
      await page.waitForTimeout(1500);
      // Clear the samples taken while the targets were being made, then measure.
      await set(page, { scale: c.scale });
      await page.waitForFunction(
        () => (globalThis as unknown as { __wb: WbHandle }).__wb.stats().gpu.resolve.count >= 60,
        undefined,
        { timeout: 30_000 },
      );
      const s = await state(page);
      const r = s.gpu.resolve;
      // Over budget is reported, not failed: the runner keeps no report from a script
      // that exits non-zero, and the number is the thing to see.
      const ok = r.p50 <= c.budgetMs;
      log(
        `| gpu.resolve | ${c.tier} | ${s.outputWidth}x${s.outputHeight} | ${s.internalWidth}x${s.internalHeight} (${Math.round(s.scale * 100)}%) | ${r.count} | ${r.p50.toFixed(3)} | ${r.p95.toFixed(3)} | ${r.max.toFixed(3)} | ${c.budgetMs.toFixed(2)} | ${ok ? 'within' : '**OVER**'} |`,
      );
    }
    log('');
    log(
      'Times are from timestamp queries on the resolve render pass alone, one frame in four. Chrome rounds timestamps to 0.1 ms unless WebGPU developer features are on, so the percentiles step in tenths.',
    );
    log('');
  }
  await page.context().close();

  // 3. Internal resolution trace while walking. The test scene is cheap, so the budget
  // is set to what the scene and resolve cost at 85% of the hero tier's full resolution:
  // dynamic resolution has to come down from 100% and then hold.
  log(`### Internal resolution while walking (${seconds} s, hero tier, 2560x1440)`);
  log('');
  page = await open(browser, 'mode=taa&move=walk&tier=hero&scale=1&w=2560&h=1440');
  if (first.timestamps) {
    await page.waitForFunction(
      () => (globalThis as unknown as { __wb: WbHandle }).__wb.stats().gpu.scene.count >= 40,
      undefined,
      { timeout: 30_000 },
    );
    const full = await state(page);
    const atFull = full.gpu.scene.p50 + full.gpu.resolve.p50;
    const budget = Math.max(0.2, atFull * 0.85 * 0.85);
    await set(page, { dynres: true, budgetMs: budget, restart: true });
    const f0 = (await state(page)).frames;
    await page.waitForTimeout(seconds * 1000);
    const s = await state(page);
    const steps = s.dynres.trace.map(
      ([f, sc]) => `${Math.round(sc * 100)}% at frame ${Math.max(f - f0, 0)}`,
    );
    let reversals = 0;
    for (let i = 2; i < s.dynres.trace.length; i++) {
      const a =
        (s.dynres.trace[i - 1] as [number, number])[1] -
        (s.dynres.trace[i - 2] as [number, number])[1];
      const b =
        (s.dynres.trace[i] as [number, number])[1] - (s.dynres.trace[i - 1] as [number, number])[1];
      if (Math.sign(a) !== Math.sign(b)) reversals++;
    }
    const firstStepGap =
      s.dynres.trace.length >= 2
        ? (s.dynres.trace[1] as [number, number])[0] - (s.dynres.trace[0] as [number, number])[0]
        : Number.POSITIVE_INFINITY;
    let minGap = Number.POSITIVE_INFINITY;
    for (let i = 2; i < s.dynres.trace.length; i++) {
      minGap = Math.min(
        minGap,
        (s.dynres.trace[i] as [number, number])[0] - (s.dynres.trace[i - 1] as [number, number])[0],
      );
    }
    log(
      `- Scene and resolve at 100%: ${atFull.toFixed(2)} ms p50. Budget set to ${budget.toFixed(2)} ms.`,
    );
    log(`- Trace: ${steps.join(', ')}.`);
    log(
      `- ${s.frames - f0} frames at ${s.fps.toFixed(0)} fps; ${s.dynres.steps[0]} steps down, ${s.dynres.steps[1]} up; changes of direction: ${reversals}; fewest frames between steps: ${Number.isFinite(minGap) ? minGap : 'n/a'} (limit 30).`,
    );
    log(
      `- Settled at ${Math.round(s.scale * 100)}% (${s.internalWidth}x${s.internalHeight}): scene and resolve ${(s.gpu.scene.p50 + s.gpu.resolve.p50).toFixed(2)} ms p50.`,
    );
    if (reversals > 0 || firstStepGap < 29 || (Number.isFinite(minGap) && minGap < 30)) {
      failed = true;
    }
  } else {
    log('- Not measured: no `timestamp-query`.');
  }
  log('');
  await page.context().close();

  // 2. Screenshots and the walk capture.
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    log('### Screenshots and walk capture');
    log('');
    page = await open(browser, 'mode=split&move=walk&tier=laptop&scale=0.6&w=1920&h=1080');
    const shots: [string, Record<string, unknown>, string][] = [
      [
        'split-walk-60',
        { mode: 'split', move: 'walk', scale: 0.6, zoom: 1 },
        'walking, 60% internal: anti-aliased left, plain upscale right',
      ],
      [
        'split-walk-60-zoom4',
        { mode: 'split', move: 'walk', scale: 0.6, zoom: 4 },
        'the same, middle of the picture magnified 4x',
      ],
      [
        'split-still-60-zoom4',
        { mode: 'split', move: 'still', scale: 0.6, zoom: 4, restart: true },
        'still camera, 60% internal, 4x',
      ],
      [
        'taa-walk-75',
        { mode: 'taa', move: 'walk', scale: 0.75, zoom: 1, restart: true },
        'walking, 75% internal, anti-aliased',
      ],
      [
        'reference-walk',
        { mode: 'reference', move: 'walk', zoom: 1, restart: true },
        'reference: 36 samples per pixel',
      ],
    ];
    for (const [name, opts, caption] of shots) {
      await set(page, { paused: false, ...opts });
      await page.waitForTimeout(1200);
      await set(page, { paused: true });
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(outDir, `${name}.png`), type: 'png' });
      log(`- \`${name}.png\`: ${caption}`);
    }
    await state(page);
    await page.context().close();

    const videoPage = await open(
      browser,
      'mode=split&move=walk&tier=laptop&scale=0.6&w=1920&h=1080',
      outDir,
    );
    await videoPage.waitForTimeout(seconds * 1000);
    const errs = (await state(videoPage)).errors;
    const video = videoPage.video();
    await videoPage.context().close();
    if (video) {
      await rename(await video.path(), join(outDir, 'walk-split-60.webm'));
      log(
        `- \`walk-split-60.webm\`: ${seconds} s walk, 60% internal: anti-aliased left, plain upscale right`,
      );
    }
    log('');
    log(`- Errors reported: ${errs.length ? errs.join('; ') : 'none'}`);
    log('');
  }

  // 4. Integrated `ref-first-light` 10 s walk (`?flags=taa,render-hifi`).
  const repoRoot = resolve(fileURLToPath(import.meta.url), '../../../..');
  const refServer = await startBenchServer(repoRoot);
  try {
    const refWalkScene: BenchScene = {
      id: 'ref-first-light-walk',
      description: 'Slow 10 s walk over ref-first-light with ?flags=taa,render-hifi.',
      address: refFirstLight.address,
      quality: 'low',
      durationS: seconds,
      flags: ['taa', 'render-hifi'],
      keyframes: [
        { atS: 0, pos: { ts0: 34_089_392, s: 0, u: -2_688_000, h: 46.28 }, look: [0, 0.157] },
        {
          atS: seconds * 0.5,
          pos: { ts0: 34_089_392, s: 5, u: -2_687_997, h: 46.28 },
          look: [0.14, 0.13],
        },
        {
          atS: seconds,
          pos: { ts0: 34_089_392, s: 10, u: -2_688_000, h: 46.28 },
          look: [-0.08, 0.157],
        },
      ],
    };
    const vp = { width: 1920, height: 1080 };
    const refCtx = await browser.newContext({
      viewport: vp,
      deviceScaleFactor: 1,
      ...(outDir ? { recordVideo: { dir: outDir, size: vp } } : {}),
    });
    const refPage = await refCtx.newPage();
    const refPageErrors: string[] = [];
    refPage.on('pageerror', (e) => refPageErrors.push(e.message));
    await refPage.addInitScript((cfg: BenchScene) => {
      (globalThis as { __arcwardBenchConfig?: BenchScene }).__arcwardBenchConfig = cfg;
    }, refWalkScene);
    const targetUrl = buildRunnerUrl(refServer.url, refWalkScene, { durationS: seconds });
    await refPage.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await refPage.waitForFunction(
      () => Boolean((globalThis as { __arcwardBench?: unknown }).__arcwardBench),
      undefined,
      { timeout: 30_000 },
    );
    const refReport = await refPage.evaluate(async () => {
      const api = (globalThis as { __arcwardBench?: { promise: Promise<SceneReport> } })
        .__arcwardBench;
      if (!api) throw new Error('window.__arcwardBench was not initialised');
      return api.promise;
    });
    if (refPageErrors.length > 0) {
      refReport.errors.push(...refPageErrors.map((e) => `[pageerror] ${e}`));
    }
    if (outDir) {
      await refPage.screenshot({ path: join(outDir, 'ref-first-light-taa.png'), type: 'png' });
    }
    const refVideo = refPage.video();
    await refPage.close();
    const refVideoPath = refVideo ? await refVideo.path() : null;
    await refCtx.close();
    assertHealthySceneReport(refReport, { label: 'ref-first-light-walk' });
    if (refVideoPath && outDir) {
      await rename(refVideoPath, join(outDir, 'ref-first-light-walk.webm'));
    }

    log(`### Integrated ref-first-light walk (${seconds} s, laptop tier, ?flags=taa,render-hifi)`);
    log('');
    log(
      `- Adapter: ${refReport.adapter.vendor} ${refReport.adapter.architecture} ${refReport.adapter.description}`.trim(),
    );
    log(`- First frame: ${refReport.firstFrameMs?.toFixed(1) ?? 'n/a'} ms`);
    const refResolve = refReport.passes['gpu.resolve'];
    const refPrepass = refReport.passes['gpu.prepass'];
    const refFrame = refReport.threads['render.frame'];
    const refInterval = refReport.threads['render.interval'];
    if (refResolve) {
      log(
        `- \`gpu.resolve\`: count=${refResolve.count}, p50=${refResolve.p50.toFixed(3)} ms, p95=${refResolve.p95.toFixed(3)} ms, max=${refResolve.max.toFixed(3)} ms`,
      );
    } else {
      log('- `gpu.resolve`: not reported');
    }
    if (refPrepass) {
      log(
        `- \`gpu.prepass\`: count=${refPrepass.count}, p50=${refPrepass.p50.toFixed(3)} ms, p95=${refPrepass.p95.toFixed(3)} ms, max=${refPrepass.max.toFixed(3)} ms`,
      );
    }
    if (refFrame) {
      log(
        `- \`render.frame\`: p50=${refFrame.p50.toFixed(3)} ms, p95=${refFrame.p95.toFixed(3)} ms`,
      );
    }
    if (refInterval) {
      log(
        `- \`render.interval\`: p50=${refInterval.p50.toFixed(3)} ms, p95=${refInterval.p95.toFixed(3)} ms`,
      );
    }
    if (outDir) {
      log(
        `- Artifacts: \`ref-first-light-taa.png\`, \`ref-first-light-walk.webm\` (${seconds} s walk)`,
      );
    }
    log(`- Errors reported: ${refReport.errors.length ? refReport.errors.join('; ') : 'none'}`);
    log('');
  } finally {
    await refServer.close();
  }
  console.log(out.join('\n'));
} finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
