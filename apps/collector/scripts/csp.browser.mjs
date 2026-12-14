// pnpm turbo run test:browser --filter=@arcward/collector
// Exercise the bundled game through the collector, not Vite's injected dev scripts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { unstable_startWorker } from 'wrangler';
import { prepareWebAssets } from './build-for-deploy.mjs';

test('bundled game reaches its first frame without CSP violations', async (t) => {
  // Add deploy headers (notably worker COEP) without mutating Turbo's web build.
  const assets = await mkdtemp(join(tmpdir(), 'arcward-csp-'));
  let worker;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await worker?.dispose();
      } finally {
        await rm(assets, { recursive: true, force: true });
      }
    }
  });
  await cp(new URL('../../web/dist/', import.meta.url), assets, { recursive: true });
  // Real compiled /changelog (#5626) and /benchmarks (#5629) artifacts MUST exist in apps/web/dist.
  assert.ok(
    existsSync(join(assets, 'changelog', 'index.html')),
    'Expected compiled apps/web/dist/changelog/index.html from changelogPlugin',
  );
  assert.ok(
    existsSync(join(assets, 'benchmarks', 'index.html')),
    'Expected compiled apps/web/dist/benchmarks/index.html from Vite benchmarks entry',
  );
  assert.ok(
    existsSync(join(assets, 'benchmarks', 'data.json')),
    'Expected compiled apps/web/dist/benchmarks/data.json from benchmarksDataPlugin',
  );
  prepareWebAssets(assets);
  worker = await unstable_startWorker({
    assets,
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
    dev: {
      persist: false,
      server: { hostname: '127.0.0.1', port: 0 },
      inspector: false,
      logLevel: 'error',
      watch: false,
    },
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
  page.on('response', (response) => {
    if (response.status() >= 500) t.diagnostic(`${response.status()} ${response.url()}`);
  });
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
      // Report-only Trusted Types (docs/ops/security-headers.md) reports sinks without
      // blocking them; this test guards the enforced policy.
      if (event.disposition === 'report') return;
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
    const policy = response.headers()['content-security-policy'];
    assert.match(policy, /script-src 'self'/);
    try {
      await page.waitForFunction(() => window.firstFrameSeen, null, { timeout: 60_000 });
      // Hash the exact buildSpeculationRulesJson() bytes inserted by the bundled app.
      const rules = await page.locator('script[type="speculationrules"]').textContent();
      const digest = createHash('sha256').update(rules).digest('base64');
      const scriptSrc = policy
        .split(/;\s*/)
        .find((directive) => directive.startsWith('script-src '));
      assert.ok(
        scriptSrc?.split(' ').includes(`'sha256-${digest}'`),
        `Expected sha256-${digest} in ${scriptSrc}`,
      );
      if (path === '/day/today') assert.match(page.url(), /\/r\/.*#day=/);
    } catch (error) {
      t.diagnostic(`${page.url()}: ${(await page.locator('body').textContent())?.slice(0, 500)}`);
      for (const violation of violations) t.diagnostic(violation);
      throw error;
    }
    assert.deepEqual(violations, []);
  }

  // Standalone public pages (/changelog, /benchmarks) must serve 200 OK under enforced CSP
  // (`script-src 'self'`, zero `'unsafe-inline'`), visible content, and zero CSP violations (#5630).
  for (const publicPath of ['/changelog', '/benchmarks']) {
    const response = await page.goto(new URL(publicPath, await worker.url).href, {
      waitUntil: 'domcontentloaded',
    });
    assert.equal(response?.status(), 200, `Expected 200 OK for ${publicPath}`);
    const headers = response.headers();
    assert.match(headers['content-type'] ?? '', /^text\/html/i, `${publicPath} Content-Type`);
    assert.equal(headers['x-content-type-options'], 'nosniff', `${publicPath} nosniff`);
    assert.equal(headers['cache-control'], 'no-cache, no-transform', `${publicPath} Cache-Control`);
    const policy = headers['content-security-policy'] ?? '';
    const scriptSrc = policy.split(/;\s*/).find((directive) => directive.startsWith('script-src '));
    assert.ok(scriptSrc, `Expected script-src in CSP for ${publicPath}: ${policy}`);
    assert.match(scriptSrc, /^script-src 'self'(?:\s|$)/, `${publicPath} script-src 'self'`);
    assert.ok(
      !scriptSrc.includes("'unsafe-inline'"),
      `${publicPath} script-src must forbid 'unsafe-inline': ${scriptSrc}`,
    );
    const bodyText = ((await page.locator('body').textContent()) ?? '').trim();
    assert.ok(bodyText.length > 0, `Expected visible content on ${publicPath}`);
    assert.deepEqual(violations, [], `Expected 0 CSP violations on ${publicPath}`);
  }

  // Verify compiled /changelog.xml, /changelog.json, /benchmarks/data.json, and live /_/benchmarks/summary headers.
  const baseUrl = await worker.url;
  for (const [feedPath, expectedCt, expectedCorp] of [
    ['/changelog.xml', 'application/rss+xml; charset=utf-8', 'cross-origin'],
    ['/changelog.json', 'application/json; charset=utf-8', 'cross-origin'],
    ['/benchmarks/data.json', 'application/json; charset=utf-8', 'same-origin'],
    ['/_/benchmarks/summary', 'application/json; charset=utf-8', 'same-origin'],
  ]) {
    const res = await fetch(new URL(feedPath, baseUrl));
    assert.equal(res.status, 200, `Expected 200 OK for ${feedPath}`);
    assert.equal(res.headers.get('content-type'), expectedCt, `${feedPath} Content-Type`);
    assert.equal(res.headers.get('cross-origin-resource-policy'), expectedCorp, `${feedPath} CORP`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${feedPath} nosniff`);
    assert.equal(res.headers.get('vary'), null, `${feedPath} Vary must be omitted`);
    assert.match(res.headers.get('cache-control') ?? '', /^public, max-age=300\b/);
    await res.arrayBuffer();
  }
});
