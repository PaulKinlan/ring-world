// GPU check for render-trees (docs/tasks/render-trees.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Launches packages/render/workbench/trees.html in Chromium
// (headless native Metal WebGPU by default on macOS via resolveGpuScriptHeadless) at 1920x1080
// low quality, verifies `gpu.trees` stays under 2.5 ms, and saves full-resolution captures at
// 10 m, 200 m, 1 km, and 2 km up across two presets (`orbital` redwold and `great` frost) plus
// a band-transition sweep to inspect cross-fades for pops.
//
//   pnpm bench --gpu-check render-trees
//   node tools/bench/gpu-checks/render-trees.ts --out=docs/log/gpu/2026-12-08-render-trees
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveGpuScriptHeadless, standaloneBrowserLaunchOptions } from '../src/runner.ts';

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
): Promise<WbState> {
  try {
    await page.waitForFunction(
      (rev) => {
        const st = (globalThis as unknown as { __wb: WbApi }).__wb.stats().stats;
        const t = st?.terrain;
        const tr = st?.trees;
        const terrainOk =
          !!t &&
          t.selectedTiles > 0 &&
          t.stream.missingDraws === 0 &&
          (t.selectedTiles >= t.cacheCapacity || t.stream.inFlight === 0);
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
      targetRev,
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
  const isSoftware = /swiftshader|llvmpipe|software/i.test(gpuInfo);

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
  const treesHist = s.hists['gpu.trees'];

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
    const verdict = treesHist.p95 <= BUDGET_TREES_GPU_MS ? 'PASS' : 'FAIL';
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

    log('### Full-resolution distance captures (1920x1080, high quality = 3 km impostor horizon)');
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
        const cur = await waitSettled(page, rev, `${preset}-${stop.name}`);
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
    await page.evaluate(() => (globalThis as unknown as { __wb: WbApi }).__wb.setPreset('orbital'));
    const shadowRev = await page.evaluate(() => {
      const wb = (globalThis as unknown as { __wb: WbApi }).__wb;
      wb.setSunVis(0.18);
      return wb.setCamera({ ts0: 12, s: 24, u: 32, altAboveGround: 65, yaw: 0.28, pitch: -0.26 });
    });
    const shadowCur = await waitSettled(page, shadowRev, 'orbital-plate-shadow');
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
      await waitSettled(page, rev, `sweep-${sAdd}m`);
      const file = join(outDir, `trees-sweep-${String(idx + 1).padStart(2, '0')}-${sAdd}m.png`);
      await page.screenshot({ path: file });
      log(`- +${sAdd} m: \`${file}\``);
    }
    log('');
  }

  s = await state();
  log(`- Errors reported: ${s.errors.length ? s.errors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
  if (!treesHist && !isSoftware) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
