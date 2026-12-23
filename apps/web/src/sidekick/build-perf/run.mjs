// Standalone production build: neither the bench nor its worker is a game entry.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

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
      // The build is fixed for this fresh browser context. Match deployed asset
      // caching so each new worker need not revalidate its modules and Wasm.
      'Cache-Control': 'private, max-age=3600, immutable',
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
  const result = await page.evaluate(async () => {
    const { runBuildBench } = await import('/assets/bench.js');
    const { createTrustedModuleWorker } = await import('/assets/trusted.js');
    return runBuildBench({
      createWorker: () => createTrustedModuleWorker('/assets/layout.js', 'sidekick-layout-sandbox'),
    });
  });
  console.table(result);
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
