// GPU checks for render-post (docs/tasks/render-post.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Runs workbench/post.html in headless Metal WebGPU (default
// on macOS per runner.ts) and prints a Markdown report for the PR and session log.
//
//   pnpm bench --gpu-check render-post
//   node tools/bench/gpu-checks/render-post.ts
//
// Options:
//   --headless        force headless Chromium
//   --seconds=N       timing window per tier in seconds (default 4)
//   --out=DIR         directory to save before/after screenshots
//                     (default: docs/log/gpu/YYYY-MM-DD-render-post)
//   --no-shots        skip screenshot capture
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
//
// Checks (from docs/tasks/render-post.md):
//   1. Post pass GPU time: laptop tier at 1920x1080 (budget: 0.30 ms) and hero tier at 2560x1440
//      (budget: 0.25 ms, provisional with decision 2026-12-08-hero-gpu-budget)
//   2. Before (M1 plain tone map) and after (M1.5 post) screenshots of the five reference moods
//      plus the diagnostic HDR EV ramp / firefly chart
//   3. A 6 s sweep turning away from and directly into the star disc to confirm exposure stability
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const sampleSeconds = Number(args.get('seconds') ?? 4);
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-post`,
);
const outDir = args.has('no-shots') ? '' : (args.get('out') ?? defaultOutDir);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}
interface ExposurePoint {
  tS: number;
  yaw: number;
  adapted: number;
  target: number;
}
interface WbState {
  ready: boolean;
  fatal: string;
  fps: number;
  frames: number;
  adapter: string;
  quality: string;
  width: number;
  height: number;
  errors: string[];
  exposure: { adapted: number; prev: number; target: number; log2Lum: number };
  hists: Record<string, WbHist>;
  trace: ExposurePoint[];
}
interface WbHandle {
  stats(): WbState;
  clearHists(): void;
  setScene(opts: Record<string, unknown>): void;
  startStarSweep(): void;
  stopStarSweep(): void;
}

const REFERENCE_SCENES = [
  'first-light',
  'into-the-star',
  'high-day',
  'long-dusk',
  'from-the-ridge',
  'hdr-ramp',
] as const;

const TIERS = [
  { label: 'laptop (1920x1080)', quality: 'low', width: 1920, height: 1080, budgetMs: 0.3 },
  { label: 'hero (2560x1440)', quality: 'high', width: 2560, height: 1440, budgetMs: 0.25 },
] as const;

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
const url = `${base}workbench/post.html?still=1&hud=0`;

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);

const out: string[] = [];
const log = (s: string) => {
  out.push(s);
  console.error(s);
};

try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[page]', m.text());
  });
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
  const first = await state();
  if (first.fatal) throw new Error(`post workbench failed: ${first.fatal}`);

  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-post GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()} (headless=${headless})`);
  log(`- Adapter: ${gpuInfo || first.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log('');

  // 1. Before / after captures of the five reference moods and HDR EV ramp.
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    log('### Before / after reference screenshots (1920x1080)');
    log('');
    for (const scene of REFERENCE_SCENES) {
      for (const mode of ['m1-fallback', 'post'] as const) {
        await page.evaluate(
          ({ sc, m }) => {
            (globalThis as unknown as { __wb: WbHandle }).__wb.setScene({
              scene: sc,
              mode: m,
              quality: 'high',
              still: true,
              autoExposure: sc !== 'hdr-ramp',
              manualExposure: 1.0,
              resetExposure: true,
              hud: false,
            });
          },
          { sc: scene, m: mode },
        );
        await page.waitForTimeout(160);
        const tag = mode === 'post' ? 'after' : 'before';
        const file = join(outDir, `${scene}-${tag}.jpg`);
        await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
      }
      const st = await state();
      log(
        `- \`${scene}-before.jpg\` / \`${scene}-after.jpg\` (adapted exposure ${st.exposure.adapted.toFixed(3)}×, EV ${st.exposure.log2Lum.toFixed(2)})`,
      );
    }
    log('');
  }

  // 2. Post pass GPU timings across laptop (1080p) and hero (1440p) tiers, plus M1 plain baseline.
  log('### Post pass GPU time');
  log('');
  log('| Tier | Mode | Budget ms | fps | count | p50 ms | p95 ms | p99 ms | max ms |');
  log('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const tier of TIERS) {
    await page.setViewportSize({ width: tier.width, height: tier.height });
    for (const mode of ['post', 'm1-fallback'] as const) {
      await page.evaluate(
        ({ q, m }) => {
          (globalThis as unknown as { __wb: WbHandle }).__wb.setScene({
            scene: 'first-light',
            mode: m,
            quality: q,
            still: false,
            autoExposure: true,
            bloom: 1.0,
            grain: 1.0,
            hud: false,
          });
        },
        { q: tier.quality, m: mode },
      );
      await page.waitForTimeout(800);
      await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.clearHists());
      const f0 = (await state()).frames;
      const t0 = Date.now();
      await page.waitForTimeout(Math.max(sampleSeconds, 2) * 1000);
      const st = await state();
      const fps = ((st.frames - f0) * 1000) / Math.max(1, Date.now() - t0);
      const h = Object.entries(st.hists).find(
        ([k]) => k.startsWith('gpu.') && k.endsWith('post'),
      )?.[1];
      const budget = mode === 'post' ? tier.budgetMs.toFixed(2) : 'baseline';
      if (h) {
        log(
          `| ${tier.label} | ${mode} | ${budget} | ${fps.toFixed(1)} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
        );
      } else {
        log(
          `| ${tier.label} | ${mode} | ${budget} | ${fps.toFixed(1)} | 0 | n/a | n/a | n/a | n/a |`,
        );
      }
    }
  }
  log('');

  // 3. Star turn-towards / turn-away sweep (anti-pumping check).
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => {
    (globalThis as unknown as { __wb: WbHandle }).__wb.startStarSweep();
  });
  await page.waitForTimeout(6000);
  const swept = await state();
  await page.evaluate(() => {
    (globalThis as unknown as { __wb: WbHandle }).__wb.stopStarSweep();
  });
  const vals = swept.trace.map((p) => p.adapted).filter((v) => Number.isFinite(v) && v > 0);
  const minE = vals.length ? Math.min(...vals) : 0;
  const maxE = vals.length ? Math.max(...vals) : 0;
  const driftStops = minE > 0 ? Math.log2(maxE / minE) : 0;
  log('### Star disc turn sweep (6 s away → into star → away)');
  log('');
  log(
    `- Samples: ${vals.length}, adapted exposure range: ${minE.toFixed(3)}× – ${maxE.toFixed(3)}× (${driftStops.toFixed(2)} stops span)`,
  );
  log(`- Errors reported: ${swept.errors.length ? swept.errors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
  if (swept.errors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
