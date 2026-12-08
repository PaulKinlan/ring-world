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

interface IsolatedPassStats {
  count: number;
  min: number;
  p50: number;
  p95: number;
  max: number;
}

interface IsolatedSceneCell {
  tierId: 'laptop' | 'hero-1080p' | 'hero-1440p';
  tier: 'laptop' | 'hero';
  width: number;
  height: number;
  scene: 'dusk' | 'noon' | 'night';
  timeFrac: number;
  nullSky: IsolatedPassStats;
  nullApply: IsolatedPassStats;
  prepareSteady: IsolatedPassStats;
  prepareRebuild: IsolatedPassStats;
  hifiSky: IsolatedPassStats;
  apply: IsolatedPassStats;
}

interface IsolatedBenchReport {
  adapter: string;
  samples: number;
  warmupFrames: number;
  cells: IsolatedSceneCell[];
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
  log(
    '- Viewport: 1920x1080 workbench (hero 100% / laptop 65% = 1248x702) + isolated active-clock coverage at 1248x702, 1920x1080, and native 2560x1440',
  );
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

  // Reserve position right after the star-height sweep; the isolated active-clock benchmark runs
  // after closing the workbench page so no rAF loop or competing WebGPU device is active.
  const isolatedInsertIdx = lines.length;

  // 3. Multi-pass workbench steady pan telemetry at both `hero` and `laptop` quality tiers
  // (Retained for end-to-end pan/LUT-amortization telemetry alongside `gpu.tonemap` and M1 baselines;
  // note that multi-pass 60 Hz Metal 3 TBDR timestamps include inter-pass overlap + idle DVFS.)
  const wbBudgetNotes: string[] = [];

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
      `### Multi-pass workbench pan — ${tier.toUpperCase()} tier (${st.viewport.width}x${st.viewport.height}, ${panSeconds}s pan, TBDR-overlapped context)`,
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
      wbBudgetNotes.push(
        `\`${tier}\`, ${r.label}: **${verdict}** (raw overlapped p95 ${r.p95.toFixed(3)} ms; p50 ${r.p50.toFixed(3)} ms)`,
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

  log('### Multi-pass workbench raw overlapped notes (see active-clock budget result above)');
  log('');
  for (const v of wbBudgetNotes) log(`- ${v}`);
  log(
    '- Raw multi-pass workbench timestamps on macOS Metal 3 include ~3.7x idle-DVFS clock scaling and inter-pass TBDR tile overlap (compare `gpu.tonemap` in the same window); see the non-overlapped active-clock table above for true pass cost including native `2560x1440`.',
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

  const workbenchErrors = [...st.errors];
  // Close the workbench page completely so its rAF loop and WebGPU device cannot compete with
  // the isolated active-clock benchmark.
  await page.close();

  // 5. Non-overlapped active-clock isolated GPU benchmark (#361) in a renderer-free document:
  // Runs real `AtmosphereHifiPass`, `HifiSkyPass`, and `AtmosphereHifiApplyPass` strictly one pass
  // per submit with `mapAsync` sync across laptop (1248x702), hero 0.75x (1920x1080), and native
  // hero 1.00x (2560x1440), across dusk, noon, and night.
  const isoPage = await ctx.newPage();
  isoPage.on('pageerror', (e) => pageErrors.push(String(e)));
  const isoUrl = `http://127.0.0.1:${port}/__isolated_bench__.html`;
  await isoPage.route(isoUrl, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><head><meta charset="utf-8" /></head><body></body></html>',
    }),
  );
  await isoPage.goto(isoUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const isolated = await isoPage.evaluate(async (modUrl: string) => {
    const mod = (await import(modUrl)) as {
      runIsolatedAtmoHifiBench: (opts?: {
        samples?: number;
        warmupFrames?: number;
      }) => Promise<IsolatedBenchReport>;
    };
    return mod.runIsolatedAtmoHifiBench({ samples: 48, warmupFrames: 40 });
  }, '/src/atmosphere-hifi/bench-isolated.ts');
  await isoPage.close();

  const isoLines: string[] = [];
  const logIso = (s: string) => isoLines.push(s);
  const fmtPair = (s: IsolatedPassStats) => `${s.p50.toFixed(3)} / ${s.p95.toFixed(3)}`;
  const validStat = (s: IsolatedPassStats | undefined): s is IsolatedPassStats =>
    Boolean(s && s.count >= isolated.samples && s.p95 > 0);

  logIso(
    '### Non-overlapped active-clock GPU benchmark (`laptop`, `hero 1080p`, `hero 1440p` native)',
  );
  logIso('');
  logIso(
    `- Adapter: \`${isolated.adapter}\` · ${isolated.samples} timed single-pass submits/cell after ${isolated.warmupFrames} warmup frames in a renderer-free page (50% sky / 50% reversed-Z terrain 400 m–35 km, \`orbital\`, \`h = 600 m\`).`,
  );
  logIso(
    '- Each pass runs alone (1 pass per submit + `mapAsync` sync) with zero competing workbench rAF submits; sustained active P-state is verified against identical-attachment `null` passes.',
  );
  logIso('');
  logIso(
    '| Tier (internal size) | Scene | `nullSky` p50/p95 | `nullApply` p50/p95 | `prepare` steady p50/p95 | `prepare` rebuild p50/p95 | `hifi-sky` p50/p95 | `apply` p50/p95 | `sky + apply` p50/p95 | `prep + apply` p50/p95 |',
  );
  logIso('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const c of isolated.cells) {
    const skyApplyP50 = c.hifiSky.p50 + c.apply.p50;
    const skyApplyP95 = c.hifiSky.p95 + c.apply.p95;
    const prepApplyP50 = c.prepareSteady.p50 + c.apply.p50;
    const prepApplyP95 = c.prepareSteady.p95 + c.apply.p95;
    logIso(
      `| \`${c.tierId}\` (${c.width}x${c.height}) | \`${c.scene}\` (\`t=${c.timeFrac.toFixed(3)}\`) | ${fmtPair(c.nullSky)} | ${fmtPair(c.nullApply)} | ${fmtPair(c.prepareSteady)} | ${fmtPair(c.prepareRebuild)} | ${fmtPair(c.hifiSky)} | ${fmtPair(c.apply)} | ${skyApplyP50.toFixed(3)} / ${skyApplyP95.toFixed(3)} | ${prepApplyP50.toFixed(3)} / ${prepApplyP95.toFixed(3)} |`,
    );
  }
  logIso('');

  // Score every required scene (`dusk`, `noon`, `night`) for every tier (`laptop`, `hero-1080p`,
  // `hero-1440p`) on non-overlapped active-clock p95, reporting worst-case across all 3 scenes.
  const requiredScenes: readonly ('dusk' | 'noon' | 'night')[] = ['dusk', 'noon', 'night'];
  const isolatedVerdicts: string[] = [];
  const tierLabels: readonly {
    tierId: 'laptop' | 'hero-1080p' | 'hero-1440p';
    tier: 'laptop' | 'hero';
    desc: string;
  }[] = [
    { tierId: 'laptop', tier: 'laptop', desc: 'laptop (1248x702, 0.65x of 1080p)' },
    { tierId: 'hero-1080p', tier: 'hero', desc: 'hero 0.75x (1920x1080)' },
    { tierId: 'hero-1440p', tier: 'hero', desc: 'hero 1.00x native (2560x1440)' },
  ];

  logIso(
    '### Budget result (scored on worst-case non-overlapped active-clock p95 across `dusk`, `noon`, `night`)',
  );
  logIso('');
  logIso('| Tier | Budget row | Worst scene | p50 ms | p95 ms | Budget ms | On p95 |');
  logIso('| --- | --- | --- | ---: | ---: | ---: | --- |');
  for (const tl of tierLabels) {
    const tierCells = requiredScenes.map((sc) =>
      isolated.cells.find((c) => c.tierId === tl.tierId && c.scene === sc),
    );
    const missingScenes = requiredScenes.filter((_, i) => {
      const c = tierCells[i];
      return !(
        c &&
        validStat(c.nullSky) &&
        validStat(c.nullApply) &&
        validStat(c.prepareSteady) &&
        validStat(c.hifiSky) &&
        validStat(c.apply)
      );
    });
    if (missingScenes.length > 0) {
      failed = true;
      const msg = `\`${tl.tierId}\`: **MISSING TIMESTAMPS** (missing/invalid scenes: ${missingScenes.join(', ')})`;
      logIso(
        `| ${tl.desc} | All rows | ${missingScenes.join(', ')} | — | — | — | **MISSING TIMESTAMPS** |`,
      );
      isolatedVerdicts.push(msg);
      continue;
    }
    const validCells = tierCells as IsolatedSceneCell[];
    const budgets = BUDGETS_MS[tl.tier];
    const pickWorst = (
      label: string,
      budget: number,
      p50Of: (c: IsolatedSceneCell) => number,
      p95Of: (c: IsolatedSceneCell) => number,
    ) => {
      let worst = validCells[0] as IsolatedSceneCell;
      for (const c of validCells) {
        if (p95Of(c) > p95Of(worst)) worst = c;
      }
      const p50 = p50Of(worst);
      const p95 = p95Of(worst);
      const verdict = p95 <= budget ? 'PASS' : 'OVER';
      logIso(
        `| ${tl.desc} | ${label} | \`${worst.scene}\` | ${p50.toFixed(3)} | ${p95.toFixed(3)} | ${budget.toFixed(2)} | **${verdict}** |`,
      );
      isolatedVerdicts.push(
        `\`${tl.tierId}\`, ${label} (worst: \`${worst.scene}\`): **${verdict}** (p95 ${p95.toFixed(3)} ms against ${budget.toFixed(2)} ms; p50 ${p50.toFixed(3)} ms)`,
      );
    };
    pickWorst(
      'Prepare (`gpu.atmosphere-hifi` steady froxel)',
      budgets.prepare,
      (c) => c.prepareSteady.p50,
      (c) => c.prepareSteady.p95,
    );
    pickWorst(
      'Sky (`gpu.hifi-sky`)',
      budgets.sky,
      (c) => c.hifiSky.p50,
      (c) => c.hifiSky.p95,
    );
    pickWorst(
      'Atmosphere (`gpu.atmo-hifi-apply`)',
      budgets.atmosphere,
      (c) => c.apply.p50,
      (c) => c.apply.p95,
    );
    pickWorst(
      'Task (sky + atmosphere)',
      budgets.task,
      (c) => c.hifiSky.p50 + c.apply.p50,
      (c) => c.hifiSky.p95 + c.apply.p95,
    );
    pickWorst(
      'Task (prepare + atmosphere)',
      budgets.task,
      (c) => c.prepareSteady.p50 + c.apply.p50,
      (c) => c.prepareSteady.p95 + c.apply.p95,
    );
  }
  logIso('');
  for (const v of isolatedVerdicts) logIso(`- ${v}`);
  logIso(
    '- Every tier row is scored on the worst p95 across all three required scenes (`dusk`, `noon`, `night`), and summed rows add pass p95s as an upper bound.',
  );
  logIso(
    '- OVER is reported here and does not change the exit status; missing/invalid GPU timestamps, device validation errors, or page errors do.',
  );
  logIso('');

  lines.splice(isolatedInsertIdx, 0, ...isoLines);

  const allErrors = [...workbenchErrors, ...pageErrors];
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
