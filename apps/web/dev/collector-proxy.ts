// Direct Vite dev middleware & HTTP/WebSocket proxy to `apps/collector` (`#5695`, Design 73 §4.3).
// Replaces `@cloudflare/vite-plugin`, severing `miniflare`/`workerd`/`sharp` from frontend builds
// and lazy-booting an ephemeral local Worker ONLY on the first collector-route request when no
// external `ARCWARD_COLLECTOR_URL` is configured.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, OutgoingHttpHeader, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPORTS_ENDPOINT } from '@arcward/core';
import type { Plugin } from 'vite';
import {
  headerValue,
  proxyHttpRequest,
  proxyWebSocketUpgrade,
  sendCollectorUnavailable,
} from './collector-proxy-http.ts';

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

export const TRUSTED_TYPES_DIRECTIVES = "require-trusted-types-for 'script'; trusted-types arcward";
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

const DEFAULT_VITEST_COLLECTOR_BOOT_TIMEOUT_MS = 60_000;
const DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS = 5_000;

export interface CollectorBootPhaseStats {
  readonly attempt: number;
  readonly wranglerImportMs: number;
  readonly startWorkerMs: number;
  readonly workerReadyMs: number;
  readonly workerUrlMs: number;
  readonly totalMs: number;
  readonly timedOutPhase?: string;
  readonly error?: string;
}

let lastCollectorBootStats: CollectorBootPhaseStats | null = null;

/** Returns the most recent local collector boot attempt phase breakdown, if any. */
export function getLastCollectorBootStats(): CollectorBootPhaseStats | null {
  return lastCollectorBootStats;
}

/** Formats collector boot phase timings into a concise single-line diagnostic string. */
export function formatCollectorBootStats(stats: CollectorBootPhaseStats | null): string {
  if (!stats) return 'none';
  const parts = [
    `attempt=${stats.attempt}`,
    `wranglerImport=${stats.wranglerImportMs}ms`,
    `startWorker=${stats.startWorkerMs}ms`,
    `workerReady=${stats.workerReadyMs}ms`,
    `workerUrl=${stats.workerUrlMs}ms`,
    `total=${stats.totalMs}ms`,
  ];
  if (stats.timedOutPhase) parts.push(`timedOut=${stats.timedOutPhase}`);
  if (stats.error) parts.push(`error=${stats.error}`);
  return parts.join(', ');
}

interface StartLocalCollectorWorkerOptions {
  readonly configPath: string;
  readonly persistState: false | { readonly path: string };
  readonly inspectorPort?: false;
  readonly bootTimeoutMs?: number;
  readonly disposeTimeoutMs?: number;
  readonly attempt?: number;
  readonly onBootStats?: (stats: CollectorBootPhaseStats) => void;
}

interface CollectorProxyOptions {
  readonly targetUrl?: string;
  readonly configPath?: string;
  readonly persistState?: false | { readonly path: string };
  readonly inspectorPort?: false;
  readonly isolationMode?: 'enforce' | 'report-only';
  readonly lazyWorker?: boolean;
  readonly bootTimeoutMs?: number;
  readonly disposeTimeoutMs?: number;
  readonly onBootStats?: (stats: CollectorBootPhaseStats) => void;
  readonly startWorkerFn?: (
    opts: StartLocalCollectorWorkerOptions,
  ) => Promise<LocalCollectorWorkerHandle>;
}

interface LocalCollectorWorkerHandle {
  readonly url: URL;
  readonly stats?: CollectorBootPhaseStats;
  dispose(): Promise<void>;
}

async function awaitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number | undefined,
  label: string,
): Promise<T> {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return await promise;
  }
  const boundedMs = Math.max(1, Math.floor(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Collector boot timed out at ${label} (${boundedMs}ms)`);
          err.name = 'TimeoutError';
          reject(err);
        }, boundedMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function disposeWithTimeout(
  target: { dispose(): Promise<void> } | null | undefined,
  timeoutMs = DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS,
): Promise<void> {
  if (!target) return;
  const boundedMs = Math.max(1, Math.floor(timeoutMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      target.dispose().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, boundedMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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
    TRUSTED_TYPES_DIRECTIVES,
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
    res.setHeader('Content-Security-Policy-Report-Only', buildDevCsp(optedOut));
    if (isOk && !res.getHeader('cache-control')) res.setHeader('Cache-Control', 'no-cache');
  }
}

/** Starts local `apps/collector` via wrangler `unstable_startWorker` with `ENV=dev` and temp assets. */
export async function startLocalCollectorWorker(
  opts: StartLocalCollectorWorkerOptions,
): Promise<LocalCollectorWorkerHandle> {
  // Wrangler's background metrics dispatcher ignores `res.body`, so proxy-closed HTTP responses in
  // test containers trigger `undici` `Parser3.finish` (`assert(!this.paused)`) mid-suite (#5933).
  if (process.env.VITEST || process.env.CI) {
    if (process.env.WRANGLER_SEND_METRICS === undefined) {
      process.env.WRANGLER_SEND_METRICS = 'false';
    }
    if (process.env.NO_UPDATE_NOTIFIER === undefined) {
      process.env.NO_UPDATE_NOTIFIER = '1';
    }
  }
  const startedAt = Date.now();
  const attempt = opts.attempt ?? 1;
  const bootTimeoutMs =
    opts.bootTimeoutMs !== undefined &&
    Number.isFinite(opts.bootTimeoutMs) &&
    opts.bootTimeoutMs > 0
      ? Math.floor(opts.bootTimeoutMs)
      : undefined;
  const disposeTimeoutMs = opts.disposeTimeoutMs ?? DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS;
  const deadline = bootTimeoutMs !== undefined ? startedAt + bootTimeoutMs : undefined;
  const remainingMs = (): number | undefined =>
    deadline === undefined ? undefined : Math.max(1, deadline - Date.now());

  let wranglerImportMs = 0;
  let startWorkerMs = 0;
  let workerReadyMs = 0;
  let workerUrlMs = 0;
  let currentPhase = 'import(wrangler)';

  const recordStats = (extra: { timedOutPhase?: string; error?: string } = {}) => {
    const stats: CollectorBootPhaseStats = {
      attempt,
      wranglerImportMs,
      startWorkerMs,
      workerReadyMs,
      workerUrlMs,
      totalMs: Math.max(0, Date.now() - startedAt),
      ...(extra.timedOutPhase ? { timedOutPhase: extra.timedOutPhase } : {}),
      ...(extra.error ? { error: extra.error } : {}),
    };
    lastCollectorBootStats = stats;
    opts.onBootStats?.(stats);
    return stats;
  };

  let tempAssets = '';
  let worker: Awaited<ReturnType<typeof import('wrangler').unstable_startWorker>> | undefined;
  let workerStartPromise:
    | Promise<Awaited<ReturnType<typeof import('wrangler').unstable_startWorker>>>
    | undefined;
  let timedOut = false;

  try {
    const importStartedAt = Date.now();
    const { unstable_startWorker } = await awaitWithTimeout(
      import('wrangler'),
      remainingMs(),
      'import(wrangler)',
    );
    wranglerImportMs = Math.max(0, Date.now() - importStartedAt);

    tempAssets = mkdtempSync(join(tmpdir(), 'arcward-dev-collector-assets-'));
    writeFileSync(join(tempAssets, 'index.html'), '<!doctype html><title>arcward-dev</title>');

    currentPhase = 'unstable_startWorker';
    const startStartedAt = Date.now();
    workerStartPromise = unstable_startWorker({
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
    worker = await awaitWithTimeout(workerStartPromise, remainingMs(), 'unstable_startWorker');
    startWorkerMs = Math.max(0, Date.now() - startStartedAt);

    currentPhase = 'worker.ready';
    const readyStartedAt = Date.now();
    await awaitWithTimeout(worker.ready, remainingMs(), 'worker.ready');
    workerReadyMs = Math.max(0, Date.now() - readyStartedAt);

    currentPhase = 'worker.url';
    const urlStartedAt = Date.now();
    const url = await awaitWithTimeout(worker.url, remainingMs(), 'worker.url');
    workerUrlMs = Math.max(0, Date.now() - urlStartedAt);

    const stats = recordStats();
    const activeWorker = worker;
    const assetsDir = tempAssets;
    return {
      url,
      stats,
      async dispose() {
        try {
          await disposeWithTimeout(activeWorker, disposeTimeoutMs);
        } finally {
          rmSync(assetsDir, { recursive: true, force: true });
        }
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    timedOut = err instanceof Error && err.name === 'TimeoutError';
    if (currentPhase === 'import(wrangler)' && wranglerImportMs === 0) {
      wranglerImportMs = Math.max(0, Date.now() - startedAt);
    } else if (currentPhase === 'unstable_startWorker' && startWorkerMs === 0) {
      startWorkerMs = Math.max(0, Date.now() - startedAt - wranglerImportMs);
    } else if (currentPhase === 'worker.ready' && workerReadyMs === 0) {
      workerReadyMs = Math.max(0, Date.now() - startedAt - wranglerImportMs - startWorkerMs);
    }
    const stats = recordStats({
      ...(timedOut ? { timedOutPhase: currentPhase } : {}),
      error: message,
    });
    if (worker) {
      await disposeWithTimeout(worker, disposeTimeoutMs);
    } else if (workerStartPromise && timedOut) {
      const staleAssets = tempAssets;
      void workerStartPromise
        .then((lateWorker) => disposeWithTimeout(lateWorker, disposeTimeoutMs))
        .catch(() => {})
        .finally(() => {
          if (staleAssets) rmSync(staleAssets, { recursive: true, force: true });
        });
    }
    if (tempAssets && !(workerStartPromise && timedOut && !worker)) {
      rmSync(tempAssets, { recursive: true, force: true });
    }
    const wrapped = new Error(`${message} [${formatCollectorBootStats(stats)}]`, { cause: err });
    if (err instanceof Error && err.name) wrapped.name = err.name;
    throw wrapped;
  }
}

/** Vite dev plugin applying dev isolation/reporting headers, SPA rewrites, and collector proxy. */
export function collectorProxy(options: CollectorProxyOptions = {}): Plugin {
  let lazyHandle: LocalCollectorWorkerHandle | null = null;
  let lazyBoot: Promise<URL | null> | null = null;
  let cleanupPromise: Promise<void> | null = null;
  let disposed = false;
  let bootAttempt = 0;
  let lastBootError: string | null = null;
  const bootTimeoutMs =
    options.bootTimeoutMs !== undefined
      ? options.bootTimeoutMs > 0
        ? options.bootTimeoutMs
        : undefined
      : process.env.VITEST
        ? DEFAULT_VITEST_COLLECTOR_BOOT_TIMEOUT_MS
        : undefined;
  const disposeTimeoutMs = options.disposeTimeoutMs ?? DEFAULT_COLLECTOR_DISPOSE_TIMEOUT_MS;
  const startWorkerFn = options.startWorkerFn ?? startLocalCollectorWorker;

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
      const attempt = ++bootAttempt;
      const bootCall = startWorkerFn({
        configPath: options.configPath,
        persistState: options.persistState ?? false,
        inspectorPort: options.inspectorPort,
        bootTimeoutMs,
        disposeTimeoutMs,
        attempt,
        onBootStats: options.onBootStats,
      });
      // Ensure a timed-out custom `startWorkerFn` cannot leak an orphaned handle if it settles later.
      const boundedBoot = awaitWithTimeout(bootCall, bootTimeoutMs, 'collectorBoot');
      lazyBoot = boundedBoot
        .then((handle) => {
          if (disposed) {
            void disposeWithTimeout(handle, disposeTimeoutMs);
            return null;
          }
          lazyHandle = handle;
          lastBootError = null;
          if (handle.stats) lastCollectorBootStats = handle.stats;
          return handle.url;
        })
        .catch((err) => {
          void bootCall
            .then((lateHandle) => {
              if (lateHandle !== lazyHandle) {
                return disposeWithTimeout(lateHandle, disposeTimeoutMs);
              }
              return undefined;
            })
            .catch(() => {});
          lazyBoot = null;
          lastBootError = err instanceof Error ? err.message : String(err);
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
        await disposeWithTimeout(handle, disposeTimeoutMs);
        return;
      }
      if (boot) {
        await awaitWithTimeout(
          boot.catch(() => null),
          disposeTimeoutMs,
          'collectorCleanup',
        ).catch(() => null);
      }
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
              target
                ? proxyHttpRequest(req, res, target)
                : sendCollectorUnavailable(res, lastBootError ?? undefined),
            )
            .catch((err) =>
              sendCollectorUnavailable(
                res,
                err instanceof Error ? err.message : (lastBootError ?? String(err)),
              ),
            );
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
