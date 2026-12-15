// Run explicitly after deployment: local Workers don't perform zone-level HTML injection.
import assert from 'node:assert/strict';

for (const path of ['/', '/?telemetry=off']) {
  const response = await fetch(`https://arcward.app${path}`, {
    redirect: 'error',
    headers: {
      Accept: 'text/html',
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, path);
  assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/i, path);
  const policy = response.headers.get('Content-Security-Policy') ?? '';
  assert.match(policy, /script-src 'self'/, path);
  assert.match(policy, /require-trusted-types-for 'script'/, path);
  assert.match(policy, /(?:^|;\s*)trusted-types arcward(?:;|$)/, path);
  assert.equal(response.headers.get('Content-Security-Policy-Report-Only'), null, path);
  assert.doesNotMatch(policy, /cloudflareinsights\.com/i, path);
  const injected = /cloudflareinsights\.com\/beacon|data-cf-beacon/i.test(await response.text());
  assert.ok(!injected, `${path}: Cloudflare Web Analytics injected into production HTML`);
  assert.match(
    response.headers.get('Cache-Control') ?? '',
    /(?:^|,)\s*no-transform\s*(?:,|$)/i,
    path,
  );
  console.log(`${path}: enforced CSP, no-transform, no edge beacon`);
}
