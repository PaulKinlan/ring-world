// Unit & live proxy tests for `apps/web/dev/collector-proxy.ts` (`#5695`, `#5919`, Design 73 §4.3).
import { readFileSync } from 'node:fs';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import { resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  applyDevSecurityHeaders,
  collectorProxy,
  DENIED_FEATURES,
  GRANTED_FEATURES,
  hasOptedOut,
  isCollectorRoute,
  isSpaRoute,
  PERMISSIONS_POLICY,
  SPECULATION_RULES,
  TRUSTED_TYPES_DIRECTIVES,
} from './collector-proxy.ts';

function mockResponse(statusCode = 200, initialHeaders: Record<string, string> = {}) {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(initialHeaders)) map.set(k.toLowerCase(), v);
  const res = {
    statusCode,
    getHeader(name: string) {
      return map.get(name.toLowerCase());
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      map.set(name.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value));
      return res;
    },
  } as unknown as ServerResponse;
  return { res, headers: map };
}

describe('isCollectorRoute & isSpaRoute', () => {
  it('classifies collector API/WS routes vs Vite dev & SPA routes cleanly', () => {
    const collectorPaths = [
      '/_/health',
      '/_/obs',
      '/_/reports',
      '/_/dev/recent',
      '/_/presence/ring-a',
      '/_/mcp/token',
      '/admin',
      '/admin/api',
      '/mcp',
      '/mcp/v1',
      '/api',
      '/api/status',
      '/health',
      '/csp-report',
      '/r/amber-hollow/fires',
      '/r/amber-hollow/fires/42/feed',
      '/r/amber-hollow/repairs',
      '/r/amber-hollow/repairs/events',
      '/day/2026-12-13/atlas',
      '/day/today/survey',
      '/day/2026-12-13/postcard',
    ];
    for (const p of collectorPaths) {
      expect(isCollectorRoute(p), `collector: ${p}`).toBe(true);
      expect(isSpaRoute(p), `not spa: ${p}`).toBe(false);
    }

    const spaPaths = [
      '/r/amber-hollow',
      '/r/amber-hollow/tavu-mirel',
      '/r/amber-hollow/12.5,34.2',
      '/w/ring-alpha',
      '/day',
      '/day/today',
      '/day/2026-12-13',
    ];
    for (const p of spaPaths) {
      expect(isCollectorRoute(p), `not collector: ${p}`).toBe(false);
      expect(isSpaRoute(p), `spa: ${p}`).toBe(true);
    }

    const assetPaths = [
      '/',
      '/wb/',
      '/wb/render/core.html',
      '/src/workers/render.ts',
      '/assets/surfaces/manifest.json',
      '/sw.js',
    ];
    for (const p of assetPaths) {
      expect(isCollectorRoute(p), `not collector: ${p}`).toBe(false);
      expect(isSpaRoute(p), `not spa: ${p}`).toBe(false);
    }
  });
});

function extractCollectorArray(src: string, name: string): string[] {
  const re = new RegExp(`const ${name}[^=]*=\\s*\\[([\\s\\S]*?)\\];`);
  const match = src.match(re);
  if (!match?.[1]) throw new Error(`Missing ${name} in apps/collector/src/headers.ts`);
  return Array.from(match[1].matchAll(/'([^']+)'/g), (m) => m[1] ?? '');
}

function extractCollectorString(src: string, name: string): string {
  const re = new RegExp(`const ${name}\\s*=\\s*(['"])([\\s\\S]*?)\\1;`);
  const match = src.match(re);
  if (!match?.[2]) throw new Error(`Missing ${name} in apps/collector/src/headers.ts`);
  return match[2];
}

describe('applyDevSecurityHeaders & hasOptedOut', () => {
  it('matches apps/collector/src/headers.ts byte-for-byte for Permissions-Policy, Trusted Types, and Speculation Rules', () => {
    const raw = readFileSync(
      resolve(import.meta.dirname, '../../collector/src/headers.ts'),
      'utf8',
    );
    const stripped = raw.replace(/\/\/[^\n]*/g, '');
    const collectorGranted = extractCollectorArray(stripped, 'GRANTED_FEATURES');
    const collectorDenied = extractCollectorArray(stripped, 'DENIED_FEATURES');
    const collectorTt = extractCollectorString(stripped, 'TRUSTED_TYPES_DIRECTIVES');
    const collectorSpeculation = extractCollectorString(stripped, 'SPECULATION_RULES');

    expect(GRANTED_FEATURES).toEqual(collectorGranted);
    expect(DENIED_FEATURES).toEqual(collectorDenied);
    expect(TRUSTED_TYPES_DIRECTIVES).toBe(collectorTt);
    expect(SPECULATION_RULES).toBe(collectorSpeculation);
    expect(PERMISSIONS_POLICY).toBe(
      [
        ...collectorGranted.map((f) => `${f}=(self)`),
        ...collectorDenied.map((f) => `${f}=()`),
      ].join(', '),
    );
  });

  it('emits full isolation, reporting, Permissions-Policy, Trusted Types, and CSP-Report-Only headers on HTML responses', () => {
    const req = { url: '/r/amber-hollow', headers: {} } as IncomingMessage;
    const { res, headers } = mockResponse(200, { 'content-type': 'text/html; charset=utf-8' });
    applyDevSecurityHeaders(req, res, 'http://127.0.0.1:5173');

    expect(headers.get('cross-origin-opener-policy')).toBe('same-origin; report-to="default"');
    expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp; report-to="default"');
    expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(headers.get('reporting-endpoints')).toBe('default="http://127.0.0.1:5173/_/reports"');
    expect(headers.get('document-policy')).toBe('include-js-call-stacks-in-crash-reports');
    expect(headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
    expect(headers.get('vary')).toBe('Cookie, Sec-GPC');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    const cspRo = headers.get('content-security-policy-report-only') ?? '';
    expect(cspRo).toContain("default-src 'self'");
    expect(cspRo).toContain(TRUSTED_TYPES_DIRECTIVES);
    expect(cspRo).not.toContain('trusted-types arcward default');
    expect(cspRo).toContain('report-to default');
    expect(headers.has('content-security-policy')).toBe(false);
    expect(headers.get('cache-control')).toBe('no-cache');
  });

  it('preserves pre-existing Permissions-Policy directives per feature without duplicating keys', () => {
    const req = { url: '/r/amber-hollow', headers: {} } as IncomingMessage;
    const { res, headers } = mockResponse(200, {
      'content-type': 'text/html; charset=utf-8',
      'permissions-policy': 'compute-pressure=()',
    });
    applyDevSecurityHeaders(req, res, 'http://127.0.0.1:5173');
    expect(headers.get('permissions-policy')).toBe(
      `compute-pressure=(), ${PERMISSIONS_POLICY.replace('compute-pressure=(self), ', '')}`,
    );
  });

  it('honors arcward_telemetry=off cookie and Sec-GPC: 1 opt-outs (omitting report-to) and sanitizes origin', () => {
    for (const reqHeaders of [
      { cookie: 'foo=1; arcward_telemetry=off' },
      { 'sec-gpc': '1' },
    ] as const) {
      const req = { url: '/', headers: reqHeaders } as IncomingMessage;
      expect(hasOptedOut(req)).toBe(true);
      const { res, headers } = mockResponse(200, { 'content-type': 'text/html' });
      applyDevSecurityHeaders(req, res, 'http://127.0.0.1:5173');
      expect(headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
      expect(headers.has('reporting-endpoints')).toBe(false);
      expect(headers.has('document-policy')).toBe(false);
      const cspRo = headers.get('content-security-policy-report-only') ?? '';
      expect(cspRo).not.toContain('report-to default');
      expect(cspRo).toContain(TRUSTED_TYPES_DIRECTIVES);
    }

    const req = { url: '/', headers: {} } as IncomingMessage;
    const { res, headers } = mockResponse(200, { 'content-type': 'text/html' });
    applyDevSecurityHeaders(req, res, 'http://evil"\r\nX-Inject: 1');
    expect(headers.get('reporting-endpoints')).toBe('default="http://evilX-Inject: 1/_/reports"');
  });

  it('keeps static subresources cookie-independent and public social assets cross-origin', () => {
    const assetReq = { url: '/assets/surfaces/manifest.json', headers: {} } as IncomingMessage;
    const asset = mockResponse(200, { 'content-type': 'application/json' });
    applyDevSecurityHeaders(assetReq, asset.res, 'http://127.0.0.1:5173');
    expect(asset.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(asset.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff');
    expect(asset.headers.has('vary')).toBe(false);
    expect(asset.headers.has('reporting-endpoints')).toBe(false);
    expect(asset.headers.has('permissions-policy')).toBe(false);
    expect(asset.headers.has('content-security-policy-report-only')).toBe(false);

    const swReq = { url: '/sw.js', headers: {} } as IncomingMessage;
    const sw = mockResponse(200, { 'content-type': 'application/javascript' });
    applyDevSecurityHeaders(swReq, sw.res, 'http://127.0.0.1:5173');
    expect(sw.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(sw.headers.has('vary')).toBe(false);
    expect(sw.headers.has('permissions-policy')).toBe(false);

    const ogReq = { url: '/og/home.jpg', headers: {} } as IncomingMessage;
    const og = mockResponse(200, { 'content-type': 'image/jpeg' });
    applyDevSecurityHeaders(ogReq, og.res, 'http://127.0.0.1:5173');
    expect(og.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(og.headers.has('vary')).toBe(false);
    expect(og.headers.has('permissions-policy')).toBe(false);
  });
});

describe('collectorProxy Vite plugin', () => {
  it('proxies collector HTTP routes to targetUrl and returns 503 cleanly when offline', async () => {
    const seenPaths: string[] = [];
    const upstream = createHttpServer((req, res) => {
      seenPaths.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, env: 'dev', path: req.url }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upAddr = upstream.address();
    if (!upAddr || typeof upAddr === 'string') throw new Error('no upstream port');

    const vite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [collectorProxy({ targetUrl: `http://127.0.0.1:${upAddr.port}` })],
    });
    const offlineVite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [collectorProxy({ lazyWorker: false })],
    });

    try {
      await vite.listen();
      await offlineVite.listen();
      const addr = vite.httpServer?.address();
      const offAddr = offlineVite.httpServer?.address();
      if (!addr || typeof addr === 'string' || !offAddr || typeof offAddr === 'string') {
        throw new Error('no vite port');
      }

      const healthRes = await fetch(`http://127.0.0.1:${addr.port}/_/health?probe=1`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true, env: 'dev', path: '/_/health?probe=1' });
      expect(seenPaths).toEqual(['/_/health?probe=1']);

      const offlineRes = await fetch(`http://127.0.0.1:${offAddr.port}/_/health`);
      expect(offlineRes.status).toBe(503);
      expect(await offlineRes.json()).toEqual({ error: 'collector unavailable' });

      // Cancelling a response mid-flight does not throw or leak upstream sockets (#5933).
      const abortRes = await fetch(`http://127.0.0.1:${addr.port}/_/health?probe=abort`);
      expect(abortRes.status).toBe(200);
      await abortRes.body?.cancel();
    } finally {
      await vite.close();
      await offlineVite.close();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('normalizes same-host Origin on HTTP and WebSocket upgrades while keeping foreign Origins rejected (#5996)', async () => {
    const seenHttp: Array<{ host?: string; origin?: string; xForwardedHost?: string }> = [];
    const seenWs: Array<{ host?: string; origin?: string }> = [];

    const upstream = createHttpServer((req, res) => {
      const origin = req.headers.origin;
      const host = req.headers.host;
      seenHttp.push({
        host,
        origin,
        xForwardedHost: req.headers['x-forwarded-host'] as string | undefined,
      });
      if (origin && host && origin !== `http://${host}`) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'forbidden_origin' }));
        return;
      }
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    upstream.on('upgrade', (req, socket) => {
      const origin = req.headers.origin;
      const host = req.headers.host;
      seenWs.push({ host, origin });
      if (origin && host && origin !== `http://${host}`) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
      );
      socket.end();
    });

    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upAddr = upstream.address();
    if (!upAddr || typeof upAddr === 'string') throw new Error('no upstream port');
    const upstreamOrigin = `http://127.0.0.1:${upAddr.port}`;

    const vite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [collectorProxy({ targetUrl: upstreamOrigin })],
    });

    const rawHttpPost = (
      port: number,
      reqHeaders: Record<string, string>,
    ): Promise<number | undefined> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          `http://127.0.0.1:${port}/_/w/ring-a/ops`,
          { method: 'POST', headers: reqHeaders },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          },
        );
        req.on('error', reject);
        req.end('{}');
      });

    const rawWsUpgrade = (
      port: number,
      hostHeader: string,
      originHeader: string,
    ): Promise<string> =>
      new Promise((resolve, reject) => {
        const sock = netConnect(port, '127.0.0.1', () => {
          sock.write(
            [
              'GET /_/w/ring-a/presence/ws HTTP/1.1',
              `Host: ${hostHeader}`,
              `Origin: ${originHeader}`,
              'Upgrade: websocket',
              'Connection: Upgrade',
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
              'Sec-WebSocket-Version: 13',
              '\r\n',
            ].join('\r\n'),
          );
        });
        let head = '';
        sock.on('data', (chunk) => {
          head += chunk.toString('utf8');
          if (head.includes('\r\n')) {
            sock.destroy();
            resolve(head.split('\r\n', 1)[0] ?? '');
          }
        });
        sock.on('error', reject);
      });

    try {
      await vite.listen();
      const addr = vite.httpServer?.address();
      if (!addr || typeof addr === 'string') throw new Error('no vite port');

      // Same-host Origin (`localhost:<port>`) matches proxy Host and is normalized to upstream origin.
      const okStatus = await rawHttpPost(addr.port, {
        host: `localhost:${addr.port}`,
        origin: `http://localhost:${addr.port}`,
        'content-type': 'application/json',
      });
      expect(okStatus).toBe(201);

      // Foreign Origins & mismatched ports/null MUST pass untouched so collector enforces 403.
      for (const badOrigin of [
        'https://evil.example',
        `http://localhost:${addr.port + 1}`,
        `https://localhost:${addr.port}`,
        'null',
      ]) {
        const denied = await rawHttpPost(addr.port, {
          host: `localhost:${addr.port}`,
          origin: badOrigin,
          'content-type': 'application/json',
        });
        expect(denied, `expected 403 for ${badOrigin}`).toBe(403);
      }

      expect(seenHttp[0]).toEqual({
        host: `127.0.0.1:${upAddr.port}`,
        origin: upstreamOrigin,
        xForwardedHost: `localhost:${addr.port}`,
      });
      expect(seenHttp[1]?.origin).toBe('https://evil.example');

      // WebSocket upgrades follow the identical rule.
      const wsOkLine = await rawWsUpgrade(
        addr.port,
        `localhost:${addr.port}`,
        `http://localhost:${addr.port}`,
      );
      expect(wsOkLine).toContain('101 Switching Protocols');

      const wsDeniedLine = await rawWsUpgrade(
        addr.port,
        `localhost:${addr.port}`,
        'https://evil.example',
      );
      expect(wsDeniedLine).toContain('403 Forbidden');
      expect(seenWs).toEqual([
        { host: `127.0.0.1:${upAddr.port}`, origin: upstreamOrigin },
        { host: `127.0.0.1:${upAddr.port}`, origin: 'https://evil.example' },
      ]);
    } finally {
      await vite.close();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('recovers from transient upstream socket resets on idempotent GET without retrying POST (#6962)', async () => {
    let attempts = 0;
    let resetNextSocket = true;
    const rawUpstream = createNetServer((socket) => {
      attempts += 1;
      socket.once('data', () => {
        if (resetNextSocket) {
          resetNextSocket = false;
          // Emit immediate RST / ECONNRESET before response headers.
          socket.resetAndDestroy();
          return;
        }
        const body = JSON.stringify({ ok: true, attempt: attempts });
        socket.end(
          [
            'HTTP/1.1 200 OK',
            'Content-Type: application/json; charset=utf-8',
            `Content-Length: ${Buffer.byteLength(body)}`,
            'Connection: close',
            '',
            body,
          ].join('\r\n'),
        );
      });
    });
    await new Promise<void>((resolve) => rawUpstream.listen(0, '127.0.0.1', resolve));
    const rawAddr = rawUpstream.address();
    if (!rawAddr || typeof rawAddr === 'string') throw new Error('no raw upstream port');

    const vite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [collectorProxy({ targetUrl: `http://127.0.0.1:${rawAddr.port}` })],
    });

    try {
      await vite.listen();
      const addr = vite.httpServer?.address();
      if (!addr || typeof addr === 'string') throw new Error('no vite port');

      // Idempotent GET retries once on transient pre-header ECONNRESET -> 200.
      const res = await fetch(`http://127.0.0.1:${addr.port}/_/health?probe=reset`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, attempt: 2 });
      expect(attempts).toBe(2);

      // Non-idempotent POST must NOT retry on socket reset -> returns 503 after 1 attempt.
      resetNextSocket = true;
      const postRes = await fetch(`http://127.0.0.1:${addr.port}/_/obs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(postRes.status).toBe(503);
      expect(await postRes.json()).toEqual({ error: 'collector unavailable' });
      expect(attempts).toBe(3);

      // Concurrent loopback GET burst avoids globalAgent keep-alive collisions -> all 200.
      const burst = await Promise.all(
        Array.from({ length: 24 }, (_, idx) =>
          fetch(`http://127.0.0.1:${addr.port}/_/health?burst=${idx}`).then((r) => r.status),
        ),
      );
      expect(burst).toEqual(Array.from({ length: 24 }, () => 200));
    } finally {
      await vite.close();
      await new Promise<void>((resolve) => rawUpstream.close(() => resolve()));
    }
  });

  it('bounds stalled lazy worker boots, exposes 503 diagnostics, retries cleanly, and avoids blocking close (#6942)', async () => {
    const upstream = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, env: 'dev' }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upAddr = upstream.address();
    if (!upAddr || typeof upAddr === 'string') throw new Error('no upstream port');

    let calls = 0;
    let disposedLateHung = 0;
    let resolveHung: ((value: { url: URL; dispose(): Promise<void> }) => void) | undefined;

    const retryVite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [
        collectorProxy({
          configPath: 'dummy-wrangler.jsonc',
          bootTimeoutMs: 40,
          disposeTimeoutMs: 40,
          startWorkerFn: async () => {
            calls += 1;
            if (calls === 1) {
              return await new Promise<{ url: URL; dispose(): Promise<void> }>((resolve) => {
                resolveHung = resolve;
              });
            }
            return {
              url: new URL(`http://127.0.0.1:${upAddr.port}`),
              async dispose() {},
            };
          },
        }),
      ],
    });

    try {
      await retryVite.listen();
      const addr = retryVite.httpServer?.address();
      if (!addr || typeof addr === 'string') throw new Error('no vite port');

      const first = await fetch(`http://127.0.0.1:${addr.port}/_/health`);
      expect(first.status).toBe(503);
      expect(await first.json()).toEqual({ error: 'collector unavailable' });
      expect(first.headers.get('x-arcward-collector-error')).toContain('collectorBoot');

      const second = await fetch(`http://127.0.0.1:${addr.port}/_/health`);
      expect(second.status).toBe(200);
      expect(await second.json()).toEqual({ ok: true, env: 'dev' });
      expect(calls).toBe(2);

      // Late resolution of timed-out attempt 1 must be disposed instead of leaking.
      resolveHung?.({
        url: new URL(`http://127.0.0.1:${upAddr.port}`),
        async dispose() {
          disposedLateHung += 1;
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(disposedLateHung).toBe(1);
    } finally {
      await retryVite.close();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }

    // Closing Vite while a lazy boot is still hung must complete within disposeTimeoutMs.
    let disposedOnClose = 0;
    let releaseCloseHang: ((value: { url: URL; dispose(): Promise<void> }) => void) | undefined;
    const closeVite = await createViteServer({
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true },
      plugins: [
        collectorProxy({
          configPath: 'dummy-wrangler.jsonc',
          bootTimeoutMs: 30_000,
          disposeTimeoutMs: 40,
          startWorkerFn: () =>
            new Promise<{ url: URL; dispose(): Promise<void> }>((resolve) => {
              releaseCloseHang = resolve;
            }),
        }),
      ],
    });
    await closeVite.listen();
    const closeAddr = closeVite.httpServer?.address();
    if (!closeAddr || typeof closeAddr === 'string') throw new Error('no close vite port');
    const pendingReq = fetch(`http://127.0.0.1:${closeAddr.port}/_/health`).catch(() => null);
    await new Promise((r) => setTimeout(r, 15));
    const closeStarted = Date.now();
    await closeVite.close();
    expect(Date.now() - closeStarted).toBeLessThan(1_000);
    await pendingReq;
    releaseCloseHang?.({
      url: new URL('http://127.0.0.1:1'),
      async dispose() {
        disposedOnClose += 1;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(disposedOnClose).toBe(1);
  });
});
