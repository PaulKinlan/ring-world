// Test harness: runs the real Worker in the local Workers runtime (wrangler's
// unstable_startWorker), with the real wrangler.jsonc, a temporary assets folder and a
// fresh local D1 database migrated through Wrangler's local D1 binding.
// Tests read the database the way `pnpm logs` will: straight from the SQLite file.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';
import {
  createAsyncSerializer,
  ensureMigratedD1Template,
  isAttemptTimeoutError,
  isTransientLoopbackConnectError,
  type RetryOptions,
  registerEphemeralTempDir,
  runWithTransientRetry,
} from './d1-template.ts';
import { D1_TEMPLATE_ROOT_ENV } from './global-setup.ts';
import { applyLocalD1Migrations } from './local-migrations.ts';

const serializeWorkerStart = createAsyncSerializer();
const here = dirname(fileURLToPath(import.meta.url));
export const packageDir = join(here, '..', '..');
const config = join(packageDir, 'wrangler.jsonc');

export const INDEX_HTML =
  '<!doctype html><head><title>arcward test index</title><link rel="modulepreload" crossorigin href="/assets/main-Ab12Cd34.js"></head><body></body>';

export interface TestWorker {
  readonly url: URL;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Runs a read-only query against the local D1 file. */
  query<T = Record<string, unknown>>(sql: string, ...params: (string | number)[]): T[];
  dispose(): Promise<void>;
}

export async function startTestWorker(
  vars: Record<string, string | undefined> = {},
): Promise<TestWorker> {
  const root = mkdtempSync(join(tmpdir(), 'arcward-collector-'));
  const cleanupRoot = registerEphemeralTempDir(root);
  let worker: Awaited<ReturnType<typeof unstable_startWorker>> | undefined;
  const started = performance.now();
  let phase = 'assets';
  const progress = setInterval(() => {
    console.warn(
      `[collector] Worker startup: ${phase} after ${Math.round(performance.now() - started)}ms`,
    );
  }, 30_000);
  progress.unref();
  try {
    const assets = join(root, 'dist');
    const state = join(root, 'state');
    mkdirSync(assets);
    writeFileSync(join(assets, 'index.html'), INDEX_HTML);
    writeFileSync(join(assets, 'app.js'), 'console.log("app");');
    writeFileSync(join(assets, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    writeFileSync(join(assets, 'manifest.webmanifest'), '{"name":"Arcward"}');
    const stubPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    for (const iconName of [
      'apple-touch-icon.png',
      'icon-192.png',
      'icon-512.png',
      'favicon-32.png',
    ]) {
      writeFileSync(join(assets, iconName), stubPng);
    }
    mkdirSync(join(assets, 'og'), { recursive: true });
    const stubJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    writeFileSync(join(assets, 'og', 'home.jpg'), stubJpg);
    writeFileSync(join(assets, 'og', 'world-island-three-banded.jpg'), stubJpg);
    writeFileSync(join(assets, 'sw.js'), 'self.addEventListener("install", () => {});');
    mkdirSync(join(assets, 'assets'), { recursive: true });
    writeFileSync(join(assets, 'assets', 'main-Ab12Cd34.js'), 'export const boot = 1;');
    writeFileSync(join(assets, 'assets', 'style-Ef56_Gh8.css'), 'body{margin:0}');
    mkdirSync(join(assets, 'assets', 'surfaces', '1k', 'bc'), { recursive: true });
    writeFileSync(join(assets, 'assets', 'surfaces', 'manifest.json'), '{"version":1}');
    writeFileSync(
      join(assets, 'assets', 'surfaces', '1k', 'bc', 'rock-layered.normal.ktx2'),
      new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]),
    );
    mkdirSync(join(assets, 'assets', 'models', 'ruins'), { recursive: true });
    writeFileSync(join(assets, 'assets', 'models', 'manifest.json'), '{"version":1,"models":[]}');
    writeFileSync(
      join(assets, 'assets', 'models', 'ruins', 'plinth-1.deadbeef.glb'),
      new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]),
    );
    writeFileSync(join(assets, 'assets', 'models', 'README.md'), '# models');

    const deployBuild = (await import(
      new URL('../../scripts/build-for-deploy.mjs', import.meta.url).href
    )) as {
      writeEarlyHintsManifest: (dir: string) => { links: readonly unknown[] };
      writeStaticHeadersFile: (dir: string, opts?: { isolationMode?: string }) => string;
    };
    deployBuild.writeEarlyHintsManifest(assets);
    deployBuild.writeStaticHeadersFile(assets, {
      isolationMode: vars.ISOLATION_MODE === 'report-only' ? 'report-only' : 'enforce',
    });

    phase = 'D1 template migration or lock wait';
    const templateRoot = process.env[D1_TEMPLATE_ROOT_ENV];
    if (templateRoot && existsSync(templateRoot)) {
      const templateState = await ensureMigratedD1Template(templateRoot, applyLocalD1Migrations);
      cpSync(templateState, state, { recursive: true });
    } else {
      await runWithTransientRetry(() => {
        rmSync(state, { recursive: true, force: true });
        return applyLocalD1Migrations(state);
      });
    }

    // wrangler.jsonc's top level is production (ENV=prod); tests run as local dev unless
    // they say otherwise, the way `pnpm dev:fixture` does.
    const bindings: Record<string, { type: 'plain_text'; value: string }> = {};
    for (const [k, v] of Object.entries({ ENV: 'dev', ...vars })) {
      if (v !== undefined) bindings[k] = { type: 'plain_text', value: v };
    }
    phase = 'Worker start queue';
    worker = await serializeWorkerStart(() =>
      runWithTransientRetry(async () => {
        phase = 'unstable_startWorker';
        const candidate = await unstable_startWorker({
          config,
          assets,
          bindings,
          dev: {
            persist: state,
            server: { hostname: '127.0.0.1', port: 0 },
            inspector: false,
            logLevel: 'error',
            watch: false,
          },
        });
        try {
          phase = 'worker.ready';
          await awaitWithTimeout(candidate.ready, 25_000, 'worker.ready');
          phase = 'worker.url';
          const url = await candidate.url;
          phase = 'loopback TCP';
          await waitForLoopbackTcp(url);
          phase = 'Worker and D1 health';
          await checkWorkerHealth(url);
          return candidate;
        } catch (err) {
          await disposeWithTimeout(candidate, 5_000);
          throw err;
        }
      }),
    );
    const base = await worker.url;

    const dbDir = join(state, 'v3', 'd1', 'miniflare-D1DatabaseObject');
    const file = readdirSync(dbDir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
    if (!file) throw new Error(`no D1 file in ${dbDir}`);
    const db = new DatabaseSync(join(dbDir, file), { readOnly: true });
    const activeWorker = worker;

    return {
      url: base,
      fetch: (path, init) => fetchWithLoopbackRetry(new URL(path, base), init),
      query: <T>(sql: string, ...params: (string | number)[]) =>
        db.prepare(sql).all(...params) as T[],
      async dispose() {
        try {
          db.close();
          await disposeWithTimeout(activeWorker, 10_000);
        } finally {
          cleanupRoot();
        }
      },
    };
  } catch (err) {
    if (worker) await disposeWithTimeout(worker, 5_000);
    cleanupRoot();
    throw err;
  } finally {
    clearInterval(progress);
  }
}

// Wrangler can accept TCP connections before workerd can serve a request.
// Probe once per candidate so startup can recycle a stalled runtime before
// the suite sends a non-replayable POST (#7414).
export async function checkWorkerHealth(base: URL, fetchFn: typeof fetch = fetch): Promise<void> {
  const response = await fetchFn(new URL('/_/health?db=1', base), {
    method: 'HEAD',
    redirect: 'manual',
    headers: { connection: 'close' },
    signal: AbortSignal.timeout(10_000),
  }).catch((cause: unknown) => {
    if (!isAttemptTimeoutError(cause)) throw cause;
    throw new Error('ETIMEDOUT waiting for Worker and D1 health after 10000ms', { cause });
  });
  if (!response.ok) throw new Error(`Worker and D1 health returned HTTP ${response.status}`);
}

async function awaitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`connect ETIMEDOUT ${label} (${timeoutMs}ms)`);
          err.name = 'TimeoutError';
          reject(err);
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function disposeWithTimeout(
  target: { dispose(): Promise<void> },
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      target.dispose().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function probeLoopbackTcp(host: string, port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const finish = (err?: Error) => {
      socket.removeAllListeners();
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => {
      const err = new Error(`connect ETIMEDOUT ${host}:${port}`) as NodeJS.ErrnoException;
      err.code = 'ETIMEDOUT';
      finish(err);
    });
    socket.once('connect', () => finish());
    socket.once('error', (err) => finish(err));
  });
}

/** Confirms a loopback TCP listener accepts connections before `startTestWorker` resolves. */
export async function waitForLoopbackTcp(
  base: URL,
  timeoutMs = 5_000,
  retryOpts?: RetryOptions,
): Promise<void> {
  const port = Number(base.port || (base.protocol === 'https:' ? 443 : 80));
  const host = base.hostname || '127.0.0.1';
  await runWithTransientRetry(() => probeLoopbackTcp(host, port, timeoutMs), {
    maxAttempts: 4,
    baseDelayMs: 150,
    shouldRetry: isTransientLoopbackConnectError,
    ...retryOpts,
  });
}

/**
 * Retries `fetch` on pre-connection loopback errors (`ETIMEDOUT`/`ECONNREFUSED`) for all methods,
 * plus bounded per-attempt timeouts strictly for idempotent `GET`/`HEAD` requests. Uses
 * `Connection: close` by default so pooled keep-alive sockets do not stall `dispose()`.
 */
export function fetchWithLoopbackRetry(
  target: URL,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch,
  retryOpts?: RetryOptions & { readonly attemptTimeoutMs?: number },
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('connection') && !headers.has('upgrade')) {
    headers.set('connection', 'close');
  }
  const method = (init?.method ?? 'GET').toUpperCase();
  const isIdempotent = method === 'GET' || method === 'HEAD';
  const attemptTimeoutMs = retryOpts?.attemptTimeoutMs ?? 20_000;
  const callerSignal = init?.signal;

  const buildAttemptInit = (): RequestInit => {
    const timeoutSig = attemptTimeoutMs > 0 ? AbortSignal.timeout(attemptTimeoutMs) : undefined;
    const signal =
      callerSignal && timeoutSig
        ? AbortSignal.any([callerSignal, timeoutSig])
        : (callerSignal ?? timeoutSig);
    return { redirect: 'manual', ...init, headers, ...(signal ? { signal } : {}) };
  };

  if (init?.body instanceof ReadableStream) {
    return fetchFn(target, buildAttemptInit());
  }
  return runWithTransientRetry(() => fetchFn(target, buildAttemptInit()), {
    maxAttempts: 4,
    baseDelayMs: 200,
    shouldRetry: (err) => {
      if (callerSignal?.aborted) return false;
      if (isTransientLoopbackConnectError(err)) return true;
      return isIdempotent && isAttemptTimeoutError(err);
    },
    ...retryOpts,
  });
}

const TRANSIENT_WS_ERROR_RE =
  /ETIMEDOUT|ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|\bsocket\b|connection was closed|WebSocket was closed/i;

export interface WebSocketOpenRetryOptions extends RetryOptions {
  readonly attemptTimeoutMs?: number;
  readonly createSocket?: (url: string) => WebSocket;
  readonly onOpen?: (socket: WebSocket) => void;
}

/** True when a WebSocket handshake failed transiently before reaching `'open'`. */
export function isTransientWebSocketHandshakeError(err: unknown): boolean {
  if (isTransientLoopbackConnectError(err) || isAttemptTimeoutError(err)) return true;
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 6; depth++) {
    const rec = cur as {
      readonly code?: unknown;
      readonly message?: unknown;
      readonly error?: unknown;
      readonly cause?: unknown;
    };
    if (rec.code === 'ECONNRESET' || rec.code === 'EPIPE') return true;
    if (typeof rec.message === 'string' && TRANSIENT_WS_ERROR_RE.test(rec.message)) return true;
    cur = rec.error ?? rec.cause;
  }
  return false;
}

/** Closes `socket` and waits up to `timeoutMs` for the close handshake to finish. */
export async function closeWebSocketGracefully(
  socket: WebSocket,
  timeoutMs = 1_500,
): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      socket.removeEventListener('close', done);
      socket.removeEventListener('error', done);
      resolve();
    };
    socket.addEventListener('close', done);
    socket.addEventListener('error', done);
    timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    try {
      socket.close();
    } catch {
      done();
    }
  });
}

function openWebSocketOnce(targetUrl: string, opts: WebSocketOpenRetryOptions): Promise<WebSocket> {
  const createSocket = opts.createSocket ?? ((url: string) => new WebSocket(url));
  const attemptTimeoutMs = opts.attemptTimeoutMs ?? 5_000;
  return new Promise((resolve, reject) => {
    const socket = createSocket(targetUrl);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      socket.removeEventListener('open', handleOpen);
      socket.removeEventListener('error', handleError);
      socket.removeEventListener('close', handleClose);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        socket.close();
      } catch {
        // Ignore errors closing an aborted pre-open socket.
      }
      reject(err);
    };
    const handleOpen = () => {
      if (settled) return;
      settled = true;
      cleanup();
      opts.onOpen?.(socket);
      resolve(socket);
    };
    const handleError = (ev: Event) => {
      const inner = (ev as { readonly error?: unknown }).error;
      const msg =
        inner instanceof Error
          ? inner.message
          : typeof inner === 'string'
            ? inner
            : 'WebSocket connection failed before open';
      const err = new Error(msg, inner !== undefined ? { cause: inner } : undefined);
      fail(err);
    };
    const handleClose = (ev: CloseEvent) => {
      fail(new Error(`WebSocket closed before open (code=${ev.code})`));
    };
    socket.addEventListener('open', handleOpen);
    socket.addEventListener('error', handleError);
    socket.addEventListener('close', handleClose);
    if (attemptTimeoutMs > 0) {
      timer = setTimeout(() => {
        const err = new Error(`connect ETIMEDOUT websocket (${attemptTimeoutMs}ms)`);
        err.name = 'TimeoutError';
        fail(err);
      }, attemptTimeoutMs);
      timer.unref?.();
    }
  });
}

/**
 * Opens a loopback test WebSocket with bounded pre-open handshake retries so transient
 * local proxy/workerd disconnects under concurrent load recover deterministically (#7057).
 */
export function openWebSocketWithLoopbackRetry(
  url: URL | string,
  opts: WebSocketOpenRetryOptions = {},
): Promise<WebSocket> {
  const target = typeof url === 'string' ? url : url.toString();
  return runWithTransientRetry(() => openWebSocketOnce(target, opts), {
    maxAttempts: 4,
    baseDelayMs: 150,
    shouldRetry: isTransientWebSocketHandshakeError,
    ...opts,
  });
}
