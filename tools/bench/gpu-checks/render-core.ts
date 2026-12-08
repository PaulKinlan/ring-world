// GPU checks for render-core (docs/tasks/render-core.md, "Needs a real GPU"; decision
// 2026-12-08-rr4-real-gpu-checks). Runs the render-core workbench in Chromium and prints a
// Markdown report to paste into the pull request.
//
//   pnpm bench --gpu-check render-core          (once bench-harness, issue #28, wires it up)
//   node tools/bench/gpu-checks/render-core.ts  (works today)
//
// Options:
//   --headless       software or headless GPU; numbers are then NOT performance figures
//   --seconds=N      how long to measure, default 12 (two obs histogram windows)
//   --heap           also sample allocations in the render worker over 600 frames
//   --channel=chrome use installed Google Chrome instead of Playwright's Chromium
//
// What it measures: frames per second at 1920x1080 (device pixel ratio 1), render CPU per
// phase and GPU time per pass from the obs histograms (timestamp queries), then device-loss
// recovery on the real adapter: the device is destroyed and the script waits for frames to
// come back.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CDPSession, chromium } from 'playwright';
import { createServer } from 'vite';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = args.has('headless');
const seconds = Number(args.get('seconds') ?? 12);
const root = resolve(fileURLToPath(import.meta.url), '../../../../packages/render');

interface WbHist {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}
interface WbState {
  fps: number;
  stats: { frames: number; recoveries: number; hasDevice: boolean; passes: string[] } | null;
  status: string[];
  errors: string[];
  hists: Record<string, WbHist>;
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
const url = `${base}workbench/core.html?still=1&telemetry=0`;

const browser = await chromium.launch({
  headless,
  ...(args.get('channel') ? { channel: args.get('channel') } : {}),
  ...(process.env.ARCWARD_CHROMIUM && !args.get('channel')
    ? { executablePath: process.env.ARCWARD_CHROMIUM }
    : {}),
  // ANGLE on Vulkan is needed headless (see testkit). With a real GPU Chrome picks its own.
  args: headless
    ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan']
    : ['--enable-unsafe-webgpu', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
});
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
  const state = () =>
    page.evaluate(() => (globalThis as unknown as { __wb: { stats(): WbState } }).__wb.stats());
  await page.waitForFunction(
    () => {
      const s = (globalThis as unknown as { __wb?: { stats(): WbState } }).__wb?.stats();
      return s?.status.some((x) => x.startsWith('firstFrame') || x.startsWith('fatal'));
    },
    undefined,
    { timeout: 30000 },
  );
  let s = await state();
  if (s.status.some((x) => x.startsWith('fatal')))
    throw new Error(`renderer failed: ${s.status.join('; ')}`);
  const gpuInfo = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return a ? `${a.info.vendor} ${a.info.architecture} ${a.info.description}`.trim() : 'none';
  });
  log(`## render-core GPU check`);
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(`- Adapter: ${gpuInfo || '(no description)'}`);
  log(`- Platform: ${process.platform} ${process.arch}`);
  log(`- Scene: workbench core.html, debug grid only, 1920x1080, dpr 1, camera still`);
  log('');

  // Frame rate and histograms: wait two 5 s histogram windows after a 3 s warm-up.
  await page.waitForTimeout(3000);
  const f0 = (await state()).stats?.frames ?? 0;
  const t0 = Date.now();
  await page.waitForTimeout(seconds * 1000);
  s = await state();
  const fps = (((s.stats?.frames ?? 0) - f0) * 1000) / (Date.now() - t0);
  log(`### Frame rate and time`);
  log('');
  log(
    `- ${fps.toFixed(1)} frames per second over ${seconds} s (${(1000 / fps).toFixed(2)} ms per frame)`,
  );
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

  if (args.has('heap')) await heapCheck(page);

  // Device loss on the real adapter.
  log('### Device-loss recovery');
  log('');
  for (let i = 1; i <= 3; i++) {
    const before = (await state()).stats?.frames ?? 0;
    const t = Date.now();
    await page.evaluate(() =>
      (globalThis as unknown as { __wb: { loseDevice(): void } }).__wb.loseDevice(),
    );
    await page.waitForFunction(
      ([n, f]) => {
        const st = (globalThis as unknown as { __wb: { stats(): WbState } }).__wb.stats().stats;
        return !!st && st.recoveries >= n && st.hasDevice && st.frames > f + 30;
      },
      [i, before] as const,
      { timeout: 20000 },
    );
    log(`- Loss ${i}: drawing again after ${Date.now() - t} ms (includes the 1 s stats interval)`);
  }
  s = await state();
  log(`- Errors reported: ${s.errors.length ? s.errors.join('; ') : 'none'}`);
  log('');
  console.log(out.join('\n'));
} finally {
  await browser.close();
  await server.close();
}

/** Samples allocations in the render worker over 600 frames and lists the JavaScript allocation sites in our code. */
async function heapCheck(page: import('playwright').Page): Promise<void> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const { targetInfos } = (await cdp.send('Target.getTargets')) as {
    targetInfos: { targetId: string; type: string; url: string }[];
  };
  const target = targetInfos.find((t) => t.type === 'worker' && t.url.includes('core.worker'));
  log('### Allocations per frame (render worker)');
  log('');
  if (!target) {
    log('- Render worker target not found; skipped.');
    log('');
    return;
  }
  const { sessionId } = (await cdp.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: false,
  })) as {
    sessionId: string;
  };
  let nextId = 1;
  const pending = new Map<number, (v: unknown) => void>();
  cdp.on('Target.receivedMessageFromTarget', (ev: { sessionId: string; message: string }) => {
    if (ev.sessionId !== sessionId) return;
    const m = JSON.parse(ev.message) as { id?: number; result?: unknown };
    if (m.id !== undefined) pending.get(m.id)?.(m.result);
  });
  const send = (method: string, params: object = {}) =>
    new Promise<unknown>((res) => {
      const id = nextId++;
      pending.set(id, res);
      void cdp.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      });
    });
  const frames = async () =>
    await page.evaluate(
      () =>
        (globalThis as unknown as { __wb: { stats(): WbState } }).__wb.stats().stats?.frames ?? 0,
    );
  // Warm up first, so the JIT has optimised the frame code (interpreted code boxes every
  // float it stores). A small window keeps frames quick on slow and software GPUs.
  await page.setViewportSize({ width: 320, height: 180 });
  const warm = (await frames()) + 1500;
  while ((await frames()) < warm) await page.waitForTimeout(500);
  await send('HeapProfiler.enable');
  await send('HeapProfiler.collectGarbage');
  // Count short-lived objects too: per-frame garbage is what we are looking for.
  await send('HeapProfiler.startSampling', {
    samplingInterval: 32,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  const f0 = await frames();
  while ((await frames()) < f0 + 600) await page.waitForTimeout(250);
  const n = (await frames()) - f0;
  const { profile } = (await send('HeapProfiler.stopSampling')) as {
    profile: { head: Node };
  };
  interface Node {
    callFrame: { functionName: string; url: string; lineNumber: number };
    selfSize: number;
    children: Node[];
  }
  const sites = new Map<string, number>();
  let total = 0;
  const walk = (node: Node, ours: string | null) => {
    const cf = node.callFrame;
    const here = cf.url.includes('/src/')
      ? `${cf.functionName || '(anonymous)'} ${cf.url.replace(/^.*\/src\//, 'src/').replace(/\?.*$/, '')}:${cf.lineNumber + 1}`
      : ours;
    if (node.selfSize > 0) {
      total += node.selfSize;
      const key = here ?? `${cf.functionName || '(anonymous)'} (outside our code)`;
      sites.set(key, (sites.get(key) ?? 0) + node.selfSize);
    }
    for (const c of node.children) walk(c, here);
  };
  walk(profile.head, null);
  log(
    `- ${n} frames sampled after 1,500 warm-up frames at 320 x 180; ${(total / n).toFixed(0)} bytes allocated per frame in the worker (all sources, sampled, collected garbage included).`,
  );
  log('');
  log('| Where (innermost frame in our code) | bytes per frame |');
  log('| --- | ---: |');
  for (const [k, v] of [...sites].sort((a, b) => b[1] - a[1]).slice(0, 12))
    log(`| ${k} | ${(v / n).toFixed(1)} |`);
  log('');
  await page.setViewportSize({ width: 1920, height: 1080 });
}
