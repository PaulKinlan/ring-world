import { describe, expect, it, vi } from 'vitest';
import {
  buildCacheNameFor,
  classifySwPathname,
  classifySwRequest,
  createSwFetchHandler,
  ensureIsolationHeaders,
  handleSwMessage,
  installSwListeners,
  isCoopCoepSafeResponse,
  isCoopCoepSafeShellResponse,
  isShellNavigationPathname,
  purgeOldCaches,
  SW_BUILD_CACHE_PREFIX,
  SW_IMMUTABLE_CACHE_NAME,
  SW_LEGACY_CACHE_NAMES,
  SW_MANIFEST_CACHE_NAME,
  type SwExtendableEvent,
  type SwFetchEvent,
  type SwGlobalScope,
  type SwMessageEvent,
} from './sw.ts';
import {
  registerServiceWorker,
  SW_SCOPE,
  SW_SCRIPT_URL,
  shouldRegisterServiceWorker,
} from './sw-register.ts';

function createMemoryCaches(opts: { quotaFailOnce?: boolean } = {}) {
  const buckets = new Map<string, Map<string, Response>>();
  let quotaFailPending = Boolean(opts.quotaFailOnce);

  const keyOf = (req: RequestInfo | URL): string =>
    typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;

  const open = async (name: string): Promise<Cache> => {
    let store = buckets.get(name);
    if (!store) {
      store = new Map();
      buckets.set(name, store);
    }
    const cache: Partial<Cache> = {
      async match(req: RequestInfo | URL) {
        const found = store.get(keyOf(req));
        return found ? found.clone() : undefined;
      },
      async put(req: RequestInfo | URL, res: Response) {
        if (quotaFailPending) {
          quotaFailPending = false;
          const err = new Error('Quota exceeded');
          err.name = 'QuotaExceededError';
          throw err;
        }
        store.set(keyOf(req), res.clone());
      },
      async delete(req: RequestInfo | URL) {
        return store.delete(keyOf(req));
      },
      async keys() {
        return Array.from(store.keys()).map((u) => new Request(u));
      },
    };
    return cache as Cache;
  };

  const api: Partial<CacheStorage> = {
    open,
    async keys() {
      return Array.from(buckets.keys());
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
    async has(name: string) {
      return buckets.has(name);
    },
  };

  return { api: api as CacheStorage, buckets };
}

function makeFetchEvent(request: Request) {
  let responsePromise: Promise<Response> | null = null;
  const waitPromises: Promise<unknown>[] = [];
  const event: SwFetchEvent = {
    request,
    respondWith(res) {
      responsePromise = Promise.resolve(res);
    },
    waitUntil(p) {
      waitPromises.push(Promise.resolve(p));
    },
  };
  return {
    event,
    getResponse: () => responsePromise,
    drain: () => Promise.all(waitPromises),
  };
}

describe('COOP/COEP-safe Service Worker policy (apps/web/src/sw.ts)', () => {
  const origin = 'https://arcward.app';

  it('strictly bypasses non-GET, cross-origin, WebSockets, Range, API/admin/telemetry, sourcemaps, queries, traversal, and HTML navigations', () => {
    // Non-GET
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
      expect(
        classifySwRequest(new Request(`${origin}/assets/main-Ab12Cd34.js`, { method }), origin),
      ).toBe('bypass');
    }

    // Cross-origin
    expect(
      classifySwRequest(new Request('https://cdn.evil.example/assets/main-Ab12Cd34.js'), origin),
    ).toBe('bypass');

    // WebSocket upgrade & Range requests
    expect(
      classifySwRequest(
        new Request(`${origin}/assets/models/ruin/plinth-1.a1b2c3d4.glb`, {
          headers: { Upgrade: 'websocket' },
        }),
        origin,
      ),
    ).toBe('bypass');
    expect(
      classifySwRequest(
        new Request(`${origin}/assets/models/ruin/plinth-1.a1b2c3d4.glb`, {
          headers: { Range: 'bytes=0-1023' },
        }),
        origin,
      ),
    ).toBe('bypass');

    // Tier 3 HTML navigations: eligible solo routes (/, /r/*) classify as 'navigation', while
    // non-navigate document fetches and /w/, /day/, /api/, /_/, /admin/, /mcp, /r/*/fires|repairs bypass.
    for (const navPath of [
      '/',
      '/?flags=oneill-cylinder',
      '/r',
      '/r/dawn-arc',
      '/r/amber-hollow?t=0.38',
      '/r/amber-hollow/ba-bil/10,20',
    ]) {
      expect(
        classifySwRequest(
          {
            method: 'GET',
            url: `${origin}${navPath}`,
            headers: new Headers(),
            mode: 'navigate',
            destination: 'document',
          },
          origin,
        ),
        `navigate ${navPath}`,
      ).toBe('navigation');
    }

    for (const bypassedNavPath of [
      '/w/dawn-arc',
      '/day/today',
      '/day/2026-12-12',
      '/api/v1/world',
      '/_/',
      '/_/obs',
      '/admin',
      '/admin/api/errors',
      '/mcp',
      '/health',
      '/obs',
      '/bench/phone/',
      '/changelog',
      '/changelog/',
      '/changelog.xml',
      '/changelog.json',
      '/benchmarks',
      '/benchmarks/',
      '/benchmarks/data.json',
      '/_/benchmarks/summary',
      '/sw.js',
      '/r/dawn-arc/fires',
      '/r/dawn-arc/fires/fire-1/feed',
      '/r/dawn-arc/repairs',
      '/r/dawn-arc/repairs/events',
      '/r/dawn-arc/repairs/span-1/work',
      '/r/..%2fadmin',
      '/assets/main-Ab12Cd34.js',
    ]) {
      expect(
        classifySwRequest(
          {
            method: 'GET',
            url: `${origin}${bypassedNavPath}`,
            headers: new Headers(),
            mode: 'navigate',
            destination: 'document',
          },
          origin,
        ),
        `bypass navigate ${bypassedNavPath}`,
      ).toBe('bypass');
      expect(isShellNavigationPathname(bypassedNavPath.split('?')[0] ?? ''), bypassedNavPath).toBe(
        false,
      );
    }

    expect(
      classifySwRequest(
        {
          method: 'GET',
          url: `${origin}/assets/main-Ab12Cd34.js`,
          headers: new Headers(),
          mode: 'same-origin',
          destination: 'document',
        },
        origin,
      ),
    ).toBe('bypass');

    // Bypassed paths
    const bypassedPaths = [
      '/',
      '/r/dawn-arc',
      '/w/ring',
      '/bench/phone/',
      '/changelog',
      '/changelog/',
      '/changelog.xml',
      '/changelog.json',
      '/benchmarks',
      '/benchmarks/',
      '/benchmarks/data.json',
      '/_/benchmarks/summary',
      '/sw.js',
      '/_/',
      '/_/obs',
      '/_/reports',
      '/_/w/dawn-arc/presence',
      '/_/w/dawn-arc/edits',
      '/api',
      '/api/v1/world',
      '/admin',
      '/admin/api/errors',
      '/mcp',
      '/mcp/rpc',
      '/health',
      '/obs',
      '/obs/ingest',
      '/__sourcemaps__/assets/main-Ab12Cd34.js.map',
      '/__build-meta.json',
      '/assets/main-Ab12Cd34.js.map',
      '/assets/unhashed.js',
      '/assets/models/unhashed.glb',
      '/assets/surfaces/other/albedo.ktx2',
      '/assets/main-Ab12Cd34.js?v=2',
      '/assets/%2e%2e/admin/secret-Ab12Cd34.js',
      '/assets/models/..%2f..%2fadmin.a1b2c3d4.glb',
    ];
    for (const path of bypassedPaths) {
      expect(classifySwRequest(new Request(`${origin}${path}`), origin), path).toBe('bypass');
    }
  });

  it('classifies Tier 1 immutable assets and Tier 2 manifests accurately', () => {
    const immutablePaths = [
      '/assets/main-Ab12Cd34.js',
      '/assets/style-9f8e7d6c.css',
      '/assets/detmath-Ab12Cd34Ef.wasm',
      '/assets/ui-font-Ab12Cd34.woff2',
      '/assets/models/ruin/plinth-1.a1b2c3d4.glb',
      '/assets/models/station/equatorial-ring-sky-dock.0f1e2d3c.glb',
      '/assets/surfaces/1k/basalt-albedo.ktx2',
      '/assets/surfaces/2k/limestone-normal.png',
    ];
    for (const path of immutablePaths) {
      expect(classifySwPathname(path), path).toBe('immutable');
      expect(classifySwRequest(new Request(`${origin}${path}`), origin), path).toBe('immutable');
    }

    const manifestPaths = [
      '/assets/models/manifest.json',
      '/assets/surfaces/manifest.json',
      '/assets/models/fauna/manifest.json',
      '/assets/flora/fronds/manifest.json',
    ];
    for (const path of manifestPaths) {
      expect(classifySwPathname(path), path).toBe('manifest');
      expect(classifySwRequest(new Request(`${origin}${path}`), origin), path).toBe('manifest');
    }
  });

  it('rejects opaque, non-200, no-store, HTML-fallback, and cross-origin-redirected responses in COOP/COEP safety gate', () => {
    const okGlb = new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: {
        'Content-Type': 'model/gltf-binary',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
    expect(isCoopCoepSafeResponse(okGlb, origin, 'immutable')).toBe(true);

    // Opaque response must NEVER be cached or served under COEP.
    const opaqueFake = {
      status: 0,
      ok: false,
      type: 'opaque',
      headers: new Headers(),
      url: '',
    } as unknown as Response;
    expect(isCoopCoepSafeResponse(opaqueFake, origin, 'immutable')).toBe(false);

    // Even a mocked status-200 opaque response is rejected.
    const opaque200 = {
      status: 200,
      ok: true,
      type: 'opaque',
      headers: new Headers(),
      url: '',
    } as unknown as Response;
    expect(isCoopCoepSafeResponse(opaque200, origin, 'immutable')).toBe(false);

    // HTML SPA fallback must never poison static asset or manifest caches.
    const htmlFallback = new Response('<!doctype html><html></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    expect(isCoopCoepSafeResponse(htmlFallback, origin, 'immutable')).toBe(false);
    expect(isCoopCoepSafeResponse(htmlFallback, origin, 'manifest')).toBe(false);

    // Cache-Control: no-store must not be cached.
    const noStore = new Response('console.log(1)', {
      status: 200,
      headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'private, no-store' },
    });
    expect(isCoopCoepSafeResponse(noStore, origin, 'immutable')).toBe(false);

    // Partial 206 & 404 responses are rejected.
    expect(isCoopCoepSafeResponse(new Response('ok', { status: 206 }), origin, 'immutable')).toBe(
      false,
    );
    expect(isCoopCoepSafeResponse(new Response('nope', { status: 404 }), origin, 'immutable')).toBe(
      false,
    );

    // Redirected cross-origin response is rejected.
    const redirected = new Response('ok', {
      status: 200,
      headers: { 'Content-Type': 'application/javascript' },
    });
    Object.defineProperty(redirected, 'url', {
      value: 'https://other.example/assets/a-12345678.js',
    });
    expect(isCoopCoepSafeResponse(redirected, origin, 'immutable')).toBe(false);
  });

  it('preserves COOP/COEP/CORP isolation headers and backfills missing CORP/COEP when isolated', () => {
    const withAll = new Response('ok', {
      status: 200,
      headers: {
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
    expect(ensureIsolationHeaders(withAll, true)).toBe(withAll);

    const missing = new Response('ok', {
      status: 200,
      headers: { 'Content-Type': 'model/gltf-binary' },
    });
    const hardened = ensureIsolationHeaders(missing, true);
    expect(hardened.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(hardened.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(hardened.headers.get('Content-Type')).toBe('model/gltf-binary');
  });

  it('serves Tier 1 Cache-First with 0 network calls on hit and enforces bounded LRU + quota shed', async () => {
    const { api, buckets } = createMemoryCaches({ quotaFailOnce: false });
    const fetchFn = vi.fn(async (req: RequestInfo | URL) => {
      const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      const body = new Uint8Array(600);
      body[0] = url.length & 0xff;
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'model/gltf-binary',
          'Content-Length': '600',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      });
    }) as unknown as typeof fetch;

    const onFetch = createSwFetchHandler({
      origin,
      caches: api,
      fetchFn,
      isolated: true,
      maxImmutableEntries: 4,
      maxImmutableBytes: 1200,
    });

    const urlA = `${origin}/assets/models/ruin/a.11111111.glb`;
    const urlB = `${origin}/assets/models/ruin/b.22222222.glb`;
    const urlC = `${origin}/assets/models/ruin/c.33333333.glb`;

    // Cold miss -> fetches and stores in arcward-immutable-v1.
    const ev1 = makeFetchEvent(new Request(urlA));
    expect(onFetch(ev1.event)).toBe(true);
    const res1 = await ev1.getResponse();
    await ev1.drain();
    expect(res1?.status).toBe(200);
    expect(res1?.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(res1?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Warm hit -> served from cache with 0 additional network fetches!
    const ev2 = makeFetchEvent(new Request(urlA));
    expect(onFetch(ev2.event)).toBe(true);
    const res2 = await ev2.getResponse();
    await ev2.drain();
    expect(res2?.status).toBe(200);
    expect(res2?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Add B (total 1200 B <= 1200 B) and C (total 1800 B > 1200 B) -> evicts oldest (A)!
    const ev3 = makeFetchEvent(new Request(urlB));
    onFetch(ev3.event);
    await ev3.getResponse();
    await ev3.drain();

    const ev4 = makeFetchEvent(new Request(urlC));
    onFetch(ev4.event);
    await ev4.getResponse();
    await ev4.drain();

    const store = buckets.get(SW_IMMUTABLE_CACHE_NAME);
    expect(store?.has(urlA)).toBe(false);
    expect(store?.has(urlB)).toBe(true);
    expect(store?.has(urlC)).toBe(true);

    // QuotaExceededError triggers 50% eviction + retry without failing the response.
    const quota = createMemoryCaches({ quotaFailOnce: true });
    const quotaHandler = createSwFetchHandler({
      origin,
      caches: quota.api,
      fetchFn,
      isolated: true,
      maxImmutableEntries: 8,
      maxImmutableBytes: 4096,
    });
    const evQ = makeFetchEvent(new Request(urlA));
    quotaHandler(evQ.event);
    const resQ = await evQ.getResponse();
    await evQ.drain();
    expect(resQ?.status).toBe(200);
    expect(quota.buckets.get(SW_IMMUTABLE_CACHE_NAME)?.has(urlA)).toBe(true);
  });

  it('serves Tier 2 manifests Network-First with cache: no-cache and falls back offline (#5759)', async () => {
    const { api } = createMemoryCaches();
    let version = 1;
    let offline = false;
    const seenInits: Array<RequestInit | undefined> = [];
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenInits.push(init);
      if (offline) throw new TypeError('network down');
      return new Response(JSON.stringify({ version }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      });
    }) as unknown as typeof fetch;

    const onFetch = createSwFetchHandler({ origin, caches: api, fetchFn, isolated: true });
    const manifestUrl = `${origin}/assets/models/manifest.json`;

    // 1. Cold miss fetches v1 with cache: 'no-cache' and caches it.
    const ev1 = makeFetchEvent(new Request(manifestUrl));
    expect(onFetch(ev1.event)).toBe(true);
    const res1 = await ev1.getResponse();
    await ev1.drain();
    expect(await res1?.json()).toEqual({ version: 1 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(seenInits[0]?.cache).toBe('no-cache');

    // 2. Server updates to v2; Network-First immediately returns fresh v2 (never stale v1) and refreshes cache (#5759).
    version = 2;
    const ev2 = makeFetchEvent(new Request(manifestUrl));
    expect(onFetch(ev2.event)).toBe(true);
    const res2 = await ev2.getResponse();
    await ev2.drain();
    expect(await res2?.json()).toEqual({ version: 2 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(seenInits[1]?.cache).toBe('no-cache');

    // 3. When offline / network fails, falls back cleanly to the latest cached v2 manifest.
    offline = true;
    const ev3 = makeFetchEvent(new Request(manifestUrl));
    onFetch(ev3.event);
    const res3 = await ev3.getResponse();
    await ev3.drain();
    expect(await res3?.json()).toEqual({ version: 2 });
    expect(res3?.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(res3?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
  });

  it('purges old build-keyed caches and legacy arcward-assets-v1 on activate while preserving immutable & manifest caches', async () => {
    const { api, buckets } = createMemoryCaches();
    await api.open(SW_IMMUTABLE_CACHE_NAME);
    await api.open(SW_MANIFEST_CACHE_NAME);
    await api.open(`${SW_BUILD_CACHE_PREFIX}oldsha111`);
    await api.open(`${SW_BUILD_CACHE_PREFIX}oldsha222`);
    await api.open(buildCacheNameFor('newsha999'));
    for (const legacy of SW_LEGACY_CACHE_NAMES) {
      await api.open(legacy);
    }
    await api.open('third-party-cache');

    const result = await purgeOldCaches(api, 'newsha999');
    expect(result.deleted.sort()).toEqual(
      [
        `${SW_BUILD_CACHE_PREFIX}oldsha111`,
        `${SW_BUILD_CACHE_PREFIX}oldsha222`,
        'arcward-assets-v1',
      ].sort(),
    );
    expect(buckets.has(SW_IMMUTABLE_CACHE_NAME)).toBe(true);
    expect(buckets.has(SW_MANIFEST_CACHE_NAME)).toBe(true);
    expect(buckets.has(buildCacheNameFor('newsha999'))).toBe(true);
    expect(buckets.has('third-party-cache')).toBe(true);
    expect(buckets.has('arcward-assets-v1')).toBe(false);
  });

  it('wires install, activate, fetch, and message listeners cleanly on SwGlobalScope', async () => {
    const { api } = createMemoryCaches();
    const listeners = new Map<string, (ev: unknown) => void>();
    const skipWaiting = vi.fn(async () => {});
    const claim = vi.fn(async () => {});
    const scope: SwGlobalScope = {
      location: { origin },
      caches: api,
      crossOriginIsolated: true,
      clients: { claim },
      skipWaiting,
      fetch: vi.fn(async () => new Response('ok', { status: 200 })) as unknown as typeof fetch,
      addEventListener(type, fn) {
        listeners.set(type, fn as (ev: unknown) => void);
      },
    };

    installSwListeners(scope, 'abc12345');

    // install -> skipWaiting
    const installWaits: Promise<unknown>[] = [];
    listeners.get('install')?.({
      waitUntil: (p) => installWaits.push(p),
    } as SwExtendableEvent);
    await Promise.all(installWaits);
    expect(skipWaiting).toHaveBeenCalledOnce();

    // activate -> purge old caches + clients.claim
    await api.open(`${SW_BUILD_CACHE_PREFIX}stale111`);
    await api.open(SW_IMMUTABLE_CACHE_NAME);
    const activateWaits: Promise<unknown>[] = [];
    listeners.get('activate')?.({
      waitUntil: (p) => activateWaits.push(p),
    } as SwExtendableEvent);
    await Promise.all(activateWaits);
    expect(claim).toHaveBeenCalledOnce();
    expect(await api.has(`${SW_BUILD_CACHE_PREFIX}stale111`)).toBe(false);
    expect(await api.has(SW_IMMUTABLE_CACHE_NAME)).toBe(true);

    // message -> ARCWARD_SW_STATS & ARCWARD_SW_CLEAR
    const imm = await api.open(SW_IMMUTABLE_CACHE_NAME);
    await imm.put(`${origin}/assets/main-Ab12Cd34.js`, new Response('1'));
    const buildShell = await api.open(buildCacheNameFor('abc12345'));
    await buildShell.put(`${origin}/`, new Response('<html></html>'));
    const replies: unknown[] = [];
    const msgWaits: Promise<unknown>[] = [];
    handleSwMessage(
      scope,
      {
        data: { type: 'ARCWARD_SW_STATS' },
        ports: [{ postMessage: (m) => replies.push(m) }],
        waitUntil: (p) => msgWaits.push(p),
      } as SwMessageEvent,
      'abc12345',
    );
    await Promise.all(msgWaits);
    expect(replies[0]).toEqual({
      ok: true,
      buildId: 'abc12345',
      immutableEntries: 1,
      manifestEntries: 0,
      cacheNames: [SW_IMMUTABLE_CACHE_NAME, SW_MANIFEST_CACHE_NAME],
    });

    msgWaits.length = 0;
    handleSwMessage(
      scope,
      {
        data: { type: 'ARCWARD_SW_CLEAR' },
        ports: [{ postMessage: (m) => replies.push(m) }],
        waitUntil: (p) => msgWaits.push(p),
      } as SwMessageEvent,
      'abc12345',
    );
    await Promise.all(msgWaits);
    expect(replies[1]).toEqual({ ok: true, cleared: true, buildId: 'abc12345' });
    expect(await api.has(SW_IMMUTABLE_CACHE_NAME)).toBe(false);
    expect(await api.has(buildCacheNameFor('abc12345'))).toBe(false);
  });

  it('validates COOP, COEP, CORP, content-type, status, and redirect URL before caching the offline HTML shell', () => {
    const validHeaders = {
      'Content-Type': 'text/html; charset=utf-8',
      'Cross-Origin-Opener-Policy': 'same-origin; report-to="default"',
      'Cross-Origin-Embedder-Policy': 'require-corp; report-to="default"',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-cache',
    };
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', { status: 200, headers: validHeaders }),
        origin,
      ),
    ).toBe(true);

    // Credentialless COEP + plain same-origin COOP also accepted
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'credentialless',
          },
        }),
        origin,
      ),
    ).toBe(true);

    // Missing or weak COOP/COEP headers must fail gate
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html', 'Cross-Origin-Embedder-Policy': 'require-corp' },
        }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
        }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin' },
        }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'unsafe-none',
          },
        }),
        origin,
      ),
    ).toBe(false);

    // Reject non-200, non-HTML, no-store, Set-Cookie, and disallowed/cross-origin redirects
    expect(
      isCoopCoepSafeShellResponse(
        new Response('err', { status: 500, headers: validHeaders }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('nope', { status: 404, headers: validHeaders }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('{"ok":true}', {
          status: 200,
          headers: { ...validHeaders, 'Content-Type': 'application/json' },
        }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: { ...validHeaders, 'Cache-Control': 'no-store' },
        }),
        origin,
      ),
    ).toBe(false);
    expect(
      isCoopCoepSafeShellResponse(
        new Response('<!doctype html>', {
          status: 200,
          headers: { ...validHeaders, 'Set-Cookie': 'session=1' },
        }),
        origin,
      ),
    ).toBe(false);

    const crossOriginRedirect = new Response('<!doctype html>', {
      status: 200,
      headers: validHeaders,
    });
    Object.defineProperty(crossOriginRedirect, 'url', { value: 'https://evil.example/r/dawn-arc' });
    expect(isCoopCoepSafeShellResponse(crossOriginRedirect, origin)).toBe(false);

    const adminRedirect = new Response('<!doctype html>', { status: 200, headers: validHeaders });
    Object.defineProperty(adminRedirect, 'url', { value: `${origin}/admin` });
    expect(isCoopCoepSafeShellResponse(adminRedirect, origin)).toBe(false);
  });

  it('serves Tier 3 / and /r/* navigations network-first when online and falls back to the COOP/COEP-safe cached shell offline', async () => {
    const { api, buckets } = createMemoryCaches();
    const buildId = 'build9876';
    const shellBucket = buildCacheNameFor(buildId);

    const makeNavRequest = (path: string): Request =>
      ({
        method: 'GET',
        url: `${origin}${path}`,
        headers: new Headers({ 'Sec-GPC': '1' }),
        mode: 'navigate',
        destination: 'document',
      }) as unknown as Request;

    let serverMode: 'v1' | 'v2' | 'insecure-200' | 'status-500' | 'oversize' | 'offline' = 'v1';
    const fetchFn = vi.fn(async (req: RequestInfo | URL) => {
      const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      if (serverMode === 'offline') {
        throw new TypeError('Failed to fetch');
      }
      if (serverMode === 'status-500') {
        return new Response('<h1>Server Error</h1>', {
          status: 500,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
        });
      }
      if (serverMode === 'insecure-200') {
        return new Response('<html>unisolated-proxy</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (serverMode === 'oversize') {
        return new Response('x'.repeat(2048), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
        });
      }
      return new Response(
        `<!doctype html><html><body>${serverMode}:${new URL(url).pathname}</body></html>`,
        {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cross-Origin-Opener-Policy': 'same-origin; report-to="default"',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'no-cache',
          },
        },
      );
    }) as unknown as typeof fetch;

    const onFetch = createSwFetchHandler({
      origin,
      caches: api,
      fetchFn,
      isolated: true,
      buildId,
      maxShellBytes: 1024,
    });

    // 1. Online always goes network-first and caches 1 bounded shell copy at `${origin}/`
    const nav1 = makeFetchEvent(makeNavRequest('/'));
    expect(onFetch(nav1.event)).toBe(true);
    const res1 = await nav1.getResponse();
    await nav1.drain();
    expect(res1?.status).toBe(200);
    expect(await res1?.text()).toBe('<!doctype html><html><body>v1:/</body></html>');
    expect(buckets.get(shellBucket)?.size).toBe(1);

    // 2. Subsequent online navigation to /r/* fetches fresh v2 (never stale shell!) and overwrites the single cached shell
    serverMode = 'v2';
    const nav2 = makeFetchEvent(makeNavRequest('/r/amber-hollow?t=0.38'));
    expect(onFetch(nav2.event)).toBe(true);
    const res2 = await nav2.getResponse();
    await nav2.drain();
    expect(await res2?.text()).toBe('<!doctype html><html><body>v2:/r/amber-hollow</body></html>');
    expect(buckets.get(shellBucket)?.size).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // 3. Online response lacking COOP/COEP, non-200 error, or oversized HTML still passes online but NEVER clobbers the valid cached shell
    serverMode = 'insecure-200';
    const navInsecure = makeFetchEvent(makeNavRequest('/r/amber-hollow'));
    onFetch(navInsecure.event);
    expect(await (await navInsecure.getResponse())?.text()).toBe('<html>unisolated-proxy</html>');
    await navInsecure.drain();

    serverMode = 'status-500';
    const nav500 = makeFetchEvent(makeNavRequest('/r/amber-hollow'));
    onFetch(nav500.event);
    expect((await nav500.getResponse())?.status).toBe(500);
    await nav500.drain();

    serverMode = 'oversize';
    const navBig = makeFetchEvent(makeNavRequest('/'));
    onFetch(navBig.event);
    expect((await navBig.getResponse())?.status).toBe(200);
    await navBig.drain();

    // 4. Offline fallback serves the last valid COOP/COEP-safe shell on both / and /r/* routes!
    serverMode = 'offline';
    for (const offlinePath of ['/', '/r/new-ring?flags=oneill-cylinder']) {
      const evOff = makeFetchEvent(makeNavRequest(offlinePath));
      expect(onFetch(evOff.event)).toBe(true);
      const offRes = await evOff.getResponse();
      await evOff.drain();
      expect(offRes?.status).toBe(200);
      expect(offRes?.headers.get('Cross-Origin-Opener-Policy')).toContain('same-origin');
      expect(offRes?.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
      expect(offRes?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
      expect(offRes?.headers.get('Cache-Control')).toBe('no-cache');
      expect(await offRes?.text()).toBe(
        '<!doctype html><html><body>v2:/r/amber-hollow</body></html>',
      );
    }

    // 5. Bypassed dynamic/admin/API routes are NEVER intercepted, even while offline
    for (const bypassed of [
      '/api/world',
      '/_/obs',
      '/admin',
      '/mcp',
      '/w/dawn-arc',
      '/day/today',
    ]) {
      const evBypass = makeFetchEvent(makeNavRequest(bypassed));
      expect(onFetch(evBypass.event), bypassed).toBe(false);
    }

    // 6. Empty cache + offline rejects cleanly rather than synthesizing a blank page
    await api.delete(shellBucket);
    const evColdOffline = makeFetchEvent(makeNavRequest('/'));
    expect(onFetch(evColdOffline.event)).toBe(true);
    await expect(evColdOffline.getResponse()).rejects.toThrow('Failed to fetch');
  });

  it('evicts stale cached navigation HTML when a hashed /assets/*.js fetch returns 404 or text/html fallback (#5828)', async () => {
    const { api, buckets } = createMemoryCaches();
    const buildId = 'buildnew1';
    const shellBucket = buildCacheNameFor(buildId);
    const staleBucket = buildCacheNameFor('buildold0');
    const cachedHtml = () =>
      new Response('<!doctype html><html><body>old-shell</body></html>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      });

    // Seed current + stale build navigation shells plus valid immutable GLB and manifest caches.
    await (await api.open(shellBucket)).put(`${origin}/`, cachedHtml());
    await (await api.open(staleBucket)).put(`${origin}/`, cachedHtml());
    await (await api.open(SW_IMMUTABLE_CACHE_NAME)).put(
      `${origin}/assets/models/plinth.1234abcd.glb`,
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: {
          'Content-Type': 'model/gltf-binary',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      }),
    );
    await (await api.open(SW_MANIFEST_CACHE_NAME)).put(
      `${origin}/assets/models/manifest.json`,
      new Response('{"version":1}', {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        },
      }),
    );

    let mode: '404' | 'html-fallback' | '500' = '404';
    const fetchFn = vi.fn(async () => {
      if (mode === '404') {
        return new Response('Not Found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      if (mode === 'html-fallback') {
        return new Response('<!doctype html><html><body>spa-fallback</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('Server Error', { status: 500 });
    }) as unknown as typeof fetch;

    const onFetch = createSwFetchHandler({
      origin,
      caches: api,
      fetchFn,
      isolated: true,
      buildId,
    });

    // 1. Transient 500 does NOT evict cached navigation shell.
    mode = '500';
    const ev500 = makeFetchEvent(new Request(`${origin}/assets/render-boot-BEjsw7QK.js`));
    expect(onFetch(ev500.event)).toBe(true);
    expect((await ev500.getResponse())?.status).toBe(500);
    await ev500.drain();
    expect(buckets.get(shellBucket)?.size).toBe(1);

    // 2. 404 on hashed JS chunk evicts current & old build HTML shells while keeping GLB/manifests.
    mode = '404';
    const ev404 = makeFetchEvent(new Request(`${origin}/assets/render-boot-BEjsw7QK.js`));
    expect(onFetch(ev404.event)).toBe(true);
    expect((await ev404.getResponse())?.status).toBe(404);
    await ev404.drain();
    expect(buckets.get(shellBucket)?.size ?? 0).toBe(0);
    expect(buckets.has(staleBucket)).toBe(false);
    expect(
      buckets.get(SW_IMMUTABLE_CACHE_NAME)?.has(`${origin}/assets/models/plinth.1234abcd.glb`),
    ).toBe(true);
    expect(buckets.get(SW_MANIFEST_CACHE_NAME)?.has(`${origin}/assets/models/manifest.json`)).toBe(
      true,
    );

    // 3. 200 text/html SPA fallback on hashed JS chunk also evicts cached HTML & is never stored in immutable cache.
    await (await api.open(shellBucket)).put(`${origin}/`, cachedHtml());
    mode = 'html-fallback';
    const evHtml = makeFetchEvent(new Request(`${origin}/assets/boot-shell-Ab12Cd34.js`));
    expect(onFetch(evHtml.event)).toBe(true);
    const htmlRes = await evHtml.getResponse();
    await evHtml.drain();
    expect(htmlRes?.headers.get('Content-Type')).toContain('text/html');
    expect(buckets.get(shellBucket)?.size ?? 0).toBe(0);
    expect(
      buckets.get(SW_IMMUTABLE_CACHE_NAME)?.has(`${origin}/assets/boot-shell-Ab12Cd34.js`),
    ).toBe(false);
  });
});

describe('Service Worker registration helper (apps/web/src/sw-register.ts)', () => {
  it('registers /sw.js with updateViaCache: none in production and skips dev, /admin, insecure contexts, and ?no-sw=1', async () => {
    const register = vi.fn(async () => ({ scope: '/' }) as ServiceWorkerRegistration);
    const nav = { serviceWorker: { register } };

    // Dev skipped unless ?sw=1
    expect(
      shouldRegisterServiceWorker({
        navigator: nav,
        window: {
          isSecureContext: true,
          location: { hostname: 'localhost', pathname: '/', search: '' },
        },
        buildId: 'dev',
      }),
    ).toBe(false);
    expect(
      shouldRegisterServiceWorker({
        navigator: nav,
        window: {
          isSecureContext: true,
          location: { hostname: 'localhost', pathname: '/', search: '?sw=1' },
        },
        buildId: 'dev',
      }),
    ).toBe(true);

    // /admin, ?no-sw=1, ?sw=0, and insecure non-localhost are skipped
    expect(
      shouldRegisterServiceWorker({
        navigator: nav,
        window: {
          isSecureContext: true,
          location: { hostname: 'arcward.app', pathname: '/admin', search: '' },
        },
        buildId: '86e0f826d',
      }),
    ).toBe(false);
    expect(
      shouldRegisterServiceWorker({
        navigator: nav,
        window: {
          isSecureContext: true,
          location: { hostname: 'arcward.app', pathname: '/', search: '?no-sw=1' },
        },
        buildId: '86e0f826d',
      }),
    ).toBe(false);
    expect(
      shouldRegisterServiceWorker({
        navigator: nav,
        window: {
          isSecureContext: false,
          location: { hostname: 'arcward.app', pathname: '/', search: '' },
        },
        buildId: '86e0f826d',
      }),
    ).toBe(false);

    // Production registers cleanly after window load event
    const loadHandlers: Array<() => void> = [];
    const regPromise = registerServiceWorker({
      navigator: nav,
      window: {
        isSecureContext: true,
        location: { hostname: 'arcward.app', pathname: '/r/dawn-arc', search: '' },
        addEventListener(type, fn) {
          if (type === 'load') loadHandlers.push(fn);
        },
      },
      document: { readyState: 'loading' },
      buildId: '86e0f826d',
    });
    expect(register).not.toHaveBeenCalled();
    expect(loadHandlers).toHaveLength(1);
    loadHandlers[0]?.();
    const reg = await regPromise;
    expect(reg).toEqual({ scope: '/' });
    expect(register).toHaveBeenCalledWith(SW_SCRIPT_URL, {
      scope: SW_SCOPE,
      updateViaCache: 'none',
    });

    // Registration failure is caught silently (never breaks page boot)
    const failingNav = {
      serviceWorker: {
        register: vi.fn(async () => {
          throw new Error('blocked in private mode');
        }),
      },
    };
    const failedReg = await registerServiceWorker({
      navigator: failingNav,
      window: {
        isSecureContext: true,
        location: { hostname: 'arcward.app', pathname: '/', search: '' },
      },
      document: { readyState: 'complete' },
      buildId: '86e0f826d',
    });
    expect(failedReg).toBeNull();
  });
});
