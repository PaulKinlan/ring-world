// GPU check for render-hifi-integration (docs/tasks/render-hifi-integration.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Measures prepass GPU time (budget 0.4 ms laptop & hero),
// terrain GPU time with prepass depth-compare 'equal' vs standalone depth-compare 'greater',
// scene-copy time, and shared RENDER_TARGETS memory at both tiers.
//
//   node tools/bench/gpu-checks/render-hifi-integration.ts --headless
//   node tools/bench/gpu-checks/render-hifi-integration.ts --headless --out=/tmp/hifi-shots
import { mkdirSync } from 'node:fs';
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
const outDir = args.get('out');
const warmupFrames = Number(args.get('warmup') ?? 30);
const sampleFrames = Number(args.get('frames') ?? 120);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface HistSummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

interface WbMetrics {
  prepass: HistSummary;
  terrain: HistSummary;
  sky: HistSummary;
  sceneCopy: HistSummary;
  tonemap: HistSummary;
  cpuFrame: HistSummary;
  tiles: number;
  prepassDrawers: number;
  frames: number;
}

interface WbMemory {
  tier: 'laptop' | 'hero';
  internal: [number, number];
  output: [number, number];
  renderTargets: {
    byTarget: Record<string, number>;
    totalBytes: number;
    depthCopyBytes: number;
  };
  sceneBytes: number;
  grandTotalBytes: number;
}

interface WbHandle {
  readonly ready: boolean;
  readonly adapter: string;
  readonly timestamps: boolean;
  settleTerrain(maxMs?: number): Promise<unknown>;
  waitFrames(n: number): Promise<void>;
  resetMetrics(): void;
  setView(mode: string): void;
  setConfig(opts: {
    tier?: 'laptop' | 'hero';
    prepass?: boolean;
    pan?: boolean;
    width?: number;
    height?: number;
  }): Promise<void>;
  memory(): WbMemory;
  metrics(): WbMetrics;
}

function mib(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function fmt(h: HistSummary): string {
  return h.count > 0 ? `${h.p50.toFixed(3)} / ${h.p95.toFixed(3)} ms (n=${h.count})` : 'n/a';
}

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  server: {
    port: 0,
    host: '127.0.0.1',
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});
await server.listen();
const addr = server.httpServer?.address();
const port = typeof addr === 'object' && addr ? addr.port : 5173;

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel'), [
    '--enable-dawn-features=disable_timestamp_query_quantization',
  ]),
);

const errors: string[] = [];
try {
  const configs = [
    { tier: 'laptop' as const, width: 1920, height: 1080, budgetMs: 0.4 },
    { tier: 'hero' as const, width: 2560, height: 1440, budgetMs: 0.4 },
  ];
  const rows: string[] = [];
  const memBlocks: string[] = [];
  let adapter = 'unknown';
  let timestamps = false;

  for (const cfg of configs) {
    const context = await browser.newContext({
      viewport: { width: Math.min(cfg.width, 1280), height: Math.min(cfg.height, 720) },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
    });

    const url = `http://127.0.0.1:${port}/workbench/hifi.html?tier=${cfg.tier}&w=${cfg.width}&h=${cfg.height}&prepass=1&hud=0`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean((globalThis as { __wb?: WbHandle }).__wb?.ready), {
      timeout: 30_000,
    });

    const info = await page.evaluate(async () => {
      const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
      await wb.settleTerrain(20_000);
      return { adapter: wb.adapter, timestamps: wb.timestamps };
    });
    adapter = info.adapter;
    timestamps = info.timestamps;

    const withPrepass = await page.evaluate(
      async ({ warm, samp }) => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        await wb.waitFrames(warm);
        wb.resetMetrics();
        await wb.waitFrames(samp);
        return { metrics: wb.metrics(), memory: wb.memory() };
      },
      { warm: warmupFrames, samp: sampleFrames },
    );

    if (outDir && cfg.tier === 'laptop') {
      mkdirSync(outDir, { recursive: true });
      for (const view of ['lit', 'depth', 'normalRoughness', 'motion', 'sceneCopy'] as const) {
        await page.evaluate(
          async ({ v, pan }) => {
            const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
            await wb.setConfig({ pan });
            wb.setView(v);
            await wb.waitFrames(4);
          },
          { v: view, pan: view === 'motion' },
        );
        await page.screenshot({ path: join(outDir, `hifi-${cfg.tier}-${view}.png`) });
      }
      await page.evaluate(async () => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        await wb.setConfig({ pan: false });
        wb.setView('lit');
      });
    }

    const withoutPrepass = await page.evaluate(
      async ({ warm, samp }) => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        await wb.setConfig({ prepass: false });
        await wb.settleTerrain(20_000);
        await wb.waitFrames(warm);
        wb.resetMetrics();
        await wb.waitFrames(samp);
        return wb.metrics();
      },
      { warm: warmupFrames, samp: sampleFrames },
    );

    rows.push(
      `| ${cfg.tier} (${cfg.width}x${cfg.height}) | on (equal) | ${fmt(withPrepass.metrics.prepass)} | ${fmt(withPrepass.metrics.terrain)} | ${fmt(withPrepass.metrics.sceneCopy)} | ${fmt(withPrepass.metrics.cpuFrame)} | ${withPrepass.metrics.tiles} | ${cfg.budgetMs.toFixed(2)} ms |`,
    );
    rows.push(
      `| ${cfg.tier} (${cfg.width}x${cfg.height}) | off (greater) | — | ${fmt(withoutPrepass.terrain)} | ${fmt(withoutPrepass.sceneCopy)} | ${fmt(withoutPrepass.cpuFrame)} | ${withoutPrepass.tiles} | — |`,
    );

    const breakdown = Object.entries(withPrepass.memory.renderTargets.byTarget)
      .map(([k, v]) => `${k}=${mib(v)}`)
      .join(', ');
    memBlocks.push(
      `- **${cfg.tier} (${cfg.width}x${cfg.height}):** shared \`RENDER_TARGETS\` = **${mib(withPrepass.memory.renderTargets.totalBytes)}** (${breakdown}); M1 scene color+depth = ${mib(withPrepass.memory.sceneBytes)}; combined = **${mib(withPrepass.memory.grandTotalBytes)}**.`,
    );

    await context.close();
  }

  console.log(`### render-hifi-integration GPU check (${new Date().toISOString()})`);
  console.log(
    `- Mode: \`${headless ? 'headless' : 'headed'}\` | Adapter: \`${adapter}\` | Timestamps: \`${timestamps}\` | Console/page errors: \`${errors.length}\``,
  );
  console.log('');
  console.log(
    '| Tier | Prepass | `gpu.prepass` (p50/p95) | `gpu.terrain` (p50/p95) | `gpu.scene-copy` | `frame.render` CPU | Tiles | Prepass budget |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | ---: | ---: |');
  for (const row of rows) console.log(row);
  console.log('');
  console.log('#### Target memory');
  for (const line of memBlocks) console.log(line);
  if (errors.length > 0) {
    console.log('');
    console.log('#### Errors');
    for (const e of errors) console.log(`- ${e}`);
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
