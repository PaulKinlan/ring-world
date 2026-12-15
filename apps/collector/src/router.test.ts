import { describe, expect, it } from 'vitest';
import type { Env } from './env.ts';
import { withHeaders } from './headers.ts';
import { BENCHMARKS_SUMMARY_ENDPOINT, route } from './router.ts';

function makeEnv(
  assets: Record<string, { status?: number; body?: string; headers?: Record<string, string> }>,
  overrides: Partial<Env> = {},
): Env {
  return {
    ENV: 'prod',
    ISOLATION_MODE: 'enforce',
    ASSETS: {
      fetch: async (input: Request | string) => {
        const req = typeof input === 'string' ? new Request(input) : input;
        const pathname = new URL(req.url).pathname;
        const hit = assets[pathname];
        if (!hit) {
          return new Response('<!doctype html><title>SPA</title>', {
            status: 404,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        const status = hit.status ?? 200;
        return new Response(status === 204 || status === 304 ? null : (hit.body ?? ''), {
          status,
          headers: hit.headers ?? {},
        });
      },
    },
    ...overrides,
  } as unknown as Env;
}

describe('router public /changelog, /benchmarks, feeds, and /_/benchmarks/summary (#5630)', () => {
  it('serves /changelog and /benchmarks (with and without trailing slash) under enforced CSP and no-cache', async () => {
    const env = makeEnv({
      '/changelog/index.html': {
        status: 200,
        body: '<!doctype html><h1>Arcward Changelog</h1>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
      '/benchmarks/index.html': {
        status: 307,
        headers: { Location: '/benchmarks/' },
      },
      '/benchmarks/': {
        status: 200,
        body: '<!doctype html><h1>Arcward Benchmarks</h1>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    });

    for (const [path, needle] of [
      ['/changelog', 'Arcward Changelog'],
      ['/changelog/', 'Arcward Changelog'],
      ['/benchmarks', 'Arcward Benchmarks'],
      ['/benchmarks/', 'Arcward Benchmarks'],
    ] as const) {
      const req = new Request(`https://arcward.app${path}`);
      const res = withHeaders(await route(req, env), req, env);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Content-Type'), path).toBe('text/html; charset=utf-8');
      expect(res.headers.get('Cache-Control'), path).toBe('no-cache, no-transform');
      expect(res.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
      expect(res.headers.get('Cross-Origin-Opener-Policy'), path).toContain('same-origin');
      expect(res.headers.get('Cross-Origin-Embedder-Policy'), path).toContain('require-corp');
      expect(res.headers.get('Cross-Origin-Resource-Policy'), path).toBe('same-origin');
      expect(res.headers.get('Vary'), path).toBe('Cookie, Sec-GPC');
      const csp = res.headers.get('Content-Security-Policy') ?? '';
      const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src ')) ?? '';
      expect(scriptSrc, path).toMatch(/^script-src 'self'(?:\s|$)/);
      expect(scriptSrc, path).not.toContain("'unsafe-inline'");
      expect(await res.text(), path).toContain(needle);

      const headReq = new Request(`https://arcward.app${path}`, { method: 'HEAD' });
      const headRes = withHeaders(await route(headReq, env), headReq, env);
      expect(headRes.status, `HEAD ${path}`).toBe(200);
      expect(headRes.headers.get('Cache-Control'), `HEAD ${path}`).toBe('no-cache, no-transform');
      expect((await headRes.arrayBuffer()).byteLength, `HEAD ${path}`).toBe(0);

      const postReq = new Request(`https://arcward.app${path}`, { method: 'POST' });
      const postRes = await route(postReq, env);
      expect(postRes.status, `POST ${path}`).toBe(405);
      expect(postRes.headers.get('Allow'), `POST ${path}`).toBe('GET, HEAD');
    }
  });

  it('serves /changelog.xml, /changelog.json, and /benchmarks/data.json with exact MIME, cache, CORP, and no Vary', async () => {
    const env = makeEnv({
      '/changelog.xml': {
        status: 200,
        body: '<?xml version="1.0"?><rss version="2.0"></rss>',
        headers: { 'Content-Type': 'application/xml' },
      },
      '/changelog.json': {
        status: 200,
        body: '{"v":1,"entries":[]}',
        headers: { 'Content-Type': 'application/json' },
      },
      '/benchmarks/data.json': {
        status: 200,
        body: '{"v":1,"subsystems":[]}',
        headers: { 'Content-Type': 'application/json' },
      },
    });

    const cases = [
      ['/changelog.xml', 'application/rss+xml; charset=utf-8', 'cross-origin', null],
      ['/changelog.json', 'application/json; charset=utf-8', 'cross-origin', null],
      ['/benchmarks/data.json', 'application/json; charset=utf-8', 'same-origin', 'require-corp'],
    ] as const;

    for (const [path, expectedCt, expectedCorp, expectedCoep] of cases) {
      const req = new Request(`https://arcward.app${path}`, {
        headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
      });
      const res = withHeaders(await route(req, env), req, env);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Content-Type'), path).toBe(expectedCt);
      expect(res.headers.get('Cache-Control'), path).toBe('public, max-age=300');
      expect(res.headers.get('Cross-Origin-Resource-Policy'), path).toBe(expectedCorp);
      expect(res.headers.get('Cross-Origin-Embedder-Policy'), path).toBe(expectedCoep);
      expect(res.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
      expect(res.headers.get('Vary'), path).toBeNull();
      expect(res.headers.get('Cross-Origin-Opener-Policy'), path).toBeNull();

      const headReq = new Request(`https://arcward.app${path}`, { method: 'HEAD' });
      const headRes = withHeaders(await route(headReq, env), headReq, env);
      expect(headRes.status, `HEAD ${path}`).toBe(200);
      expect(headRes.headers.get('Content-Type'), `HEAD ${path}`).toBe(expectedCt);
      expect((await headRes.arrayBuffer()).byteLength, `HEAD ${path}`).toBe(0);

      const postRes = await route(
        new Request(`https://arcward.app${path}`, { method: 'POST' }),
        env,
      );
      expect(postRes.status, `POST ${path}`).toBe(405);
      expect(postRes.headers.get('Allow'), `POST ${path}`).toBe('GET, HEAD');
    }
  });

  it('turns missing files and Wrangler HTML fallbacks into crisp 404 JSON without leaking SPA index.html', async () => {
    // Simulate Wrangler returning 200 text/html SPA fallback for missing feed/data files.
    const fallbackEnv = makeEnv({
      '/changelog.xml': {
        status: 200,
        body: '<!doctype html><title>SPA</title>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
      '/changelog.json': {
        status: 200,
        body: '<!doctype html><title>SPA</title>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
      '/benchmarks/data.json': {
        status: 200,
        body: '<!doctype html><title>SPA</title>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    });

    for (const path of [
      '/changelog',
      '/benchmarks',
      '/changelog.xml',
      '/changelog.json',
      '/benchmarks/data.json',
    ]) {
      const req = new Request(`https://arcward.app${path}`);
      const res = withHeaders(await route(req, fallbackEnv), req, fallbackEnv);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('Content-Type'), path).toBe('application/json; charset=utf-8');
      expect(res.headers.get('Cache-Control'), path).toBe('no-store');
      expect(res.headers.get('Cross-Origin-Resource-Policy'), path).toBe('same-origin');
      expect(await res.json(), path).toEqual({ error: 'not found' });
    }
  });

  it('wires /_/benchmarks/summary inside /_/* without interfering with /r/:ring SPA routes', async () => {
    const env = makeEnv({
      '/': {
        status: 200,
        body: '<!doctype html><head><title>Arcward</title></head><body></body>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    });

    expect(BENCHMARKS_SUMMARY_ENDPOINT).toBe('/_/benchmarks/summary');

    const postSummary = await route(
      new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}`, { method: 'POST' }),
      env,
    );
    expect(postSummary.status).toBe(405);
    expect(postSummary.headers.get('Allow')).toBe('GET, HEAD');

    const getReq = new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?window=30d`, {
      headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
    });
    const getSummary = withHeaders(await route(getReq, env), getReq, env);
    expect(getSummary.status).toBe(200);
    expect(getSummary.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(getSummary.headers.get('Cache-Control')).toBe(
      'public, max-age=300, stale-while-revalidate=60',
    );
    expect(getSummary.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(getSummary.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(getSummary.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(getSummary.headers.get('Vary')).toBeNull();
    const summaryBody = (await getSummary.json()) as {
      v: number;
      minK: number;
      windowDays: number;
      communityTiers: unknown[];
    };
    expect(summaryBody.v).toBe(1);
    expect(summaryBody.minK).toBe(5);
    expect(summaryBody.windowDays).toBe(30);
    expect(Array.isArray(summaryBody.communityTiers)).toBe(true);

    // Differencing query parameters are rejected with 400 JSON.
    const badQuery = await route(
      new Request(`https://arcward.app${BENCHMARKS_SUMMARY_ENDPOINT}?since=123`),
      env,
    );
    expect(badQuery.status).toBe(400);
    expect(badQuery.headers.get('Cache-Control')).toBe('no-store');

    // Solo ring SPA route remains completely unaffected.
    const ringReq = new Request('https://arcward.app/r/amber-hollow');
    const ringRes = withHeaders(await route(ringReq, env), ringReq, env);
    expect(ringRes.status).toBe(200);
    expect(ringRes.headers.get('Content-Type')).toContain('text/html');
    expect(await ringRes.text()).toContain('amber-hollow');
  });

  it('memoizes static /og/*.jpg HEAD probes per ASSETS binding and fetches PUBLIC_HTML_PAGES once via trailing slash', async () => {
    const assetRequests: string[] = [];
    const env = {
      ENV: 'prod',
      ISOLATION_MODE: 'enforce',
      ASSETS: {
        fetch: async (input: Request | string) => {
          const req = typeof input === 'string' ? new Request(input) : input;
          const url = new URL(req.url);
          assetRequests.push(`${req.method} ${url.pathname}`);
          if (url.pathname === '/') {
            return new Response('<!doctype html><head><title>Arcward</title></head><body></body>', {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          }
          if (url.pathname === '/og/world-great.jpg') {
            return new Response(null, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
          }
          if (url.pathname === '/benchmarks/') {
            return new Response('<!doctype html><h1>Arcward Benchmarks</h1>', {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          }
          return new Response('not found', { status: 404 });
        },
      },
    } as unknown as Env;

    // Two /r/ routes sharing /og/world-great.jpg probe HEAD /og/world-great.jpg only once.
    const r1 = await route(new Request('https://arcward.app/r/amber-hollow?class=great'), env);
    expect(r1.status).toBe(200);
    expect(await r1.text()).toContain('https://arcward.app/og/world-great.jpg');
    const r2 = await route(new Request('https://arcward.app/r/kalo-vema?class=great'), env);
    expect(r2.status).toBe(200);
    expect(await r2.text()).toContain('https://arcward.app/og/world-great.jpg');
    expect(assetRequests.filter((x) => x === 'HEAD /og/world-great.jpg')).toHaveLength(1);

    // /benchmarks fetches /benchmarks/ once without triggering /benchmarks/index.html -> 307 redirect.
    assetRequests.length = 0;
    const benchRes = await route(new Request('https://arcward.app/benchmarks'), env);
    expect(benchRes.status).toBe(200);
    expect(await benchRes.text()).toContain('Arcward Benchmarks');
    expect(assetRequests).toEqual(['GET /benchmarks/']);
  });

  it('preserves HTML CSP, COOP/COEP, and no-cache, no-transform across 304 static HTML & /help/webgpu.html (#6478)', async () => {
    const env = makeEnv({
      '/benchmarks/': {
        status: 304,
        body: '',
        headers: {},
      },
      '/help/webgpu.html': {
        status: 200,
        body: '<!doctype html><main>WebGPU Help</main>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    });

    const benchReq = new Request('https://arcward.app/benchmarks', {
      headers: { 'If-None-Match': '"abc"' },
    });
    const bench304 = withHeaders(await route(benchReq, env), benchReq, env);
    expect(bench304.status).toBe(304);
    expect(bench304.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(bench304.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    expect(bench304.headers.get('Cross-Origin-Opener-Policy')).toContain('same-origin');
    expect(bench304.headers.get('Cross-Origin-Embedder-Policy')).toContain('require-corp');

    const helpReq = new Request('https://arcward.app/help/webgpu.html');
    const helpRes = withHeaders(await route(helpReq, env), helpReq, env);
    expect(helpRes.status).toBe(200);
    expect(helpRes.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(helpRes.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    expect(helpRes.headers.get('Cross-Origin-Opener-Policy')).toContain('same-origin');
    expect(helpRes.headers.get('Cross-Origin-Embedder-Policy')).toContain('require-corp');
  });
});
