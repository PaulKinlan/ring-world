// Real-GPU check & WCAG <= 3 Hz flash gate for `sky-living-artefact-signals` (#180).
// Exported cleanly as a GpuCheckSpec for `pnpm bench --gpu-check sky-living-artefact-signals`,
// and runnable directly via `node --experimental-strip-types tools/bench/gpu-checks/sky-living-artefact-signals.ts --headless`.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { browserLaunchOptions, runBenchmarks, runFlashCheck } from '../src/runner.ts';
import { startBenchServer } from '../src/server.ts';
import type { BenchScene, GpuCheckSpec } from '../src/types.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');

const failingGreatSquaresLaptop: BenchScene = {
  id: 'living-artefact-failing-great-laptop',
  description:
    'Failing great ring (amber-hollow) at dusk looking up the arch & shadow plates (laptop 1080p)',
  address: '/r/amber-hollow?class=great&t=0.82',
  quality: 'low',
  durationS: 4,
  flags: ['render-sky', 'sky-living-artefact-signals'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 40 }, look: [0.15, 0.35] },
    { atS: 2, pos: { ts0: 0, s: 120, u: 0, h: 40 }, look: [0.25, 0.65] },
    { atS: 4, pos: { ts0: 0, s: 240, u: 0, h: 40 }, look: [-0.2, 0.45] },
  ],
};

const wreckedGreatSquaresHero: BenchScene = {
  id: 'living-artefact-wrecked-great-hero',
  description:
    'Wrecked great ring (silent-span) at night scanning arch beacons, rim vents & plate thrusters (hero)',
  address: '/r/silent-span?class=great&t=0.1',
  quality: 'high',
  durationS: 4,
  flags: ['render-sky', 'sky-living-artefact-signals'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 40 }, look: [0, 0.5] },
    { atS: 2, pos: { ts0: 0, s: 100, u: 0, h: 40 }, look: [0.4, 0.72] },
    { atS: 4, pos: { ts0: 0, s: 200, u: 0, h: 40 }, look: [-0.4, 0.4] },
  ],
};

const wreckedSmallArtificialHero: BenchScene = {
  id: 'living-artefact-wrecked-small-artificial',
  description:
    'Wrecked small artificial-light ring (dead-water) scanning inner rail fault arcs & beacons (M1.5 hifi)',
  address: '/r/dead-water?class=small&light=artificial&t=0.15',
  quality: 'high',
  durationS: 4,
  flags: ['render-hifi', 'atmo-hifi', 'sky-living-artefact-signals'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 320 }, look: [0, 0.55] },
    { atS: 2, pos: { ts0: 0, s: 120, u: 0, h: 320 }, look: [Math.PI * 0.6, 0.7] },
    { atS: 4, pos: { ts0: 0, s: 240, u: 0, h: 320 }, look: [Math.PI * 1.2, 0.5] },
  ],
};

const pristineFastSkipLaptop: BenchScene = {
  id: 'living-artefact-pristine-skip',
  description: 'Pristine great ring (pale-span) verifying zero-draw fast skip',
  address: '/r/pale-span?class=great&t=0.1',
  quality: 'low',
  durationS: 3,
  flags: ['render-sky', 'sky-living-artefact-signals'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 40 }, look: [0, 0.5] },
    { atS: 3, pos: { ts0: 0, s: 100, u: 0, h: 40 }, look: [0.2, 0.5] },
  ],
};

const gpuCheck: GpuCheckSpec = {
  taskId: 'sky-living-artefact-signals',
  flags: ['render-sky', 'sky-living-artefact-signals'],
  budgetsMs: {
    'gpu.sky-living-artefact': 0.15,
  },
  scenes: [failingGreatSquaresLaptop, wreckedGreatSquaresHero, wreckedSmallArtificialHero],
  screenshots: [
    {
      name: 'great-failing-dusk',
      address: '/r/amber-hollow?class=great&t=0.82&look=0,34&alt=40',
      caption:
        'Great ring (amber-hollow, failing): twilight beacons, thrusters, and rim breach vents',
    },
    {
      name: 'great-wrecked-night',
      address: '/r/silent-span?class=great&t=0.1&look=0,68&alt=40',
      caption:
        'Great ring (silent-span, wrecked): station-keeping thrusters, vents, and arch beacons',
    },
    {
      name: 'small-wrecked-artificial',
      address: '/r/dead-water?class=small&light=artificial&t=0.15&look=0,58&alt=320',
      caption:
        'Small ring (dead-water, wrecked artificial): dead/dim rail fault discharge wisps and beacons',
    },
  ],
};

export default gpuCheck;

async function runDirectCheck(): Promise<void> {
  const headless = !process.argv.includes('--headed');
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const outDir = outArg ? resolve(outArg.slice('--out='.length)) : null;

  const laptopReport = await runBenchmarks([failingGreatSquaresLaptop, pristineFastSkipLaptop], {
    repoRoot: REPO_ROOT,
    headless,
    durationS: 3,
    viewport: { width: 1920, height: 1080 },
    log: (line) => console.error(`[bench:laptop] ${line}`),
  });
  const heroReport = await runBenchmarks([wreckedGreatSquaresHero, wreckedSmallArtificialHero], {
    repoRoot: REPO_ROOT,
    headless,
    durationS: 3,
    viewport: { width: 2560, height: 1440 },
    log: (line) => console.error(`[bench:hero] ${line}`),
  });
  const flashReport = await runFlashCheck([wreckedGreatSquaresHero, wreckedSmallArtificialHero], {
    repoRoot: REPO_ROOT,
    headless,
    durationS: 3,
    viewport: { width: 1280, height: 720 },
    sampleIntervalMs: 100,
    log: (line) => console.error(`[flash] ${line}`),
  });

  if (outDir) {
    await mkdir(outDir, { recursive: true });
    const server = await startBenchServer(REPO_ROOT);
    const browser = await chromium.launch(browserLaunchOptions(headless));
    try {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      for (const shot of gpuCheck.screenshots ?? []) {
        const sep = shot.address.includes('?') ? '&' : '?';
        const url = `${server.url}${shot.address}${sep}flags=render-sky,sky-living-artefact-signals&telemetry=off`;
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await page.waitForFunction(
          () => {
            const c = document.querySelector('canvas');
            return Boolean(c && c.width > 0 && c.height > 0);
          },
          undefined,
          { timeout: 20_000 },
        );
        await page.waitForTimeout(2_500);
        await page.screenshot({ path: join(outDir, `${shot.name}.png`), type: 'png' });
      }
      await ctx.close();
    } finally {
      await browser.close();
      await server.close();
    }
  }

  const summary = {
    laptop: laptopReport.scenes.map((s) => ({
      scene: s.scene,
      adapter: s.adapter,
      errors: s.errors,
      pass: s.passes['gpu.sky-living-artefact'] ?? null,
    })),
    hero: heroReport.scenes.map((s) => ({
      scene: s.scene,
      adapter: s.adapter,
      errors: s.errors,
      pass: s.passes['gpu.sky-living-artefact'] ?? null,
    })),
    flashPassed: flashReport.passed,
    flashScenes: flashReport.scenes,
  };
  if (outDir) {
    await writeFile(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify(summary, null, 2));

  for (const s of [...laptopReport.scenes, ...heroReport.scenes]) {
    if (s.errors.length > 0) {
      throw new Error(`scene "${s.scene}" reported runtime errors: ${s.errors.join('; ')}`);
    }
    if (s.isSoftwareAdapter) {
      throw new Error(`scene "${s.scene}" ran on software adapter`);
    }
  }
  const laptopP95 = laptopReport.scenes[0]?.passes['gpu.sky-living-artefact']?.p95 ?? 0;
  if (laptopP95 > 0.15) {
    throw new Error(`laptop p95 ${laptopP95.toFixed(3)} ms exceeds 0.15 ms budget`);
  }
  const pristinePass = laptopReport.scenes[1]?.passes['gpu.sky-living-artefact'];
  if (pristinePass && pristinePass.max > 0.05) {
    throw new Error(`pristine fast-skip emitted GPU work (${pristinePass.max.toFixed(3)} ms)`);
  }
  for (const s of heroReport.scenes) {
    const p95 = s.passes['gpu.sky-living-artefact']?.p95 ?? 0;
    if (p95 > 0.2) {
      throw new Error(`hero "${s.scene}" p95 ${p95.toFixed(3)} ms exceeds 0.20 ms budget`);
    }
  }
  if (!flashReport.passed) {
    throw new Error('WCAG <= 3 Hz flash check failed');
  }
}

const isMain =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await runDirectCheck();
}
