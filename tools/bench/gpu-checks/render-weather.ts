// Real-GPU check & WCAG <= 3 Hz flash gate for `render-weather` (#1298, #1987).
// Exported cleanly as a GpuCheckSpec for `pnpm bench --gpu-check render-weather`,
// and runnable directly via `node --experimental-strip-types tools/bench/gpu-checks/render-weather.ts --headless`.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBenchmarks, runFlashCheck } from '../src/runner.ts';
import type { BenchScene, GpuCheckSpec, HistSummary, SceneReport } from '../src/types.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');

// Docs/tasks `0.20 ms` / `0.40 ms` represent coalesced marginal WeatherPass cost inside `sharedColorPass`
// (+0.03..+0.29 ms p50 at 1440p per #2037). Standalone uncoalesced runs (`no-render-hifi,no-render-atmosphere`)
// open a full-screen `rgba16float` load+store pass (~0.46 ms 1080p / ~0.86 ms 1440p fixed TBDR traffic + active terrain).
export const COALESCED_LAPTOP_WEATHER_BUDGET_MS = 0.2;
export const COALESCED_HERO_WEATHER_BUDGET_MS = 0.4;
export const LAPTOP_WEATHER_BUDGET_MS = 2.0;
export const HERO_WEATHER_BUDGET_MS = 2.5;
export const SKIP_MAX_MS = 0.05;

export const rainStormLaptop: BenchScene = {
  id: 'weather-rain-storm-laptop',
  description:
    'Active rain squall (storm-span at ts0=215000, u=188.1 km) with wet ground sheen & WCAG lightning (standalone Metal 3 pass timer, laptop 1080p)',
  address: '/r/storm-span?class=small&t=0.25&alt=40',
  quality: 'low',
  viewport: { width: 1920, height: 1080 },
  durationS: 3,
  // Disable M1.5 coalescing + atmosphere passes so WeatherPass opens its own pass and GpuTimer records gpu.weather.
  flags: ['no-render-hifi', 'no-render-atmosphere', 'render-sky', 'weather-precip'],
  keyframes: [
    { atS: 0, pos: { ts0: 215_000, s: 0, u: 188_094, h: 40 }, look: [0, 0.06] },
    { atS: 3, pos: { ts0: 215_000, s: 24, u: 188_094, h: 40 }, look: [0.12, 0.04] },
  ],
};

// Cloud-deck precipitation ceiling in `packages/render/src/weather/model.ts` (#5223/#5247):
// precipitation fades from 1,800 m to 2,500 m and skips above 2,500 m. Active snow scenes must
// sit at or below 1,800 m so `cloudAltAtten` stays 1.0 and `WeatherPass` draws snow (#5485).
export const CLOUD_PRECIP_FADE_START_M = 1_800;
export const CLOUD_PRECIP_CEILING_M = 2_500;

export const snowSquallHero: BenchScene = {
  id: 'weather-snow-squall-hero',
  description:
    'High-elevation snow squall (thunder-ring at ts0=21500, u=153.6 km, 1.75 km below cloud deck) looking across arch (standalone Metal 3 pass timer, hero 1440p)',
  address: '/r/thunder-ring?class=small&t=0.05&alt=1750',
  quality: 'high',
  viewport: { width: 2560, height: 1440 },
  durationS: 3,
  flags: ['no-render-hifi', 'no-render-atmosphere', 'render-sky', 'weather-precip'],
  keyframes: [
    { atS: 0, pos: { ts0: 21_500, s: 0, u: 153_611, h: 1_750 }, look: [0, 0.08] },
    { atS: 3, pos: { ts0: 21_500, s: 24, u: 153_611, h: 1_750 }, look: [-0.12, 0.06] },
  ],
};

export const hifiStormFlashHero: BenchScene = {
  id: 'weather-hifi-storm-flash-hero',
  description: 'Full M1.5 hifi + weather-precip stack for WCAG <= 3 Hz flash verification',
  address: '/r/storm-span?class=small&t=0.25&alt=40',
  quality: 'high',
  durationS: 4,
  flags: ['render-hifi', 'atmo-hifi', 'weather-precip'],
  keyframes: [
    { atS: 0, pos: { ts0: 215_000, s: 0, u: 188_094, h: 40 }, look: [0, 0.08] },
    { atS: 4, pos: { ts0: 215_000, s: 32, u: 188_094, h: 40 }, look: [0.15, 0.08] },
  ],
};

export const clearFastSkipHero: BenchScene = {
  id: 'weather-clear-skip-hero',
  description:
    'High-altitude >5H fast-skip scene verifying zero GPU precipitation cost (hero 1440p)',
  address: '/r/pale-span?class=great&t=0.50&alt=52000',
  quality: 'high',
  viewport: { width: 2560, height: 1440 },
  durationS: 3,
  flags: ['no-render-hifi', 'no-render-atmosphere', 'render-sky', 'weather-precip'],
  keyframes: [
    { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 52_000 }, look: [0, 0.08] },
    { atS: 3, pos: { ts0: 0, s: 120, u: 0, h: 52_000 }, look: [0.1, 0.08] },
  ],
};

const flashScenes = [rainStormLaptop, hifiStormFlashHero];
const flashOptions = {
  durationS: 4,
  viewport: { width: 1280, height: 720 },
  sampleIntervalMs: 100,
};

function weatherRow(s: SceneReport) {
  return {
    scene: s.scene,
    adapter: s.adapter,
    errors: s.errors,
    isSoftwareAdapter: s.isSoftwareAdapter,
    pass: s.passes['gpu.weather'] ?? null,
  };
}

const gpuCheck: GpuCheckSpec = {
  taskId: 'render-weather',
  flags: ['no-render-hifi', 'no-render-atmosphere', 'render-sky', 'weather-precip'],
  budgetsMs: {
    'gpu.weather': HERO_WEATHER_BUDGET_MS,
  },
  scenes: [rainStormLaptop, snowSquallHero, clearFastSkipHero],
  async validate(reports, checkFlash) {
    const rows = reports.map(weatherRow);
    validateWeatherBenchSummary({
      laptop: rows.slice(0, 1),
      hero: rows.slice(1),
      flashPassed: await checkFlash(flashScenes, flashOptions),
    });
  },
  screenshots: [
    {
      name: 'small-rain-rim',
      address: '/r/storm-span/far-dun/-2.56,24.593?t=0.25&look=0,5&alt=40&class=small',
      caption: 'Rain streaks and wet-surface ground sheen behind ?flags=weather-precip',
    },
  ],
};

export default gpuCheck;

export interface WeatherSceneCheckRow {
  readonly scene: string;
  readonly errors: readonly string[];
  readonly isSoftwareAdapter: boolean;
  readonly pass: HistSummary | null;
}

export interface WeatherBenchValidationInput {
  readonly laptop: readonly WeatherSceneCheckRow[];
  readonly hero: readonly WeatherSceneCheckRow[];
  readonly flashPassed: boolean;
}

function assertActiveWeatherPass(
  row: WeatherSceneCheckRow | undefined,
  label: string,
  budgetMs: number,
): void {
  const pass = row?.pass ?? null;
  if (!pass || pass.count === 0) {
    throw new Error(`${label} did not record any gpu.weather frames`);
  }
  if (!(pass.max > 0) || !(pass.p95 > 0)) {
    throw new Error(
      `${label} recorded zero GPU work (p95=${pass.p95.toFixed(3)}, max=${pass.max.toFixed(3)})`,
    );
  }
  if (pass.p95 > budgetMs) {
    throw new Error(
      `${label} p95 ${pass.p95.toFixed(3)} ms exceeds ${budgetMs.toFixed(2)} ms standalone budget`,
    );
  }
}

/**
 * Validates active precipitation GPU work, standalone budget compliance, fast-skip zero draw,
 * and WCAG <= 3 Hz flash gate (#1987). Rejects 0.000 ms early-out/coalesced false positives.
 */
export function validateWeatherBenchSummary(summary: WeatherBenchValidationInput): void {
  for (const s of [...summary.laptop, ...summary.hero]) {
    if (s.errors.length > 0) {
      throw new Error(`scene "${s.scene}" reported runtime errors: ${s.errors.join('; ')}`);
    }
    if (s.isSoftwareAdapter) {
      throw new Error(`scene "${s.scene}" ran on software adapter`);
    }
  }

  assertActiveWeatherPass(summary.laptop[0], 'laptop rain scene', LAPTOP_WEATHER_BUDGET_MS);
  assertActiveWeatherPass(summary.hero[0], 'hero snow scene', HERO_WEATHER_BUDGET_MS);

  const skipPass = summary.hero[1]?.pass ?? null;
  if (!skipPass || skipPass.count === 0) {
    throw new Error('>5H fast-skip scene did not record any gpu.weather frames');
  }
  if (skipPass.max > SKIP_MAX_MS) {
    throw new Error(`>5H fast-skip emitted GPU work (${skipPass.max.toFixed(3)} ms)`);
  }
  if (!summary.flashPassed) {
    throw new Error('WCAG <= 3 Hz flash check failed');
  }
}

async function runDirectCheck(): Promise<void> {
  const headless = !process.argv.includes('--headed');

  const laptopReport = await runBenchmarks([rainStormLaptop], {
    repoRoot: REPO_ROOT,
    headless,
    durationS: 3,
    viewport: { width: 1920, height: 1080 },
    log: (line) => console.error(`[bench:laptop] ${line}`),
  });
  const heroReport = await runBenchmarks([snowSquallHero, clearFastSkipHero], {
    repoRoot: REPO_ROOT,
    headless,
    durationS: 3,
    viewport: { width: 2560, height: 1440 },
    log: (line) => console.error(`[bench:hero] ${line}`),
  });
  const flashReport = await runFlashCheck(flashScenes, {
    repoRoot: REPO_ROOT,
    headless,
    ...flashOptions,
    log: (line) => console.error(`[flash] ${line}`),
  });

  const summary = {
    laptop: laptopReport.scenes.map(weatherRow),
    hero: heroReport.scenes.map(weatherRow),
    flashPassed: flashReport.passed,
    flashScenes: flashReport.scenes,
  };
  console.log(JSON.stringify(summary, null, 2));

  validateWeatherBenchSummary(summary);
}

const isMain =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await runDirectCheck();
}
