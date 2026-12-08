// GPU checks for render-reflections (docs/tasks/render-reflections.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Runs workbench/reflections.html headless by default
// on macOS Metal WebGPU and prints a Markdown report for the PR and session log.
//
//   pnpm bench --gpu-check render-reflections
//   node tools/bench/gpu-checks/render-reflections.ts
//
// Checks (from docs/tasks/render-reflections.md):
//   1. Reflections GPU time: laptop tier at 1920x1080 half-res (budget: 0.20 ms) and hero tier
//      at 2560x1440 full-res + wet opaque (budget: 0.50 ms, provisional)
//   2. Probe rebuild invariance (0 rebuilds during steady lighting)
//   3. Screenshots of `ref-first-light` with and without reflections, probe-only, flat mirror,
//      `into-the-star`, and `wet-shore`
import { mkdir } from 'node:fs/promises';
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
const sampleSeconds = Number(args.get('seconds') ?? 3);
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-reflections`,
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
  adapter: string;
  probeRebuilds: number;
  errors: string[];
  hists: Record<string, WbHist>;
}
interface WbHandle {
  stats(): WbState;
  clearHists(): void;
  setScene(opts: Record<string, unknown>): void;
}

const SHOTS = [
  {
    name: 'ref-first-light-off',
    opts: { scene: 'ref-first-light', mode: 'off', quality: 'high', hud: false },
  },
  {
    name: 'ref-first-light-on',
    opts: { scene: 'ref-first-light', mode: 'ssr', quality: 'high', hud: false },
  },
  {
    name: 'ref-first-light-probe',
    opts: { scene: 'ref-first-light', mode: 'probe', quality: 'high', hud: false },
  },
  {
    name: 'ref-first-light-split',
    opts: { scene: 'ref-first-light', mode: 'split', quality: 'high', splitX: 0.5, hud: false },
  },
  {
    name: 'into-the-star-on',
    opts: { scene: 'into-the-star', mode: 'ssr', quality: 'high', hud: false },
  },
  {
    name: 'flat-mirror-on',
    opts: { scene: 'flat-mirror', mode: 'ssr', quality: 'high', hud: false },
  },
  { name: 'wet-shore-on', opts: { scene: 'wet-shore', mode: 'ssr', quality: 'high', hud: false } },
] as const;

const TIERS = [
  {
    label: 'laptop (1920x1080, 1/2 res)',
    quality: 'low',
    scene: 'ref-first-light',
    width: 1920,
    height: 1080,
    budgetMs: 0.2,
  },
  {
    label: 'hero (2560x1440, full res)',
    quality: 'high',
    scene: 'ref-first-light',
    width: 2560,
    height: 1440,
    budgetMs: 0.5,
  },
  {
    label: 'hero wet-shore (2560x1440)',
    quality: 'high',
    scene: 'wet-shore',
    width: 2560,
    height: 1440,
    budgetMs: 0.5,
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
const url = `${base}workbench/reflections.html?still=1&hud=0`;

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel')),
);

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
  const first = await state();
  if (first.fatal) throw new Error(`reflections workbench failed: ${first.fatal}`);

  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-reflections GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()} (headless=${headless})`);
  log(`- Adapter: ${gpuInfo || first.adapter || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log('');

  if (outDir) {
    await mkdir(outDir, { recursive: true });
    log('### Screenshots (1920x1080)');
    log('');
    for (const shot of SHOTS) {
      await page.evaluate((o) => {
        (globalThis as unknown as { __wb: WbHandle }).__wb.setScene({ still: true, ...o });
      }, shot.opts);
      await page.waitForTimeout(140);
      await page.screenshot({ path: join(outDir, `${shot.name}.jpg`), type: 'jpeg', quality: 92 });
      log(`- \`${shot.name}.jpg\``);
    }
    log('');
  }

  log('### Reflections pass GPU time');
  log('');
  log(
    '| Tier | Budget ms | fps | count | p50 ms | p95 ms | p99 ms | max ms | probe rebuilds delta |',
  );
  log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const tier of TIERS) {
    await page.setViewportSize({ width: tier.width, height: tier.height });
    await page.evaluate(
      ({ q, sc }) => {
        (globalThis as unknown as { __wb: WbHandle }).__wb.setScene({
          scene: sc,
          mode: 'ssr',
          quality: q,
          still: false,
          hud: false,
        });
      },
      { q: tier.quality, sc: tier.scene },
    );
    await page.waitForTimeout(800);
    await page.evaluate(() => (globalThis as unknown as { __wb: WbHandle }).__wb.clearHists());
    const before = await state();
    const t0 = Date.now();
    await page.waitForTimeout(Math.max(sampleSeconds, 2) * 1000);
    const after = await state();
    const fps = ((after.frames - before.frames) * 1000) / Math.max(1, Date.now() - t0);
    const h = Object.entries(after.hists).find(
      ([k]) => k.startsWith('gpu.') && k.endsWith('reflections'),
    )?.[1];
    const rebuildDelta = after.probeRebuilds - before.probeRebuilds;
    if (h) {
      log(
        `| ${tier.label} | ${tier.budgetMs.toFixed(2)} | ${fps.toFixed(1)} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} | ${rebuildDelta} |`,
      );
    } else {
      log(
        `| ${tier.label} | ${tier.budgetMs.toFixed(2)} | ${fps.toFixed(1)} | 0 | n/a | n/a | n/a | n/a | ${rebuildDelta} |`,
      );
    }
  }
  const final = await state();
  log('');
  log(`- Errors reported: ${final.errors.length ? final.errors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
  if (final.errors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
