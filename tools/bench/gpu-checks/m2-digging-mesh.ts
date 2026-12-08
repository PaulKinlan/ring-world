// Real-GPU verification script for m2-digging-mesh (docs/tasks/m2-digging-mesh.md, #516).
// Serves packages/render/workbench/digging.html in headless Metal/Vulkan WebGPU, captures
// inspection screenshots (crater rim + foundation, inside overhang tunnel, exposed foundation
// close-up, 64-chunk far LOD 1 view, seam-grid overlay, and great-ring s = 0 wrap seam), and
// times gpu.digging at laptop (1920x1080, <= 0.8 ms p95) and hero (2560x1440, <= 1.2 ms p95).
//
//   node tools/bench/gpu-checks/m2-digging-mesh.ts
import { mkdir, writeFile } from 'node:fs/promises';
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
const sampleMs = Number(args.get('seconds') ?? 2.5) * 1000;
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-m2-digging-mesh`,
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
interface BenchStats {
  pass: {
    residentChunks: number;
    pendingUploads: number;
    drawnChunks: number;
    pool: { vertexBytesUsed: number; indexBytesUsed: number } | null;
  };
  uncapturedErrors: number;
  gpuDigging: Hist;
  renderFrame: Hist;
  renderEncode: Hist;
  remeshMs: Hist;
}
interface DigBenchHandle {
  setState(opts: Record<string, unknown>): void;
  flushAll(): void;
  clearHists(): void;
  stats(): BenchStats;
}

const TIERS = [
  { label: 'laptop (1920x1080)', quality: 'low', width: 1920, height: 1080, budgetP95Ms: 0.8 },
  { label: 'hero (2560x1440)', quality: 'high', width: 2560, height: 1440, budgetP95Ms: 1.2 },
] as const;

const SHOTS = [
  {
    file: '01-crater-rim-foundation.png',
    caption: '2x2 stepped quarry crater spanning chunk seam down to dark smooth foundation',
    state: {
      scene: 'flat',
      foundation: true,
      seamGrid: false,
      lod1: false,
      greatRingSeam: false,
      yaw: 0.65,
      pitch: -0.62,
      radius: 21,
      center: [16, 16, 6.2],
    },
  },
  {
    file: '02-overhang-tunnel.png',
    caption:
      'Looking inside arched horizontal overhang tunnel with triplanar walls and foundation floor',
    state: {
      scene: 'tunnel',
      foundation: true,
      seamGrid: false,
      lod1: false,
      greatRingSeam: false,
      yaw: 0.03,
      pitch: -0.14,
      radius: 10.5,
      center: [16, 16, 5.8],
    },
  },
  {
    file: '03-seam-grid-great-ring.png',
    caption:
      'Great ring (9.6e11 m) across the s = 0 wrap seam with 1 m voxel / 16 m chunk-seam grid overlay',
    state: {
      scene: 'flat',
      foundation: true,
      seamGrid: true,
      lod1: false,
      greatRingSeam: true,
      yaw: 0.72,
      pitch: -0.68,
      radius: 20,
      center: [16, 16, 6.0],
    },
  },
  {
    file: '04-stress64-lod1.png',
    caption: '64 carved edited chunks at half-resolution far LOD (subsample = 2)',
    state: {
      scene: 'stress64',
      foundation: true,
      seamGrid: false,
      lod1: true,
      greatRingSeam: false,
      yaw: 0.68,
      pitch: -0.56,
      radius: 86,
      center: [64, 64, 6.5],
    },
  },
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
const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);

const consoleErrors: string[] = [];
const pageErrors: string[] = [];
const lines: string[] = [
  `# Real-GPU check — \`m2-digging-mesh\` (${dateStamp})`,
  '',
  'Measured with `node tools/bench/gpu-checks/m2-digging-mesh.ts` in headless Chromium WebGPU on `64` resident carved chunks (`8 × 8` grid spanning `128 × 128 m`, craters + shafts exposing the foundation datum).',
  '',
  '| Tier | Quality | Chunks | `gpu.digging` p50 (ms) | `gpu.digging` p95 (ms) | Budget p95 (ms) | `render.encode` p50 (ms) | Samples | Result |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
];

let failed = false;

try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${base}workbench/digging.html?hud=0&bench=1`);
  await page.waitForFunction(
    () => (globalThis as { __digBench?: DigBenchHandle }).__digBench !== undefined,
    { timeout: 30_000 },
  );

  if (outDir) {
    await mkdir(outDir, { recursive: true });
    for (const shot of SHOTS) {
      await page.evaluate((st) => {
        const b = (globalThis as unknown as { __digBench: DigBenchHandle }).__digBench;
        b.setState({ ...st, quality: 'high', width: 1280, height: 720 });
        b.flushAll();
      }, shot.state);
      await page.waitForTimeout(120);
      await page.screenshot({ path: join(outDir, shot.file), type: 'png' });
    }
  }

  let poolNote = '';
  let uncaptured = 0;
  for (const tier of TIERS) {
    await page.setViewportSize({ width: tier.width, height: tier.height });
    await page.evaluate((t) => {
      const b = (globalThis as unknown as { __digBench: DigBenchHandle }).__digBench;
      b.setState({
        scene: 'stress64',
        quality: t.quality,
        width: t.width,
        height: t.height,
        foundation: true,
        seamGrid: false,
        lod1: false,
        greatRingSeam: false,
        yaw: 0.68,
        pitch: -0.54,
        radius: 82,
        center: [64, 64, 6.5],
      });
      b.flushAll();
    }, tier);
    await page.waitForTimeout(300);
    const pre = await page.evaluate(() =>
      (globalThis as unknown as { __digBench: DigBenchHandle }).__digBench.stats(),
    );
    await page.evaluate(() => {
      (globalThis as unknown as { __digBench: DigBenchHandle }).__digBench.clearHists();
    });
    await page.waitForTimeout(sampleMs);
    const st = await page.evaluate(() =>
      (globalThis as unknown as { __digBench: DigBenchHandle }).__digBench.stats(),
    );
    uncaptured = Math.max(uncaptured, st.uncapturedErrors);
    if (st.pass.pool && !poolNote) {
      poolNote =
        `Pool usage (${st.pass.residentChunks} chunks): vertex ${(st.pass.pool.vertexBytesUsed / 1024).toFixed(1)} KiB, ` +
        `index ${(st.pass.pool.indexBytesUsed / 1024).toFixed(1)} KiB; ` +
        `remesh p50 ${pre.remeshMs.p50.toFixed(3)} ms (n=${pre.remeshMs.count}).`;
    }
    const ok = st.gpuDigging.count > 0 && st.gpuDigging.p95 <= tier.budgetP95Ms;
    if (!ok && st.gpuDigging.count > 0) failed = true;
    const status = st.gpuDigging.count === 0 ? 'NO-TIMESTAMP' : ok ? 'PASS' : 'OVER';
    lines.push(
      `| ${tier.label} | \`${tier.quality}\` | ${st.pass.drawnChunks} | ${st.gpuDigging.p50.toFixed(3)} | ${st.gpuDigging.p95.toFixed(3)} | ${tier.budgetP95Ms.toFixed(2)} | ${st.renderEncode.p50.toFixed(3)} | ${st.gpuDigging.count} | ${status} |`,
    );
  }

  lines.push(
    '',
    poolNote,
    `WebGPU uncaptured errors: ${uncaptured}. Console errors: ${consoleErrors.length}. Page errors: ${pageErrors.length}.`,
  );
  if (outDir) {
    lines.push('', '## Screenshots', '');
    for (const shot of SHOTS) {
      lines.push(`- \`${shot.file}\` — ${shot.caption}`);
    }
    await writeFile(`${outDir}.md`, `${lines.join('\n')}\n`);
  }
  console.log(lines.join('\n'));
  if (uncaptured > 0 || consoleErrors.length > 0 || pageErrors.length > 0) {
    console.error({ consoleErrors, pageErrors, uncaptured });
    failed = true;
  }
} finally {
  await browser.close();
  await server.close();
}

if (failed) process.exitCode = 1;
