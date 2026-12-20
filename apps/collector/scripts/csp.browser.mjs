// pnpm turbo run test:browser --filter=@arcward/collector
// Exercise the bundled game through the collector, not Vite's injected dev scripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  const root = await mkdtemp(join(tmpdir(), 'arcward-csp-'));
  const assets = join(root, 'assets');
  const state = join(root, 'state');
  let worker;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await worker?.dispose();
      } finally {
        await rm(root, { recursive: true, force: true });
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
  // Day boot reads the atlas from D1. Keep local database files outside served assets.
  execFileSync(
    fileURLToPath(new URL('../../../node_modules/.bin/wrangler', import.meta.url)),
    ['d1', 'migrations', 'apply', 'OBS_DB', '--local', '--persist-to', state],
    {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_UPDATE_NOTIFIER: '1' },
    },
  );
  worker = await unstable_startWorker({
    assets,
    config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
    dev: {
      persist: state,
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
  const trustedPageErrors = [];
  let ignoreExpectedProbeViolations = false;
  page.on('pageerror', (error) => {
    t.diagnostic(error.message);
    if (!ignoreExpectedProbeViolations && /trusted|csp/i.test(error.message)) {
      trustedPageErrors.push(error.message);
    }
  });
  page.on('console', (msg) => {
    if (ignoreExpectedProbeViolations) return;
    if (/content security policy|content-security-policy|CSP violation/i.test(msg.text())) {
      violations.push(msg.text());
    } else if (msg.type() === 'error') {
      t.diagnostic(msg.text());
    }
  });
  await page.addInitScript(() => {
    window.__arcwardCspEvents = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__arcwardCspEvents.push({
        disposition: event.disposition,
        effectiveDirective: event.effectiveDirective,
        blockedURI: event.blockedURI,
      });
      console.error('CSP violation', event.disposition, event.effectiveDirective, event.blockedURI);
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
  // Standalone public pages (/changelog, /benchmarks, /help/webgpu.html) must serve 200 OK under
  // enforced CSP (`script-src 'self'`, zero `'unsafe-inline'`, enforced Trusted Types), visible
  // content, and zero CSP violations (#5630, #6628).
  for (const publicPath of ['/changelog', '/benchmarks', '/help/webgpu.html']) {
    const response = await page.goto(new URL(publicPath, await worker.url).href, {
      waitUntil: 'load',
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
    assert.match(policy, /require-trusted-types-for 'script'/, `${publicPath} Trusted Types`);
    assert.match(
      policy,
      /(?:^|;\s*)trusted-types arcward(?:;|$)/,
      `${publicPath} trusted-types arcward`,
    );
    assert.equal(
      headers['content-security-policy-report-only'],
      undefined,
      `${publicPath} no report-only CSP`,
    );
    const bodyText = ((await page.locator('body').textContent()) ?? '').trim();
    assert.ok(bodyText.length > 0, `Expected visible content on ${publicPath}`);
    assert.deepEqual(violations, [], `Expected 0 CSP violations on ${publicPath}`);
    assert.deepEqual(trustedPageErrors, [], `Expected 0 Trusted Types pageerrors on ${publicPath}`);
    const events = await page.evaluate(() => window.__arcwardCspEvents ?? []);
    assert.deepEqual(events, [], `Expected 0 securitypolicyviolation events on ${publicPath}`);
  }

  // A nonce on the day rewrite changes how Chromium authorizes speculation rules.
  for (const path of ['/', '/day/today']) {
    const url = new URL(`${path}?telemetry=off`, await worker.url);
    const [atlas, response] = await Promise.all([
      path === '/day/today' ? page.waitForResponse(/\/day\/\d{4}-\d{2}-\d{2}\/atlas$/) : null,
      page.goto(url.href),
    ]);
    if (atlas) assert.equal(atlas.status(), 200, `Expected 200 OK for ${atlas.url()}`);
    const headers = response.headers();
    const policy = headers['content-security-policy'] ?? '';
    assert.match(policy, /script-src 'self'/);
    assert.match(policy, /require-trusted-types-for 'script'/);
    assert.match(policy, /(?:^|;\s*)trusted-types arcward(?:;|$)/);
    assert.equal(headers['content-security-policy-report-only'], undefined);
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
    assert.deepEqual(trustedPageErrors, []);
    const events = await page.evaluate(() => window.__arcwardCspEvents ?? []);
    assert.deepEqual(events, [], `Expected 0 securitypolicyviolation events on ${path}`);
  }

  // Positive enforcement proof on the booted production page (run last so deliberate violations
  // cannot race with subsequent clean-page console assertions): unguarded sinks and unauthorized
  // or duplicate policies MUST throw TypeError and emit enforced securitypolicyviolation events.
  ignoreExpectedProbeViolations = true;
  const enforcementProbe = await page.evaluate(async () => {
    window.__arcwardCspEvents = [];
    const results = {};
    const checkThrowsTypeError = (name, fn) => {
      try {
        fn();
        results[name] = 'did-not-throw';
      } catch (err) {
        results[name] = err instanceof TypeError ? 'TypeError' : String(err);
      }
    };
    checkThrowsTypeError('innerHTML', () => {
      document.createElement('div').innerHTML = '<b>blocked</b>';
    });
    checkThrowsTypeError('rawWorker', () => {
      new Worker('/assets/untrusted-probe.js', { type: 'module' });
    });
    checkThrowsTypeError('evilPolicy', () => {
      window.trustedTypes.createPolicy('evil', { createHTML: (s) => s });
    });
    checkThrowsTypeError('defaultPolicy', () => {
      window.trustedTypes.createPolicy('default', { createHTML: (s) => s });
    });
    checkThrowsTypeError('duplicateArcward', () => {
      window.trustedTypes.createPolicy('arcward', { createScriptURL: (s) => s });
    });
    await new Promise((r) => setTimeout(r, 50));
    return { results, events: window.__arcwardCspEvents };
  });
  assert.deepEqual(enforcementProbe.results, {
    innerHTML: 'TypeError',
    rawWorker: 'TypeError',
    evilPolicy: 'TypeError',
    defaultPolicy: 'TypeError',
    duplicateArcward: 'TypeError',
  });
  assert.ok(
    enforcementProbe.events.some(
      (e) => e.disposition === 'enforce' && e.effectiveDirective === 'require-trusted-types-for',
    ),
    `Expected enforced require-trusted-types-for violation event, got: ${JSON.stringify(enforcementProbe.events)}`,
  );
  assert.ok(
    enforcementProbe.events.some(
      (e) => e.disposition === 'enforce' && e.effectiveDirective === 'trusted-types',
    ),
    `Expected enforced trusted-types violation event, got: ${JSON.stringify(enforcementProbe.events)}`,
  );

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
