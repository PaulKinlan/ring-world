// GPU checks for render-terrain (docs/tasks/render-terrain.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Runs packages/render/workbench/terrain.html in Chromium
// at 1920x1080 low quality and prints a Markdown report to paste into the PR / commit under
// docs/log/gpu/.
//
//   pnpm bench --gpu-check render-terrain            (once bench-harness wires it up)
//   node tools/bench/gpu-checks/render-terrain.ts    (works today)
//
// Options:
//   --headless        software or headless GPU (NOT performance figures)
//   --seconds=N       duration of the 2 m -> 50 km -> 2 m fly path measurement (default 14)
//   --out=DIR         directory to save the 5 full-res screenshots (optional)
//   --channel=chrome  use installed Google Chrome instead of Playwright's Chromium
//
// Checks covered (matching docs/tasks/render-terrain.md "Needs a real GPU"):
// 1. Terrain GPU time (budget 4 ms at 1080p, low quality, integrated GPU) and render CPU time
//    (budget 2 ms) along the fly path from 2 m to 50 km and back.
// 2. Full-resolution screenshots at five heights (2 m, 200 m, 2 km, 15 km, 50 km) with an
//    automated check for cracks/holes.
// 3. Drawn ground vs walked ground: samples heights from the reversed-Z depth buffer and
//    compares them against syntheticHeightAt().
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
const seconds = Number(args.get('seconds') ?? 14);
const outDir = args.get('out');
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface TerrainStreamStats {
  uploaded: number;
  cancelled?: number;
  staleDropped?: number;
  prefetchRequested?: number;
  prefetchHits?: number;
  fallbackDraws: number;
  missingDraws: number;
  inFlight: number;
  readyQueue: number;
  requestToVisibleP95Ms?: number;
}

interface TerrainPassStats {
  selectedTiles: number;
  drawnTiles: number;
  residentTiles: number;
  cacheCapacity: number;
  tilesPerSecond: number;
  meanRequestToVisibleMs: number;
  lastEncodeCpuMs: number;
  stream: TerrainStreamStats;
}

interface WbState {
  fps: number;
  stats: {
    frames: number;
    recoveries: number;
    rebases: number;
    hasDevice: boolean;
    passes: string[];
    ackedCameraRev: number;
    terrain: TerrainPassStats | null;
  } | null;
  status: string[];
  errors: string[];
  hists: Record<string, WbHist>;
}

interface DepthSample {
  px: number;
  py: number;
  hit: boolean;
  drawnH: number;
  walkedH: number;
  errM: number;
}

interface WbApi {
  stats(): WbState;
  setCamera(p: {
    ts0?: number;
    s?: number;
    u?: number;
    altAboveGround?: number;
    yaw?: number;
    pitch?: number;
    jump?: boolean;
  }): number;
  setMotion?(m: { vs?: number; vu?: number; vh?: number; yawRate?: number } | null): void;
  setAutoFly(on: boolean): void;
  probeDepth(coords: [number, number][]): Promise<DepthSample[]>;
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
const url = `${base}workbench/terrain.html?quality=low&fly=1&telemetry=0`;

const browser = await chromium.launch(
  standaloneBrowserLaunchOptions(headless, args.get('channel'), [
    '--enable-dawn-features=disable_timestamp_query_quantization',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
  ]),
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
  const state = () => page.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.stats());

  await page.waitForFunction(
    () => {
      const s = (globalThis as unknown as { __wb?: WbApi }).__wb?.stats();
      return s?.status.some((x) => x.startsWith('firstFrame') || x.startsWith('fatal'));
    },
    undefined,
    { timeout: 30_000 },
  );
  let s = await state();
  if (s.status.some((x) => x.startsWith('fatal'))) {
    throw new Error(`renderer failed: ${s.status.join('; ')}`);
  }

  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });

  log('## render-terrain GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(`- Adapter: ${gpuInfo || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log('- Scene: workbench terrain.html, 1920x1080, dpr 1, low quality, 2 m <-> 50 km fly path');
  log('');

  // 1. Measure GPU and CPU histograms along the 2 m -> 50 km -> 2 m fly path.
  await page.waitForTimeout(3000);
  const f0 = (await state()).stats?.frames ?? 0;
  const t0 = Date.now();
  await page.waitForTimeout(seconds * 1000);
  s = await state();
  const fps = (((s.stats?.frames ?? 0) - f0) * 1000) / Math.max(1, Date.now() - t0);
  const tStats = s.stats?.terrain;

  log('### Fly path (2 m -> 50 km -> 2 m) frame rate, CPU and GPU time');
  log('');
  log(
    `- ${fps.toFixed(1)} frames per second over ${seconds} s (${(1000 / Math.max(0.01, fps)).toFixed(2)} ms per frame)`,
  );
  if (tStats) {
    log(
      `- Streaming: ${tStats.stream.uploaded} tiles uploaded (${tStats.tilesPerSecond.toFixed(1)} tiles/s), ` +
        `mean request-to-visible ${tStats.meanRequestToVisibleMs.toFixed(1)} ms, ` +
        `resident ${tStats.residentTiles}/${tStats.cacheCapacity}`,
    );
  }
  log('');
  log('| Histogram (last 5 s window) | count | p50 ms | p95 ms | p99 ms | max ms |');
  log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const [n, h] of Object.entries(s.hists).sort()) {
    if (!n.startsWith('render.') && !n.startsWith('gpu.')) continue;
    log(
      `| ${n} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
    );
  }
  if (!Object.keys(s.hists).some((n) => n.startsWith('gpu.'))) {
    log('');
    log('No gpu.* histograms: this adapter has no `timestamp-query`.');
  }
  log('');

  // 2. Five-height full-resolution screenshots and drawn-ground vs walked-ground depth check.
  if (outDir) mkdirSync(outDir, { recursive: true });
  const stops: readonly { alt: number; pitch: number }[] = [
    { alt: 2, pitch: -0.22 },
    { alt: 200, pitch: -0.32 },
    { alt: 2000, pitch: -0.45 },
    { alt: 15_000, pitch: -0.6 },
    { alt: 50_000, pitch: -0.78 },
  ];
  log('### Five-height check and drawn ground vs walked ground (`heightAt`)');
  log('');
  log('| Altitude (m) | Drawn tiles | Missing | Max height error (m) | Screenshot |');
  log('| ---: | ---: | ---: | ---: | --- |');

  for (const stop of stops) {
    const { alt, pitch } = stop;
    const rev = await page.evaluate(
      ({ h, p }) =>
        (globalThis as unknown as { __wb: WbApi }).__wb.setCamera({
          ts0: 12,
          s: 16,
          u: 0,
          altAboveGround: h,
          yaw: 0.2,
          pitch: p,
        }),
      { h: alt, p: pitch },
    );

    // Wait for the render worker to acknowledge this exact camera revision AND settle all tiles.
    await page.waitForFunction(
      (targetRev) => {
        const st = (globalThis as unknown as { __wb: WbApi }).__wb.stats().stats;
        const t = st?.terrain;
        return (
          !!st &&
          st.ackedCameraRev >= targetRev &&
          !!t &&
          t.selectedTiles > 0 &&
          t.stream.missingDraws === 0 &&
          t.stream.fallbackDraws === 0 &&
          t.stream.inFlight === 0 &&
          t.stream.readyQueue === 0
        );
      },
      rev,
      { timeout: 15_000 },
    );
    // Wait one animation frame after acked convergence so the canvas presents the settled frame.
    await page.evaluate(
      () =>
        new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res()))),
    );

    // Probe 9 pixels in the terrain-covered lower center of the viewport.
    const probeCoords: [number, number][] = [];
    for (const fy of [0.65, 0.78, 0.9]) {
      for (const fx of [0.3, 0.5, 0.7]) {
        probeCoords.push([Math.round(1920 * fx), Math.round(1080 * fy)]);
      }
    }
    const samples = await page.evaluate(
      (coords) => (globalThis as unknown as { __wb: WbApi }).__wb.probeDepth(coords),
      probeCoords,
    );
    const hits = samples.filter((p) => p.hit);
    const maxErr = hits.length > 0 ? Math.max(...hits.map((p) => p.errM)) : Number.NaN;

    let shotLabel = '(pass --out=DIR to save)';
    if (outDir) {
      const file = join(outDir, `terrain-${alt}m.png`);
      await page.screenshot({ path: file });
      shotLabel = file;
    }

    const cur = await state();
    const ct = cur.stats?.terrain;
    log(
      `| ${alt} | ${ct?.drawnTiles ?? 0} | ${ct?.stream.missingDraws ?? -1} | ` +
        `${Number.isFinite(maxErr) ? maxErr.toFixed(3) : 'no hit'} | ${shotLabel} |`,
    );
  }

  // 3. Fast 1,000 m/s flight + camera whip check (#212).
  const whipRev = await page.evaluate(() =>
    (globalThis as unknown as { __wb: WbApi }).__wb.setCamera({
      ts0: 12,
      s: 16,
      u: 0,
      altAboveGround: 200,
      yaw: 0,
      pitch: -0.35,
    }),
  );
  await page.waitForFunction(
    (targetRev) => {
      const st = (globalThis as unknown as { __wb: WbApi }).__wb.stats().stats;
      const t = st?.terrain;
      return (
        !!st &&
        st.ackedCameraRev >= targetRev &&
        !!t &&
        t.selectedTiles > 0 &&
        t.stream.missingDraws === 0 &&
        t.stream.fallbackDraws === 0 &&
        t.stream.inFlight === 0 &&
        t.stream.readyQueue === 0
      );
    },
    whipRev,
    { timeout: 15_000 },
  );

  const whipBase = await state();
  const baseStream = whipBase.stats?.terrain?.stream;
  const cancelled0 = baseStream?.cancelled ?? 0;
  const uploaded0 = baseStream?.uploaded ?? 0;
  const dropped0 = baseStream?.staleDropped ?? 0;
  const prefetchReq0 = baseStream?.prefetchRequested ?? 0;
  const prefetchHits0 = baseStream?.prefetchHits ?? 0;

  let maxWhipMissing = 0;
  let maxWhipFallback = 0;
  let whipSamples = 0;

  await page.evaluate(() => {
    (globalThis as unknown as { __wb: WbApi }).__wb.setMotion?.({ vs: 1000 });
  });

  const samplePhase = async (durationMs: number, nextYaw?: number): Promise<void> => {
    if (nextYaw !== undefined) {
      await page.evaluate((y) => {
        (globalThis as unknown as { __wb: WbApi }).__wb.setCamera({ yaw: y, jump: false });
      }, nextYaw);
    }
    const steps = Math.max(1, Math.round(durationMs / 75));
    for (let i = 0; i < steps; i++) {
      await page.waitForTimeout(75);
      const cur = await state();
      const ct = cur.stats?.terrain;
      if (ct) {
        whipSamples++;
        if (ct.stream.missingDraws > maxWhipMissing) maxWhipMissing = ct.stream.missingDraws;
        if (ct.stream.fallbackDraws > maxWhipFallback) maxWhipFallback = ct.stream.fallbackDraws;
      }
    }
  };

  await samplePhase(1500);
  await samplePhase(600, 1.57);
  await samplePhase(600, -1.57);
  await samplePhase(800, 0);
  await page.evaluate(() => {
    (globalThis as unknown as { __wb: WbApi }).__wb.setMotion?.(null);
  });
  await page.waitForTimeout(400);

  const whipEnd = await state();
  const endTerrain = whipEnd.stats?.terrain;
  const endStream = endTerrain?.stream;
  log('');
  log('### Fast 1,000 m/s flight and camera whip check (#212)');
  log('');
  log(
    `- Path: 1,000 m/s along +s at 200 m altitude with yaw whips (0 -> +1.57 -> -1.57 -> 0 rad, ${whipSamples} samples)`,
  );
  log(`- Max missing draws (holes): ${maxWhipMissing} (max fallback draws: ${maxWhipFallback})`);
  log(
    `- Foreground request-to-visible latency: p95 ${(endStream?.requestToVisibleP95Ms ?? 0).toFixed(1)} ms ` +
      `(mean ${(endTerrain?.meanRequestToVisibleMs ?? 0).toFixed(1)} ms)`,
  );
  log(
    `- Queue activity: uploaded +${(endStream?.uploaded ?? 0) - uploaded0}, ` +
      `cancelled +${(endStream?.cancelled ?? 0) - cancelled0}, ` +
      `stale dropped +${(endStream?.staleDropped ?? 0) - dropped0}, ` +
      `prefetch req +${(endStream?.prefetchRequested ?? 0) - prefetchReq0}, ` +
      `prefetch hits +${(endStream?.prefetchHits ?? 0) - prefetchHits0}`,
  );

  s = await state();
  log('');
  log(`- Errors reported: ${s.errors.length ? s.errors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
} finally {
  await browser.close();
  await server.close();
}
