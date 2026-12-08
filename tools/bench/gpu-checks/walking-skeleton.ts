// GPU check for walking-skeleton (docs/tasks/walking-skeleton.md, "Needs a real GPU";
// decision 2026-12-08-rr4-real-gpu-checks). Opens the real game page from the dev server
// (apps/web/vite.config.ts, collector in front) in Chromium, with the debug grid only, and
// prints a Markdown report to paste into the pull request: which WebGPU adapter the page
// got (it must be the real GPU, not SwiftShader) and the frame time of the empty scene.
//
//   pnpm bench --gpu-check walking-skeleton          (once bench-harness, issue #28, wires it up)
//   node tools/bench/gpu-checks/walking-skeleton.ts  (works today)
//
// Options:
//   --headless       software or headless GPU; numbers are then NOT performance figures
//   --seconds=N      how long to measure, default 12 (two obs histogram windows)
//   --channel=chrome use installed Google Chrome instead of Playwright's Chromium
//   --flags=a,b      extra ?flags= (debug-grid is always on)
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k ?? '', v ?? '1'] as const;
  }),
);
const headless = args.has('headless');
const seconds = Number(args.get('seconds') ?? 12);
const flags = ['debug-grid', ...(args.get('flags') ?? '').split(',').filter(Boolean)];
const web = resolve(fileURLToPath(import.meta.url), '../../../../apps/web');

interface Hist {
  n: string;
  th: string;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}
interface Probe {
  hists: Record<string, Hist>;
  adapter: string;
  fatal: string;
  shared: boolean;
  isolated: boolean;
  firstFrameMs: number;
}

const server = await createServer({
  root: web,
  configFile: resolve(web, 'vite.config.ts'),
  logLevel: 'warn',
  server: { port: 0 },
});
await server.listen();
const base = server.resolvedUrls?.local[0] ?? 'http://localhost:5173/';
const url = `${base}r/gpu-check?flags=${flags.join(',')}&telemetry=off`;

const browser = await chromium.launch({
  headless,
  ...(args.get('channel') ? { channel: args.get('channel') } : {}),
  ...(process.env.ARCWARD_CHROMIUM && !args.get('channel')
    ? { executablePath: process.env.ARCWARD_CHROMIUM }
    : {}),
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
  // The probe is installed before the page's own script runs: startSkeleton assigns
  // __arcwardSkeleton synchronously after startApp, before any worker message can be
  // dispatched, so `ready` and `fatal` cannot be missed.
  await page.addInitScript(() => {
    type Sk = {
      app: {
        shared: boolean;
        firstFrame: Promise<number>;
        hub: { addSink(s: unknown): void };
        render?: { on(t: string, f: (m: never) => void): void };
      };
    };
    const probe: Probe = {
      hists: {},
      adapter: '',
      fatal: '',
      shared: false,
      isolated: crossOriginIsolated,
      firstFrameMs: -1,
    };
    (globalThis as unknown as { __probe: Probe }).__probe = probe;
    let held: Sk | undefined;
    Object.defineProperty(globalThis, '__arcwardSkeleton', {
      configurable: true,
      get: () => held,
      set(sk: Sk) {
        held = sk;
        probe.shared = sk.app.shared;
        sk.app.firstFrame.then((ms) => {
          probe.firstFrameMs = ms;
        });
        sk.app.render?.on(
          'ready',
          (m: { adapter: { vendor: string; architecture: string; description: string } }) => {
            probe.adapter =
              `${m.adapter.vendor} ${m.adapter.architecture} ${m.adapter.description}`.trim();
          },
        );
        sk.app.render?.on('fatal', (m: { reason: string }) => {
          probe.fatal = m.reason;
        });
        // Every thread's histograms, through an obs sink on the page's hub.
        sk.app.hub.addSink({
          name: 'gpu-check',
          write(records: readonly { k: string; n: string; th: string }[]) {
            for (const r of records)
              if (r.k === 'hist') probe.hists[`${r.th} ${r.n}`] = r as unknown as Hist;
          },
        });
      },
    });
  });
  await page.goto(url);
  const probe = () => page.evaluate(() => (globalThis as unknown as { __probe: Probe }).__probe);
  await page.waitForFunction(
    () => {
      const p = (globalThis as unknown as { __probe: Probe }).__probe;
      return p.firstFrameMs > 0 || p.fatal !== '';
    },
    undefined,
    { timeout: 30000 },
  );
  let p = await probe();
  if (p.fatal) throw new Error(`renderer failed: ${p.fatal}`);
  // Two 5 s histogram windows after a 3 s warm-up.
  await page.waitForTimeout(3000 + seconds * 1000);
  p = await probe();
  // A failure during the measurement makes the histograms stale: no report then.
  if (p.fatal) throw new Error(`renderer failed during the measurement: ${p.fatal}`);
  const software = /swiftshader|llvmpipe|software/i.test(p.adapter);
  log('## walking-skeleton GPU check');
  log('');
  log(`- When: ${new Date().toISOString()}`);
  log(`- Browser: ${browser.version()}${headless ? ' (headless: NOT a performance figure)' : ''}`);
  log(
    `- Adapter: ${p.adapter || '(no description)'}${software ? ' — SOFTWARE, not the real GPU' : ''}`,
  );
  log(`- Platform: ${process.platform} ${process.arch}`);
  log(`- Page: ${url.replace(base, '/')}, 1920x1080, dpr 1, camera still`);
  log(`- Cross-origin isolated: ${p.isolated}; shared snapshots: ${p.shared}`);
  log(`- First frame: ${p.firstFrameMs.toFixed(0)} ms after navigation start`);
  log('');
  log('| Thread | Histogram (last 5 s window) | count | p50 ms | p95 ms | p99 ms | max ms |');
  log('| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const h of Object.values(p.hists).sort((a, b) => (a.th + a.n < b.th + b.n ? -1 : 1))) {
    log(
      `| ${h.th} | ${h.n} | ${h.count} | ${h.p50.toFixed(3)} | ${h.p95.toFixed(3)} | ${h.p99.toFixed(3)} | ${h.max.toFixed(3)} |`,
    );
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(out.join('\n'));
