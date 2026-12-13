// Run after `pnpm --filter @arcward/web build`: node apps/collector/scripts/csp.browser.mjs
// Exercise the bundled game through the collector, not Vite's injected dev scripts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { unstable_startWorker } from 'wrangler';

test('bundled game reaches its first frame without CSP violations', async (t) => {
  const worker = await unstable_startWorker({
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
    bindings: { CSP_MODE: { type: 'plain_text', value: 'enforce' } },
    dev: {
      persist: false,
      server: { hostname: '127.0.0.1', port: 0 },
      inspector: false,
      logLevel: 'error',
      watch: false,
    },
  });
  t.after(() => worker.dispose());
  await worker.ready;
  const browser = await chromium.launch({
    executablePath: process.env.ARCWARD_CHROMIUM || undefined,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 480, height: 320 } });
  const violations = [];
  page.on('console', (msg) => {
    if (/content security policy|content-security-policy|CSP violation/i.test(msg.text())) {
      violations.push(msg.text());
    }
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error('CSP violation', event.effectiveDirective, event.blockedURI);
    });
    // The production bundle does not expose the development skeleton probe.
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          if (data?.type === 'firstFrame') window.firstFrameSeen = true;
        });
      }
    };
  });
  const response = await page.goto(new URL('/?telemetry=off', await worker.url).href);
  assert.match(response.headers()['content-security-policy'], /script-src 'self'/);
  try {
    await page.waitForFunction(() => window.firstFrameSeen, null, { timeout: 60_000 });
  } finally {
    assert.deepEqual(violations, []);
  }
});
