// GPU checks for render-sky (docs/tasks/render-sky.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Runs workbench/sky.html in Chromium at 1920x1080 and
// prints a Markdown report to paste into the pull request / log.
//
//   pnpm bench --gpu-check render-sky
//   node tools/bench/gpu-checks/render-sky.ts
//
// Options:
//   --headless        software/headless Chromium (numbers are then NOT performance figures)
//   --seconds=N       pan capture duration in seconds (default 10)
//   --out=DIR         directory to save full-resolution preset screenshots (optional)
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
//
// Checks (from docs/tasks/render-sky.md):
//   1. Sky pass GPU time at 1920x1080 (budget: 1.5 ms on an integrated GPU)
//   2. Full-resolution screenshots of the four presets (great, orbital, tuned, small) at
//      noon and at the day/night edge (plus great-ring eclipse & night arch)
//   3. A 10 s capture of a slow pan, verifying steady frame rate and zero errors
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
const panSeconds = Number(args.get('seconds') ?? 10);
const outDir = args.get('out') ?? '';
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
    name: 'great-noon',
    scene: {
      preset: 'great',
      timeFrac: 0.0,
      heightM: 320,
      yaw: 0,
      pitch: 0.42,
      fovDeg: 80,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'great-edge-eclipse',
    scene: {
      preset: 'great',
      timeFrac: 0.275,
      heightM: 320,
      yaw: 0,
      pitch: 1.48,
      fovDeg: 55,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'great-night',
    scene: {
      preset: 'great',
      timeFrac: 0.5,
      heightM: 320,
      yaw: 0,
      pitch: 0.42,
      fovDeg: 80,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'orbital-noon',
    scene: {
      preset: 'orbital',
      timeFrac: 0.0,
      heightM: 320,
      yaw: 0,
      pitch: 0.28,
      fovDeg: 80,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'orbital-dusk',
    scene: {
      preset: 'orbital',
      timeFrac: 0.245,
      heightM: 320,
      yaw: 0,
      pitch: 0.12,
      fovDeg: 80,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'tuned-noon',
    scene: {
      preset: 'tuned',
      timeFrac: 0.0,
      heightM: 320,
      yaw: 0,
      pitch: 0.45,
      fovDeg: 85,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'tuned-night',
    scene: {
      preset: 'tuned',
      timeFrac: 0.5,
      heightM: 20_000,
      yaw: 0,
      pitch: 0.45,
      fovDeg: 85,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'small-noon',
    scene: {
      preset: 'small',
      light: 'artificial',
      timeFrac: 0.0,
      heightM: 320,
      yaw: 0,
      pitch: 0.5,
      fovDeg: 90,
      playing: false,
      hud: false,
    },
  },
  {
    name: 'small-dusk',
    scene: {
      preset: 'small',
      light: 'orbital',
      timeFrac: 0.24,
      heightM: 320,
      yaw: 0,
      pitch: 0.45,
      fovDeg: 90,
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
const url = `${base}workbench/sky.html?still=1&hud=0`;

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
  if (s.fatal) throw new Error(`sky workbench failed: ${s.fatal}`);

  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-sky GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(`- Adapter: ${gpuInfo || s.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log('- Viewport: 1920x1080, dpr 1');
  log('');

  // 1. Capture full-resolution screenshots of the four presets at noon and day/night edge.
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    log('### Preset screenshots');
    log('');
    for (const shot of SHOTS) {
      await page.evaluate((sc) => {
        (globalThis as unknown as { __wb: WbHandle }).__wb.setScene(sc);
      }, shot.scene);
      await page.waitForTimeout(120);
      const file = join(outDir, `${shot.name}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
      log(`- \`${shot.name}.jpg\``);
    }
    log('');
  }

  // 2. Slow pan capture (default 10 s) on great ring at day/night edge + GPU/CPU histograms.
  await page.evaluate(() => {
    const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
    wb.setScene({
      preset: 'great',
      timeFrac: 0.275,
      heightM: 320,
      yaw: 0,
      pitch: 0.42,
      fovDeg: 80,
      playing: false,
      hud: false,
    });
    wb.startPan(0.18);
  });
  await page.waitForTimeout(2000); // warm-up
  const f0 = (await state()).frames;
  const t0 = Date.now();
  await page.waitForTimeout(panSeconds * 1000);
  s = await state();
  await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stopPan());
  const fps = ((s.frames - f0) * 1000) / Math.max(1, Date.now() - t0);

  log(`### ${panSeconds} s slow pan & sky pass GPU time (budget: 1.5 ms at 1080p)`);
  log('');
  log(`- ${fps.toFixed(1)} fps (${(1000 / Math.max(fps, 0.01)).toFixed(2)} ms/frame)`);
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
