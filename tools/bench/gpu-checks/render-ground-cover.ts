// Real-GPU check for render-ground-cover (docs/tasks/render-ground-cover.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Runs packages/render/workbench/groundcover.html in
// Chromium at 1920x1080 headless Metal/Vulkan WebGPU (defaulting headless on macOS so it never
// steals focus) and writes performance tables, reference screenshots, and a 30 s walk WebM video.
//
//   pnpm bench --headless --gpu-check render-ground-cover
//   node tools/bench/gpu-checks/render-ground-cover.ts [--seconds=30] [--out=DIR] [--headed]
import { mkdir, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type LaunchOptions } from 'playwright';
import { createServer } from 'vite';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = !args.has('headed');
const walkSeconds = Math.max(4, Number(args.get('seconds') ?? 30));
const noVideo = args.has('no-video');
const noShots = args.has('no-shots');
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-ground-cover`,
);
const outDir = noShots && noVideo ? '' : (args.get('out') ?? defaultOutDir);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

const LOW_BUDGET_MS = 1.0;

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface GroundCoverStats {
  enabled: boolean;
  speedMps: number;
  maxRangeM: number;
  drawnCells: number;
  residentWindowTiles: number;
  quality: 'low' | 'high';
  lastEncodeCpuMs: number;
}

interface WbState {
  ready: boolean;
  fps: number;
  adapter: string;
  timestamps: boolean;
  stats: {
    frames: number;
    passes: string[];
    ackedCameraRev: number;
    groundCover: GroundCoverStats | null;
  } | null;
  errors: string[];
  hists: Record<string, WbHist>;
}

interface WbHandle {
  stats(): WbState;
  setScene(opts: Record<string, unknown>): number;
}

function launchOpts(): LaunchOptions {
  const gpuArgs =
    process.platform === 'linux'
      ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan']
      : ['--enable-unsafe-webgpu'];
  const opts: LaunchOptions = { headless, args: gpuArgs };
  const channel = args.get('channel');
  if (channel) opts.channel = channel;
  else if (process.env.ARCWARD_CHROMIUM) opts.executablePath = process.env.ARCWARD_CHROMIUM;
  else if (headless && process.platform === 'darwin') opts.channel = 'chromium';
  return opts;
}

function isSoftwareAdapter(adapterText: string): boolean {
  return /swiftshader|llvmpipe|software|warp|lavapipe/i.test(adapterText);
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
const url = `${base}workbench/groundcover.html?quality=low&hud=0`;

const browser: Browser = await chromium.launch(launchOpts());
const browserVersion = browser.version();
const report: string[] = [];
const push = (s: string) => {
  report.push(s);
  console.error(s);
};

async function waitFrames(page: import('playwright').Page, deltaFrames: number): Promise<WbState> {
  const start = await page.evaluate(
    () => (globalThis as unknown as { __wb: WbHandle }).__wb.stats().stats?.frames ?? 0,
  );
  await page.waitForFunction(
    (target: number) =>
      ((globalThis as unknown as { __wb: WbHandle }).__wb.stats().stats?.frames ?? 0) >= target,
    start + deltaFrames,
    { timeout: 20_000 },
  );
  return page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.stats());
}

async function applySceneAndSettle(
  page: import('playwright').Page,
  opts: Record<string, unknown>,
  frames = 8,
): Promise<WbState> {
  const rev = await page.evaluate(
    (o) => (globalThis as unknown as { __wb: WbHandle }).__wb.setScene(o),
    opts,
  );
  await page.waitForFunction(
    (r: number) =>
      ((globalThis as unknown as { __wb: WbHandle }).__wb.stats().stats?.ackedCameraRev ?? 0) >= r,
    rev,
    { timeout: 15_000 },
  );
  return waitFrames(page, frames);
}

try {
  if (outDir) await mkdir(outDir, { recursive: true });

  // Phase 1: Measure low & high GPU performance, speed > 50 m/s cutoff, and capture reference shots.
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(
    () => Boolean((globalThis as unknown as { __wb?: WbHandle }).__wb?.stats().ready),
    undefined,
    { timeout: 30_000 },
  );

  // Measure Low Quality walk (30 m radius, budget <= 1.0 ms) for 6.5 s to span a full 5 s obs window.
  await applySceneAndSettle(page, {
    quality: 'low',
    ts0: 14,
    s: 22,
    u: 42,
    eyeHeightM: 1.75,
    yaw: 0.35,
    pitch: -0.22,
    timeFrac: 0.44,
    provinceStyleId: '',
    speedMps: 4.5,
    autoWalk: true,
    enabled: true,
    hud: false,
  });
  await page.waitForTimeout(6_200);
  const lowState = await waitFrames(page, 2);

  const gpuLow = lowState.hists['gpu.groundcover'];
  const frameLow = lowState.hists['render.frame'];
  const adapterText = lowState.adapter || 'unknown';
  if (isSoftwareAdapter(adapterText)) {
    throw new Error(`--gpu-check refused: software GPU adapter (${adapterText})`);
  }

  // Capture representative screenshots across quality tiers & scenes.
  const shots: { name: string; opts: Record<string, unknown> }[] = [
    {
      name: 'meadow-low',
      opts: {
        quality: 'low',
        ts0: 14,
        s: 22,
        u: 42,
        eyeHeightM: 1.75,
        yaw: 0.35,
        pitch: -0.22,
        timeFrac: 0.44,
        provinceStyleId: '',
        autoWalk: false,
        enabled: true,
        hud: false,
      },
    },
    {
      name: 'meadow-high',
      opts: {
        quality: 'high',
        ts0: 14,
        s: 22,
        u: 42,
        eyeHeightM: 1.75,
        yaw: 0.35,
        pitch: -0.22,
        timeFrac: 0.44,
        provinceStyleId: '',
        autoWalk: false,
        enabled: true,
        hud: false,
      },
    },
    {
      name: 'meadow-off',
      opts: {
        quality: 'high',
        ts0: 14,
        s: 22,
        u: 42,
        eyeHeightM: 1.75,
        yaw: 0.35,
        pitch: -0.22,
        timeFrac: 0.44,
        provinceStyleId: '',
        autoWalk: false,
        enabled: false,
        hud: false,
      },
    },
    {
      name: 'redwold-fern',
      opts: {
        quality: 'high',
        ts0: 14,
        s: 26,
        u: 58,
        eyeHeightM: 1.7,
        yaw: 0.65,
        pitch: -0.18,
        timeFrac: 0.46,
        provinceStyleId: 'redwold',
        autoWalk: false,
        enabled: true,
        hud: false,
      },
    },
    {
      name: 'dusk-translucent',
      opts: {
        quality: 'high',
        ts0: 14,
        s: 22,
        u: 42,
        eyeHeightM: 1.4,
        yaw: 0.05,
        pitch: -0.06,
        timeFrac: 0.275,
        provinceStyleId: '',
        autoWalk: false,
        enabled: true,
        hud: false,
      },
    },
  ];

  for (const shot of shots) {
    await applySceneAndSettle(page, shot.opts, 6);
    if (!noShots && outDir) {
      await page.screenshot({ path: join(outDir, `${shot.name}.png`), type: 'png' });
    }
  }

  // Measure High Quality walk for a fresh 5 s obs window.
  await applySceneAndSettle(page, {
    quality: 'high',
    ts0: 14,
    s: 22,
    u: 42,
    eyeHeightM: 1.75,
    yaw: 0.35,
    pitch: -0.22,
    timeFrac: 0.44,
    provinceStyleId: '',
    speedMps: 4.5,
    autoWalk: true,
    enabled: true,
    hud: false,
  });
  await page.waitForTimeout(6_200);
  const highState = await waitFrames(page, 2);
  const gpuHigh = highState.hists['gpu.groundcover'];

  // Verify speed > 50 m/s automatically shuts groundcover off cleanly.
  const fastState = await applySceneAndSettle(
    page,
    {
      quality: 'low',
      speedMps: 75,
      autoWalk: true,
      enabled: true,
    },
    20,
  );
  const fastOffOk =
    (fastState.stats?.groundCover?.speedMps ?? 0) > 50 &&
    fastState.stats?.groundCover?.enabled === false &&
    fastState.stats?.groundCover?.drawnCells === 0;

  await page.close();
  await ctx.close();

  // Phase 2: Record walking video (default 30 s) to verify no swimming or popping blades.
  let videoSaved = '';
  let walkErrors: string[] = [];
  if (!noVideo && outDir) {
    const vCtx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      recordVideo: { dir: outDir, size: { width: 1280, height: 720 } },
    });
    const vPage = await vCtx.newPage();
    vPage.on('pageerror', (err) => walkErrors.push(err.message));
    await vPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await vPage.waitForFunction(
      () => Boolean((globalThis as unknown as { __wb?: WbHandle }).__wb?.stats().ready),
      undefined,
      { timeout: 30_000 },
    );
    await applySceneAndSettle(vPage, {
      quality: 'high',
      ts0: 14,
      s: 16,
      u: 38,
      eyeHeightM: 1.75,
      yaw: 0.3,
      pitch: -0.2,
      timeFrac: 0.44,
      provinceStyleId: '',
      speedMps: 4.5,
      autoWalk: true,
      enabled: true,
      hud: false,
    });
    await vPage.waitForTimeout(walkSeconds * 1000);
    const vFinal = await vPage.evaluate(() =>
      (globalThis as unknown as { __wb: WbHandle }).__wb.stats(),
    );
    walkErrors = [...walkErrors, ...vFinal.errors];
    const video = vPage.video();
    await vPage.close();
    const rawVideoPath = video ? await video.path() : null;
    await vCtx.close();
    if (rawVideoPath) {
      const targetPath = join(outDir, 'groundcover-walk.webm');
      await unlink(targetPath).catch(() => {});
      await rename(rawVideoPath, targetPath);
      videoSaved = targetPath;
    }
  }

  const fmtHist = (label: string, h: WbHist | undefined) =>
    h
      ? `| ${label} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`
      : `| ${label} | 0 | - | - | - | - |`;

  const lowPass = !!gpuLow && gpuLow.p95 <= LOW_BUDGET_MS;
  const allErrors = [...pageErrors, ...lowState.errors, ...highState.errors, ...walkErrors];

  push('## render-ground-cover GPU check');
  push(`- Browser: ${browserVersion}`);
  push(`- Adapter: ${adapterText}`);
  push(`- Headless: ${headless}`);
  push(`- Timestamps: ${lowState.timestamps}`);
  push(`- Resolution: 1920x1080`);
  push('');
  push('| Metric | Count | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) |');
  push('| --- | ---: | ---: | ---: | ---: | ---: |');
  push(fmtHist('gpu.groundcover (low, 30m)', gpuLow));
  push(fmtHist('gpu.groundcover (high, 60m)', gpuHigh));
  push(fmtHist('render.frame (CPU, low)', frameLow));
  push('');
  push(
    `- **Budget check (low quality <= ${LOW_BUDGET_MS.toFixed(2)} ms):** ${lowPass ? 'PASS' : 'FAIL'}`,
  );
  push(
    `- **Speed > 50 m/s cutoff:** ${fastOffOk ? 'PASS' : 'FAIL'} (speed=${fastState.stats?.groundCover?.speedMps.toFixed(1) ?? '?'} m/s, cells=${fastState.stats?.groundCover?.drawnCells ?? '?'})`,
  );
  push(`- **Walk video (${walkSeconds}s):** ${videoSaved || '(skipped)'}`);
  push(`- **Errors:** ${allErrors.length === 0 ? '0' : allErrors.join('; ')}`);

  console.log(report.join('\n'));
  if (!lowPass || !fastOffOk || allErrors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
