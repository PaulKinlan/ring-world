// Real-GPU checks for render-atmosphere-hifi (docs/tasks/render-atmosphere-hifi.md, #154):
//
//   pnpm bench --headless --gpu-check render-atmosphere-hifi
//   node tools/bench/gpu-checks/render-atmosphere-hifi.ts
//
// Options:
//   --headless        run Chrome for Testing silently on Metal (default on darwin)
//   --headed          open a visible Chrome window (avoid on shared workstation)
//   --allow-software  allow software adapters for local smoke testing (not performance)
//   --seconds=N       pan benchmark duration per tier in seconds (default 6)
//   --out=DIR         directory to save screenshots (default docs/log/gpu/<date>-render-atmosphere-hifi)

import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../src/runner.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');
const RENDER_ROOT = resolve(REPO_ROOT, 'packages/render');

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);

const headed = args.has('headed') && args.get('headed') !== '0';
const headless = args.has('headless') ? args.get('headless') !== '0' : !headed;
const allowSoftware = args.has('allow-software');
const panSeconds = Math.max(2, Number(args.get('seconds') ?? 6));
const dateStr = new Date().toISOString().slice(0, 10);
const outDir =
  args.get('out') ?? join(REPO_ROOT, 'docs/log/gpu', `${dateStr}-render-atmosphere-hifi`);

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface SkyLightReadout {
  up: [number, number, number];
  side: [number, number, number];
  down: [number, number, number];
  sunAtCam: [number, number, number];
}

interface WbState {
  ready: boolean;
  fatal: string;
  mode: 'hifi' | 'm1';
  tier: 'laptop' | 'hero';
  preset: string;
  viewport: { width: number; height: number };
  fps: number;
  frames: number;
  passes: string[];
  adapter: string;
  errors: string[];
  hists: Record<string, WbHist>;
  hifi: {
    lutRebuilds: number;
    skyViewRebuilds: number;
    froxelUpdates: number;
    tier: 'laptop' | 'hero';
    lastEncodeCpuMs: number;
    enabled: boolean;
    skyLight: SkyLightReadout;
  };
  sunDir: [number, number, number];
}

interface WbHandle {
  stats(): WbState;
  setScene(opts: Record<string, unknown>): void;
  setRefView(id: string, extra?: Record<string, unknown>): void;
  startPan(radPerSec: number): void;
  stopPan(): void;
  resetHists(): void;
}

// Budgets in ms. `prepare`, `sky` and `atmosphere` are the rows of GPU_PASS_BUDGETS_MS in
// packages/core/src/budgets.ts (design 34, "GPU budget per frame"); tools/bench does not
// depend on @arcward/core, so they are repeated here as gpu-checks/m1-integration.ts does.
// `task` is the figure in docs/tasks/render-atmosphere-hifi.md ("laptop 0.9 ms with LUT
// rebuild amortised, hero 1.1 ms"). It equals the sky row plus the atmosphere row; the task
// file does not say which passes it covers, so both readings are reported.
const BUDGETS_MS = {
  laptop: { prepare: 0.4, sky: 0.5, atmosphere: 0.4, task: 0.9 },
  hero: { prepare: 0.6, sky: 0.6, atmosphere: 0.5, task: 1.1 },
} as const;

function isSoftwareAdapterName(desc: string): boolean {
  return /swiftshader|llvmpipe|software|lavapipe|microsoft basic/i.test(desc);
}

const lines: string[] = [];
const log = (s: string) => lines.push(s);

const server = await createServer({
  root: RENDER_ROOT,
  configFile: false,
  logLevel: 'silent',
  server: { host: '127.0.0.1', port: 0, strictPort: false },
});
await server.listen();
const addr = server.httpServer?.address();
const port = typeof addr === 'object' && addr ? addr.port : 5173;
const url = `http://127.0.0.1:${port}/workbench/atmosphere-hifi.html?mode=hifi&tier=hero&hud=0&still=1&dpr=1`;

const browser = await chromium.launch(browserLaunchOptions(headless));

let failed = false;

try {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.waitForFunction(
    () => {
      const s = (globalThis as { __wb?: WbHandle }).__wb?.stats();
      return Boolean(s && (s.ready || s.fatal));
    },
    undefined,
    { timeout: 30_000 },
  );

  const probe = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    const i = adapter?.info;
    return {
      infoText: i
        ? [i.vendor, i.architecture, i.description, i.device].filter(Boolean).join(' · ')
        : '',
      timestamps: Boolean(adapter?.features.has('timestamp-query')),
    };
  });

  const getState = () =>
    page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stats());
  let st = await getState();
  if (st.fatal) {
    throw new Error(`workbench fatal during init: ${st.fatal}`);
  }
  const adapterDesc = probe.infoText || st.adapter;
  if (!allowSoftware && (!adapterDesc || isSoftwareAdapterName(adapterDesc))) {
    throw new Error(`refused software or missing WebGPU adapter: "${adapterDesc || 'none'}"`);
  }
  if (!probe.timestamps) {
    throw new Error(`adapter "${adapterDesc}" lacks timestamp-query feature`);
  }

  log(`- Browser: ${browser.version()}`);
  log(`- Adapter: ${adapterDesc}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log(`- Timestamps: ${probe.timestamps}`);
  log('- Viewport: 1920x1080 (hero 100% / laptop 65% = 1248x702)');
  log('');

  await mkdir(outDir, { recursive: true });

  const setSceneAndSave = async (name: string, opts: Record<string, unknown>) => {
    await page.evaluate((sc) => {
      (globalThis as unknown as { __wb: WbHandle }).__wb.setScene(sc);
    }, opts);
    await page.waitForTimeout(220);
    await page.screenshot({ path: join(outDir, `${name}.png`) });
  };

  log('### Reference & comparison captures (`1920x1080`, `hud=0`)');
  log('');
  const refs: readonly { name: string; id: string }[] = [
    { name: 'ref-01-first-light', id: 'first-light' },
    { name: 'ref-02-into-the-star', id: 'into-the-star' },
    { name: 'ref-03-high-day', id: 'high-day' },
    { name: 'ref-04-long-dusk', id: 'long-dusk' },
    { name: 'ref-05-arch', id: 'arch' },
  ];
  for (const r of refs) {
    await page.evaluate((id) => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      wb.setRefView(id, {
        mode: 'hifi',
        tier: 'hero',
        hud: false,
        hazeScale: 1.0,
        archBrightness: 1.0,
      });
    }, r.id);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(outDir, `${r.name}.png`) });
    log(`- \`${r.name}.png\``);
  }

  // M1 vs M1.5 side-by-side pose comparison at orbital low sun
  await setSceneAndSave('compare-m1-orbital-lowsun', {
    mode: 'm1',
    tier: 'hero',
    preset: 'orbital',
    timeFrac: 0.255,
    heightM: 600,
    faceSun: true,
    pitch: 0.04,
    fovDeg: 68,
    hud: false,
  });
  log('- `compare-m1-orbital-lowsun.png`');

  await setSceneAndSave('compare-m15-orbital-lowsun', {
    mode: 'hifi',
    tier: 'hero',
    preset: 'orbital',
    timeFrac: 0.255,
    heightM: 600,
    faceSun: true,
    pitch: 0.04,
    fovDeg: 68,
    hazeScale: 1.0,
    archBrightness: 1.0,
    hud: false,
  });
  log('- `compare-m15-orbital-lowsun.png`');

  // archBrightness dial comparison on small ring looking up
  await setSceneAndSave('compare-small-arch-1.0', {
    mode: 'hifi',
    tier: 'hero',
    preset: 'small',
    timeFrac: 0.35,
    heightM: 80,
    yaw: 0.08,
    pitch: 0.52,
    fovDeg: 74,
    archBrightness: 1.0,
    hud: false,
  });
  await setSceneAndSave('compare-small-arch-2.5', {
    archBrightness: 2.5,
  });
  log('- `compare-small-arch-1.0.png` & `compare-small-arch-2.5.png`');
  log('');

  // 2. Star-height sweep (noon -> dusk): verify SkyLight smoothness & save key frames
  log('### Star-height sweep (`orbital`, `hero`, `h=600 m`)');
  log('');
  log('| t | sun.z | skyLight.up RGB | skyLight.side RGB | sunAtCam RGB |');
  log('| ---: | ---: | --- | --- | --- |');
  const sweepFracs = [0.5, 0.35, 0.28, 0.262, 0.254, 0.248];
  for (let i = 0; i < sweepFracs.length; i++) {
    const tFrac = sweepFracs[i] ?? 0.5;
    await page.evaluate((t) => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      wb.setScene({
        mode: 'hifi',
        tier: 'hero',
        preset: 'orbital',
        timeFrac: t,
        heightM: 600,
        faceSun: true,
        pitch: 0.05,
        fovDeg: 68,
        hazeScale: 1.0,
        archBrightness: 1.0,
        hud: false,
      });
    }, tFrac);
    await page.waitForTimeout(220);
    st = await getState();
    const fmt3 = (v: readonly [number, number, number]) =>
      `(${v[0].toFixed(3)}, ${v[1].toFixed(3)}, ${v[2].toFixed(3)})`;
    log(
      `| ${tFrac.toFixed(3)} | ${st.sunDir[2].toFixed(4)} | ${fmt3(st.hifi.skyLight.up)} | ${fmt3(st.hifi.skyLight.side)} | ${fmt3(st.hifi.skyLight.sunAtCam)} |`,
    );
    if (i === 0 || i === 2 || i === 3 || i === 5) {
      const sName = `sweep-${String(i + 1).padStart(2, '0')}-t${tFrac.toFixed(3)}.png`;
      await page.screenshot({ path: join(outDir, sName) });
    }
  }
  log('');

  // Budgets are scored on p95, the same statistic the bench runner uses for `budgetsMs`
  // (tools/bench/src/compare.ts). An OVER result is reported, not an exit failure: the runner
  // discards the report when this script exits non-zero, and an over-budget result still has
  // to be committed. Missing GPU timestamps and page errors do fail the exit status.
  const budgetVerdicts: string[] = [];

  // 3. Steady pan benchmarks at both `hero` and `laptop` quality tiers
  const benchTier = async (tier: 'hero' | 'laptop') => {
    const budgets = BUDGETS_MS[tier];
    await page.evaluate((tr) => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      wb.setScene({
        mode: 'hifi',
        tier: tr,
        preset: 'orbital',
        timeFrac: 0.255,
        heightM: 600,
        yaw: 0.1,
        pitch: 0.04,
        fovDeg: 68,
        hazeScale: 1.0,
        archBrightness: 1.0,
        playing: false,
        sweeping: false,
        hud: false,
      });
    }, tier);
    await page.waitForTimeout(2000);
    await page.evaluate(() => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      wb.resetHists();
      wb.startPan(0.18);
    });
    const f0 = (await getState()).frames;
    const t0 = Date.now();
    await page.waitForTimeout(panSeconds * 1000);
    // Ensure at least one hub flush interval completes
    for (let retry = 0; retry < 15; retry++) {
      st = await getState();
      if (
        st.hists['gpu.atmo-hifi-apply']?.count &&
        st.hists['gpu.atmosphere-hifi']?.count &&
        st.hists['gpu.hifi-sky']?.count
      ) {
        break;
      }
      await page.waitForTimeout(250);
    }
    const elapsedMs = Math.max(1, Date.now() - t0);
    const fps = ((st.frames - f0) * 1000) / elapsedMs;
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stopPan());

    const prep = st.hists['gpu.atmosphere-hifi'];
    const apply = st.hists['gpu.atmo-hifi-apply'];
    const hsky = st.hists['gpu.hifi-sky'];
    const tonemap = st.hists['gpu.tonemap'];
    if (!prep || !apply || !hsky) {
      failed = true;
    }
    const sumOf = (pick: (h: WbHist) => number, ...hs: (WbHist | undefined)[]): number =>
      hs.reduce((acc, h) => acc + (h ? pick(h) : 0), 0);
    const rows: { label: string; p50: number; p95: number; budget: number; ok: boolean }[] = [
      {
        label: 'Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute)',
        p50: sumOf((h) => h.p50, prep),
        p95: sumOf((h) => h.p95, prep),
        budget: budgets.prepare,
        ok: Boolean(prep),
      },
      {
        label: 'Sky row: `gpu.hifi-sky`',
        p50: sumOf((h) => h.p50, hsky),
        p95: sumOf((h) => h.p95, hsky),
        budget: budgets.sky,
        ok: Boolean(hsky),
      },
      {
        label: 'Atmosphere row: `gpu.atmo-hifi-apply`',
        p50: sumOf((h) => h.p50, apply),
        p95: sumOf((h) => h.p95, apply),
        budget: budgets.atmosphere,
        ok: Boolean(apply),
      },
      {
        label: 'Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`',
        p50: sumOf((h) => h.p50, hsky, apply),
        p95: sumOf((h) => h.p95, hsky, apply),
        budget: budgets.task,
        ok: Boolean(hsky && apply),
      },
      {
        label:
          'Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`',
        p50: sumOf((h) => h.p50, prep, apply),
        p95: sumOf((h) => h.p95, prep, apply),
        budget: budgets.task,
        ok: Boolean(prep && apply),
      },
    ];

    log(
      `### ${tier.toUpperCase()} tier (${st.viewport.width}x${st.viewport.height}, ${panSeconds}s pan)`,
    );
    log('');
    log(
      `- ${fps.toFixed(1)} fps · LUT rebuilds = ${st.hifi.lutRebuilds}, SkyView rebuilds = ${st.hifi.skyViewRebuilds}`,
    );
    if (tonemap) {
      log(
        `- For scale, \`gpu.tonemap\` (a plain full-screen pass) in the same window: p50 = ${tonemap.p50.toFixed(3)} ms, p95 = ${tonemap.p95.toFixed(3)} ms`,
      );
    }
    log('');
    log('| Budget | p50 ms | p95 ms | Budget ms | On p95 |');
    log('| --- | ---: | ---: | ---: | --- |');
    for (const r of rows) {
      const verdict = !r.ok ? 'MISSING TIMESTAMPS' : r.p95 <= r.budget ? 'PASS' : 'OVER';
      log(
        `| ${r.label} | ${r.p50.toFixed(3)} | ${r.p95.toFixed(3)} | ${r.budget.toFixed(2)} | **${verdict}** |`,
      );
      budgetVerdicts.push(
        `\`${tier}\`, ${r.label}: **${verdict}** (p95 ${r.p95.toFixed(3)} ms against ${r.budget.toFixed(2)} ms; p50 ${r.p50.toFixed(3)} ms)`,
      );
    }
    log('');
    log('| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |');
    log('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [k, h] of Object.entries(st.hists).sort()) {
      if (!k.startsWith('gpu.') && !k.startsWith('render.')) continue;
      log(
        `| ${k} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
      );
    }
    log('');
  };

  await benchTier('hero');
  await benchTier('laptop');

  log('### Budget result (scored on p95, as `tools/bench/src/compare.ts` does)');
  log('');
  for (const v of budgetVerdicts) log(`- ${v}`);
  log(
    '- Summed rows add the percentiles of the passes, so their p95 is an upper bound on the p95 of the sum.',
  );
  log(
    '- The hero tier is budgeted for 1440p output at 0.75 to 1.0 internal scale (`QUALITY_TIERS` in `@arcward/core`); 1920x1080 is its smallest internal size. 2560x1440 was not measured.',
  );
  log(
    '- OVER is reported here and does not change the exit status; missing GPU timestamps or page errors do.',
  );
  log('');

  // M1 single-scatter baseline at 1920x1080 on identical scene for apples-to-apples TBDR comparison.
  await page.evaluate(() => {
    const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
    wb.setScene({
      mode: 'm1',
      tier: 'hero',
      preset: 'orbital',
      timeFrac: 0.255,
      heightM: 600,
      yaw: 0.1,
      pitch: 0.04,
      fovDeg: 68,
      playing: false,
      sweeping: false,
      hud: false,
    });
  });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
    wb.resetHists();
    wb.startPan(0.18);
  });
  await page.waitForTimeout(3500);
  for (let retry = 0; retry < 10; retry++) {
    st = await getState();
    if (st.hists['gpu.atmosphere']?.count) break;
    await page.waitForTimeout(250);
  }
  await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stopPan());
  const m1Atm = st.hists['gpu.atmosphere'];
  const m1Sky = st.hists['gpu.sky'];
  const m1Tonemap = st.hists['gpu.tonemap'];
  log('### M1 baseline reference (`1920x1080`, 3.5s pan on same hardware)');
  log('');
  log(
    `- \`gpu.atmosphere\`: p50=${(m1Atm?.p50 ?? 0).toFixed(3)}ms / p95=${(m1Atm?.p95 ?? 0).toFixed(3)}ms · \`gpu.sky\`: p50=${(m1Sky?.p50 ?? 0).toFixed(3)}ms · \`gpu.tonemap\`: p50=${(m1Tonemap?.p50 ?? 0).toFixed(3)}ms`,
  );
  log('');

  // 4. Continuous time-of-day sweep cost on `hero` (measures amortized SkyViewLUT rebuild overhead)
  await page.evaluate(() => {
    const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
    wb.setScene({
      mode: 'hifi',
      tier: 'hero',
      preset: 'orbital',
      timeFrac: 0.45,
      heightM: 600,
      sweeping: true,
      playing: false,
      hud: false,
    });
    wb.resetHists();
  });
  const svBefore = (await getState()).hifi.skyViewRebuilds;
  await page.waitForTimeout(4000);
  st = await getState();
  await page.evaluate(() =>
    (globalThis as unknown as { __wb: WbHandle }).__wb.setScene({ sweeping: false }),
  );
  const svRebuilds = st.hifi.skyViewRebuilds - svBefore;
  const sweepPrep = st.hists['gpu.atmosphere-hifi'];
  const sweepApply = st.hists['gpu.atmo-hifi-apply'];
  log('### Continuous sun-sweep LUT rebuild telemetry (`hero`, 4s)');
  log('');
  log(
    `- SkyView+SkyLight rebuilds in 4s sweep: ${svRebuilds} · \`gpu.atmosphere-hifi\` p50=${(sweepPrep?.p50 ?? 0).toFixed(3)}ms / p95=${(sweepPrep?.p95 ?? 0).toFixed(3)}ms · \`gpu.atmo-hifi-apply\` p50=${(sweepApply?.p50 ?? 0).toFixed(3)}ms`,
  );
  log('');

  const allErrors = [...st.errors, ...pageErrors];
  if (allErrors.length > 0) failed = true;
  log(`- Errors reported: ${allErrors.length ? allErrors.join('; ') : 'none'}`);
  log('');

  console.log(lines.join('\n'));
  if (failed) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
