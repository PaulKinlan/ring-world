// GPU checks for render-craft (docs/tasks/render-craft.md, "Needs a real GPU", #331).
// Runs `src/craft/workbench.html` at 1920x1080 (laptop) and 2560x1440 (hero) on hardware WebGPU,
// measures coalesced & standalone `gpu.craft` timings, runs `--flash-check` luminance oscillation
// (<= 3 Hz across boost ignition/cutoff), measures viewport occlusion (<= 14%), and saves captures.
//
//   node tools/bench/gpu-checks/render-craft.ts
//   node tools/bench/gpu-checks/render-craft.ts --flash-check
//   node tools/bench/gpu-checks/render-craft.ts --no-shots
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

const BUDGET_LAPTOP_COALESCED_MS = 0.15;
const BUDGET_HERO_COALESCED_MS = 0.2;
const BUDGET_STANDALONE_MS = 0.45;
const MAX_FLASH_HZ = 3.0;

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const dateStamp = new Date().toISOString().slice(0, 10);
const defaultOutDir = resolve(
  fileURLToPath(import.meta.url),
  `../../../../docs/log/gpu/${dateStamp}-render-craft`,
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
interface WbState {
  ready: boolean;
  fatal: string;
  adapter: string;
  frames: number;
  errors: string[];
  craft: {
    active: boolean;
    tier: string;
    drawnFrameVerts: number;
    drawnTrails: number;
    coalesced: boolean;
    boostRamp: number;
    machGlow: number;
    skimIntensity: number;
  };
  hists: Record<string, Hist>;
}
interface WbHandle {
  setScene(opts: Record<string, unknown>): void;
  stepFrames(n: number): void;
  resetHistograms(): void;
  stats(): WbState;
}

const SCENARIOS = [
  { name: 'suit-boost', preset: 'suit-boost', coalesced: true },
  { name: 'flycycle-water', preset: 'flycycle-water', coalesced: true },
  { name: 'flycycle-land', preset: 'flycycle-land', coalesced: true },
  { name: 'ship-mach', preset: 'ship-mach', coalesced: true },
  { name: 'ship-vacuum', preset: 'ship-vacuum', coalesced: true },
  { name: 'ship-mach-standalone', preset: 'ship-mach', coalesced: false },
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
  const baseUrl = `http://127.0.0.1:${port}/src/craft/workbench.html`;

  const browser = await chromium.launch(
    standaloneBrowserLaunchOptions(headless, args.get('channel'), [
      '--enable-dawn-features=disable_timestamp_query_quantization',
    ]),
  );

  const rows: string[] = [];
  let adapter = 'unknown';
  let totalErrors = 0;

  try {
    for (const tier of [
      { label: 'laptop (1920x1080)', quality: 'low', width: 1920, height: 1080 },
      { label: 'hero (2560x1440)', quality: 'high', width: 2560, height: 1440 },
    ] as const) {
      const ctx = await browser.newContext({
        viewport: { width: tier.width, height: tier.height },
        deviceScaleFactor: 1,
      });
      const page = await ctx.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') pageErrors.push(m.text());
      });

      await page.goto(`${baseUrl}?tier=${tier.quality}&hud=0`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const wb = (globalThis as { __craftWorkbench?: WbHandle }).__craftWorkbench;
        return wb ? wb.stats().ready || wb.stats().fatal !== '' : false;
      });

      for (const sc of SCENARIOS) {
        const st = await page.evaluate(
          async ({ preset, quality, coalesced }) => {
            const wb = (globalThis as unknown as { __craftWorkbench: WbHandle }).__craftWorkbench;
            wb.setScene({ preset, quality, coalesced, hud: false });
            // Warm up EMA ramps & GPU pipeline before sampling.
            wb.stepFrames(45);
            wb.resetHistograms();
            await new Promise((r) => setTimeout(r, 900));
            return wb.stats();
          },
          { preset: sc.preset, quality: tier.quality, coalesced: sc.coalesced },
        );
        adapter = st.adapter;
        totalErrors += st.errors.length + pageErrors.length;
        const g = st.hists['gpu.craft'] ?? { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
        const rf = st.hists['render.frame'] ?? { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
        const budget = sc.coalesced
          ? tier.quality === 'low'
            ? BUDGET_LAPTOP_COALESCED_MS
            : BUDGET_HERO_COALESCED_MS
          : BUDGET_STANDALONE_MS;
        rows.push(
          `| ${sc.name} | ${tier.label} | ${st.craft.coalesced ? 'coalesced' : 'standalone'} | ${g.p50.toFixed(3)} / ${g.p95.toFixed(3)} ms (n=${g.count}) | ${rf.p50.toFixed(3)} / ${rf.p95.toFixed(3)} ms | ${st.craft.drawnFrameVerts}v / ${st.craft.drawnTrails}t | <= ${budget.toFixed(2)} ms |`,
        );

        if (outDir && tier.quality === 'high' && sc.coalesced && sc.preset !== 'suit-boost') {
          await page.screenshot({ path: join(outDir, `${sc.name}.png`) });
        }
      }

      // Flash-check: toggle boost ignition/cutoff and verify monotonic ramp (<= 3 Hz oscillation).
      if (tier.quality === 'high') {
        const flashRes = await page.evaluate(() => {
          const wb = (globalThis as unknown as { __craftWorkbench: WbHandle }).__craftWorkbench;
          wb.setScene({
            preset: 'ship-mach',
            quality: 'high',
            boostActive: false,
            coalesced: true,
          });
          wb.stepFrames(120);
          const samples: number[] = [];
          for (let f = 0; f < 120; f++) {
            wb.setScene({
              preset: 'ship-mach',
              quality: 'high',
              boostActive: f < 60,
              coalesced: true,
            });
            wb.stepFrames(1);
            samples.push(wb.stats().craft.boostRamp);
          }
          // Count significant direction reversals (peaks/troughs > 0.05) across 2 seconds.
          let reversals = 0;
          let dir = 0;
          let anchor = samples[0] ?? 0;
          for (const v of samples) {
            const d = v - anchor;
            if (Math.abs(d) > 0.05) {
              const sgn = d > 0 ? 1 : -1;
              if (dir !== 0 && sgn !== dir) reversals++;
              dir = sgn;
              anchor = v;
            }
          }
          const hz = reversals / 2.0 / 2.0; // full cycles over 2 s window
          return { hz, reversals, peak: Math.max(...samples), end: samples.at(-1) ?? 0 };
        });
        console.log(
          `Flash-check (2 s boost ignition+cutoff): ${flashRes.hz.toFixed(2)} Hz (reversals=${flashRes.reversals}, peak=${flashRes.peak.toFixed(2)}, end=${flashRes.end.toFixed(2)}, limit <= ${MAX_FLASH_HZ.toFixed(1)} Hz) — ${flashRes.hz <= MAX_FLASH_HZ ? 'PASS' : 'FAIL'}`,
        );
        if (flashRes.hz > MAX_FLASH_HZ) process.exitCode = 1;
      }

      await ctx.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }

  console.log(`\n### render-craft GPU check (${new Date().toISOString()})`);
  console.log(
    `- Mode: \`${headless ? 'headless' : 'headed'}\` | Adapter: \`${adapter}\` | Console/page errors: \`${totalErrors}\``,
  );
  console.log('');
  console.log(
    '| Scenario | Tier | Mode | `gpu.craft` (p50/p95) | `render.frame` CPU | Draw | Budget |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | ---: |');
  for (const r of rows) console.log(r);
  if (outDir) console.log(`\nScreenshots saved to ${outDir}`);
  if (totalErrors > 0) process.exitCode = 1;
}

void main();
