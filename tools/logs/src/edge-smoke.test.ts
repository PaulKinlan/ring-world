import { describe, expect, it } from 'vitest';
import { ArgError } from './args.ts';
import {
  DEFAULT_EDGE_ORIGIN,
  extractEarlyHintsLinks,
  extractModulePreloadAssets,
  formatEdgeSmokeResult,
  parseSmokeArgs,
  runEdgeSmokeCli,
  validateEdgeOrigin,
  verifyEdgeHeaders,
} from './edge-smoke.ts';

const SAMPLE_ASSET = '/assets/layout-Cy-w2CQI.js';
const SAMPLE_HTML = `<!doctype html>
<html>
  <head>
    <script type="module" crossorigin src="/assets/main-D1JnyZZB.js"></script>
    <link rel="modulepreload" crossorigin href="${SAMPLE_ASSET}">
    <link href="/assets/app-Hhwa-vG9.js" rel="modulepreload">
  </head>
  <body></body>
</html>`;

interface MockEndpointSpec {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

function makeHealthyEndpoints(): Record<string, MockEndpointSpec> {
  return {
    '/': {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cross-Origin-Opener-Policy': 'same-origin; report-to="default"',
        'Cross-Origin-Embedder-Policy': 'require-corp; report-to="default"',
        'Permissions-Policy': 'compute-pressure=(self)',
        Link: `<${SAMPLE_ASSET}>; rel=modulepreload; as=script; crossorigin`,
      },
      body: SAMPLE_HTML,
    },
    [SAMPLE_ASSET]: {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Use-As-Dictionary':
          'match="/assets/layout-*.js", match-dest=("script" "worker"), id="layout-js"',
      },
      body: 'export {};',
    },
    '/og/home.jpg': {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
      body: 'jpg',
    },
    '/sw.js': {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
      body: 'self.addEventListener("fetch", () => {});',
    },
    '/_/health': {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ ok: true, status: 'ok', env: 'prod', isolation: 'enforce' }),
    },
  };
}

function makeMockFetch(
  table: Record<string, MockEndpointSpec>,
  calls: {
    url: string;
    headers: RequestInit['headers'];
    redirect: RequestInit['redirect'];
  }[] = [],
) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, headers: init.headers, redirect: init.redirect });
    const pathname = new URL(url).pathname;
    const spec = Object.hasOwn(table, pathname) ? table[pathname] : undefined;
    if (!spec) return new Response('not found', { status: 404 });
    return new Response(spec.body ?? '', {
      status: spec.status ?? 200,
      headers: spec.headers ?? {},
    });
  };
}

describe('edge-smoke CLI & URL validation (#5420)', () => {
  it('validates http(s) origins strictly without credentials, paths, query strings, or control chars', () => {
    expect(validateEdgeOrigin('https://arcward.app/')).toBe('https://arcward.app');
    expect(validateEdgeOrigin('http://127.0.0.1:8787///')).toBe('http://127.0.0.1:8787');
    expect(() => validateEdgeOrigin('ftp://arcward.app')).toThrow(ArgError);
    expect(() => validateEdgeOrigin('file:///etc/passwd')).toThrow(ArgError);
    expect(() => validateEdgeOrigin('https://arcward.app/admin')).toThrow(ArgError);
    expect(() => validateEdgeOrigin('https://arcward.app?x=1')).toThrow(ArgError);
    expect(() => validateEdgeOrigin('https://arcward.app#hash')).toThrow(ArgError);
    expect(() => validateEdgeOrigin('https://arcward.app\n')).toThrow(ArgError);

    try {
      validateEdgeOrigin('https://user:topsecret@arcward.app');
      expect.unreachable('should reject URL credentials');
    } catch (err) {
      expect(err).toBeInstanceOf(ArgError);
      expect((err as Error).message).not.toContain('topsecret');
    }
  });

  it('parses smoke flags cleanly with defaults and validation', () => {
    expect(parseSmokeArgs([])).toEqual({
      help: false,
      json: false,
      allowReportOnly: false,
      timeoutMs: 15_000,
      origin: DEFAULT_EDGE_ORIGIN,
    });
    expect(
      parseSmokeArgs(
        [
          '--url',
          'https://preview.arcward.workers.dev/',
          '--json',
          '--allow-report-only',
          '--timeout',
          '5000',
        ],
        {},
      ),
    ).toEqual({
      help: false,
      json: true,
      allowReportOnly: true,
      timeoutMs: 5000,
      origin: 'https://preview.arcward.workers.dev',
    });
    expect(parseSmokeArgs([], { ARCWARD_EDGE_URL: 'https://staging.arcward.app/' }).origin).toBe(
      'https://staging.arcward.app',
    );
    expect(() => parseSmokeArgs(['--bogus'])).toThrow(ArgError);
    expect(() => parseSmokeArgs(['extra'])).toThrow(ArgError);
    expect(() => parseSmokeArgs(['--timeout', '0'])).toThrow(ArgError);
    expect(() => parseSmokeArgs(['--url'])).toThrow(ArgError);
  });

  it('extracts deduplicated modulepreload asset paths and optional Early Hints Link headers', () => {
    const html = `
      <link rel="stylesheet" href="/assets/style-abcdef12.css">
      <link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-DK3Fl9T5.js">
      <link href=/assets/app-123456789abc.js rel=modulepreload>
      <link rel="modulepreload" href="/assets/rolldown-runtime-DK3Fl9T5.js">
      <link rel="modulepreload" href="/assets/../secret-12345678.js">
      <link rel="modulepreload" href="/assets/unhashed.js">
    `;
    expect(extractModulePreloadAssets(html)).toEqual([
      '/assets/rolldown-runtime-DK3Fl9T5.js',
      '/assets/app-123456789abc.js',
    ]);
    expect(
      extractEarlyHintsLinks(
        '</assets/a-12345678.js>; rel=modulepreload; as=script, </assets/b-abcdef12.js>; rel="modulepreload"',
      ),
    ).toEqual(['/assets/a-12345678.js', '/assets/b-abcdef12.js']);
  });
});

describe('verifyEdgeHeaders (#5420)', () => {
  it('passes when /, extracted hashed asset, /og/home.jpg, /sw.js, and /_/health satisfy all edge invariants', async () => {
    const calls: {
      url: string;
      headers: RequestInit['headers'];
      redirect: RequestInit['redirect'];
    }[] = [];
    const result = await verifyEdgeHeaders('https://arcward.app/', {
      fetchFn: makeMockFetch(makeHealthyEndpoints(), calls),
      now: () => Date.UTC(2026, 11, 12, 12, 0, 0),
    });

    expect(result.ok).toBe(true);
    expect(result.origin).toBe('https://arcward.app');
    expect(result.assetUrl).toBe(`https://arcward.app${SAMPLE_ASSET}`);
    expect(result.earlyHintsLinks).toEqual([SAMPLE_ASSET]);
    expect(result.checks.map((c) => [c.name, c.ok])).toEqual([
      ['document', true],
      ['asset', true],
      ['og-image', true],
      ['service-worker', true],
      ['health', true],
    ]);
    expect(calls.every((c) => c.redirect === 'manual' && c.headers === undefined)).toBe(true);
    expect(formatEdgeSmokeResult(result)).toContain('edge smoke PASS: https://arcward.app');
  });

  it('rejects -Report-Only isolation headers by default and accepts them only when allowReportOnly is true', async () => {
    const table = makeHealthyEndpoints();
    table['/'] = {
      status: 200,
      headers: {
        'Content-Type': 'text/html',
        'Cross-Origin-Opener-Policy-Report-Only': 'same-origin',
        'Cross-Origin-Embedder-Policy-Report-Only': 'require-corp',
        'Permissions-Policy': 'camera=(), compute-pressure=(self)',
      },
      body: SAMPLE_HTML,
    };
    const strictRes = await verifyEdgeHeaders('https://preview.arcward.app', {
      fetchFn: makeMockFetch(table),
    });
    expect(strictRes.ok).toBe(false);
    expect(strictRes.checks[0]?.errors.join(' ')).toContain('Cross-Origin-Opener-Policy');
    expect(strictRes.checks[0]?.errors.join(' ')).toContain('Cross-Origin-Embedder-Policy');

    const relaxedRes = await verifyEdgeHeaders('https://preview.arcward.app', {
      fetchFn: makeMockFetch(table),
      allowReportOnly: true,
    });
    expect(relaxedRes.ok).toBe(true);
  });

  it('detects missing COEP/Permissions-Policy, missing modulepreload HTML links, leaked Vary: Cookie, immutable /sw.js, wrong CORP, and bad health', async () => {
    const table: Record<string, MockEndpointSpec> = {
      '/': {
        status: 200,
        headers: {
          'Content-Type': 'text/html',
          'Cross-Origin-Opener-Policy': 'unsafe-none',
          'Permissions-Policy': 'compute-pressure=()',
        },
        body: '<html><body>no preload links</body></html>',
      },
      '/og/home.jpg': {
        status: 200,
        headers: {
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Cache-Control': 'public, max-age=300',
          Vary: 'Cookie, Sec-GPC',
        },
      },
      '/sw.js': {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=31536000, immutable',
          'Cross-Origin-Embedder-Policy': 'unsafe-none',
        },
      },
      '/_/health': {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ok: false, env: '' }),
      },
    };

    const res = await verifyEdgeHeaders('https://arcward.app', { fetchFn: makeMockFetch(table) });
    expect(res.ok).toBe(false);
    expect(res.assetUrl).toBeNull();

    const byName = new Map(res.checks.map((c) => [c.name, c]));
    expect(byName.get('document')?.ok).toBe(false);
    expect(byName.get('document')?.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Cross-Origin-Opener-Policy'),
        expect.stringContaining('Cross-Origin-Embedder-Policy'),
        expect.stringContaining('compute-pressure=(self)'),
        expect.stringContaining('no /assets/*-<hash>.js modulepreload link'),
      ]),
    );
    expect(byName.get('asset')?.ok).toBe(false);
    expect(byName.get('asset')?.errors[0]).toContain('skipped');

    expect(byName.get('og-image')?.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('cross-origin'),
        expect.stringContaining('immutable'),
        expect.stringContaining('Vary: Cookie'),
      ]),
    );
    expect(byName.get('service-worker')?.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('no-cache'),
        expect.stringContaining('Cross-Origin-Embedder-Policy'),
        expect.stringContaining('Cross-Origin-Resource-Policy'),
      ]),
    );
    expect(byName.get('health')?.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('ok === true'),
        expect.stringContaining('"env"'),
      ]),
    );
  });

  it('catches Vary: Cookie, missing Use-As-Dictionary, missing nosniff, and no-cache on hashed /assets/*', async () => {
    const table = makeHealthyEndpoints();
    table[SAMPLE_ASSET] = {
      status: 200,
      headers: {
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-cache',
        Vary: 'Accept-Encoding, Cookie',
      },
      body: 'export {};',
    };
    const res = await verifyEdgeHeaders('https://arcward.app', { fetchFn: makeMockFetch(table) });
    expect(res.ok).toBe(false);
    const asset = res.checks.find((c) => c.name === 'asset');
    expect(asset?.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('X-Content-Type-Options: nosniff'),
        expect.stringContaining('immutable Cache-Control'),
        expect.stringContaining('Vary: Cookie'),
        expect.stringContaining('Use-As-Dictionary'),
      ]),
    );
  });

  it('handles non-200 responses, non-JSON health, network errors, and timeouts safely', async () => {
    const res = await verifyEdgeHeaders('https://arcward.app', {
      timeoutMs: 25,
      fetchFn: async (url, init) => {
        const pathname = new URL(url).pathname;
        if (pathname === '/') {
          return new Response('', { status: 502 });
        }
        if (pathname === '/_/health') {
          return new Response('<html>502 Bad Gateway</html>', { status: 200 });
        }
        if (pathname === '/sw.js') {
          throw new Error('dial error on https://user:mysecret@arcward.app/sw.js');
        }
        // Hang /og/home.jpg until AbortSignal aborts.
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
      },
    });
    expect(res.ok).toBe(false);
    const byName = new Map(res.checks.map((c) => [c.name, c]));
    expect(byName.get('document')?.status).toBe(502);
    expect(byName.get('og-image')?.errors[0]).toContain('timed out after 25 ms');
    expect(byName.get('service-worker')?.errors[0]).toContain('[REDACTED]@');
    expect(byName.get('service-worker')?.errors[0]).not.toContain('mysecret');
    expect(byName.get('health')?.ok).toBe(false);
  });

  it('runEdgeSmokeCli emits JSON/text reports and returns exit codes 0, 1, and 2 cleanly', async () => {
    const okLogs: string[] = [];
    const okCode = await runEdgeSmokeCli(
      ['--json', '--url', 'https://arcward.app'],
      {},
      {
        fetchFn: makeMockFetch(makeHealthyEndpoints()),
        log: (line) => okLogs.push(line),
      },
    );
    expect(okCode).toBe(0);
    expect(JSON.parse(okLogs[0] ?? '{}')).toMatchObject({
      ok: true,
      origin: 'https://arcward.app',
    });

    const badTable = makeHealthyEndpoints();
    badTable['/_/health'] = { status: 503, body: '{"ok":false}' };
    const failLogs: string[] = [];
    const failCode = await runEdgeSmokeCli(
      [],
      {},
      {
        fetchFn: makeMockFetch(badTable),
        log: (line) => failLogs.push(line),
      },
    );
    expect(failCode).toBe(1);
    expect(failLogs[0]).toContain('edge smoke FAIL: https://arcward.app');

    const errLogs: string[] = [];
    const argCode = await runEdgeSmokeCli(
      ['--url', 'ftp://bad.example'],
      {},
      {
        error: (line) => errLogs.push(line),
      },
    );
    expect(argCode).toBe(2);
    expect(errLogs[0]).toContain('http(s)');

    const helpLogs: string[] = [];
    const helpCode = await runEdgeSmokeCli(['--help'], {}, { log: (l) => helpLogs.push(l) });
    expect(helpCode).toBe(0);
    expect(helpLogs[0]).toContain('pnpm logs smoke');
  });
});
