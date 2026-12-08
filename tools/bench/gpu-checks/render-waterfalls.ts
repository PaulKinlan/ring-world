// GPU checks for render-waterfalls (docs/tasks/render-waterfalls.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Runs `workbench/waterfalls.html` at 1920x1080
// on both `laptop` and `hero` tiers and prints a Markdown report to paste into the PR / log.
//
//   pnpm bench --gpu-check render-waterfalls
//   node tools/bench/gpu-checks/render-waterfalls.ts
//
// Options:
//   --headless        software/headless Chromium (numbers are then NOT performance figures)
//   --seconds=N       animated mist capture duration in seconds (default 10)
//   --out=DIR         directory to save screenshots + WebM (default: docs/log/gpu/YYYY-MM-DD-render-waterfalls)
//   --no-shots        skip screenshot/video capture
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
import { mkdir, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

const BUDGET_LAPTOP_MS = 0.4;
const BUDGET_HERO_MS = 1.0;

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const mistSeconds = Number(args.get('seconds') ?? 10);
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-waterfalls`,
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
interface WbState {
  ready: boolean;
  fatal: string;
  fps: number;
  frames: number;
  passes: string[];
  adapter: string;
  errors: string[];
  waterfalls: {
    registeredFeatures: number;
    drawnRibbons: number;
    drawnBillboards: number;
    drawnVolumes: number;
    lastEncodeCpuMs: number;
  };
  hists: Record<string, WbHist>;
}
interface WbHandle {
  stats(): WbState;
  setScene(opts: Record<string, unknown>): void;
  clearErrors(): void;
}

interface Shot {
  readonly name: string;
  readonly scene: Record<string, unknown>;
}

const SHOTS: readonly Shot[] = [
  {
    name: '01-cascade-10m-base',
    scene: {
      preset: 'cascade-10m',
      viewMode: 'base',
      tier: 'hero',
      timeFrac: 0.46,
      dry: false,
      playing: true,
      hud: false,
    },
  },
  {
    name: '02-cataract-300m-base-laptop',
    scene: {
      preset: 'cataract-300m',
      viewMode: 'base',
      tier: 'laptop',
      timeFrac: 0.46,
      dry: false,
      playing: true,
      hud: false,
    },
  },
  {
    name: '03-cataract-300m-base-hero',
    scene: {
      preset: 'cataract-300m',
      viewMode: 'base',
      tier: 'hero',
      timeFrac: 0.46,
      dry: false,
      playing: true,
      hud: false,
    },
  },
  {
    name: '04-rim-cascade-5km-200km',
    scene: {
      preset: 'rim-cascade-5km',
      viewMode: 'rim-200km',
      tier: 'laptop',
      timeFrac: 0.42,
      dry: false,
      playing: true,
      hud: false,
    },
  },
  {
    name: '05-rim-cascade-5km-close',
    scene: {
      preset: 'rim-cascade-5km',
      viewMode: 'rim-close',
      tier: 'hero',
      timeFrac: 0.42,
      dry: false,
      playing: true,
      hud: false,
    },
  },
];

async function runTierWindow(
  baseUrl: string,
  browser: import('playwright').Browser,
  tier: 'laptop' | 'hero',
  seconds: number,
  recordVideoDir?: string,
): Promise<{
  state: WbState;
  fps: number;
  videoPath?: string;
}> {
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    ...(recordVideoDir
      ? { recordVideo: { dir: recordVideoDir, size: { width: 1280, height: 720 } } }
      : {}),
  });
  try {
    const page = await context.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error') console.error('[page]', m.text());
    });
    const url = `${baseUrl}workbench/waterfalls.html?preset=cataract-300m&tier=${tier}&hud=0`;
    await page.goto(url);
    await page.waitForFunction(
      () => {
        const st = (
          globalThis as unknown as { __WATERFALLS_WB__?: WbHandle }
        ).__WATERFALLS_WB__?.stats();
        return !!st && (st.ready || st.fatal !== '');
      },
      undefined,
      { timeout: 30_000 },
    );
    const readStats = () =>
      page.evaluate(() =>
        (globalThis as unknown as { __WATERFALLS_WB__: WbHandle }).__WATERFALLS_WB__.stats(),
      );
    let st = await readStats();
    if (st.fatal) throw new Error(`waterfalls workbench (${tier}) failed: ${st.fatal}`);

    await page.waitForTimeout(1500);
    const f0 = (await readStats()).frames;
    const t0 = Date.now();
    await page.waitForTimeout(seconds * 1000);
    st = await readStats();
    const fps = ((st.frames - f0) * 1000) / Math.max(1, Date.now() - t0);
    const vid = recordVideoDir ? await page.video()?.path() : undefined;
    await page.close();
    return { state: st, fps, ...(vid ? { videoPath: vid } : {}) };
  } finally {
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
const allErrors: string[] = [];

try {
  if (outDir) await mkdir(outDir, { recursive: true });

  // 1. Capture screenshots across all presets & required angles (300 m base, 200 km rim cascade).
  const shotPage = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });
  shotPage.on('console', (m) => {
    if (m.type() === 'error') allErrors.push(`[page] ${m.text()}`);
  });
  await shotPage.goto(`${base}workbench/waterfalls.html?hud=0`);
  await shotPage.waitForFunction(
    () => {
      const st = (
        globalThis as unknown as { __WATERFALLS_WB__?: WbHandle }
      ).__WATERFALLS_WB__?.stats();
      return !!st && (st.ready || st.fatal !== '');
    },
    undefined,
    { timeout: 30_000 },
  );
  const readShotState = () =>
    shotPage.evaluate(() =>
      (globalThis as unknown as { __WATERFALLS_WB__: WbHandle }).__WATERFALLS_WB__.stats(),
    );
  const initSt = await readShotState();
  if (initSt.fatal) throw new Error(`waterfalls workbench failed: ${initSt.fatal}`);

  const gpuInfo = await shotPage.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-waterfalls GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(`- Adapter: ${gpuInfo || initSt.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log('- Viewport: 1920x1080, dpr 1');
  log('');

  if (outDir) {
    log('### Screenshots (10 m, 300 m base, 5 km rim cascade at 200 km & close)');
    log('');
    for (const shot of SHOTS) {
      const beforeFrames = (await readShotState()).frames;
      await shotPage.evaluate((sc) => {
        (globalThis as unknown as { __WATERFALLS_WB__: WbHandle }).__WATERFALLS_WB__.setScene(sc);
      }, shot.scene);
      await shotPage.waitForFunction(
        (target) =>
          (globalThis as unknown as { __WATERFALLS_WB__: WbHandle }).__WATERFALLS_WB__.stats()
            .frames >= target,
        beforeFrames + 8,
        { timeout: 15_000 },
      );
      await shotPage.waitForTimeout(350);
      const file = join(outDir, `${shot.name}.png`);
      await shotPage.screenshot({ path: file });
      const st = await readShotState();
      log(
        `- \`${shot.name}.png\` (ribbons=${st.waterfalls.drawnRibbons}, vol=${st.waterfalls.drawnVolumes}, bb=${st.waterfalls.drawnBillboards}, encode=${st.waterfalls.lastEncodeCpuMs.toFixed(3)}ms)`,
      );
    }
    log('');
  }
  const sShots = await readShotState();
  allErrors.push(...sShots.errors);
  await shotPage.close();

  // 2. Measure 1080p laptop (budget 0.4 ms) and hero (budget 1.0 ms) + 10 s mist capture.
  const laptopRun = await runTierWindow(
    base,
    browser,
    'laptop',
    Math.max(3, Math.round(mistSeconds * 0.5)),
  );
  const heroRun = await runTierWindow(base, browser, 'hero', mistSeconds, outDir || undefined);
  allErrors.push(...laptopRun.state.errors, ...heroRun.state.errors);

  if (outDir && heroRun.videoPath) {
    const dest = join(outDir, `mist-${mistSeconds}s.webm`);
    await rename(heroRun.videoPath, dest);
    log(`- Animated ${mistSeconds} s mist capture: \`mist-${mistSeconds}s.webm\``);
    log('');
  }

  for (const [label, run, budget] of [
    ['Laptop tier (1080p, soft mist billboards)', laptopRun, BUDGET_LAPTOP_MS],
    ['Hero tier (1080p, ray-marched mist volume)', heroRun, BUDGET_HERO_MS],
  ] as const) {
    const wfHist = run.state.hists['gpu.waterfalls'];
    const p95Status = wfHist
      ? wfHist.p95 <= budget
        ? 'PASS'
        : `OVER ${budget.toFixed(2)} ms`
      : 'n/a';
    log(`### ${label} — budget ${budget.toFixed(1)} ms (${p95Status})`);
    log('');
    log(`- ${run.fps.toFixed(1)} fps (${(1000 / Math.max(run.fps, 0.01)).toFixed(2)} ms/frame)`);
    log('');
    log('| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |');
    log('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [n, h] of Object.entries(run.state.hists).sort()) {
      if (!n.startsWith('render.') && !n.startsWith('gpu.')) continue;
      log(
        `| ${n} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
      );
    }
    log('');
  }

  log(`- Errors reported: ${allErrors.length ? allErrors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
  if (allErrors.length > 0) process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
