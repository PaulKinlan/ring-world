// GPU checks for render-shadows (docs/tasks/render-shadows.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Runs packages/render/workbench/shadows.html in headless
// Chromium and prints a Markdown report to stdout.
//
//   pnpm bench --gpu-check render-shadows
//   node tools/bench/gpu-checks/render-shadows.ts --headless
//
// Options:
//   --headless        software/headless Chromium (default on macOS)
//   --seconds=N       measurement duration per tier in seconds (default 6)
//   --out=DIR         directory to save screenshots & shimmer capture
//                     (default: docs/log/gpu/YYYY-MM-DD-render-shadows)
//   --no-shots        skip screenshots and sweep capture
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
//
// Note: `docs/tasks/render-shadows.md` names `ref-first-light` and `great-forest-walk`;
// those scenes need trees and lit passes wired to `shadowAt` (which wait on
// `render-hifi-integration`), so this script measures on the synthetic shadows workbench
// (`FunctionTerrainSource` + 13 box casters) and reports that explicitly.
import { mkdir, rename } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

const SHADOW_BUDGET_MS = {
  laptop: 0.6,
  hero: 1.2,
} as const;

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const seconds = Math.max(1, Number(args.get('seconds') ?? 6));
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-shadows`,
);
const outDir = args.has('no-shots') ? '' : (args.get('out') ?? defaultOutDir);
const repoRoot = resolve(fileURLToPath(import.meta.url), '../../../..');
const root = resolve(repoRoot, 'packages/render');
const relPath = (p: string) => relative(repoRoot, p).replaceAll('\\', '/');

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface WbState {
  ready: boolean;
  fatal: string;
  fps: number;
  frames: number;
  quality: 'low' | 'high';
  viewport: { width: number; height: number };
  passes: string[];
  adapter: string;
  errors: string[];
  hists: Record<string, WbHist>;
  shadows: {
    elevationDeg: number;
    azimuthDeg: number;
    debugMode: string;
    heightfield: { updates: number; activeLevel: number; validLevels: number };
    cascades: { cascades: number; casters: number; passes: number };
  };
}

interface WbHandle {
  stats(): WbState;
  setScene(opts: Record<string, unknown>): Promise<void>;
  setSweep(on: boolean, speedDegPerSec?: number): void;
  setWalk(on: boolean): void;
  resetMetrics(): void;
  flushMetrics(): void;
}

interface TierRunResult {
  tier: 'laptop' | 'hero';
  quality: 'low' | 'high';
  viewport: { width: number; height: number };
  fps: number;
  hfUpdates: number;
  hists: Record<string, WbHist>;
  sweepHists: Record<string, WbHist>;
  sweepFps: number;
  adapter: string;
  errors: string[];
}

async function measureTier(
  browser: Browser,
  base: string,
  tier: 'laptop' | 'hero',
  quality: 'low' | 'high',
  viewport: { width: number; height: number },
  measureS: number,
): Promise<TierRunResult> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') {
      pageErrors.push(m.text());
      console.error(`[page:${tier}]`, m.text());
    }
  });
  page.on('pageerror', (e) => {
    pageErrors.push(e.message);
    console.error(`[pageerror:${tier}]`, e.message);
  });

  try {
    const url = `${base}workbench/shadows.html?quality=${quality}&hud=0&telemetry=0&elev=18&az=40`;
    await page.goto(url);
    await page.waitForFunction(
      () => {
        const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
        return !!st && (st.ready || st.fatal !== '');
      },
      undefined,
      { timeout: 30_000 },
    );

    const state = () =>
      page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stats());

    let s = await state();
    if (s.fatal) throw new Error(`${tier} workbench failed: ${s.fatal}`);

    const gpuInfo = await page.evaluate(async () => {
      const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
    });

    // 1. Steady walk measurement crossing level-0's 48 m recenter threshold (cascades + periodic HF updates).
    await page.evaluate(async () => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      await wb.setScene({ elevationDeg: 18, azimuthDeg: 40, sweep: false, walk: true, hud: false });
    });
    await page.waitForTimeout(1500);
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.resetMetrics());
    const startState = await state();
    const f0 = startState.frames;
    const hf0 = startState.shadows.heightfield.updates;
    const t0 = Date.now();
    await page.waitForTimeout(measureS * 1000);
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.flushMetrics());
    s = await state();
    const fps = ((s.frames - f0) * 1000) / Math.max(1, Date.now() - t0);
    const hfUpdates = s.shadows.heightfield.updates - hf0;
    const walkHists = s.hists;

    // 2. Continuous height-field marching + cascades (star drifting at 8 deg/s).
    await page.evaluate(() => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      wb.setWalk(false);
      wb.setSweep(true, 8);
    });
    await page.waitForTimeout(600);
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.resetMetrics());
    const sf0 = (await state()).frames;
    const st0 = Date.now();
    await page.waitForTimeout(Math.max(2500, Math.round(measureS * 500)));
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.flushMetrics());
    const ss = await state();
    const sweepFps = ((ss.frames - sf0) * 1000) / Math.max(1, Date.now() - st0);
    const errors = [...ss.errors, ...pageErrors];
    if (hfUpdates <= 0) {
      errors.push(`${tier} walk produced 0 heightfield updates over ${measureS}s`);
    }

    return {
      tier,
      quality,
      viewport,
      fps,
      hfUpdates,
      hists: walkHists,
      sweepHists: ss.hists,
      sweepFps,
      adapter: gpuInfo || s.adapter,
      errors,
    };
  } finally {
    await page.close();
    await context.close();
  }
}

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

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);

const out: string[] = [];
const log = (s: string) => {
  out.push(s);
  console.error(s);
};

try {
  // 1. Measure laptop (1080p, low) and hero (1440p, high).
  const laptop = await measureTier(
    browser,
    base,
    'laptop',
    'low',
    { width: 1920, height: 1080 },
    seconds,
  );
  const hero = await measureTier(
    browser,
    base,
    'hero',
    'high',
    { width: 2560, height: 1440 },
    seconds,
  );

  log('## render-shadows GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(`- Adapter: ${laptop.adapter || hero.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log(
    '- Scene: synthetic `workbench/shadows.html` (`FunctionTerrainSource` + 13 box casters; `ref-first-light` and `great-forest-walk` require `render-trees` and lit `shadowAt` wiring not yet on `main`)',
  );
  log('');

  log('### Tier GPU time (`gpu.shadows`, scored on p95 against `GPU_PASS_BUDGETS_MS`)');
  log('');
  log('| Tier | Resolution | Mode | FPS | n | p50 ms | p95 ms | max ms | Budget (p95) |');
  log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const r of [laptop, hero]) {
    const budget = SHADOW_BUDGET_MS[r.tier];
    for (const [modeLabel, fpsVal, hists] of [
      [`walk (cascades + ${r.hfUpdates} HF updates)`, r.fps, r.hists],
      ['star sweep (cascades + continuous HF)', r.sweepFps, r.sweepHists],
    ] as const) {
      const h = hists['gpu.shadows'];
      const status = h
        ? `${budget.toFixed(1)} ms (${h.p95 <= budget ? 'PASS' : 'OVER'})`
        : `${budget.toFixed(1)} ms (no timestamps)`;
      log(
        `| ${r.tier} (\`${r.quality}\`) | ${r.viewport.width}x${r.viewport.height} | ${modeLabel} | ${fpsVal.toFixed(1)} | ${h?.count ?? 0} | ${h ? h.p50.toFixed(3) : 'n/a'} | ${h ? h.p95.toFixed(3) : 'n/a'} | ${h ? h.max.toFixed(3) : 'n/a'} | ${status} |`,
      );
    }
  }
  log('');

  for (const r of [laptop, hero]) {
    log(`### ${r.tier} (${r.viewport.width}x${r.viewport.height}, \`${r.quality}\`) histograms`);
    log('');
    log('| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |');
    log('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [n, h] of Object.entries(r.hists).sort()) {
      if (!n.startsWith('render.') && !n.startsWith('gpu.')) continue;
      log(
        `| ${n} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
      );
    }
    log('');
  }

  // 2. Capture screenshots at four star angles + debug overlays + hero 12 deg.
  const shotErrors: string[] = [];
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    log('### Angle screenshots & shimmer capture');
    log('');

    const shotCtx = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const shotPage = await shotCtx.newPage();
    shotPage.on('console', (m) => {
      if (m.type() === 'error') shotErrors.push(m.text());
    });
    shotPage.on('pageerror', (e) => shotErrors.push(e.message));
    await shotPage.goto(`${base}workbench/shadows.html?quality=low&hud=0&telemetry=0`);
    await shotPage.waitForFunction(
      () => {
        const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
        return !!st && (st.ready || st.fatal !== '');
      },
      undefined,
      { timeout: 30_000 },
    );

    const laptopShots = [
      {
        name: 'angle-60deg-laptop.png',
        scene: { elevationDeg: 60, azimuthDeg: 40, debugMode: 'lit' },
      },
      {
        name: 'angle-30deg-laptop.png',
        scene: { elevationDeg: 30, azimuthDeg: 40, debugMode: 'lit' },
      },
      {
        name: 'angle-12deg-laptop.png',
        scene: { elevationDeg: 12, azimuthDeg: 40, debugMode: 'lit' },
      },
      {
        name: 'angle-04deg-laptop.png',
        scene: { elevationDeg: 4, azimuthDeg: 40, debugMode: 'lit' },
      },
      {
        name: 'debug-hf-levels-12deg.png',
        scene: { elevationDeg: 12, azimuthDeg: 40, debugMode: 'hf-level' },
      },
      {
        name: 'debug-cascades-12deg.png',
        scene: { elevationDeg: 12, azimuthDeg: 40, debugMode: 'cascade' },
      },
    ];
    for (const s of laptopShots) {
      await shotPage.evaluate(async (sc) => {
        await (globalThis as unknown as { __wb: WbHandle }).__wb.setScene(sc);
      }, s.scene);
      const file = join(outDir, s.name);
      await shotPage.screenshot({ path: file });
      log(`- \`${s.name}\` -> \`${relPath(file)}\``);
    }
    const shotState = await shotPage.evaluate(() =>
      (globalThis as unknown as { __wb: WbHandle }).__wb.stats(),
    );
    if (shotState.fatal) shotErrors.push(shotState.fatal);
    shotErrors.push(...shotState.errors);
    await shotPage.close();
    await shotCtx.close();

    // Hero 1440p 12-degree screenshot.
    const heroCtx = await browser.newContext({
      viewport: { width: 2560, height: 1440 },
      deviceScaleFactor: 1,
    });
    const heroPage = await heroCtx.newPage();
    heroPage.on('console', (m) => {
      if (m.type() === 'error') shotErrors.push(m.text());
    });
    heroPage.on('pageerror', (e) => shotErrors.push(e.message));
    await heroPage.goto(`${base}workbench/shadows.html?quality=high&hud=0&telemetry=0`);
    await heroPage.waitForFunction(
      () => {
        const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
        return !!st && (st.ready || st.fatal !== '');
      },
      undefined,
      { timeout: 30_000 },
    );
    await heroPage.evaluate(async () => {
      await (globalThis as unknown as { __wb: WbHandle }).__wb.setScene({
        elevationDeg: 12,
        azimuthDeg: 40,
        debugMode: 'lit',
      });
    });
    const heroFile = join(outDir, 'angle-12deg-hero.png');
    await heroPage.screenshot({ path: heroFile });
    log(`- \`angle-12deg-hero.png\` -> \`${relPath(heroFile)}\``);
    const heroState = await heroPage.evaluate(() =>
      (globalThis as unknown as { __wb: WbHandle }).__wb.stats(),
    );
    if (heroState.fatal) shotErrors.push(heroState.fatal);
    shotErrors.push(...heroState.errors);
    await heroPage.close();
    await heroCtx.close();

    // Short video capture with star moving across box edges for shimmer.
    const vidCtx = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
      recordVideo: { dir: outDir, size: { width: 1920, height: 1080 } },
    });
    const vidPage = await vidCtx.newPage();
    vidPage.on('console', (m) => {
      if (m.type() === 'error') shotErrors.push(m.text());
    });
    vidPage.on('pageerror', (e) => shotErrors.push(e.message));
    await vidPage.goto(`${base}workbench/shadows.html?quality=low&hud=0&telemetry=0`);
    await vidPage.waitForFunction(
      () => {
        const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
        return !!st && (st.ready || st.fatal !== '');
      },
      undefined,
      { timeout: 30_000 },
    );
    await vidPage.evaluate(async () => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      await wb.setScene({ elevationDeg: 12, azimuthDeg: 18, debugMode: 'lit' });
      wb.setSweep(true, 14);
    });
    await vidPage.waitForTimeout(4000);
    const vidState = await vidPage.evaluate(() =>
      (globalThis as unknown as { __wb: WbHandle }).__wb.stats(),
    );
    if (vidState.fatal) shotErrors.push(vidState.fatal);
    shotErrors.push(...vidState.errors);
    const vid = vidPage.video();
    await vidPage.close();
    const rawVidPath = vid ? await vid.path() : null;
    await vidCtx.close();
    if (rawVidPath) {
      const targetVid = join(outDir, 'shimmer-star-sweep.webm');
      await rename(rawVidPath, targetVid);
      log(`- \`shimmer-star-sweep.webm\` -> \`${relPath(targetVid)}\``);
    }
    log('');
  }

  const allErrors = [...laptop.errors, ...hero.errors, ...shotErrors];
  log(`- Errors reported: ${allErrors.length ? allErrors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
  if (allErrors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
