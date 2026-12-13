// Unit & live proxy tests for `apps/web/dev/collector-proxy.ts` (`#5695`, Design 73 §4.3).
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createViteServer } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  applyDevSecurityHeaders,
  collectorProxy,
  hasOptedOut,
  isCollectorRoute,
  isSpaRoute,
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

describe('applyDevSecurityHeaders & hasOptedOut', () => {
  it('emits full isolation, reporting, and CSP-Report-Only headers on HTML responses', () => {
    const req = { url: '/r/amber-hollow', headers: {} } as IncomingMessage;
    const { res, headers } = mockResponse(200, { 'content-type': 'text/html; charset=utf-8' });
    applyDevSecurityHeaders(req, res, 'http://127.0.0.1:5173');

    expect(headers.get('cross-origin-opener-policy')).toBe('same-origin; report-to="default"');
    expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp; report-to="default"');
    expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(headers.get('reporting-endpoints')).toBe('default="http://127.0.0.1:5173/_/reports"');
    expect(headers.get('document-policy')).toBe('include-js-call-stacks-in-crash-reports');
    expect(headers.get('permissions-policy')).toBe('compute-pressure=(self)');
    expect(headers.get('vary')).toBe('Cookie, Sec-GPC');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('content-security-policy-report-only')).toContain('report-to default');
    expect(headers.get('cache-control')).toBe('no-cache');
  });

  it('honors arcward_telemetry=off cookie and Sec-GPC: 1 opt-outs and sanitizes origin', () => {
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
      expect(headers.has('reporting-endpoints')).toBe(false);
      expect(headers.has('document-policy')).toBe(false);
      expect(headers.get('content-security-policy-report-only')).not.toContain('report-to default');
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

    const swReq = { url: '/sw.js', headers: {} } as IncomingMessage;
    const sw = mockResponse(200, { 'content-type': 'application/javascript' });
    applyDevSecurityHeaders(swReq, sw.res, 'http://127.0.0.1:5173');
    expect(sw.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(sw.headers.has('vary')).toBe(false);

    const ogReq = { url: '/og/home.jpg', headers: {} } as IncomingMessage;
    const og = mockResponse(200, { 'content-type': 'image/jpeg' });
    applyDevSecurityHeaders(ogReq, og.res, 'http://127.0.0.1:5173');
    expect(og.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(og.headers.has('vary')).toBe(false);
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
});
