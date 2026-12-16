// The dev server end to end: Vite with the collector Worker in front.
import { resolve } from 'node:path';
import { createServer, type UserConfig, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import webViteConfig, { COLLECTOR_STATE, collectorProxyOptions } from '../vite.config.ts';
import {
  formatCollectorBootStats,
  getLastCollectorBootStats,
  PERMISSIONS_POLICY,
  TRUSTED_TYPES_DIRECTIVES,
} from './collector-proxy.ts';
import {
  DEFAULT_ROUTE_ATTEMPT_TIMEOUT_MS,
  fetchLoopback,
  waitForCollectorReady,
} from './serve-readiness.ts';

if (process.env.WRANGLER_SEND_METRICS === undefined) {
  process.env.WRANGLER_SEND_METRICS = 'false';
}

const web = resolve(import.meta.dirname, '..');

// Real unloaded cold Vite + Cloudflare workerd dev-server startup budget is <= 18 s (measured
// ~2-4 s unloaded on Apple Silicon; under concurrent `tsc`, `vite build`, and Node tests on an
// 8 GiB VM, cold `createServer`/`listen` + lazy `workerd` boot exceeded 60 s route timeouts, #5502, #6144).
// Per AGENTS.md Rule 9, set hook/route deadlines to 10x the real unloaded budget and warm `/_/health`
// inside `beforeAll` so collector startup lives under the 180 s setup hook rather than a 60 s route test.
const SERVE_SETUP_BUDGET_MS = 18_000;
const SERVE_SETUP_TIMEOUT_MS = SERVE_SETUP_BUDGET_MS * 10;
const SERVE_TEARDOWN_TIMEOUT_MS = 30_000;
const ROUTE_TEST_BUDGET_MS = 6_000;
const ROUTE_TEST_TIMEOUT_MS = ROUTE_TEST_BUDGET_MS * 10;
const ROUTE_FETCH_TOTAL_TIMEOUT_MS = ROUTE_TEST_TIMEOUT_MS - 5_000;
const SETUP_HOOK_SAFETY_MS = 10_000;
const COLLECTOR_READY_ATTEMPT_TIMEOUT_MS = 65_000;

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

  function fetchRoute(urlOrPath: string, init?: RequestInit): Promise<Response> {
    const url = urlOrPath.startsWith('http') ? urlOrPath : `${base}${urlOrPath}`;
    return fetchLoopback(url, init, {
      attemptTimeoutMs: DEFAULT_ROUTE_ATTEMPT_TIMEOUT_MS,
      totalTimeoutMs: ROUTE_FETCH_TOTAL_TIMEOUT_MS,
    });
  }

  async function get(
    path: string,
  ): Promise<{ status: number; headers: Record<string, string | undefined>; body: string }> {
    const r = await fetchRoute(path, {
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
    // Pre-warm Wrangler ESM module loading concurrently with Vite config/server setup so cold VM
    // module parsing overlaps rather than chaining behind `listen()` (#6942).
    const wranglerWarmup = import('wrangler').catch(() => undefined);
    // Resolve the already-imported `vite.config.ts` directly (`configFile: false`) so `createServer`
    // avoids a redundant esbuild/rolldown config reload under concurrent `pnpm check` load (#5502).
    const devConfig = await resolveDevServeConfig();
    const resolveConfigMs = Date.now() - startedAt;

    const createStartedAt = Date.now();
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
    const createServerMs = Date.now() - createStartedAt;
    let listenMs = 0;
    let collectorWaitMs = 0;
    try {
      const listenStartedAt = Date.now();
      await created.listen();
      listenMs = Date.now() - listenStartedAt;
      const addr = created.httpServer?.address();
      if (!addr || typeof addr === 'string') throw new Error('no port');
      const origin = `http://127.0.0.1:${addr.port}`;
      const viteReadyMs = Date.now() - startedAt;
      const collectorWaitStartedAt = Date.now();
      const remainingHookMs = SERVE_SETUP_TIMEOUT_MS - viteReadyMs - SETUP_HOOK_SAFETY_MS;
      if (remainingHookMs <= 1_000) {
        throw new Error(
          `Vite setup exhausted ${SERVE_SETUP_TIMEOUT_MS} ms setup budget (${viteReadyMs} ms: config=${resolveConfigMs} ms, createServer=${createServerMs} ms, listen=${listenMs} ms)`,
        );
      }
      // Collector Worker lazy-boots on the first `/_*` request; warm `/_/health` inside the
      // 180 s setup hook so slow VM cold-starts never blow the 60 s route test timeout (#6144).
      const health = await waitForCollectorReady(`${origin}/_/health`, {
        totalTimeoutMs: remainingHookMs,
        attemptTimeoutMs: COLLECTOR_READY_ATTEMPT_TIMEOUT_MS,
      });
      await wranglerWarmup;
      collectorWaitMs = Date.now() - collectorWaitStartedAt;
      server = created;
      base = origin;
      const bootDetail = formatCollectorBootStats(getLastCollectorBootStats());
      console.info(
        `[serve.test] Vite (${viteReadyMs} ms: config=${resolveConfigMs} ms, createServer=${createServerMs} ms, listen=${listenMs} ms) + workerd (${collectorWaitMs} ms, attempts=${health.attempts}, ${bootDetail}) ready in ${Date.now() - startedAt} ms (budget ${SERVE_SETUP_BUDGET_MS} ms, timeout ${SERVE_SETUP_TIMEOUT_MS} ms)`,
      );
    } catch (err) {
      if (collectorWaitMs === 0 && listenMs > 0) {
        collectorWaitMs = Math.max(
          0,
          Date.now() - startedAt - resolveConfigMs - createServerMs - listenMs,
        );
      }
      await Promise.race([
        created.close().catch(() => {}),
        new Promise<void>((resolveClose) => {
          const t = setTimeout(resolveClose, 5_000);
          t.unref?.();
        }),
      ]);
      const phaseSummary = `config=${resolveConfigMs} ms, createServer=${createServerMs} ms, listen=${listenMs} ms, collectorWait=${collectorWaitMs} ms, total=${Date.now() - startedAt} ms, collectorBoot=[${formatCollectorBootStats(getLastCollectorBootStats())}]`;
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`serve.test setup failed (${phaseSummary}): ${detail}`, { cause: err });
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
          const cspRo = r.headers['content-security-policy-report-only'] ?? '';
          expect(cspRo, path).toContain("default-src 'self'");
          expect(cspRo, path).toContain(TRUSTED_TYPES_DIRECTIVES);
          expect(cspRo, path).toContain('report-to default');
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
            fetchRoute(resolved, { headers: { referer: `${base}${page}` } }).then(async (mr) => {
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
        fetchRoute('/wb/src/post/workbench.ts', {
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
        fetchRoute('/assets/surfaces/1k/bc/rock-layered.normal.ktx2'),
        fetchRoute('/assets/surfaces/1k/fallback/rock-layered.normal.png'),
        fetchRoute('/assets/surfaces/1k/bc/rock-layered.normal.ktx2', { method: 'HEAD' }),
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

  it('clamps attempts inside totalTimeoutMs so loopback retries never exceed a test deadline (#6144)', async () => {
    let nowMs = 1_000;
    const observedTimeouts: number[] = [];
    let calls = 0;
    await expect(
      fetchLoopback(
        'http://127.0.0.1:1234/_/health',
        {},
        {
          fetchFn: async () => {
            calls += 1;
            nowMs += 400;
            const timeoutErr = new Error('The operation timed out');
            timeoutErr.name = 'TimeoutError';
            throw timeoutErr;
          },
          attemptTimeoutMs: 10_000,
          totalTimeoutMs: 900,
          maxAttempts: 4,
          retryDelayMs: 50,
          now: () => nowMs,
          sleep: async (ms) => {
            observedTimeouts.push(ms);
            nowMs += ms;
          },
        },
      ),
    ).rejects.toThrow('timed out');
    expect(calls).toBe(2);
    expect(observedTimeouts).toEqual([50]);
  });
});

describe('waitForCollectorReady (#6144)', () => {
  it.each([500, 503])('retries startup HTTP %i and socket errors', async (status) => {
    let nowMs = 0;
    const sleeps: number[] = [];
    let calls = 0;
    const result = await waitForCollectorReady('http://127.0.0.1:4173/_/health', {
      totalTimeoutMs: 60_000,
      attemptTimeoutMs: 45_000,
      retryDelayMs: 100,
      maxRetryDelayMs: 500,
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      },
      fetchFn: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ error: 'collector unavailable' }), {
            status,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (calls === 2) {
          nowMs += 20_000; // Cold Wrangler bundling exceeds old 15 s cap but fits 45 s attempt budget
          throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:4173'), {
            code: 'ECONNREFUSED',
          });
        }
        nowMs += 500;
        return new Response(JSON.stringify({ ok: true, env: 'dev' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true, env: 'dev' });
    expect(result.attempts).toBe(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it('fails fast on early worker exit, non-retryable HTTP status, or unhealthy 200 payload', async () => {
    let exitCalls = 0;
    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 60_000,
        retryDelayMs: 100,
        earlyExitReason: () => (exitCalls >= 1 ? 'workerd exited with code 1' : null),
        fetchFn: async () => {
          exitCalls += 1;
          return new Response('unavailable', { status: 503 });
        },
        sleep: async () => {},
      }),
    ).rejects.toThrow('workerd exited with code 1');
    expect(exitCalls).toBe(1);

    let badStatusCalls = 0;
    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 60_000,
        fetchFn: async () => {
          badStatusCalls += 1;
          return new Response('not found', { status: 404 });
        },
        sleep: async () => {},
      }),
    ).rejects.toThrow('non-retryable HTTP 404');
    expect(badStatusCalls).toBe(1);

    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 60_000,
        fetchFn: async () =>
          new Response('<!doctype html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
      }),
    ).rejects.toThrow('non-JSON 200 body');

    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 60_000,
        fetchFn: async () =>
          new Response(JSON.stringify({ ok: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }),
    ).rejects.toThrow('unhealthy 200 payload');

    // Hard unhealthy payload mentioning ECONNRESET must reject on call 1 without retrying.
    let unhealthyResetTextCalls = 0;
    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 60_000,
        retryDelayMs: 10,
        sleep: async () => {},
        fetchFn: async () => {
          unhealthyResetTextCalls += 1;
          if (unhealthyResetTextCalls === 1) {
            return new Response(JSON.stringify({ ok: false, reason: 'ECONNRESET' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    ).rejects.toThrow('unhealthy 200 payload');
    expect(unhealthyResetTextCalls).toBe(1);

    // Genuine transport / body-read socket reset (ECONNRESET) still retries cleanly.
    let socketResetCalls = 0;
    const recovered = await waitForCollectorReady('http://127.0.0.1:4173/_/health', {
      totalTimeoutMs: 60_000,
      retryDelayMs: 10,
      sleep: async () => {},
      fetchFn: async () => {
        socketResetCalls += 1;
        if (socketResetCalls === 1) {
          throw Object.assign(new Error('socket hang up ECONNRESET'), { code: 'ECONNRESET' });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    expect(recovered.attempts).toBe(2);
    expect(recovered.body).toEqual({ ok: true });
    expect(socketResetCalls).toBe(2);
  });

  it.each([500, 503])('bounds and reports persistent HTTP %i retries', async (status) => {
    let nowMs = 0;
    let calls = 0;
    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 1_000,
        attemptTimeoutMs: 600,
        retryDelayMs: 250,
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms;
        },
        fetchFn: async () => {
          calls += 1;
          nowMs += 400;
          return new Response(JSON.stringify({ error: 'collector unavailable' }), { status });
        },
      }),
    ).rejects.toThrow(`did not become ready within 1000 ms (2 attempts, last=HTTP ${status})`);
    expect(calls).toBe(2);
  });

  it('includes X-Arcward-Collector-Error diagnostic details when 503 boot fails (#6942)', async () => {
    let nowMs = 0;
    await expect(
      waitForCollectorReady('http://127.0.0.1:4173/_/health', {
        totalTimeoutMs: 500,
        attemptTimeoutMs: 400,
        retryDelayMs: 100,
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms;
        },
        fetchFn: async () => {
          nowMs += 300;
          return new Response(JSON.stringify({ error: 'collector unavailable' }), {
            status: 503,
            headers: {
              'content-type': 'application/json',
              'x-arcward-collector-error': 'Collector boot timed out at worker.ready (60000ms)',
            },
          });
        },
      }),
    ).rejects.toThrow('last=HTTP 503 (Collector boot timed out at worker.ready (60000ms))');
  });
});
