import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import collectorVitestConfig, {
  collectorMaxWorkers,
  DEFAULT_COLLECTOR_WORKERS,
} from '../../vitest.config.ts';
import {
  createAsyncSerializer,
  createTempDirRegistry,
  ensureMigratedD1Template,
  isAttemptTimeoutError,
  isTransientLoopbackConnectError,
  isTransientWranglerError,
  resetMigratedD1TemplateCache,
  runWithTransientRetry,
} from './d1-template.ts';
import globalSetup, { D1_TEMPLATE_ROOT_ENV } from './global-setup.ts';
import {
  checkWorkerHealth,
  closeWebSocketGracefully,
  fetchWithLoopbackRetry,
  isTransientWebSocketHandshakeError,
  openWebSocketWithLoopbackRetry,
  packageDir,
  waitForLoopbackTcp,
} from './worker.ts';

const createdDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-d1-template-test-'));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetMigratedD1TemplateCache();
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('D1 migration template & transient retry helper (#5184)', () => {
  it('classifies local socket/startup errors as transient and SQL syntax errors as non-transient', () => {
    expect(
      isTransientWranglerError(
        Object.assign(new Error('Command failed: wrangler d1 migrations apply'), {
          stderr: '✘ [ERROR] connect ETIMEDOUT 127.0.0.1:59835',
        }),
      ),
    ).toBe(true);
    expect(isTransientWranglerError(new Error('connect ECONNREFUSED 127.0.0.1:8787'))).toBe(true);
    expect(isTransientWranglerError(new Error('listen EADDRINUSE: address already in use'))).toBe(
      true,
    );
    expect(isTransientWranglerError(new Error('SQLITE_ERROR: near "SELECT": syntax error'))).toBe(
      false,
    );
  });

  it('retries transient errors with backoff and fails immediately on non-transient errors', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const result = await runWithTransientRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error('wrangler failed'), {
            stderr: 'connect ETIMEDOUT 127.0.0.1:59835',
          });
        }
        return 'migrated';
      },
      {
        maxAttempts: 3,
        baseDelayMs: 100,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    expect(result).toBe('migrated');
    expect(attempts).toBe(3);
    expect(delays).toEqual([100, 200]);

    let sqlAttempts = 0;
    await expect(
      runWithTransientRetry(
        async () => {
          sqlAttempts += 1;
          throw new Error('SQLITE_ERROR: duplicate column name');
        },
        { maxAttempts: 3, baseDelayMs: 10, sleep: async () => {} },
      ),
    ).rejects.toThrow('duplicate column name');
    expect(sqlAttempts).toBe(1);
  });

  it('runs migrations strictly once across concurrent in-process callers and retries cleanly after failure', async () => {
    const root = makeTempRoot();
    let runs = 0;
    const apply = async (stateDir: string) => {
      runs += 1;
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(join(stateDir, 'schema.txt'), `run-${runs}`);
    };

    const dirs = await Promise.all(
      Array.from({ length: 5 }, () =>
        ensureMigratedD1Template(root, apply, { sleep: async () => {} }),
      ),
    );
    expect(runs).toBe(1);
    expect(new Set(dirs).size).toBe(1);
    const firstDir = dirs[0];
    if (!firstDir) throw new Error('expected state dir');
    expect(readFileSync(join(firstDir, 'schema.txt'), 'utf8')).toBe('run-1');

    // A failing run must clear its lock and cache so a follow-up call can succeed cleanly.
    const root2 = makeTempRoot();
    await expect(
      ensureMigratedD1Template(
        root2,
        async () => {
          throw new Error('SQLITE_ERROR: bad migration');
        },
        { maxAttempts: 1, sleep: async () => {} },
      ),
    ).rejects.toThrow('bad migration');

    const recovered = await ensureMigratedD1Template(
      root2,
      async (stateDir) => {
        mkdirSync(stateDir, { recursive: true });
        writeFileSync(join(stateDir, 'schema.txt'), 'recovered');
      },
      { maxAttempts: 1, sleep: async () => {} },
    );
    expect(readFileSync(join(recovered, 'schema.txt'), 'utf8')).toBe('recovered');
  });

  it('waits for a cross-process lock holder to publish state + ready without re-running migrations', async () => {
    const root = makeTempRoot();
    const lockDir = join(root, 'lock');
    mkdirSync(lockDir);

    let pollCount = 0;
    let localRuns = 0;
    const stateDir = await ensureMigratedD1Template(
      root,
      async () => {
        localRuns += 1;
      },
      {
        pollMs: 1,
        sleep: async () => {
          pollCount += 1;
          if (pollCount === 2) {
            // Simulate sibling Vitest worker publishing state + ready and releasing lock.
            mkdirSync(join(root, 'state'), { recursive: true });
            writeFileSync(join(root, 'state', 'db.sqlite'), 'migrated-by-sibling');
            writeFileSync(join(root, 'ready'), 'ok\n');
            rmSync(lockDir, { recursive: true, force: true });
          }
        },
      },
    );
    expect(localRuns).toBe(0);
    expect(pollCount).toBe(2);
    expect(readFileSync(join(stateDir, 'db.sqlite'), 'utf8')).toBe('migrated-by-sibling');
  });

  it('serializes overlapping worker startup tasks without poisoning the queue after failure (#5475)', async () => {
    const serialize = createAsyncSerializer();
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;

    const runTask = (name: string, shouldFail = false) =>
      serialize(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        events.push(`start:${name}`);
        await new Promise<void>((r) => queueMicrotask(r));
        events.push(`end:${name}`);
        active -= 1;
        if (shouldFail) throw new Error(`boom:${name}`);
        return name;
      });

    const results = await Promise.allSettled([
      runTask('first'),
      runTask('second', true),
      runTask('third'),
    ]);

    expect(maxActive).toBe(1);
    expect(events).toEqual([
      'start:first',
      'end:first',
      'start:second',
      'end:second',
      'start:third',
      'end:third',
    ]);
    expect(results[0]).toEqual({ status: 'fulfilled', value: 'first' });
    expect(results[1]?.status).toBe('rejected');
    expect(results[2]).toEqual({ status: 'fulfilled', value: 'third' });
  });

  it('caps collector Vitest workers at 1 even when ARCWARD_NODE_WORKERS is higher (#5475)', () => {
    expect(DEFAULT_COLLECTOR_WORKERS).toBe(1);
    expect(collectorMaxWorkers(undefined, 14)).toBe(1);
    expect(collectorMaxWorkers('4', 14)).toBe(1);
    expect(collectorMaxWorkers('0', 14)).toBe(1);
    expect(collectorMaxWorkers('invalid', 14)).toBe(1);
  });

  it('cleans up ephemeral collector temp dirs on normal teardown, exit, SIGINT, and SIGTERM (#5691)', () => {
    const emitter = new EventEmitter();
    const unhandled: string[] = [];
    const reg = createTempDirRegistry(emitter, (sig) => unhandled.push(sig));

    // Normal cleanup detaches listeners once empty and is idempotent.
    const dirA = makeTempRoot();
    writeFileSync(join(dirA, 'a.sqlite'), 'x');
    const cleanupA = reg.register(dirA);
    expect(reg.size()).toBe(1);
    expect(emitter.listenerCount('SIGINT')).toBe(1);
    cleanupA();
    cleanupA();
    expect(existsSync(dirA)).toBe(false);
    expect(reg.size()).toBe(0);
    expect(emitter.listenerCount('SIGINT')).toBe(0);
    expect(emitter.listenerCount('SIGTERM')).toBe(0);
    expect(emitter.listenerCount('exit')).toBe(0);

    // SIGINT cleans tracked dirs and forwards unhandled signal when no other listener exists.
    const dirB = makeTempRoot();
    reg.register(dirB);
    emitter.emit('SIGINT');
    expect(existsSync(dirB)).toBe(false);
    expect(reg.size()).toBe(0);
    expect(unhandled).toEqual(['SIGINT']);

    // When another SIGTERM listener exists (e.g. Vitest), cleanup runs without re-raising.
    let siblingSawSigTerm = false;
    const siblingListener = () => {
      siblingSawSigTerm = true;
    };
    emitter.on('SIGTERM', siblingListener);
    const dirC = makeTempRoot();
    reg.register(dirC);
    emitter.emit('SIGTERM');
    expect(existsSync(dirC)).toBe(false);
    expect(siblingSawSigTerm).toBe(true);
    expect(unhandled).toEqual(['SIGINT']);
    emitter.off('SIGTERM', siblingListener);

    // Process exit cleans up remaining dirs.
    const dirD = makeTempRoot();
    reg.register(dirD);
    emitter.emit('exit');
    expect(existsSync(dirD)).toBe(false);
  });

  it('keeps collector globalSetup and Vitest caches outside apps/collector/.wrangler/state and node_modules (#5691)', () => {
    const prevEnv = process.env[D1_TEMPLATE_ROOT_ENV];
    const stateDir = join(packageDir, '.wrangler', 'state');
    const hadStateBefore = existsSync(stateDir);
    const teardown = globalSetup();
    const tempRoot = process.env[D1_TEMPLATE_ROOT_ENV];
    try {
      expect(tempRoot).toBeTruthy();
      expect(tempRoot?.startsWith(tmpdir())).toBe(true);
      expect(tempRoot).not.toContain('.wrangler');
      expect(existsSync(tempRoot as string)).toBe(true);
    } finally {
      teardown();
      if (prevEnv !== undefined) process.env[D1_TEMPLATE_ROOT_ENV] = prevEnv;
    }
    expect(existsSync(tempRoot as string)).toBe(false);
    if (!hadStateBefore) {
      expect(existsSync(stateDir)).toBe(false);
    }

    expect(collectorVitestConfig.cacheDir).toBeTruthy();
    expect(collectorVitestConfig.cacheDir).not.toContain('node_modules');
    expect(collectorVitestConfig.test?.fsModuleCachePath).toBeTruthy();
    expect(collectorVitestConfig.test?.fsModuleCachePath).not.toContain('node_modules');
    expect(typeof collectorVitestConfig.test?.fsModuleCache).toBe('boolean');
  });

  it('restarts stalled Worker candidates but surfaces unhealthy D1 responses (#7414)', async () => {
    const base = new URL('http://127.0.0.1:1234');
    let attempts = 0;
    const start = () =>
      checkWorkerHealth(base, async (url, init) => {
        expect(String(url)).toBe('http://127.0.0.1:1234/_/health?db=1');
        expect(init?.method).toBe('HEAD');
        if (++attempts === 1) throw new DOMException('timed out', 'TimeoutError');
        return new Response(null, { status: 503 });
      });
    await expect(runWithTransientRetry(start, { baseDelayMs: 0 })).rejects.toThrow(/503/);
    expect(attempts).toBe(2);
  });

  it('waits for loopback TCP readiness and retries only pre-connection fetch failures (#5726)', async () => {
    const connectTimeout = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ETIMEDOUT 127.0.0.1:59864'), { code: 'ETIMEDOUT' }),
    });
    const connectRefused = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:59864'), {
        code: 'ECONNREFUSED',
      }),
    });
    const midResponseReset = new TypeError('fetch failed', {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    });

    expect(isTransientLoopbackConnectError(connectTimeout)).toBe(true);
    expect(isTransientLoopbackConnectError(connectRefused)).toBe(true);
    expect(isTransientLoopbackConnectError(midResponseReset)).toBe(false);
    expect(isTransientLoopbackConnectError(new Error('HTTP 500'))).toBe(false);

    const delays: number[] = [];
    let attempts = 0;
    const okRes = await fetchWithLoopbackRetry(
      new URL('http://127.0.0.1:59864/mcp'),
      { method: 'POST', body: '{}' },
      (async (_url, init) => {
        attempts += 1;
        expect(init?.redirect).toBe('manual');
        if (attempts < 3) throw connectTimeout;
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
      {
        maxAttempts: 4,
        baseDelayMs: 50,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    expect(okRes.status).toBe(200);
    expect(attempts).toBe(3);
    expect(delays).toEqual([50, 100]);

    // Never replay mid-response ECONNRESET or ReadableStream POST bodies.
    let resetAttempts = 0;
    await expect(
      fetchWithLoopbackRetry(
        new URL('http://127.0.0.1:59864/mcp'),
        { method: 'POST', body: '{}' },
        (async () => {
          resetAttempts += 1;
          throw midResponseReset;
        }) as typeof fetch,
        { maxAttempts: 4, baseDelayMs: 10, sleep: async () => {} },
      ),
    ).rejects.toThrow('fetch failed');
    expect(resetAttempts).toBe(1);

    let streamAttempts = 0;
    await expect(
      fetchWithLoopbackRetry(
        new URL('http://127.0.0.1:59864/mcp'),
        {
          method: 'POST',
          body: new ReadableStream({ start: (c) => c.close() }),
        },
        (async () => {
          streamAttempts += 1;
          throw connectTimeout;
        }) as typeof fetch,
        { maxAttempts: 4, baseDelayMs: 10, sleep: async () => {} },
      ),
    ).rejects.toThrow('fetch failed');
    expect(streamAttempts).toBe(1);

    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
      await waitForLoopbackTcp(new URL(`http://127.0.0.1:${addr.port}/`));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('bounds fetch attempts with Connection: close and retries TimeoutError on GET only (#5736)', async () => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    expect(isAttemptTimeoutError(timeoutErr)).toBe(true);
    expect(isAttemptTimeoutError(new Error('other'))).toBe(false);

    let getAttempts = 0;
    const okGet = await fetchWithLoopbackRetry(
      new URL('http://127.0.0.1:59864/administrator'),
      undefined,
      (async (_url, init) => {
        getAttempts += 1;
        const headers = new Headers(init?.headers);
        expect(headers.get('connection')).toBe('close');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        if (getAttempts === 1) throw timeoutErr;
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
      { maxAttempts: 3, baseDelayMs: 10, attemptTimeoutMs: 5_000, sleep: async () => {} },
    );
    expect(okGet.status).toBe(200);
    expect(getAttempts).toBe(2);

    // Non-idempotent POST must not retry on TimeoutError (post-connect timeout).
    let postAttempts = 0;
    await expect(
      fetchWithLoopbackRetry(
        new URL('http://127.0.0.1:59864/_/reports'),
        { method: 'POST', body: '[]' },
        (async () => {
          postAttempts += 1;
          throw timeoutErr;
        }) as typeof fetch,
        { maxAttempts: 3, baseDelayMs: 10, attemptTimeoutMs: 5_000, sleep: async () => {} },
      ),
    ).rejects.toThrow('timeout');
    expect(postAttempts).toBe(1);
  });

  it('retries pre-open transient loopback WebSocket closes and drains closeWebSocketGracefully (#7057)', async () => {
    class MockWebSocket extends EventTarget {
      readyState: number = WebSocket.CONNECTING;
      closeCount = 0;
      close() {
        this.closeCount += 1;
        this.readyState = WebSocket.CLOSED;
        queueMicrotask(() => this.dispatchEvent(new Event('close')));
      }
    }

    const transientErr = new Error('The socket was closed before connection completed', {
      cause: new TypeError('fetch failed'),
    });
    expect(isTransientWebSocketHandshakeError(transientErr)).toBe(true);
    expect(isTransientWebSocketHandshakeError(new Error('HTTP 403 Forbidden'))).toBe(false);
    expect(isTransientWebSocketHandshakeError(new Error('WebSocket rejected origin'))).toBe(false);

    const created: MockWebSocket[] = [];
    const delays: number[] = [];
    let onOpenCalled = false;
    const opened = await openWebSocketWithLoopbackRetry('ws://127.0.0.1:12345/ws', {
      maxAttempts: 4,
      baseDelayMs: 25,
      sleep: async (ms) => {
        delays.push(ms);
      },
      createSocket: () => {
        const sock = new MockWebSocket();
        created.push(sock);
        if (created.length < 3) {
          queueMicrotask(() => {
            const ev = Object.assign(new Event('error'), { error: transientErr });
            sock.dispatchEvent(ev);
          });
        } else {
          queueMicrotask(() => {
            sock.readyState = WebSocket.OPEN;
            sock.dispatchEvent(new Event('open'));
          });
        }
        return sock as unknown as WebSocket;
      },
      onOpen: () => {
        onOpenCalled = true;
      },
    });

    expect(created).toHaveLength(3);
    expect(created[0]?.closeCount).toBe(1);
    expect(created[1]?.closeCount).toBe(1);
    expect(created[2]?.closeCount).toBe(0);
    expect(delays).toEqual([25, 50]);
    expect(onOpenCalled).toBe(true);

    await closeWebSocketGracefully(opened);
    expect((opened as unknown as MockWebSocket).readyState).toBe(WebSocket.CLOSED);

    // Non-transient handshake error fails fast on attempt 1 without retry.
    let nonTransientAttempts = 0;
    await expect(
      openWebSocketWithLoopbackRetry('ws://127.0.0.1:12345/ws', {
        maxAttempts: 4,
        baseDelayMs: 10,
        sleep: async () => {},
        createSocket: () => {
          nonTransientAttempts += 1;
          const sock = new MockWebSocket();
          queueMicrotask(() => {
            sock.dispatchEvent(
              Object.assign(new Event('error'), { error: new Error('HTTP 403 Forbidden') }),
            );
          });
          return sock as unknown as WebSocket;
        },
      }),
    ).rejects.toThrow('HTTP 403 Forbidden');
    expect(nonTransientAttempts).toBe(1);
  });
});
