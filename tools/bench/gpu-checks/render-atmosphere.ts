// GPU checks for render-atmosphere (docs/tasks/render-atmosphere.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Runs workbench/atmosphere.html in Chromium at
// 1920x1080 and prints a Markdown report to paste into the pull request / log.
//
//   pnpm bench --gpu-check render-atmosphere
//   node tools/bench/gpu-checks/render-atmosphere.ts
//
// Options:
//   --headless        software/headless Chromium (numbers are then NOT performance figures)
//   --seconds=N       pan capture duration in seconds (default 8)
//   --out=DIR         directory to save full-resolution preset screenshots
//                     (default: docs/log/gpu/YYYY-MM-DD-render-atmosphere)
//   --no-shots        skip screenshot capture
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
//
// Checks (from docs/tasks/render-atmosphere.md):
//   1. Atmosphere pass GPU time at 1920x1080 (budget: 1 ms on an integrated GPU)
//   2. Full-resolution screenshots at the terrain/sky boundary for each preset
//      (great, orbital, tuned, small) plus atmosphere-off comparison and great-ring eclipse edge
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = args.has('headless');
const panSeconds = Number(args.get('seconds') ?? 8);
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-atmosphere`,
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
  hists: Record<string, WbHist>;
  atmos: { lutRebuilds: number; lastEncodeCpuMs: number; enabled: boolean };
  terrain: { selectedTiles: number; drawnTiles: number };
}
interface WbHandle {
  stats(): WbState;
  setScene(opts: Record<string, unknown>): void;
  startPan(radPerSec: number): void;
  stopPan(): void;
}

interface Shot {
  name: string;
  scene: Record<string, unknown>;
}

const SHOTS: readonly Shot[] = [
  {
    name: 'orbital-boundary-off',
    scene: {
      preset: 'orbital',
      timeFrac: 0.5,
      heightM: 2_400,
      yaw: 0,
      pitch: -0.02,
      fovDeg: 62,
      enabled: false,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'orbital-boundary-on',
    scene: {
      preset: 'orbital',
      timeFrac: 0.5,
      heightM: 2_400,
      yaw: 0,
      pitch: -0.02,
      fovDeg: 62,
      enabled: true,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'orbital-boundary-dusk',
    scene: {
      preset: 'orbital',
      timeFrac: 0.258,
      heightM: 2_400,
      yaw: 0,
      pitch: 0.0,
      fovDeg: 62,
      enabled: true,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'great-boundary-noon',
    scene: {
      preset: 'great',
      timeFrac: 0.5,
      heightM: 2_400,
      yaw: 0,
      pitch: -0.02,
      fovDeg: 62,
      enabled: true,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'great-boundary-eclipse',
    scene: {
      preset: 'great',
      timeFrac: 0.215,
      heightM: 2_400,
      yaw: 0,
      pitch: -0.01,
      fovDeg: 62,
      enabled: true,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'tuned-boundary-noon',
    scene: {
      preset: 'tuned',
      timeFrac: 0.5,
      heightM: 2_400,
      yaw: 0,
      pitch: 0.02,
      fovDeg: 68,
      enabled: true,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'small-boundary-noon',
    scene: {
      preset: 'small',
      timeFrac: 0.5,
      heightM: 2_400,
      yaw: 0,
      pitch: 0.03,
      fovDeg: 70,
      enabled: true,
      playing: false,
      hud: false,
    },
  },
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
const url = `${base}workbench/atmosphere.html?still=1&hud=0`;

const browser = await chromium.launch({
  headless,
  ...(args.get('channel') ? { channel: args.get('channel') } : {}),
  ...(process.env.ARCWARD_CHROMIUM && !args.get('channel')
    ? { executablePath: process.env.ARCWARD_CHROMIUM }
    : {}),
  args: headless
    ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan']
    : ['--enable-unsafe-webgpu', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
});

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
  let s = await state();
  if (s.fatal) throw new Error(`atmosphere workbench failed: ${s.fatal}`);

  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-atmosphere GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(`- Adapter: ${gpuInfo || s.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log('- Viewport: 1920x1080, dpr 1');
  log('');

  // 1. Capture full-resolution screenshots at the terrain/sky boundary for every preset.
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    log('### Terrain/sky boundary screenshots');
    log('');
    for (const shot of SHOTS) {
      await page.evaluate((sc) => {
        (globalThis as unknown as { __wb: WbHandle }).__wb.setScene(sc);
      }, shot.scene);
      // Wait for terrain worker tiles to settle so near & far terrain are fully drawn.
      await page.waitForTimeout(800);
      const file = join(outDir, `${shot.name}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
      const st = await state();
      log(
        `- \`${shot.name}.jpg\` (tiles drawn ${st.terrain.drawnTiles}/${st.terrain.selectedTiles}, LUT rebuilds ${st.atmos.lutRebuilds})`,
      );
    }
    log('');
  }

  // 2. Measure atmosphere pass GPU time & steady FPS during a slow horizon pan on orbital preset.
  await page.evaluate(() => {
    const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
    wb.setScene({
      preset: 'orbital',
      timeFrac: 0.5,
      heightM: 600,
      yaw: 0,
      pitch: 0.02,
      fovDeg: 65,
      enabled: true,
      playing: false,
      hud: false,
    });
    wb.startPan(0.12);
  });
  await page.waitForTimeout(2000); // warm-up & stream tiles
  const f0 = (await state()).frames;
  const t0 = Date.now();
  await page.waitForTimeout(panSeconds * 1000);
  s = await state();
  await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stopPan());
  const fps = ((s.frames - f0) * 1000) / Math.max(1, Date.now() - t0);

  log(`### ${panSeconds} s horizon pan & atmosphere pass GPU time (budget: 1.0 ms at 1080p)`);
  log('');
  log(`- ${fps.toFixed(1)} fps (${(1000 / Math.max(fps, 0.01)).toFixed(2)} ms/frame)`);
  log(`- Precomputed LUT rebuilds: ${s.atmos.lutRebuilds}`);
  log('');
  log('| Histogram (last 5 s window) | count | p50 ms | p95 ms | p99 ms | max ms |');
  log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const [n, h] of Object.entries(s.hists).sort()) {
    if (!n.startsWith('render.') && !n.startsWith('gpu.')) continue;
    log(
      `| ${n} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
    );
  }
  if (!Object.keys(s.hists).some((n) => n.startsWith('gpu.'))) {
    log('');
    log('No `gpu.*` histograms: this adapter does not expose `timestamp-query`.');
  }
  log('');
  log(`- Errors reported: ${s.errors.length ? s.errors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
} finally {
  await browser.close();
  await server.close();
}
