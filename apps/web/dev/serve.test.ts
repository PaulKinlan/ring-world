// The dev server end to end: Vite with the collector Worker in front.
import { resolve } from 'node:path';
import { createServer, type UserConfig, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import webViteConfig, { COLLECTOR_STATE, collectorProxyOptions } from '../vite.config.ts';
import { PERMISSIONS_POLICY, TRUSTED_TYPES_REPORT_ONLY } from './collector-proxy.ts';

if (process.env.WRANGLER_SEND_METRICS === undefined) {
  process.env.WRANGLER_SEND_METRICS = 'false';
}

const web = resolve(import.meta.dirname, '..');

// Real unloaded cold Vite + Cloudflare workerd dev-server startup budget is <= 18 s (measured
// ~2-4 s unloaded on Apple Silicon; under concurrent `tsc`, `vite build`, and Node tests on an
// 8 GiB VM, cold `createServer`/`listen` exceeded Vitest's 60 s default `hookTimeout`, #5502).
// Per AGENTS.md Rule 9, set hook/route deadlines to 10x the real unloaded budget.
const SERVE_SETUP_BUDGET_MS = 18_000;
const SERVE_SETUP_TIMEOUT_MS = SERVE_SETUP_BUDGET_MS * 10;
const SERVE_TEARDOWN_TIMEOUT_MS = 30_000;
const ROUTE_TEST_BUDGET_MS = 6_000;
const ROUTE_TEST_TIMEOUT_MS = ROUTE_TEST_BUDGET_MS * 10;
const ROUTE_ATTEMPT_TIMEOUT_MS = 15_000;
const LOOPBACK_RETRY_DELAY_MS = 50;
const LOOPBACK_MAX_ATTEMPTS = 4;
const TRANSIENT_LOOPBACK_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const TRANSIENT_LOOPBACK_RE =
  /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)\b/;

function isTransientLoopbackError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 8; depth++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const rec = cur as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (rec.name === 'TimeoutError') return true;
    if (typeof rec.code === 'string' && TRANSIENT_LOOPBACK_CODES.has(rec.code)) return true;
    if (typeof rec.message === 'string' && TRANSIENT_LOOPBACK_RE.test(rec.message)) return true;
    cur = rec.cause;
  }
  return false;
}

interface LoopbackFetchOptions {
  readonly fetchFn?: typeof fetch;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly attemptTimeoutMs?: number;
}

async function fetchLoopback(
  url: string,
  init: RequestInit = {},
  opts: LoopbackFetchOptions = {},
): Promise<Response> {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? LOOPBACK_MAX_ATTEMPTS);
  const retryDelayMs = Math.max(0, opts.retryDelayMs ?? LOOPBACK_RETRY_DELAY_MS);
  const attemptTimeoutMs = Math.max(1, opts.attemptTimeoutMs ?? ROUTE_ATTEMPT_TIMEOUT_MS);
  const method = (init.method ?? 'GET').toUpperCase();
  const canRetry =
    (method === 'GET' || method === 'HEAD') &&
    !(typeof ReadableStream !== 'undefined' && init.body instanceof ReadableStream);

  const headers = new Headers(init.headers);
  if (!headers.has('connection') && !headers.has('upgrade')) {
    headers.set('connection', 'close');
  }

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (init.signal?.aborted) {
      return await fetchFn(url, { ...init, headers });
    }
    const timeoutSignal = AbortSignal.timeout(attemptTimeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
    try {
      return await fetchFn(url, { ...init, headers, signal });
    } catch (err) {
      lastErr = err;
      const shouldRetry =
        canRetry && !init.signal?.aborted && attempt < maxAttempts && isTransientLoopbackError(err);
      if (!shouldRetry) throw err;
      const delayMs = retryDelayMs * attempt;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastErr;
}

async function resolveDevServeConfig(): Promise<UserConfig> {
  if (typeof webViteConfig === 'function') {
    return await webViteConfig({
      command: 'serve',
      mode: 'development',
      isSsrBuild: false,
      isPreview: false,
    });
  }
  return await webViteConfig;
}

describe('pnpm dev', () => {
  let server: ViteDevServer | undefined;
  let base = '';

  async function get(
    path: string,
  ): Promise<{ status: number; headers: Record<string, string | undefined>; body: string }> {
    const r = await fetchLoopback(`${base}${path}`, {
      headers: { accept: 'text/html,*/*' },
      redirect: 'manual',
    });
    const headers: Record<string, string | undefined> = {};
    r.headers.forEach((v, k) => {
      headers[k] = v;
    });
    return { status: r.status, headers, body: await r.text() };
  }

  beforeAll(async () => {
    const startedAt = Date.now();
    // Resolve the already-imported `vite.config.ts` directly (`configFile: false`) so `createServer`
    // avoids a redundant esbuild/rolldown config reload under concurrent `pnpm check` load (#5502).
    const devConfig = await resolveDevServeConfig();
    const created = await createServer({
      ...devConfig,
      root: web,
      configFile: false,
      logLevel: 'silent',
      // Skip repo-wide chokidar file watching, HMR sockets, and client dep pre-bundling during
      // HTTP route tests (cuts cold createServer from ~35-59 s down to ~2-4 s with identical routes).
      // Pin IPv4 loopback so Node fetch never races happy-eyeballs IPv6 ::1 under parallel load (#5144).
      server: {
        ...devConfig.server,
        host: '127.0.0.1',
        port: 0,
        open: false,
        watch: null,
        hmr: false,
      },
      optimizeDeps: {
        ...devConfig.optimizeDeps,
        noDiscovery: true,
      },
    });
    try {
      await created.listen();
      const addr = created.httpServer?.address();
      if (!addr || typeof addr === 'string') throw new Error('no port');
      server = created;
      base = `http://127.0.0.1:${addr.port}`;
      console.info(
        `[serve.test] Vite + workerd dev server ready in ${Date.now() - startedAt} ms (budget ${SERVE_SETUP_BUDGET_MS} ms, timeout ${SERVE_SETUP_TIMEOUT_MS} ms)`,
      );
    } catch (err) {
      await created.close().catch(() => {});
      throw err;
    }
  }, SERVE_SETUP_TIMEOUT_MS);

  afterAll(async () => {
    const active = server;
    server = undefined;
    await active?.close();
  }, SERVE_TEARDOWN_TIMEOUT_MS);

  it(
    'serves the game with the isolation and reporting headers',
    async () => {
      // A position with a comma is redirected to %2C first: issue #103 (collector).
      const paths = ['/', '/r/amber-hollow/tavu-mirel?t=0.5', '/src/workers/render.ts'] as const;
      const [results, ringPage] = await Promise.all([
        Promise.all(paths.map((path) => get(path))),
        get('/r/amber-hollow'),
      ]);
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i] as string;
        const r = results[i] as Awaited<ReturnType<typeof get>>;
        expect(r.status, path).toBe(200);
        expect(r.headers['cross-origin-opener-policy'], path).toMatch(/^same-origin/);
        expect(r.headers['cross-origin-embedder-policy'], path).toMatch(/^require-corp/);
        expect(r.headers['reporting-endpoints'], path).toBe(`default="${base}/_/reports"`);
        expect(r.headers['permissions-policy'], path).toBe(PERMISSIONS_POLICY);
        if (path !== '/src/workers/render.ts') {
          const policies = (r.headers['content-security-policy-report-only'] ?? '').split(', ');
          expect(policies, path).toHaveLength(2);
          expect(policies[1], path).toBe(TRUSTED_TYPES_REPORT_ONLY);
        }
      }
      expect(ringPage.body).toContain('id="game"');
    },
    ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    'runs the collector routes',
    async () => {
      const r = await get('/_/health');
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body)).toMatchObject({ ok: true, env: 'dev' });
    },
    ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    'serves the workbench index',
    async () => {
      const r = await get('/wb/');
      expect(r.status).toBe(200);
      expect(r.body).toContain('Workbenches');
      expect(r.headers['cross-origin-embedder-policy']).toMatch(/^require-corp/);
    },
    ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    'transforms workbench HTML and resolves ../src, /src, and inline module imports as JavaScript (#4982)',
    async () => {
      const pages = [
        '/wb/render/post.html',
        '/wb/render/craft.html',
        '/wb/render/ambient.html',
        '/wb/render/world-markings.html',
        '/wb/worldgen/terrain.html',
        '/wb/render/core.html',
      ] as const;

      const responses = await Promise.all(pages.map((p) => get(p)));
      const moduleFetches: Array<
        Promise<{ page: string; src: string; status: number; ct: string }>
      > = [];

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i] as string;
        const r = responses[i] as Awaited<ReturnType<typeof get>>;
        expect(r.status, page).toBe(200);
        expect(r.headers['content-type'], page).toMatch(/^text\/html/);
        expect(r.headers['cross-origin-embedder-policy'], page).toMatch(/^require-corp/);

        // Extract every external module script tag regardless of attribute order.
        const tags = [...r.body.matchAll(/<script\b([^>]*)>/gi)];
        const srcs = tags
          .filter((m) => /\btype\s*=\s*["']module["']/i.test(m[1] ?? ''))
          .map((m) => /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[1] ?? '')?.[1])
          .filter((s): s is string => Boolean(s) && s !== '/@vite/client')
          .map((s) => s.replace(/&amp;/g, '&'));
        expect(srcs.length, `${page} should expose transformed module script`).toBeGreaterThan(0);

        for (const src of srcs) {
          const resolved = new URL(src, `${base}${page}`).toString();
          moduleFetches.push(
            fetchLoopback(resolved, { headers: { referer: `${base}${page}` } }).then(async (mr) => {
              await mr.body?.cancel();
              return {
                page,
                src,
                status: mr.status,
                ct: mr.headers.get('content-type') ?? '',
              };
            }),
          );
        }
      }

      // Also verify direct /wb/src/... resolution with Referer and post.html's workbench module.
      const [modules, refererRes] = await Promise.all([
        Promise.all(moduleFetches),
        fetchLoopback(`${base}/wb/src/post/workbench.ts`, {
          headers: { referer: `${base}/wb/render/post.html` },
        }),
      ]);
      await refererRes.body?.cancel();

      for (const m of modules) {
        expect(m.status, `${m.page} -> ${m.src}`).toBe(200);
        expect(m.ct, `${m.page} -> ${m.src}`).toMatch(/javascript/);
      }
      expect(refererRes.status).toBe(200);
      expect(refererRes.headers.get('content-type')).toMatch(/javascript/);
    },
    ROUTE_TEST_TIMEOUT_MS,
  );

  it(
    'serves committed /assets/surfaces/ manifest and KTX2/PNG textures and 404s missing files (#569)',
    async () => {
      const [manifest, ktxRes, pngRes, headRes, readmeRes, missingRes] = await Promise.all([
        get('/assets/surfaces/manifest.json'),
        fetchLoopback(`${base}/assets/surfaces/1k/bc/rock-layered.normal.ktx2`),
        fetchLoopback(`${base}/assets/surfaces/1k/fallback/rock-layered.normal.png`),
        fetchLoopback(`${base}/assets/surfaces/1k/bc/rock-layered.normal.ktx2`, { method: 'HEAD' }),
        get('/assets/surfaces/README.md'),
        get('/assets/surfaces/1k/bc/missing.normal.ktx2'),
      ]);
      expect(manifest.status).toBe(200);
      expect(manifest.headers['content-type']).toMatch(/^application\/json/);
      expect(manifest.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(manifest.headers['cross-origin-embedder-policy']).toMatch(/^require-corp/);
      expect(JSON.parse(manifest.body)).toMatchObject({ version: 1 });

      expect(ktxRes.status).toBe(200);
      expect(ktxRes.headers.get('content-type')).toBe('image/ktx2');
      expect(ktxRes.headers.get('cache-control')).toContain('immutable');
      const [ktxBuf, pngBuf] = await Promise.all([ktxRes.arrayBuffer(), pngRes.arrayBuffer()]);
      const ktxBytes = new Uint8Array(ktxBuf);
      // KTX2 identifier starts with 0xAB 'K' 'T' 'X' ' ' '2' '0'
      expect(Array.from(ktxBytes.slice(0, 7))).toEqual([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30]);

      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-type')).toBe('image/png');
      expect(pngRes.headers.get('cache-control')).toContain('immutable');
      const pngBytes = new Uint8Array(pngBuf);
      expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

      expect(headRes.status).toBe(200);
      expect(Number(headRes.headers.get('content-length'))).toBe(ktxBytes.byteLength);
      await headRes.body?.cancel();

      expect(readmeRes.status).toBe(404);
      expect(missingRes.status).toBe(404);
    },
    ROUTE_TEST_TIMEOUT_MS,
  );
});

describe('collectorProxyOptions (#5200, #5695)', () => {
  it('disables inspectorPort and persists ephemerally under Vitest while preserving collector state in pnpm dev', () => {
    expect(collectorProxyOptions(true)).toEqual({
      persistState: false,
      inspectorPort: false,
    });
    const devOpts = collectorProxyOptions(false);
    expect(devOpts).toEqual({
      persistState: { path: COLLECTOR_STATE },
    });
    expect('inspectorPort' in devOpts).toBe(false);
  });
});

describe('fetchLoopback (#5812)', () => {
  it('injects connection: close + timeout signal and retries transient loopback errors on GET/HEAD', async () => {
    let calls = 0;
    const seenHeaders: Headers[] = [];
    const seenSignals: AbortSignal[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      calls++;
      seenHeaders.push(new Headers(init?.headers));
      if (init?.signal) seenSignals.push(init.signal);
      if (calls === 1) {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect ETIMEDOUT 127.0.0.1:59830'), {
            code: 'ETIMEDOUT',
          }),
        });
      }
      if (calls === 2) {
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      }
      if (calls === 3) {
        const timeoutErr = new Error('The operation timed out');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }
      return new Response('ok', { status: 200 });
    };

    const res = await fetchLoopback(
      'http://127.0.0.1:1234/wb/render/post.html',
      {},
      {
        fetchFn: mockFetch,
        maxAttempts: 4,
        retryDelayMs: 0,
        attemptTimeoutMs: 5000,
      },
    );
    expect(res.status).toBe(200);
    expect(calls).toBe(4);
    expect(seenHeaders[0]?.get('connection')).toBe('close');
    expect(seenSignals).toHaveLength(4);
  });

  it('fails fast on POST, non-transient errors, caller aborts, and HTTP error statuses', async () => {
    let postCalls = 0;
    await expect(
      fetchLoopback(
        'http://127.0.0.1:1234/_/obs',
        { method: 'POST', body: '{}' },
        {
          fetchFn: async () => {
            postCalls++;
            throw Object.assign(new Error('connect ETIMEDOUT 127.0.0.1:1234'), {
              code: 'ETIMEDOUT',
            });
          },
          maxAttempts: 4,
          retryDelayMs: 0,
        },
      ),
    ).rejects.toThrow('ETIMEDOUT');
    expect(postCalls).toBe(1);

    let errStatusCalls = 0;
    const notFound = await fetchLoopback(
      'http://127.0.0.1:1234/missing',
      { method: 'HEAD' },
      {
        fetchFn: async () => {
          errStatusCalls++;
          return new Response(null, { status: 404 });
        },
        maxAttempts: 4,
        retryDelayMs: 0,
      },
    );
    expect(notFound.status).toBe(404);
    expect(errStatusCalls).toBe(1);

    const controller = new AbortController();
    controller.abort(new Error('caller cancelled'));
    let abortedCalls = 0;
    await expect(
      fetchLoopback(
        'http://127.0.0.1:1234/',
        { signal: controller.signal },
        {
          fetchFn: async (_u, init) => {
            abortedCalls++;
            throw init?.signal?.reason ?? new Error('aborted');
          },
          maxAttempts: 4,
          retryDelayMs: 0,
        },
      ),
    ).rejects.toThrow('caller cancelled');
    expect(abortedCalls).toBe(1);
  });
});
