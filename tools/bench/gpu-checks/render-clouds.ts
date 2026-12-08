// GPU checks for render-clouds (docs/tasks/render-clouds.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Runs workbench/clouds.html in Chromium using the
// repo's shared headless/hardware launcher and writes a Markdown report + screenshots + a
// 20 s moving-weather WebM capture under docs/log/gpu/YYYY-MM-DD-render-clouds/.
//
//   node tools/bench/gpu-checks/render-clouds.ts --headless
//   pnpm bench --gpu-check render-clouds
//
// Options:
//   --headless        run Chromium headlessly (required on macOS to avoid stealing focus)
//   --measure-s=N     measurement duration per quality tier in seconds (default 6)
//   --seconds=N       moving-weather WebM capture duration in seconds (default 20)
//   --out=DIR         output directory for report/screenshots/video
//   --no-shots        skip screenshot capture
//   --no-video        skip moving-weather WebM recording
//   --channel=chrome  use installed Chrome instead of Playwright's Chromium
import { mkdir, rename, writeFile } from 'node:fs/promises';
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
const measureSeconds = Math.max(5.5, Number(args.get('measure-s') ?? 6.5));
const videoSeconds = Math.max(0, Number(args.get('seconds') ?? 20));
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-clouds`,
);
const outDir = args.get('out') ?? defaultOutDir;
const saveShots = !args.has('no-shots');
const saveVideo = !args.has('no-video') && videoSeconds > 0;
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

const BUDGET_LAPTOP_MS = 0.9;
const BUDGET_HERO_MS = 1.4;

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
  width: number;
  height: number;
  adapter: string;
  errors: string[];
  hists: Record<string, WbHist>;
  clouds: {
    quarterWidth: number;
    quarterHeight: number;
    shadowMapSize: number;
    weatherUpdates: number;
    historyResets: number;
    lastEncodeCpuMs: number;
    active: boolean;
    usingHifiAtmosphere: boolean;
  };
}
interface WbHandle {
  stats(): WbState;
  setSize(w: number, h: number): void;
  clearHists(): void;
  setScene(opts: Record<string, unknown>): void;
  stepFrames(count: number, dtS?: number): void;
}

interface Shot {
  name: string;
  caption: string;
  scene: Record<string, unknown>;
}

const HIGH_DAY_BASE = {
  preset: 'tuned',
  quality: 'high',
  timeFrac: 0.5,
  heightM: 180,
  yaw: 0.209,
  pitch: 0.192,
  fovDeg: 62,
  coverage: 0.52,
  density: 1.0,
  baseM: 1500,
  topM: 4000,
  windSpeed: 10,
  windTimeS: 180,
  enabled: true,
  reproject: true,
  detail: true,
  shadowOverlay: false,
  groundShadows: true,
  nearTrees: false,
  movingWeather: false,
  hud: false,
} as const;

const SHOTS: readonly Shot[] = [
  {
    name: '01-high-day-noon',
    caption: 'Noon open downs (`ref-high-day` framing, tuned ring, coverage 0.52, hero tier).',
    scene: { ...HIGH_DAY_BASE },
  },
  {
    name: '02-high-day-off',
    caption: 'Same framing with clouds disabled (A/B baseline).',
    scene: { ...HIGH_DAY_BASE, enabled: false },
  },
  {
    name: '03-high-day-shadow-map',
    caption:
      'Elevated ridge (`alt = 1100 m`) with top-down transmittance inset and ground shadow preview.',
    scene: {
      ...HIGH_DAY_BASE,
      heightM: 1100,
      pitch: -0.08,
      coverage: 0.56,
      shadowOverlay: true,
      groundShadows: true,
    },
  },
  {
    name: '04-first-light-trees',
    caption:
      'Low-sun dawn (`t = 0.268`) with near conifer silhouettes (~95-145 m) in front of clouds.',
    scene: {
      ...HIGH_DAY_BASE,
      timeFrac: 0.268,
      heightM: 90,
      yaw: 0,
      pitch: 0.16,
      coverage: 0.54,
      nearTrees: true,
    },
  },
  {
    name: '05-into-star-silver',
    caption: 'Looking toward the low star (`t = 0.305`) for two-lobe HG forward silver linings.',
    scene: {
      ...HIGH_DAY_BASE,
      timeFrac: 0.305,
      heightM: 180,
      yaw: Math.PI,
      pitch: 0.2,
      coverage: 0.52,
    },
  },
  {
    name: '06-overcast-deck',
    caption: 'Heavy overcast (`coverage = 0.78`, bright tops and shadowed bases).',
    scene: {
      ...HIGH_DAY_BASE,
      coverage: 0.78,
      density: 1.1,
    },
  },
  {
    name: '07-great-ring-noon',
    caption: 'Great ring (`R = 9.6e11 m`) noon horizon check for float64 shell precision.',
    scene: {
      ...HIGH_DAY_BASE,
      preset: 'great',
      heightM: 400,
      pitch: 0.12,
      coverage: 0.52,
    },
  },
];

interface TierConfig {
  label: string;
  quality: 'low' | 'high';
  width: number;
  height: number;
  budgetMs: number;
}

const TIERS: readonly TierConfig[] = [
  {
    label: 'laptop (1080p @ 75% internal = 1440×810)',
    quality: 'low',
    width: 1440,
    height: 810,
    budgetMs: BUDGET_LAPTOP_MS,
  },
  {
    label: 'laptop (1080p @ 100% internal = 1920×1080)',
    quality: 'low',
    width: 1920,
    height: 1080,
    budgetMs: BUDGET_LAPTOP_MS,
  },
  {
    label: 'hero (1440p @ 75% internal = 1920×1080)',
    quality: 'high',
    width: 1920,
    height: 1080,
    budgetMs: BUDGET_HERO_MS,
  },
  {
    label: 'hero (1440p @ 100% internal = 2560×1440)',
    quality: 'high',
    width: 2560,
    height: 1440,
    budgetMs: BUDGET_HERO_MS,
  },
];

function isSoftwareAdapter(desc: string): boolean {
  return /swiftshader|llvmpipe|software|lavapipe|microsoft basic/i.test(desc);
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
const url = `${base}workbench/clouds.html?still=1&hud=0`;

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);

const lines: string[] = [];
const log = (s: string) => {
  lines.push(s);
  console.error(s);
};

let anyOverBudget = false;
let anyError = false;

try {
  await mkdir(outDir, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  page.on('console', (m) => {
    if (m.type() === 'error') {
      anyError = true;
      console.error('[page]', m.text());
    }
  });
  await page.goto(url);
  await page.waitForFunction(
    () => {
      const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
      return !!st && (st.ready || st.fatal !== '');
    },
    undefined,
    { timeout: 60_000 },
  );
  const readStats = () =>
    page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stats());
  const first = await readStats();
  if (first.fatal) throw new Error(`clouds workbench failed: ${first.fatal}`);

  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });
  const adapter = gpuInfo || first.adapter || '(unknown)';
  const sw = isSoftwareAdapter(adapter);

  log('# render-clouds GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: Chromium ${browser.version()} (${headless ? 'headless' : 'headed'})`);
  log(
    `- Adapter: \`${adapter}\`${sw ? ' (software adapter — timings omitted as performance)' : ''}`,
  );
  log(`- Platform: ${process.platform} ${process.arch}`);
  log(
    `- Scene caveat: measured on standalone \`workbench/clouds.html\` (${first.clouds.usingHifiAtmosphere ? '`AtmosphereHifiPass` + `HifiSkyPass` + synthetic `TerrainPass` + ground-shadow preview + `AtmosphereHifiApplyPass` + `CloudsPass` wired to `#154`' : '`SkyPass` + synthetic `TerrainPass` + ground-shadow preview + `AtmospherePass` + `CloudsPass`'}) using \`ref-high-day\` framing and moving weather (wind 12× during tier timings so weather map updates run continuously); \`render-taa\` (#157) and \`render-hifi-integration\` (#152) are not yet merged onto \`main\`.`,
  );
  log('');

  // 1. Capture reference screenshots at 1280x720 after 20 temporal convergence frames.
  if (saveShots) {
    log('## Screenshots (1280×720, 20 converged frames)');
    log('');
    for (const shot of SHOTS) {
      await page.evaluate((sc) => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        wb.setScene(sc);
        wb.stepFrames(20, 0);
      }, shot.scene);
      await page.waitForTimeout(350);
      await page.evaluate(() => {
        (globalThis as unknown as { __wb: WbHandle }).__wb.stepFrames(16, 0);
      });
      const file = join(outDir, `${shot.name}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
      const st = await readStats();
      log(
        `- \`${shot.name}.jpg\` — ${shot.caption} (quarter ${st.clouds.quarterWidth}×${st.clouds.quarterHeight}, shadow ${st.clouds.shadowMapSize}²)`,
      );
    }
    log('');
  }

  // 2. Measure gpu.clouds across laptop and hero internal resolutions with moving weather.
  log('## Pass GPU time on `ref-high-day` (moving weather active)');
  log('');
  log(
    '| Tier | Quarter | Shadow | Samples | p50 ms | p95 ms | max ms | Budget ms | Status | Weather updates | FPS | tonemap p50 |',
  );
  log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |');
  for (const tier of TIERS) {
    await page.setViewportSize({ width: tier.width, height: tier.height });
    await page.evaluate(
      ({ w, h, q, baseScene }) => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        wb.setSize(w, h);
        wb.setScene({ ...baseScene, quality: q, movingWeather: true, windSpeed: 12 });
      },
      { w: tier.width, h: tier.height, q: tier.quality, baseScene: HIGH_DAY_BASE },
    );
    await page.waitForTimeout(1500); // warm-up pipelines & temporal history
    const s0 = await readStats();
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.clearHists());
    const t0 = Date.now();
    // Wait until a fresh 5 s obs histogram window publishes or measureSeconds elapses.
    const deadline = t0 + measureSeconds * 1000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(250);
      const cur = await readStats();
      if ((cur.hists['gpu.clouds']?.count ?? 0) >= 20 && Date.now() - t0 >= 5200) break;
    }
    const s1 = await readStats();
    const fps = ((s1.frames - s0.frames) * 1000) / Math.max(1, Date.now() - t0);
    const wDelta = s1.clouds.weatherUpdates - s0.clouds.weatherUpdates;
    const h = s1.hists['gpu.clouds'];
    const tm = s1.hists['gpu.tonemap'];
    const tmStr = tm && !sw ? tm.p50.toFixed(3) : 'n/a';
    if (sw || !h) {
      log(
        `| ${tier.label} | ${s1.clouds.quarterWidth}×${s1.clouds.quarterHeight} | ${s1.clouds.shadowMapSize}² | ${h?.count ?? 0} | n/a | n/a | n/a | ${tier.budgetMs.toFixed(2)} | ${sw ? 'software' : 'no timestamps'} | ${wDelta} | ${fps.toFixed(1)} | ${tmStr} |`,
      );
    } else {
      const pass = h.p95 <= tier.budgetMs;
      if (!pass) anyOverBudget = true;
      log(
        `| ${tier.label} | ${s1.clouds.quarterWidth}×${s1.clouds.quarterHeight} | ${s1.clouds.shadowMapSize}² | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.max.toFixed(3)} | ${tier.budgetMs.toFixed(2)} | ${pass ? 'PASS' : 'OVER'} | ${wDelta} | ${fps.toFixed(1)} | ${tmStr} |`,
      );
    }
    if (s1.errors.length > 0) anyError = true;
  }
  log('');

  const finalStats = await readStats();
  log(
    `- Atmosphere source: ${finalStats.clouds.usingHifiAtmosphere ? 'render-atmosphere-hifi (#154)' : 'standalone SKY_ATMOS_WGSL fallback'}`,
  );
  log(`- Steady-state CPU encode (last frame): ${finalStats.clouds.lastEncodeCpuMs.toFixed(3)} ms`);
  log(`- Errors reported: ${finalStats.errors.length ? finalStats.errors.join('; ') : 'none'}`);
  log('');
  await page.close();

  // 3. Record moving-weather capture (default 20 s) to inspect temporal flicker & ghosting.
  if (saveVideo) {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      recordVideo: { dir: outDir, size: { width: 1280, height: 720 } },
    });
    const vPage = await ctx.newPage();
    await vPage.goto(`${base}workbench/clouds.html?hud=0&readable=1`);
    await vPage.waitForFunction(
      () => {
        const st = (globalThis as unknown as { __wb?: WbHandle }).__wb?.stats();
        return !!st && (st.ready || st.fatal !== '');
      },
      undefined,
      { timeout: 60_000 },
    );
    await vPage.evaluate((baseScene) => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      wb.setScene({
        ...baseScene,
        heightM: 220,
        pitch: 0.16,
        coverage: 0.54,
        windSpeed: 18,
        nearTrees: true,
        groundShadows: true,
        movingWeather: true,
      });
    }, HIGH_DAY_BASE);
    await vPage.waitForTimeout(800);
    const vStart = await vPage.evaluate(() =>
      (globalThis as unknown as { __wb: WbHandle }).__wb.stats(),
    );
    await vPage.waitForTimeout(videoSeconds * 1000);
    const vEnd = await vPage.evaluate(() =>
      (globalThis as unknown as { __wb: WbHandle }).__wb.stats(),
    );
    const rawVideoPath = await vPage.video()?.path();
    await vPage.close();
    await ctx.close();
    if (rawVideoPath) {
      const targetPath = join(outDir, `clouds-weather-${videoSeconds}s.webm`);
      await rename(rawVideoPath, targetPath);
      log(`## ${videoSeconds} s moving-weather capture`);
      log('');
      log(
        `- Saved \`clouds-weather-${videoSeconds}s.webm\` (1280×720, wind 18×, ${vEnd.frames - vStart.frames} frames, ${vEnd.clouds.weatherUpdates - vStart.clouds.weatherUpdates} weather updates, near trees + ground shadows enabled).`,
      );
      log(`- Capture errors: ${vEnd.errors.length ? vEnd.errors.join('; ') : 'none'}`);
      log('');
      if (vEnd.errors.length > 0) anyError = true;
    }
  }

  const report = `${lines.join('\n')}\n`;
  await writeFile(`${outDir}.md`, report, 'utf8');
  console.log(report);
  if (anyError) process.exitCode = 1;
  if (anyOverBudget && !sw) {
    console.error('[render-clouds] NOTE: one or more rows exceeded p95 budget; inspect report.');
  }
} finally {
  await browser.close();
  await server.close();
}
