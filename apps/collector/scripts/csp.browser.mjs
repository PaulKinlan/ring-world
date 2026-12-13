// Run after `node apps/collector/scripts/build-for-deploy.mjs`: node apps/collector/scripts/csp.browser.mjs
// Exercise the bundled game through the collector, not Vite's injected dev scripts.
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { unstable_startWorker } from 'wrangler';

test('bundled game reaches its first frame without CSP violations', async (t) => {
  // The deploy build adds COEP to worker scripts; a plain Vite build lacks it.
  await access(new URL('../../web/dist/_headers', import.meta.url));
  const worker = await unstable_startWorker({
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
    dev: {
      persist: false,
      server: { hostname: '127.0.0.1', port: 0 },
      inspector: false,
      logLevel: 'error',
      watch: false,
    },
  });
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await worker.dispose();
    }
  });
  await worker.ready;
  browser = await chromium.launch({
    executablePath: process.env.ARCWARD_CHROMIUM || undefined,
    args:
      process.platform === 'linux'
        ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan']
        : ['--enable-unsafe-webgpu'],
  });
  const page = await browser.newPage({ viewport: { width: 480, height: 320 } });
  const violations = [];
  page.on('pageerror', (error) => t.diagnostic(error.message));
  page.on('console', (msg) => {
    if (/content security policy|content-security-policy|CSP violation/i.test(msg.text())) {
      violations.push(msg.text());
    } else if (msg.type() === 'error') {
      t.diagnostic(msg.text());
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
  // A nonce on the day rewrite changes how Chromium authorizes speculation rules.
  for (const path of ['/', '/day/today']) {
    const response = await page.goto(new URL(`${path}?telemetry=off`, await worker.url).href);
    assert.match(response.headers()['content-security-policy'], /script-src 'self'/);
    try {
      await page.waitForFunction(() => window.firstFrameSeen, null, { timeout: 60_000 });
      if (path === '/day/today') assert.match(page.url(), /\/r\/.*#day=/);
    } catch (error) {
      t.diagnostic(`${page.url()}: ${(await page.locator('body').textContent())?.slice(0, 500)}`);
      throw error;
    } finally {
      assert.deepEqual(violations, []);
    }
  }
});
