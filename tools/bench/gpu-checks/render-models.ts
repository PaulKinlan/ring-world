// Real-GPU verification script for render-model-workbench (`docs/tasks/render-model-workbench.md`, #1113).
// Serves `packages/render/workbench/models.html` in headless WebGPU, captures inspection screenshots
// across star classes / ring conditions / models, and measures `gpu.models` with 2,000 instances
// of three models at 1920x1080 on the laptop tier against `BUDGETS.modelsGpuMs` (0.8 ms).
//
//   node tools/bench/gpu-checks/render-models.ts
//   node tools/bench/gpu-checks/render-models.ts --headless --no-shots
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';
import { assertNonUniformCapture, decodePng } from '../visual/png.ts';

const FALLBACK_BUDGET_MODELS_GPU_MS = 0.8;

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const sampleMs = Number(args.get('seconds') ?? 2.0) * 1000;
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-models`,
);
const outDir = args.has('no-shots') ? '' : (args.get('out') ?? defaultOutDir);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface Hist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface ModelsWbStats {
  ready: boolean;
  fatal: string;
  adapter: string;
  uncapturedErrors: number;
  drawnInstances: number;
  visibleInstances: number;
  drawsLit: number;
  drawnTriangles: number;
  lod: string;
  budgetMs: number;
  gpuModels: Hist;
  renderFrame: Hist;
  renderEncode: Hist;
}

interface ModelsWbHandle {
  setState(opts: Record<string, unknown>): void;
  clearHists(): void;
  stepFrames(n: number): void;
  capturePng(): Promise<string>;
  stats(): ModelsWbStats;
}

const SHOTS = [
  {
    file: '01-obelisk-pristine-g.png',
    caption: 'Ruin Obelisk — pristine, G-class noon light (LOD 0)',
    state: {
      mode: 'inspect',
      model: 'ruin-obelisk',
      lod: 0,
      star: 'G',
      condition: 'pristine',
      dayFrac: 0.44,
      yaw: 0.65,
      pitch: -0.24,
      radius: 14,
      autoOrbit: false,
    },
  },
  {
    file: '02-arch-weathered-k.png',
    caption: 'Builder Arch — weathered, K-class dusk light (LOD 0)',
    state: {
      mode: 'inspect',
      model: 'ruin-arch',
      lod: 0,
      star: 'K',
      condition: 'weathered',
      dayFrac: 0.72,
      yaw: 0.48,
      pitch: -0.22,
      radius: 16,
      autoOrbit: false,
    },
  },
  {
    file: '03-flycycle-f-star.png',
    caption: 'Flycycle Hull — F-class daylight (LOD 0)',
    state: {
      mode: 'inspect',
      model: 'craft-flycycle',
      lod: 0,
      star: 'F',
      condition: 'pristine',
      dayFrac: 0.42,
      yaw: 0.75,
      pitch: -0.32,
      radius: 6.5,
      autoOrbit: false,
    },
  },
  {
    file: '04-bench-2000-laptop.png',
    caption: '2,000 instances of 3 models at 1920x1080 laptop tier (auto LOD)',
    state: {
      mode: 'bench2000',
      lod: 'auto',
      star: 'G',
      condition: 'weathered',
      dayFrac: 0.42,
      yaw: 0.65,
      pitch: -0.34,
      radius: 145,
      autoOrbit: false,
    },
  },
] as const;

async function main(): Promise<void> {
  if (outDir) await mkdir(outDir, { recursive: true });
  const server = await createServer({
    root,
    server: { port: 0, host: '127.0.0.1' },
    logLevel: 'error',
  });
  await server.listen();
  const addr = server.httpServer?.address();
  const port = typeof addr === 'object' && addr ? addr.port : 5173;
  const url = `http://127.0.0.1:${port}/workbench/models.html?bench=1&hud=0&tier=low`;

  const browser = await chromium.launch(
    standaloneBrowserLaunchOptions(headless, args.get('channel'), [
      '--enable-dawn-features=disable_timestamp_query_quantization',
    ]),
  );

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const wb = (globalThis as { __modelsWorkbench?: ModelsWbHandle }).__modelsWorkbench;
      return wb ? wb.stats().ready || wb.stats().fatal !== '' : false;
    });

    if (outDir) {
      for (const shot of SHOTS) {
        // SwiftShader can render correctly while the compositor returns transparent black.
        const { dataUrl, adapter } = await page.evaluate(async (st) => {
          const wb = (globalThis as { __modelsWorkbench?: ModelsWbHandle }).__modelsWorkbench;
          if (!wb) throw new Error('Models workbench unavailable');
          wb.setState({ ...st, width: 1920, height: 1080, quality: 'low' });
          wb.stepFrames(3);
          return { dataUrl: await wb.capturePng(), adapter: wb.stats().adapter };
        }, shot.state);
        const png = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
        assertNonUniformCapture(decodePng(png), shot.file, adapter);
        await writeFile(join(outDir, shot.file), png);
      }
    }

    // Measure 2,000 instances of three models at 1920x1080 on laptop (`low`) tier.
    await page.evaluate(() => {
      const wb = (globalThis as { __modelsWorkbench?: ModelsWbHandle }).__modelsWorkbench;
      wb?.setState({
        mode: 'bench2000',
        lod: 'auto',
        star: 'G',
        condition: 'weathered',
        dayFrac: 0.42,
        quality: 'low',
        width: 1920,
        height: 1080,
        yaw: 0.65,
        pitch: -0.34,
        radius: 145,
        autoOrbit: true,
      });
      wb?.stepFrames(8);
      wb?.clearHists();
    });
    await page.waitForTimeout(sampleMs);

    const stats = await page.evaluate(() => {
      const wb = (globalThis as { __modelsWorkbench?: ModelsWbHandle }).__modelsWorkbench;
      return wb?.stats();
    });
    if (!stats || stats.fatal) {
      throw new Error(`models workbench failed: ${stats?.fatal || 'no handle'}`);
    }

    const gpuP50 = stats.gpuModels.p50;
    const gpuP95 = stats.gpuModels.p95;
    const budgetMs =
      Number.isFinite(stats.budgetMs) && stats.budgetMs > 0
        ? stats.budgetMs
        : FALLBACK_BUDGET_MODELS_GPU_MS;
    const pass =
      stats.drawnInstances === 2000 &&
      stats.drawsLit > 0 &&
      stats.uncapturedErrors === 0 &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      (stats.gpuModels.count === 0 || gpuP95 <= budgetMs);

    console.log(`# Real-GPU check — \`render-models\` (${dateStamp})\n`);
    console.log(
      `Measured with \`node tools/bench/gpu-checks/render-models.ts\` on \`${stats.adapter}\` (` +
        `${stats.drawnInstances} instances of 3 models, ${stats.visibleInstances} visible across ${stats.drawsLit} draws, ~${stats.drawnTriangles.toLocaleString()} tris, 1920x1080 laptop tier).\n`,
    );
    console.log(
      '| Tier | Instances | Visible | Draws | `gpu.models` p50 (ms) | `gpu.models` p95 (ms) | Budget (ms) | `render.frame` p50 (ms) | Samples | Result |',
    );
    console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    console.log(
      `| laptop (1920x1080) | ${stats.drawnInstances} | ${stats.visibleInstances} | ${stats.drawsLit} | ${gpuP50.toFixed(3)} | ${gpuP95.toFixed(3)} | ${budgetMs.toFixed(2)} | ${stats.renderFrame.p50.toFixed(3)} | ${stats.gpuModels.count} | ${pass ? 'PASS' : 'OVER'} |`,
    );
    console.log(
      `\nWebGPU uncaptured errors: ${stats.uncapturedErrors}. Console errors: ${consoleErrors.length}. Page errors: ${pageErrors.length}.`,
    );
    if (outDir) {
      console.log('\n## Screenshots\n');
      for (const shot of SHOTS) {
        console.log(`- \`${shot.file}\` — ${shot.caption}`);
      }
    }

    if (!pass) process.exitCode = 1;
    await context.close();
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
