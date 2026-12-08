// GPU check for render-trees (docs/tasks/render-trees.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Launches packages/render/workbench/trees.html in Chromium
// (headless native Metal WebGPU by default on macOS via resolveGpuScriptHeadless) at 1920x1080
// low quality, verifies `gpu.trees` stays under 2.5 ms, and saves full-resolution captures at
// 10 m, 200 m, 1 km, and 2 km up across two presets (`orbital` redwold and `great` frost) plus
// a band-transition sweep to inspect cross-fades for pops.
//
//   pnpm bench --gpu-check render-trees
//   node tools/bench/gpu-checks/render-trees.ts --out=docs/log/gpu/2026-12-08-render-trees
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import greatForestWalk from '../scenes/great-forest-walk.ts';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';
import { startBenchServer } from '../src/server.ts';

const BUDGET_TREES_GPU_MS = 2.5;
const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = resolveGpuScriptHeadless(args);
const seconds = Number(args.get('seconds') ?? 10);
const outDir = args.get('out');
const treesOnly = args.has('trees-only');
const liveOnly = args.has('live-only');
const runLive = liveOnly || (!args.has('no-live') && !treesOnly);
const extraFlags = treesOnly ? '&flags=wb-trees-only' : '';
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface TreeStats {
  selectedTiles: number;
  visibleTiles: number;
  residentTiles: number;
  cacheCapacity: number;
  activeChunks: number;
  loadedVariants: number;
  inFlightMeshes: number;
  bakedVariants: number;
  pendingBakeViews: number;
  maxDistM: number;
  lastEncodeCpuMs: number;
  stream: {
    uploaded: number;
    inFlight: number;
    readyQueue: number;
    missingTiles: number;
    evictions: number;
  };
}

interface TerrainStats {
  selectedTiles: number;
  cacheCapacity: number;
  stream: {
    missingDraws: number;
    fallbackDraws: number;
    inFlight: number;
    readyQueue: number;
  };
}

interface WbState {
  fps: number;
  stats: {
    frames: number;
    ackedCameraRev: number;
    terrain: TerrainStats | null;
    trees: TreeStats | null;
  } | null;
  status: string[];
  errors: string[];
  hists: Record<string, WbHist>;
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
  }): number;
  setAutoWalk(on: boolean): void;
  setQuality(q: 'low' | 'high'): void;
  setPreset(p: 'orbital' | 'great'): number;
  setSunVis(v: number): void;
  setWind(v: number): void;
  setHud(visible: boolean): void;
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
const url = `${base}workbench/trees.html?quality=low&preset=orbital&walk=1&hud=0&workers=4&telemetry=0${extraFlags}`;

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

async function waitSettled(
  page: import('playwright').Page,
  targetRev: number,
  label: string,
  skipTerrain = false,
): Promise<WbState> {
  try {
    await page.waitForFunction(
      ({ rev, noTerrain }) => {
        const st = (globalThis as unknown as { __wb: WbApi }).__wb.stats().stats;
        const t = st?.terrain;
        const tr = st?.trees;
        const terrainOk =
          noTerrain ||
          (!!t &&
            t.selectedTiles > 0 &&
            t.stream.missingDraws === 0 &&
            (t.selectedTiles >= t.cacheCapacity || t.stream.inFlight === 0));
        return (
          !!st &&
          st.ackedCameraRev >= rev &&
          terrainOk &&
          !!tr &&
          tr.stream.missingTiles === 0 &&
          tr.stream.inFlight === 0 &&
          tr.stream.readyQueue === 0 &&
          tr.inFlightMeshes === 0 &&
          tr.pendingBakeViews === 0
        );
      },
      { rev: targetRev, noTerrain: skipTerrain },
      { timeout: 45_000 },
    );
  } catch (err) {
    const snap = await page.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.stats());
    throw new Error(
      `waitSettled(${label}, rev=${targetRev}) failed: ${JSON.stringify(snap.stats)} — ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  await page.evaluate(
    () =>
      new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res()))),
  );
  return page.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.stats());
}

try {
  const page = liveOnly
    ? null
    : await browser.newPage({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
      });
  const emptyState = (): WbState => ({
    fps: 0,
    stats: null,
    status: [],
    errors: [],
    hists: {},
  });
  const state = () =>
    page
      ? page.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.stats())
      : Promise.resolve(emptyState());
  let s: WbState = emptyState();
  let isSoftware = false;
  let budgetFailed = false;
  let treesHist: WbHist | undefined;
  if (page) {
    page.on('console', (m) => {
      if (m.type() === 'error') console.error('[page]', m.text());
    });
    await page.goto(url);

    await page.waitForFunction(
      () => {
        const st = (globalThis as unknown as { __wb?: WbApi }).__wb?.stats();
        return st?.status.some((x) => x.startsWith('firstFrame') || x.startsWith('fatal'));
      },
      undefined,
      { timeout: 30_000 },
    );
    s = await state();
    if (s.status.some((x) => x.startsWith('fatal'))) {
      throw new Error(`renderer failed: ${s.status.join('; ')}`);
    }

    const gpuInfo = await page.evaluate(async () => {
      const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
    });
    isSoftware = /swiftshader|llvmpipe|software/i.test(gpuInfo);

    log('## render-trees GPU check');
    log('');
    log(`- When: ${new Date().toISOString()}`);
    log(`- Browser: ${browser.version()}${headless ? ' (headless)' : ' (headed)'}`);
    log(
      `- Adapter: ${gpuInfo || '(no description)'}${isSoftware ? ' — SOFTWARE, NOT a performance figure' : ''}`,
    );
    log(`- Platform: ${process.platform} ${process.arch}`);
    log(
      '- Scene: `workbench/trees.html` (`great-forest-walk` profile), 1920x1080, dpr 1, low quality',
    );
    log('');

    // Wait for initial tiles + meshes + impostors to warm up, then sample steady-state walk FPS and gpu.trees.
    await page.waitForTimeout(3500);
    const f0 = (await state()).stats?.frames ?? 0;
    const t0 = Date.now();
    await page.waitForTimeout(seconds * 1000);
    s = await state();
    const fps = (((s.stats?.frames ?? 0) - f0) * 1000) / Math.max(1, Date.now() - t0);
    const trWalk = s.stats?.trees;
    treesHist = s.hists['gpu.trees'];

    // Measure TreePass in an isolated page (no sky/terrain/atmosphere overlap) to cross-check Apple
    // Metal 3 TBDR overlapping pass timestamps while keeping the full-scene histogram as primary.
    let isoTreesHist: WbHist | undefined;
    let isoFps = 0;
    if (!treesOnly) {
      const isoPage = await browser.newPage({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
      });
      try {
        await isoPage.goto(
          `${base}workbench/trees.html?quality=low&preset=orbital&walk=1&hud=0&workers=4&telemetry=0&flags=wb-trees-only`,
        );
        await isoPage.waitForFunction(
          () => {
            const st = (globalThis as unknown as { __wb?: WbApi }).__wb?.stats();
            return st?.status.some((x) => x.startsWith('firstFrame') || x.startsWith('fatal'));
          },
          undefined,
          { timeout: 30_000 },
        );
        await isoPage.waitForTimeout(2500);
        const if0 =
          (await isoPage.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.stats()))
            .stats?.frames ?? 0;
        const it0 = Date.now();
        await isoPage.waitForTimeout(6000);
        const is = await isoPage.evaluate(() =>
          (globalThis as unknown as { __wb: WbApi }).__wb.stats(),
        );
        isoFps = (((is.stats?.frames ?? 0) - if0) * 1000) / Math.max(1, Date.now() - it0);
        isoTreesHist = is.hists['gpu.trees'];
      } finally {
        await isoPage.close();
      }
    }

    log(
      `### Forest walk (low quality, budget \`gpu.trees <= ${BUDGET_TREES_GPU_MS.toFixed(1)} ms\`, 60 fps)`,
    );
    log('');
    log(
      `- Frame rate: ${fps.toFixed(1)} fps over ${seconds} s (${(1000 / Math.max(0.01, fps)).toFixed(2)} ms/frame)`,
    );
    if (trWalk) {
      log(
        `- Residency: ${trWalk.residentTiles}/${trWalk.cacheCapacity} tiles, ${trWalk.loadedVariants} mesh variants, ` +
          `${trWalk.bakedVariants} baked impostor layers, ${trWalk.stream.evictions} evictions`,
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
    if (!treesHist) {
      log('');
      log('No `gpu.trees` histogram reported (adapter lacks `timestamp-query`).');
    } else if (!isSoftware) {
      budgetFailed = treesHist.p95 > BUDGET_TREES_GPU_MS;
      const verdict = budgetFailed ? 'FAIL' : 'PASS';
      log('');
      log(
        `- Budget verdict (p95): **${verdict}** (\`gpu.trees\` p50 = ${treesHist.p50.toFixed(3)} ms, p95 = ${treesHist.p95.toFixed(3)} ms vs ${BUDGET_TREES_GPU_MS.toFixed(1)} ms budget)`,
      );
    }
    if (isoTreesHist) {
      log(
        `- Isolated \`trees\`-only walk (no sky/terrain/atmosphere TBDR overlap, ${isoFps.toFixed(1)} fps): ` +
          `\`gpu.trees\` p50 = ${isoTreesHist.p50.toFixed(3)} ms, p95 = ${isoTreesHist.p95.toFixed(3)} ms, ` +
          `p99 = ${isoTreesHist.p99.toFixed(3)} ms, max = ${isoTreesHist.max.toFixed(3)} ms (n=${isoTreesHist.count})`,
      );
    }
    log('');

    // 2. Full-resolution screenshots at 10 m, 200 m, 1 km, and 2 km up (high quality for 3 km horizon)
    //    across both presets (`orbital` redwold and `great` frost), plus a plate-shadow dimming shot.
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      await page.evaluate(() => {
        const wb = (globalThis as unknown as { __wb: WbApi }).__wb;
        wb.setQuality('high');
        wb.setWind(0);
      });

      const stops: readonly {
        name: string;
        alt: number;
        pitch: number;
        yaw: number;
        sun?: number;
      }[] = [
        { name: '10m', alt: 6, pitch: 0.04, yaw: 0.28 },
        { name: '200m', alt: 65, pitch: -0.26, yaw: 0.28 },
        { name: '1km', alt: 320, pitch: -0.34, yaw: 0.28 },
        { name: '2km-up', alt: 2000, pitch: -1.05, yaw: 0.28 },
      ];

      log(
        '### Full-resolution distance captures (1920x1080, high quality = 3 km impostor horizon)',
      );
      log('');
      log('| Preset | View | Visible tiles | Chunks | Meshes | Impostors | File |');
      log('| --- | --- | ---: | ---: | ---: | ---: | --- |');

      for (const preset of ['orbital', 'great'] as const) {
        await page.evaluate(
          (p) => (globalThis as unknown as { __wb: WbApi }).__wb.setPreset(p),
          preset,
        );
        for (const stop of stops) {
          const rev = await page.evaluate((st) => {
            const wb = (globalThis as unknown as { __wb: WbApi }).__wb;
            wb.setSunVis(st.sun ?? 1);
            return wb.setCamera({
              ts0: 12,
              s: 24,
              u: 32,
              altAboveGround: st.alt,
              yaw: st.yaw,
              pitch: st.pitch,
            });
          }, stop);
          const cur = await waitSettled(page, rev, `${preset}-${stop.name}`, treesOnly);
          const tr = cur.stats?.trees;
          const file = join(outDir, `trees-${preset}-${stop.name}.png`);
          await page.screenshot({ path: file });
          log(
            `| ${preset} | ${stop.name} | ${tr?.visibleTiles ?? 0} | ${tr?.activeChunks ?? 0} | ` +
              `${tr?.loadedVariants ?? 0} | ${tr?.bakedVariants ?? 0} | \`${file}\` |`,
          );
        }
      }

      // Plate-shadow eclipse shot verifying tree ambient/diffuse tracks frame.sunDir.w alongside terrain.
      await page.evaluate(() =>
        (globalThis as unknown as { __wb: WbApi }).__wb.setPreset('orbital'),
      );
      const shadowRev = await page.evaluate(() => {
        const wb = (globalThis as unknown as { __wb: WbApi }).__wb;
        wb.setSunVis(0.18);
        return wb.setCamera({ ts0: 12, s: 24, u: 32, altAboveGround: 65, yaw: 0.28, pitch: -0.26 });
      });
      const shadowCur = await waitSettled(page, shadowRev, 'orbital-plate-shadow', treesOnly);
      const shadowFile = join(outDir, 'trees-orbital-plate-shadow.png');
      await page.screenshot({ path: shadowFile });
      log(
        `| orbital | plate-shadow | ${shadowCur.stats?.trees?.visibleTiles ?? 0} | ` +
          `${shadowCur.stats?.trees?.activeChunks ?? 0} | ${shadowCur.stats?.trees?.loadedVariants ?? 0} | ` +
          `${shadowCur.stats?.trees?.bakedVariants ?? 0} | \`${shadowFile}\` |`,
      );

      // Band-transition sweep frames approaching a grove through full -> simplified -> impostor fades.
      await page.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.setSunVis(1));
      log('');
      log('### Band-transition sweep (orbital, high quality)');
      log('');
      for (const [idx, sAdd] of [0, 60, 140, 260, 440, 720].entries()) {
        const rev = await page.evaluate(
          (dx) =>
            (globalThis as unknown as { __wb: WbApi }).__wb.setCamera({
              ts0: 12,
              s: 24 + dx,
              u: 32,
              altAboveGround: 46,
              yaw: 0.28,
              pitch: -0.19,
            }),
          sAdd,
        );
        await waitSettled(page, rev, `sweep-${sAdd}m`, treesOnly);
        const file = join(outDir, `trees-sweep-${String(idx + 1).padStart(2, '0')}-${sAdd}m.png`);
        await page.screenshot({ path: file });
        log(`- +${sAdd} m: \`${file}\``);
      }
      log('');
    }
  }

  // 3. Live `apps/web` end-to-end validation with real `@arcward/worldgen` `genTile`, `genPlants` (#83),
  //    and `genTreeMesh` (#82) running `great-forest-walk` plus real orbital/great canopy captures.
  const liveErrors: string[] = [];
  if (runLive) {
    const appServer = await startBenchServer();
    try {
      const livePage = await browser.newPage({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
      });
      livePage.on('pageerror', (err) => liveErrors.push(`pageerror: ${err.message}`));
      livePage.on('response', (res) => {
        if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) {
          liveErrors.push(`http ${res.status()}: ${res.url()}`);
        }
      });
      livePage.on('console', (m) => {
        if (m.type() !== 'error') return;
        const txt = m.text();
        if (
          txt.includes('status of 404 (Not Found)') &&
          m.location().url.endsWith('/favicon.ico')
        ) {
          return;
        }
        liveErrors.push(`console.error: ${txt}`);
      });
      const liveDur = Math.max(8, Math.round(seconds));
      // Pass greatForestWalk unmodified (durationS: 60) so resolveBenchScene scales keyframes to benchDuration.
      await livePage.addInitScript((cfg) => {
        (globalThis as unknown as { __arcwardBenchConfig?: unknown }).__arcwardBenchConfig = cfg;
      }, greatForestWalk);
      const liveUrl =
        `${appServer.url}/src/bench/runner.html?bench=${encodeURIComponent(greatForestWalk.id)}` +
        `&address=${encodeURIComponent(greatForestWalk.address)}&flags=render-trees,no-ui-onboarding-and-privacy&quality=low&benchDuration=${liveDur}`;
      await livePage.goto(liveUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await livePage.waitForFunction(
        () =>
          Boolean(
            (globalThis as unknown as { __arcwardBench?: { promise?: unknown } }).__arcwardBench
              ?.promise,
          ),
        undefined,
        { timeout: 30_000 },
      );
      const liveRes = (await livePage.evaluate(async () => {
        const api = (
          globalThis as unknown as {
            __arcwardBench: {
              promise: Promise<{
                firstFrameMs: number | null;
                threads: Record<string, WbHist>;
                passes: Record<string, WbHist>;
                hists: Record<string, WbHist>;
                counts: Record<string, number>;
                errors: string[];
              }>;
            };
          }
        ).__arcwardBench;
        return api.promise;
      })) as {
        firstFrameMs: number | null;
        threads: Record<string, WbHist>;
        passes: Record<string, WbHist>;
        hists: Record<string, WbHist>;
        counts: Record<string, number>;
        errors: string[];
      };
      if (liveRes.errors?.length) liveErrors.push(...liveRes.errors);
      log('### Live `apps/web` `great-forest-walk` (real `#82` `growTree` + `#83` `placePlants`)');
      log('');
      const interval = liveRes.hists['render.interval'] ?? liveRes.threads['render.interval'];
      if (interval && interval.p50 > 0) {
        log(
          `- Frame interval: p50 = ${interval.p50.toFixed(2)} ms (~${(1000 / interval.p50).toFixed(1)} fps), ` +
            `p95 = ${interval.p95.toFixed(2)} ms (firstFrame = ${liveRes.firstFrameMs ?? '?'} ms, ${liveDur} s, 1920x1080, low)`,
        );
      }
      const lTrees =
        liveRes.passes.trees ?? liveRes.passes['gpu.trees'] ?? liveRes.hists['gpu.trees'];
      const lRows = new Map<string, WbHist>();
      for (const [n, h] of Object.entries(liveRes.passes ?? {})) {
        lRows.set(n.startsWith('gpu.') || n.startsWith('render.') ? n : `gpu.${n}`, h);
      }
      for (const [n, h] of Object.entries(liveRes.threads ?? {})) {
        lRows.set(n, h);
      }
      for (const [n, h] of Object.entries(liveRes.hists ?? {})) {
        if (n.startsWith('render.') || n.startsWith('gpu.')) lRows.set(n, h);
      }
      log('');
      log('| Live histogram | count | p50 ms | p95 ms | p99 ms | max ms |');
      log('| --- | ---: | ---: | ---: | ---: | ---: |');
      for (const [n, h] of [...lRows.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        log(
          `| ${n} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
        );
      }
      log('');
      if (lTrees) {
        log(
          `- Live \`gpu.trees\` verdict (p95): **${lTrees.p95 <= BUDGET_TREES_GPU_MS ? 'PASS' : 'OVER BUDGET'}** ` +
            `(p50 = ${lTrees.p50.toFixed(3)} ms, p95 = ${lTrees.p95.toFixed(3)} ms, max = ${lTrees.max.toFixed(3)} ms, n=${lTrees.count})`,
        );
      }
      const plantCounts = Object.entries(liveRes.counts ?? {})
        .filter(([k]) => k.startsWith('tiles.') || k.startsWith('mem.'))
        .sort()
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');
      if (plantCounts) log(`- Counts: ${plantCounts}`);
      if (outDir) {
        mkdirSync(outDir, { recursive: true });
        await livePage.screenshot({ path: join(outDir, 'trees-live-great-walk.png') });
        log(`- Capture: \`${join(outDir, 'trees-live-great-walk.png')}\``);
        const liveStops = [
          {
            file: 'trees-live-great-greenwood.png',
            address: '/r/greenwood?class=great&t=0.5',
            pos: { ts0: 3_600_000, s: 32, u: 128_000_128, h: 678 },
            look: [0.06, -0.2] as const,
          },
          {
            file: 'trees-live-orbital-redwold.png',
            address: '/r/redwold?class=orbital&t=0.5',
            pos: { ts0: 0, s: 64, u: -19_328, h: 186 },
            look: [0.25, -0.2] as const,
          },
        ];
        for (const stop of liveStops) {
          const shotPage = await browser.newPage({
            viewport: { width: 1920, height: 1080 },
            deviceScaleFactor: 1,
          });
          try {
            const shotCfg = {
              id: stop.file,
              description: stop.file,
              address: stop.address,
              quality: 'low' as const,
              flags: ['render-trees', 'no-ui-onboarding-and-privacy'],
              durationS: 10,
              keyframes: [
                { atS: 0, pos: stop.pos, look: [stop.look[0], stop.look[1]] },
                { atS: 10, pos: stop.pos, look: [stop.look[0], stop.look[1]] },
              ],
            };
            await shotPage.addInitScript((cfg) => {
              (globalThis as unknown as { __arcwardBenchConfig?: unknown }).__arcwardBenchConfig =
                cfg;
            }, shotCfg);
            await shotPage.goto(
              `${appServer.url}/src/bench/runner.html?bench=${encodeURIComponent(shotCfg.id)}` +
                `&address=${encodeURIComponent(stop.address)}&flags=render-trees,no-ui-onboarding-and-privacy&quality=low&benchDuration=10`,
              { waitUntil: 'domcontentloaded', timeout: 30_000 },
            );
            await shotPage.waitForTimeout(9500);
            const shotPath = join(outDir, stop.file);
            await shotPage.screenshot({ path: shotPath });
            log(`- Capture: \`${shotPath}\``);
          } finally {
            await shotPage.close();
          }
        }
      }
      log(`- Live \`apps/web\` errors: ${liveErrors.length ? liveErrors.join('; ') : 'none'}`);
      log('');
      await livePage.close();
    } finally {
      await appServer.close();
    }
  }

  s = await state();
  const allErrors = [...s.errors, ...liveErrors];
  log(`- Errors reported: ${allErrors.length ? allErrors.join('; ') : 'none'}`);
  log('');
  const reportText = out.join('\n');
  console.log(reportText);
  if (outDir && !liveOnly) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'report.md'), reportText, 'utf8');
  }
  if ((!liveOnly && !isSoftware && (!treesHist || budgetFailed)) || allErrors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
