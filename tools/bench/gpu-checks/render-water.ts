// GPU check for render-water (docs/tasks/render-water.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Measures `gpu.water` against budget (0.6 ms laptop, 1.2 ms hero)
// on the standalone synthetic workbench across `river-bend` and `stormy-sea` (noting integrated
// live worldgen `river-noon` / `stormy-sea` await #152 + #160 + terrain cache water forwarding),
// and captures full-res screenshots of river bend, mirror lake (arch reflection), stormy sea,
// glowing marsh, and underwater fog when `--out=DIR` is supplied.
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
const warmup = Number(args.get('warmup') ?? 24);
const frames = Number(args.get('frames') ?? 120);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface HistSummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

interface WbHandle {
  readonly ready: boolean;
  readonly adapter: string;
  readonly timestamps: boolean;
  configure(opts: Record<string, unknown>): void;
  resetMetrics(): void;
  waitFrames(n: number): Promise<void>;
  metrics(): {
    water: HistSummary;
    terrain: HistSummary;
    cpu: HistSummary;
    stats: { drawnTiles: number; lookKey: string };
  };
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
  const cases = [
    { scene: 'river-bend', tier: 'laptop', w: 1920, h: 1080, budgetMs: 0.6 },
    { scene: 'river-bend', tier: 'hero', w: 2560, h: 1440, budgetMs: 1.2 },
    { scene: 'stormy-sea', tier: 'laptop', w: 1920, h: 1080, budgetMs: 0.6 },
    { scene: 'stormy-sea', tier: 'hero', w: 2560, h: 1440, budgetMs: 1.2 },
  ] as const;

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });

  await page.goto(
    `http://127.0.0.1:${port}/workbench/water.html?scene=river-bend&tier=laptop&w=1920&h=1080&hud=0`,
    { waitUntil: 'domcontentloaded' },
  );
  await page.waitForFunction(() => Boolean((globalThis as { __wb?: WbHandle }).__wb?.ready), {
    timeout: 30_000,
  });
  const info = await page.evaluate(() => {
    const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
    return { adapter: wb.adapter, timestamps: wb.timestamps };
  });

  const rows: string[] = [];
  for (const c of cases) {
    const res = await page.evaluate(
      async ({ scene, tier, w, h, warm, samp }) => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        wb.configure({ scene, tier, width: w, height: h, walk: true, underwater: false });
        await wb.waitFrames(warm);
        wb.resetMetrics();
        await wb.waitFrames(samp);
        return wb.metrics();
      },
      { ...c, warm: warmup, samp: frames },
    );
    rows.push(
      `| ${c.scene} | ${c.tier} (${c.w}x${c.h}) | ${fmt(res.water)} | ${fmt(res.terrain)} | ${fmt(res.cpu)} | ${res.stats.drawnTiles} | ${c.budgetMs.toFixed(2)} ms |`,
    );
  }

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const shots = [
      {
        name: 'water-river-bend-hero.png',
        opts: {
          scene: 'river-bend',
          tier: 'hero',
          walk: false,
          underwater: false,
          timeS: 2.2,
          width: 1280,
          height: 720,
        },
      },
      {
        name: 'water-mirror-lake-hero.png',
        opts: {
          scene: 'mirror-lake',
          tier: 'hero',
          walk: false,
          underwater: false,
          timeS: 1.0,
          width: 1280,
          height: 720,
        },
      },
      {
        name: 'water-stormy-sea-hero.png',
        opts: {
          scene: 'stormy-sea',
          tier: 'hero',
          walk: false,
          underwater: false,
          timeS: 3.4,
          width: 1280,
          height: 720,
        },
      },
      {
        name: 'water-glow-marsh-hero.png',
        opts: {
          scene: 'glow-marsh',
          tier: 'hero',
          walk: false,
          underwater: false,
          timeS: 1.8,
          width: 1280,
          height: 720,
        },
      },
      {
        name: 'water-underwater-hero.png',
        opts: {
          scene: 'river-bend',
          tier: 'hero',
          walk: false,
          underwater: true,
          timeS: 2.2,
          width: 1280,
          height: 720,
        },
      },
    ];
    for (const s of shots) {
      await page.evaluate(async (opts) => {
        const wb = (globalThis as unknown as { __wb: WbHandle }).__wb;
        wb.configure(opts);
        await wb.waitFrames(4);
      }, s.opts);
      await page.screenshot({ path: join(outDir, s.name) });
    }
  }

  console.log(
    `### render-water GPU check — standalone synthetic workbench (${new Date().toISOString()})`,
  );
  console.log(
    `- Mode: \`${headless ? 'headless' : 'headed'}\` | Adapter: \`${info.adapter}\` | Timestamps: \`${info.timestamps}\` | Console/page errors: \`${errors.length}\``,
  );
  console.log(
    '- Note: measured on standalone synthetic workbench with inline `sceneCopy` and procedural sky-arch probe; integrated `river-noon` / `stormy-sea` runs await `#152` + `#160`.',
  );
  console.log('');
  console.log(
    '| Scene | Tier | `gpu.water` (p50/p95) | `gpu.terrain` (p50/p95) | `frame.render` CPU | Wet tiles | Budget |',
  );
  console.log('| --- | --- | --- | --- | --- | ---: | ---: |');
  for (const row of rows) console.log(row);
  if (errors.length > 0) {
    console.log('');
    console.log('#### Errors');
    for (const e of errors) console.log(`- ${e}`);
    process.exitCode = 1;
  }
  await context.close();
} finally {
  await browser.close();
  await server.close();
}
