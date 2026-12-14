// Direct Vite dev middleware & HTTP/WebSocket proxy to `apps/collector` (`#5695`, Design 73 §4.3).
// Replaces `@cloudflare/vite-plugin`, severing `miniflare`/`workerd`/`sharp` from frontend builds
// and lazy-booting an ephemeral local Worker ONLY on the first collector-route request when no
// external `ARCWARD_COLLECTOR_URL` is configured.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeader,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { REPORTS_ENDPOINT } from '@arcward/core';
import type { Plugin } from 'vite';

const TELEMETRY_COOKIE = 'arcward_telemetry';
export const SPECULATION_RULES = "'sha256-UwZZXLHG1gzOSFdALWdS26nrDNUdQir8ao/sD5ofKHc='";

// Kept byte-for-byte identical to `apps/collector/src/headers.ts` (enforced by `collector-proxy.test.ts`
// because `@arcward/web` and `@arcward/collector` are sibling Layer-7 packages).
export const GRANTED_FEATURES: readonly string[] = [
  'accelerometer',
  'autoplay',
  'clipboard-write',
  'compute-pressure',
  'cross-origin-isolated',
  'fullscreen',
  'gamepad',
  'gyroscope',
  'keyboard-map',
  'language-detector',
  'language-model',
  'microphone',
  'midi',
  'on-device-speech-recognition',
  'picture-in-picture',
  'screen-wake-lock',
  'speaker-selection',
  'summarizer',
  'translator',
];

export const DENIED_FEATURES: readonly string[] = [
  'browsing-topics',
  'camera',
  'captured-surface-control',
  'clipboard-read',
  'digital-credentials-create',
  'digital-credentials-get',
  'display-capture',
  'encrypted-media',
  'geolocation',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'interest-cohort',
  'local-fonts',
  'local-network-access',
  'magnetometer',
  'otp-credentials',
  'payment',
  'private-state-token-issuance',
  'private-state-token-redemption',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'serial',
  'storage-access',
  'usb',
  'window-management',
  'xr-spatial-tracking',
];

export const PERMISSIONS_POLICY = [
  ...GRANTED_FEATURES.map((f) => `${f}=(self)`),
  ...DENIED_FEATURES.map((f) => `${f}=()`),
].join(', ');

export const TRUSTED_TYPES_REPORT_ONLY =
  "require-trusted-types-for 'script'; trusted-types arcward default; report-to default";
const STATIC_EXACT_PATHS = new Set(['/icon.svg', '/manifest.webmanifest', '/sw.js']);
const PUBLIC_PNG_ICONS = new Set([
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/favicon-32.png',
]);
const COLLECTOR_PREFIX_RE = /^\/(?:_|admin|mcp|api)(?:\/|$)/;
const COLLECTOR_SUBPATH_RE =
  /^\/(?:r\/[^/]+\/(?:fires|repairs)|day\/[^/]+\/(?:atlas|survey|postcard))(?:\/|$)/;
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

interface CollectorProxyOptions {
  readonly targetUrl?: string;
  readonly configPath?: string;
  readonly persistState?: false | { readonly path: string };
  readonly inspectorPort?: false;
  readonly isolationMode?: 'enforce' | 'report-only';
  readonly lazyWorker?: boolean;
}

interface LocalCollectorWorkerHandle {
  readonly url: URL;
  dispose(): Promise<void>;
}

/** True when `pathname` belongs to the collector Worker API/WS layer rather than Vite dev assets. */
export function isCollectorRoute(pathname: string): boolean {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return false;
  return (
    pathname === '/health' ||
    pathname === '/csp-report' ||
    COLLECTOR_PREFIX_RE.test(pathname) ||
    COLLECTOR_SUBPATH_RE.test(pathname)
  );
}

/** True when `pathname` is a game SPA route (`/r/*`, `/w/*`, `/day`, `/day/*`) not handled by collector. */
export function isSpaRoute(pathname: string): boolean {
  if (typeof pathname !== 'string' || isCollectorRoute(pathname)) return false;
  return (
    pathname.startsWith('/r/') ||
    pathname.startsWith('/w/') ||
    pathname === '/day' ||
    pathname.startsWith('/day/')
  );
}

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v.join('; ') : v;
}

/** True when the request opts out of telemetry via `arcward_telemetry=off` cookie or `Sec-GPC: 1`. */
export function hasOptedOut(req: Pick<IncomingMessage, 'headers'>): boolean {
  if (!req?.headers) return false;
  if (headerValue(req.headers, 'sec-gpc')?.trim() === '1') return true;
  const cookie = headerValue(req.headers, 'cookie');
  if (!cookie) return false;
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (
      eq >= 0 &&
      part.slice(0, eq).trim() === TELEMETRY_COOKIE &&
      part
        .slice(eq + 1)
        .trim()
        .toLowerCase() === 'off'
    ) {
      return true;
    }
  }
  return false;
}

function sanitizeHeaderOrigin(origin: string): string {
  let out = '';
  for (let i = 0; i < origin.length; i++) {
    const c = origin.charCodeAt(i);
    if (c >= 0x20 && c !== 0x7f && c !== 0x22) out += origin[i] as string;
  }
  return out;
}

function appendTokenHeader(res: ServerResponse, name: string, value: string): void {
  const cur = res.getHeader(name);
  const existing = Array.isArray(cur) ? cur.join(', ') : cur !== undefined ? String(cur) : '';
  if (!existing) {
    res.setHeader(name, value);
    return;
  }
  const have = new Set(existing.split(',').map((s) => s.trim().toLowerCase()));
  const add = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !have.has(s.toLowerCase()));
  if (add.length > 0) res.setHeader(name, `${existing}, ${add.join(', ')}`);
}

function appendPermissionsPolicy(res: ServerResponse, value: string): void {
  const cur = res.getHeader('Permissions-Policy');
  const existing = Array.isArray(cur) ? cur.join(', ') : cur !== undefined ? String(cur) : '';
  if (!existing) {
    res.setHeader('Permissions-Policy', value);
    return;
  }
  const have = new Set<string>();
  for (const part of existing.split(',')) {
    const eq = part.indexOf('=');
    const key = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase();
    if (key) have.add(key);
  }
  const add: string[] = [];
  for (const part of value.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const key = (eq >= 0 ? trimmed.slice(0, eq) : trimmed).trim().toLowerCase();
    if (key && !have.has(key)) {
      have.add(key);
      add.push(trimmed);
    }
  }
  if (add.length > 0) res.setHeader('Permissions-Policy', `${existing}, ${add.join(', ')}`);
}

function buildDevCsp(optedOut: boolean): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${SPECULATION_RULES}`,
    "worker-src 'self'",
    "connect-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ];
  if (!optedOut) directives.push('report-to default');
  return directives.join('; ');
}

/** Applies production-parity dev COOP/COEP/CORP/Reporting-Endpoints/Permissions-Policy/CSP-Report-Only headers. */
export function applyDevSecurityHeaders(
  req: Pick<IncomingMessage, 'headers' | 'url'>,
  res: ServerResponse,
  origin: string,
  opts: { readonly pathname?: string; readonly isolationMode?: 'enforce' | 'report-only' } = {},
): void {
  const pathname = opts.pathname ?? (req.url ?? '/').split('?', 1)[0] ?? '/';
  const ctRaw = res.getHeader('content-type');
  const ct = (Array.isArray(ctRaw) ? ctRaw.join(';') : String(ctRaw ?? '')).toLowerCase();
  const isHtml = ct.startsWith('text/html');
  const status = res.statusCode || 200;
  const isOk = (status >= 200 && status < 300) || status === 304;
  const suffix = opts.isolationMode === 'report-only' ? '-Report-Only' : '';
  const isSocial =
    PUBLIC_PNG_ICONS.has(pathname) ||
    (pathname.startsWith('/og/') && !pathname.includes('..') && !pathname.includes('\\'));

  if (isSocial && isOk && !isHtml) {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return;
  }
  if ((pathname.startsWith('/assets/') || STATIC_EXACT_PATHS.has(pathname)) && isOk && !isHtml) {
    res.setHeader(`Cross-Origin-Embedder-Policy${suffix}`, 'require-corp');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return;
  }

  const optedOut = hasOptedOut(req);
  const reportTo = optedOut ? '' : '; report-to="default"';
  res.setHeader(`Cross-Origin-Opener-Policy${suffix}`, `same-origin${reportTo}`);
  res.setHeader(`Cross-Origin-Embedder-Policy${suffix}`, `require-corp${reportTo}`);
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  appendTokenHeader(res, 'Vary', 'Cookie, Sec-GPC');
  appendPermissionsPolicy(res, PERMISSIONS_POLICY);
  if (!optedOut) {
    res.setHeader(
      'Reporting-Endpoints',
      `default="${sanitizeHeaderOrigin(origin)}${REPORTS_ENDPOINT}"`,
    );
    res.setHeader('Document-Policy', 'include-js-call-stacks-in-crash-reports');
  }
  if (isHtml) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy-Report-Only',
      optedOut ? buildDevCsp(true) : [buildDevCsp(false), TRUSTED_TYPES_REPORT_ONLY],
    );
    if (isOk && !res.getHeader('cache-control')) res.setHeader('Cache-Control', 'no-cache');
  }
}

/** Starts local `apps/collector` via wrangler `unstable_startWorker` with `ENV=dev` and temp assets. */
export async function startLocalCollectorWorker(opts: {
  readonly configPath: string;
  readonly persistState: false | { readonly path: string };
  readonly inspectorPort?: false;
}): Promise<LocalCollectorWorkerHandle> {
  // Wrangler's background metrics dispatcher ignores `res.body`, so proxy-closed HTTP responses in
  // test containers trigger `undici` `Parser3.finish` (`assert(!this.paused)`) mid-suite (#5933).
  if ((process.env.VITEST || process.env.CI) && process.env.WRANGLER_SEND_METRICS === undefined) {
    process.env.WRANGLER_SEND_METRICS = 'false';
  }
  const { unstable_startWorker } = await import('wrangler');
  const tempAssets = mkdtempSync(join(tmpdir(), 'arcward-dev-collector-assets-'));
  writeFileSync(join(tempAssets, 'index.html'), '<!doctype html><title>arcward-dev</title>');
  try {
    const worker = await unstable_startWorker({
      config: opts.configPath,
      assets: tempAssets,
      bindings: { ENV: { type: 'plain_text', value: 'dev' } },
      dev: {
        persist: opts.persistState === false ? false : opts.persistState.path,
        server: { hostname: '127.0.0.1', port: 0 },
        inspector: opts.inspectorPort === false ? false : undefined,
        logLevel: 'error',
        watch: false,
      },
    });
    await worker.ready.catch(async (err) => {
      await worker.dispose().catch(() => {});
      throw err;
    });
    return {
      url: await worker.url,
      async dispose() {
        try {
          await worker.dispose();
        } finally {
          rmSync(tempAssets, { recursive: true, force: true });
        }
      },
    };
  } catch (err) {
    rmSync(tempAssets, { recursive: true, force: true });
    throw err;
  }
}

function sendCollectorUnavailable(res: ServerResponse): void {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  res.statusCode = 503;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: 'collector unavailable' }));
}

function rewriteProxiedOrigin(
  req: Pick<IncomingMessage, 'headers'> & { readonly socket?: unknown },
  target: URL,
): string | null {
  const rawOrigin = headerValue(req.headers, 'origin')?.trim();
  const incomingHost = headerValue(req.headers, 'host')?.trim();
  if (!rawOrigin || !incomingHost) return null;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin);
  } catch {
    return null;
  }
  const forwardedProto = headerValue(req.headers, 'x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  const isTls = Boolean(
    req.socket &&
      typeof req.socket === 'object' &&
      (req.socket as { encrypted?: unknown }).encrypted === true,
  );
  const expectedProto =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? `${forwardedProto}:`
      : isTls
        ? 'https:'
        : 'http:';
  if (
    parsedOrigin.protocol !== expectedProto ||
    parsedOrigin.host.toLowerCase() !== incomingHost.toLowerCase()
  ) {
    return null;
  }
  return target.origin;
}

function proxyHttpRequest(req: IncomingMessage, res: ServerResponse, target: URL): void {
  const upstreamUrl = new URL(req.url ?? '/', target);
  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined && !HOP_BY_HOP.has(k.toLowerCase())) headers[k] = v;
  }
  headers.host = upstreamUrl.host;
  if (req.headers.host) headers['x-forwarded-host'] = req.headers.host;
  const proxiedOrigin = rewriteProxiedOrigin(req, upstreamUrl);
  if (proxiedOrigin !== null) headers.origin = proxiedOrigin;

  const requester = upstreamUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstreamReq = requester(upstreamUrl, { method: req.method, headers }, (upstreamRes) => {
    if (res.destroyed || res.writableEnded) {
      upstreamRes.resume();
      return;
    }
    res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });
  res.once('close', () => {
    if (!res.writableFinished) upstreamReq.destroy();
  });
  upstreamReq.on('error', () => sendCollectorUnavailable(res));
  req.pipe(upstreamReq);
}

function proxyWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: URL,
): void {
  const port = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;
  const proxiedOrigin = rewriteProxiedOrigin(req, target);
  const upstream: Socket = netConnect(port, target.hostname, () => {
    const rawHeaders: string[] = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i] ?? '';
      const v = req.rawHeaders[i + 1] ?? '';
      const lower = k.toLowerCase();
      if (lower === 'host') {
        rawHeaders.push(`Host: ${target.host}`);
      } else if (lower === 'origin' && proxiedOrigin !== null) {
        rawHeaders.push(`Origin: ${proxiedOrigin}`);
      } else {
        rawHeaders.push(`${k}: ${v}`);
      }
    }
    upstream.write(`${rawHeaders.join('\r\n')}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

/** Vite dev plugin applying dev isolation/reporting headers, SPA rewrites, and collector proxy. */
export function collectorProxy(options: CollectorProxyOptions = {}): Plugin {
  let lazyHandle: LocalCollectorWorkerHandle | null = null;
  let lazyBoot: Promise<URL | null> | null = null;
  let cleanupPromise: Promise<void> | null = null;
  let disposed = false;

  const resolveUpstream = async (): Promise<URL | null> => {
    const configured = (options.targetUrl ?? process.env.ARCWARD_COLLECTOR_URL ?? '').trim();
    if (configured) {
      const parsed = new URL(configured);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(
          `collectorProxy targetUrl must use http: or https:, got ${parsed.protocol}`,
        );
      }
      return parsed;
    }
    if (options.lazyWorker === false || !options.configPath || disposed) return null;
    if (lazyHandle) return lazyHandle.url;
    if (!lazyBoot) {
      lazyBoot = startLocalCollectorWorker({
        configPath: options.configPath,
        persistState: options.persistState ?? false,
        inspectorPort: options.inspectorPort,
      })
        .then((handle) => {
          if (disposed) {
            void handle.dispose().catch(() => {});
            return null;
          }
          lazyHandle = handle;
          return handle.url;
        })
        .catch((err) => {
          lazyBoot = null;
          throw err;
        });
    }
    return lazyBoot;
  };

  const cleanup = (): Promise<void> => {
    disposed = true;
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      const handle = lazyHandle;
      const boot = lazyBoot;
      lazyHandle = null;
      lazyBoot = null;
      if (handle) {
        await handle.dispose().catch(() => {});
        return;
      }
      if (boot) await boot.catch(() => null);
    })();
    return cleanupPromise;
  };

  return {
    name: 'arcward-collector-proxy',
    configureServer(server) {
      server.httpServer?.once('close', () => void cleanup());
      server.httpServer?.on('upgrade', (req, socket, head) => {
        if (!isCollectorRoute((req.url ?? '/').split('?', 1)[0] ?? '/')) return;
        void resolveUpstream()
          .then((target) =>
            target ? proxyWebSocketUpgrade(req, socket, head, target) : socket.destroy(),
          )
          .catch(() => socket.destroy());
      });

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '/';
        const qIdx = rawUrl.indexOf('?');
        const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const search = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

        if (isCollectorRoute(pathname)) {
          void resolveUpstream()
            .then((target) =>
              target ? proxyHttpRequest(req, res, target) : sendCollectorUnavailable(res),
            )
            .catch(() => sendCollectorUnavailable(res));
          return;
        }

        let applied = false;
        const host = headerValue(req.headers, 'host')?.trim() || '127.0.0.1';
        const proto = headerValue(req.headers, 'x-forwarded-proto')?.split(',')[0]?.trim();
        const origin = `${proto === 'https' ? 'https' : 'http'}://${host}`;
        const origWriteHead = res.writeHead.bind(res);
        res.writeHead = ((...args: unknown[]) => {
          if (!applied) {
            applied = true;
            if (typeof args[0] === 'number') res.statusCode = args[0];
            const msg = typeof args[1] === 'string' ? args[1] : undefined;
            const hdrs = typeof args[1] === 'object' ? args[1] : args[2];
            if (hdrs && typeof hdrs === 'object' && !Array.isArray(hdrs)) {
              for (const [k, v] of Object.entries(
                hdrs as Record<string, OutgoingHttpHeader | undefined>,
              )) {
                if (v !== undefined) res.setHeader(k, v);
              }
              applyDevSecurityHeaders(req, res, origin, {
                pathname,
                isolationMode: options.isolationMode,
              });
              return msg !== undefined
                ? origWriteHead(res.statusCode, msg)
                : origWriteHead(res.statusCode);
            }
            applyDevSecurityHeaders(req, res, origin, {
              pathname,
              isolationMode: options.isolationMode,
            });
          }
          return (origWriteHead as (...a: unknown[]) => ServerResponse)(...args);
        }) as typeof res.writeHead;

        if (isSpaRoute(pathname) && (req.method === 'GET' || req.method === 'HEAD')) {
          req.url = `/index.html${search}`;
        }
        next();
      });
    },
    async closeBundle() {
      await cleanup();
    },
  };
}
