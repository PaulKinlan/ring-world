// Real-GPU check & WCAG <= 3 Hz flash gate for `render-weather` (#1298).
// Exported cleanly as a GpuCheckSpec for `pnpm bench --gpu-check render-weather`,
// and runnable directly via `node --experimental-strip-types tools/bench/gpu-checks/render-weather.ts --headless`.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBenchmarks, runFlashCheck } from '../src/runner.ts';
import type { BenchScene, GpuCheckSpec } from '../src/types.ts';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');

const rainStormLaptop: BenchScene = {
  id: 'weather-rain-storm-laptop',
  description:
    'Active rain squall (storm-span) with wet ground sheen & WCAG lightning (standalone Metal 3 pass timer, laptop 1080p)',
  address: '/r/storm-span?class=small&t=0.25&alt=40',
  quality: 'low',
  durationS: 3,
  // Standalone SkyPass + WeatherPass (no render-hifi coalescing) so GpuTimer records true gpu.weather duration.
  flags: ['render-sky', 'weather-precip'],
  keyframes: [],
};

const snowSquallHero: BenchScene = {
  id: 'weather-snow-squall-hero',
  description:
    'High-elevation snow squall (thunder-ring at 3.2 km) looking across arch (standalone Metal 3 pass timer, hero 1440p)',
  address: '/r/thunder-ring?class=small&t=0.05&alt=3200',
  quality: 'high',
  durationS: 3,
  flags: ['render-sky', 'weather-precip'],
  keyframes: [],
};

const hifiStormFlashHero: BenchScene = {
  id: 'weather-hifi-storm-flash-hero',
  description: 'Full M1.5 hifi + weather-precip stack for WCAG <= 3 Hz flash verification',
  address: '/r/storm-span?class=small&t=0.25&alt=40',
  quality: 'high',
  durationS: 4,
  flags: ['render-hifi', 'atmo-hifi', 'weather-precip'],
  keyframes: [],
};

const clearFastSkipHero: BenchScene = {
  id: 'weather-clear-skip-hero',
  description:
    'High-altitude >5H fast-skip scene verifying zero GPU precipitation cost (hero 1440p)',
  address: '/r/pale-span?class=great&t=0.50&alt=52000',
  quality: 'high',
  durationS: 3,
  flags: ['render-sky', 'weather-precip'],
  keyframes: [],
};

const gpuCheck: GpuCheckSpec = {
  taskId: 'render-weather',
  flags: ['render-sky', 'weather-precip'],
  budgetsMs: {
    'gpu.weather': 0.4,
  },
  scenes: [rainStormLaptop, snowSquallHero, clearFastSkipHero],
  screenshots: [
    {
      name: 'small-rain-rim',
      address: '/r/storm-span?class=small&t=0.25&alt=40',
      caption: 'Rain streaks and wet-surface ground sheen behind ?flags=weather-precip',
    },
  ],
};

export default gpuCheck;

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
  const flashReport = await runFlashCheck([rainStormLaptop, hifiStormFlashHero], {
    repoRoot: REPO_ROOT,
    headless,
    durationS: 4,
    viewport: { width: 1280, height: 720 },
    sampleIntervalMs: 100,
    log: (line) => console.error(`[flash] ${line}`),
  });

  const summary = {
    laptop: laptopReport.scenes.map((s) => ({
      scene: s.scene,
      adapter: s.adapter,
      errors: s.errors,
      pass: s.passes['gpu.weather'] ?? null,
    })),
    hero: heroReport.scenes.map((s) => ({
      scene: s.scene,
      adapter: s.adapter,
      errors: s.errors,
      pass: s.passes['gpu.weather'] ?? null,
    })),
    flashPassed: flashReport.passed,
    flashScenes: flashReport.scenes,
  };
  console.log(JSON.stringify(summary, null, 2));

  for (const s of [...laptopReport.scenes, ...heroReport.scenes]) {
    if (s.errors.length > 0) {
      throw new Error(`scene "${s.scene}" reported runtime errors: ${s.errors.join('; ')}`);
    }
    if (s.isSoftwareAdapter) {
      throw new Error(`scene "${s.scene}" ran on software adapter`);
    }
  }
  const laptopPass = laptopReport.scenes[0]?.passes['gpu.weather'];
  const laptopP95 = laptopPass?.p95 ?? 0;
  if (!laptopPass || laptopPass.count === 0) {
    throw new Error('laptop rain scene did not record any gpu.weather frames');
  }
  if (laptopP95 > 0.2) {
    throw new Error(`laptop p95 ${laptopP95.toFixed(3)} ms exceeds 0.20 ms budget`);
  }
  const heroSnowPass = heroReport.scenes[0]?.passes['gpu.weather'];
  const heroSnowP95 = heroSnowPass?.p95 ?? 0;
  if (!heroSnowPass || heroSnowPass.count === 0) {
    throw new Error('hero snow scene did not record any gpu.weather frames');
  }
  if (heroSnowP95 > 0.4) {
    throw new Error(`hero p95 ${heroSnowP95.toFixed(3)} ms exceeds 0.40 ms budget`);
  }
  const skipMax = heroReport.scenes[1]?.passes['gpu.weather']?.max ?? 0;
  if (skipMax > 0.05) {
    throw new Error(`>5H fast-skip emitted GPU work (${skipMax.toFixed(3)} ms)`);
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
