// Standalone production build: neither the bench nor its worker is a game entry.
import { on } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { correlate } from './host-timing.ts';

async function measure(trace) {
  const { runBuildBench } = await import('/assets/bench.js');
  const { createTrustedModuleWorker } = await import('/assets/trusted.js');
  return runBuildBench(
    { createWorker: () => createTrustedModuleWorker('/assets/layout.js', 'sidekick-layout-sandbox') },
    trace
      ? (phases) => {
          globalThis.frameTrace = { timeOrigin: performance.timeOrigin, phases };
        }
      : undefined,
  );
}

// --host-timing emits a JSON line even when the unchanged benchmark gates throw.
async function withHostTiming(page) {
  const sampler = new Worker(new URL('./host-sampler.mjs', import.meta.url));
  const messages = on(sampler, 'message');
  try {
    await messages.next(); // First procfs sample is ready.
    try {
      return await page.evaluate(measure, true);
    } finally {
      sampler.postMessage('stop');
      const [wakes] = (await messages.next()).value;
      const trace = await page.evaluate(() => globalThis.frameTrace);
      if (trace) {
        const gaps = {};
        for (const [phase, series] of Object.entries(trace.phases)) {
          gaps[phase] = correlate(trace.timeOrigin, series, wakes);
        }
        console.log(JSON.stringify({ ...trace, wakes, gaps }));
      }
    }
  } finally {
    await sampler.terminate();
  }
}

const file = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const outDir = await mkdtemp(join(tmpdir(), 'sidekick-build-'));
const config = {
  root: file('../../../'),
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir,
    rolldownOptions: {
      input: {
        bench: file('./index.ts'),
        layout: file('../sandbox/layout.worker.ts'),
        trusted: file('../../skeleton/trusted-types.ts'),
      },
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'assets/[name].js' },
    },
  },
  preview: {
    host: '127.0.0.1',
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
};
let server;
let browser;
try {
  await build(config);
  await writeFile(
    join(outDir, 'index.html'),
    '<!doctype html><title>Sidekick build benchmark</title>',
  );
  server = await preview(config);
  browser = await chromium.launch({ executablePath: process.env.ARCWARD_CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await page.goto(`${server.resolvedUrls.local[0]}?flags=sidekick,sidekick-build`);
  const result = process.argv.includes('--host-timing')
    ? await withHostTiming(page)
    : await page.evaluate(measure, false);
  console.table(result);
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
