// End to end: record a real headless trace of the fixture page and check what is in it.
import { EventEmitter } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gunzipSync } from 'node:zlib';
import type { Browser, CDPSession } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArgs } from './args.ts';
import { readStream, recordTrace, watchTracingComplete } from './record.ts';

const FIXTURE = resolve(import.meta.dirname, '../fixtures/page');
let server: Server;
let base = '';
let traceOutDir = '';

beforeAll(async () => {
  traceOutDir = await mkdtemp(join(tmpdir(), 'arcward-trace-test-'));
  server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    // Never answers, so the load event never fires.
    if (path === '/hang') return;
    const file = join(FIXTURE, path === '/' ? 'index.html' : path);
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': extname(file) === '.html' ? 'text/html' : 'text/javascript',
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const addr = server.address();
  base = `http://localhost:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  if (traceOutDir) await rm(traceOutDir, { recursive: true, force: true });
});

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  cat: string;
  args?: { name?: string };
}

describe('recordTrace (headless Chromium)', () => {
  it.concurrent('writes a gzipped JSON trace with renderer, worker, GPU process and User Timing events', async () => {
    const args = parseArgs(
      [`${base}/`, '--headless', '--seconds', '0.5', '--preset', 'all', '--out', traceOutDir],
      process.env,
    );
    const r = await recordTrace(args);
    expect(r.file.endsWith('.json.gz')).toBe(true);
    const json = JSON.parse(gunzipSync(await readFile(r.file)).toString('utf8')) as {
      traceEvents: TraceEvent[];
    };
    const ev = json.traceEvents;
    const names = new Set(ev.map((e) => e.name));
    // DevTools needs this to open the file.
    expect(names.has('TracingStartedInBrowser')).toBe(true);
    expect(names.has('fixture.frame')).toBe(true);
    expect(names.has('fixture.worker.work')).toBe(true);
    const procs = new Map<number, string>();
    const threads = new Set<string>();
    for (const e of ev) {
      if (e.ph === 'M' && e.name === 'process_name') procs.set(e.pid, e.args?.name ?? '');
      if (e.ph === 'M' && e.name === 'thread_name') threads.add(e.args?.name ?? '');
    }
    const kinds = [...procs.values()];
    expect(kinds).toContain('Renderer');
    expect(kinds.some((k) => k.startsWith('GPU'))).toBe(true);
    expect([...threads].some((t) => t.includes('Worker'))).toBe(true);
    const gpuPid = [...procs].find(([, n]) => n.startsWith('GPU'))?.[0];
    const gpuEvents = ev.filter((e) => e.pid === gpuPid && e.ph !== 'M');
    console.info(
      `trace: ${(r.bytes / 1e6).toFixed(1)} MB, ${ev.length} events, ${gpuEvents.length} in the GPU process; processes ${kinds.join(', ')}`,
    );
    expect(gpuEvents.length).toBeGreaterThan(0);
  }, 90_000);

  it.concurrent('saves the trace when the page never finishes loading', async () => {
    const args = parseArgs(
      [`${base}/hang`, '--headless', '--seconds', '0.5', '--preset', 'light', '--out', traceOutDir],
      process.env,
    );
    const r = await recordTrace(args, { navTimeoutMs: 500 });
    expect(r.navError).toMatch(/Timeout/i);
    const json = JSON.parse(gunzipSync(await readFile(r.file)).toString('utf8')) as {
      traceEvents: unknown[];
    };
    expect(json.traceEvents.length).toBeGreaterThan(100);
  }, 90_000);
});

describe('readStream (#522)', () => {
  it('closes the CDP IO handle once on normal EOF and decodes utf8/base64 chunks', async () => {
    const chunks = [
      { data: 'hello ', base64Encoded: false, eof: false },
      { data: Buffer.from('world').toString('base64'), base64Encoded: true, eof: true },
    ];
    let reads = 0;
    let closes = 0;
    const cdp: Pick<CDPSession, 'send'> = {
      send: (async (method: string) => {
        if (method === 'IO.read') return chunks[reads++] ?? { data: '', eof: true };
        if (method === 'IO.close') {
          closes++;
          return {};
        }
        throw new Error(`unexpected method ${method}`);
      }) as CDPSession['send'],
    };

    const collected: Buffer[] = [];
    await pipeline(
      readStream(cdp, 'h1'),
      new Writable({
        write(chunk, _enc, cb) {
          collected.push(Buffer.from(chunk));
          cb();
        },
      }),
    );
    expect(Buffer.concat(collected).toString('utf8')).toBe('hello world');
    expect(closes).toBe(1);
  });

  it('closes the CDP IO handle when pipeline fails mid-stream', async () => {
    let reads = 0;
    let closes = 0;
    const cdp: Pick<CDPSession, 'send'> = {
      send: (async (method: string) => {
        if (method === 'IO.read') {
          reads++;
          return { data: `chunk-${reads}`, base64Encoded: false, eof: false };
        }
        if (method === 'IO.close') {
          closes++;
          return {};
        }
        throw new Error(`unexpected method ${method}`);
      }) as CDPSession['send'],
    };

    const failingSink = new Writable({
      write(_chunk, _enc, cb) {
        cb(new Error('ENOSPC: disk full'));
      },
    });
    await expect(pipeline(readStream(cdp, 'h2'), failingSink)).rejects.toThrow(/ENOSPC/);
    expect(closes).toBe(1);
  });

  it('closes the CDP IO handle immediately when the sink fails during a pending IO.read', async () => {
    let reads = 0;
    let closes = 0;
    let resolveDeferredRead: ((v: { data: string; eof: boolean }) => void) | undefined;
    let onSecondReadStarted: (() => void) | undefined;
    const secondReadStarted = new Promise<void>((ok) => {
      onSecondReadStarted = ok;
    });

    const cdp: Pick<CDPSession, 'send'> = {
      send: (async (method: string) => {
        if (method === 'IO.read') {
          reads++;
          if (reads === 1) return { data: 'first', base64Encoded: false, eof: false };
          onSecondReadStarted?.();
          return new Promise<{ data: string; eof: boolean }>((ok) => {
            resolveDeferredRead = ok;
          });
        }
        if (method === 'IO.close') {
          closes++;
          return {};
        }
        throw new Error(`unexpected method ${method}`);
      }) as CDPSession['send'],
    };

    const sink = new Writable({
      write(_chunk, _enc, cb) {
        // Wait until the second IO.read is actively in flight before failing the sink.
        void secondReadStarted.then(() => cb(new Error('ENOSPC: stalled read')));
      },
    });

    await expect(pipeline(readStream(cdp, 'h-deferred'), sink)).rejects.toThrow(/ENOSPC/);
    expect(closes).toBe(1);
    // Settling the abandoned IO.read later must be a safe no-op.
    resolveDeferredRead?.({ data: 'late', eof: true });
    await Promise.resolve();
    expect(closes).toBe(1);
  });

  it('closes the CDP IO handle even when createWriteStream fails immediately with EEXIST', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arcward-trace-eexist-'));
    try {
      const existing = join(dir, 'trace.pftrace');
      await writeFile(existing, 'occupied');
      let closes = 0;
      const cdp: Pick<CDPSession, 'send'> = {
        send: (async (method: string) => {
          if (method === 'IO.read') return { data: 'payload', base64Encoded: false, eof: false };
          if (method === 'IO.close') {
            closes++;
            return {};
          }
          throw new Error(`unexpected method ${method}`);
        }) as CDPSession['send'],
      };

      const sink = createWriteStream(existing, { flags: 'wx' });
      await expect(pipeline(readStream(cdp, 'h3'), sink)).rejects.toThrow(/EEXIST/);
      expect(closes).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('closes the CDP IO handle on IO.read failure without masking the read error', async () => {
    let closes = 0;
    const cdp: Pick<CDPSession, 'send'> = {
      send: (async (method: string) => {
        if (method === 'IO.read') throw new Error('IO.read failed');
        if (method === 'IO.close') {
          closes++;
          throw new Error('session already closed');
        }
        throw new Error(`unexpected method ${method}`);
      }) as CDPSession['send'],
    };

    const sink = new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    await expect(pipeline(readStream(cdp, 'h4'), sink)).rejects.toThrow(/IO\.read failed/);
    expect(closes).toBe(1);
  });
});

describe('watchTracingComplete (#522)', () => {
  function fakeBrowser(connected = true) {
    const ee = new EventEmitter();
    return Object.assign(ee, { isConnected: () => connected });
  }

  it('resolves on Tracing.tracingComplete and removes the disconnect listener', async () => {
    const browser = fakeBrowser(true);
    const cdp = new EventEmitter();
    const w = watchTracingComplete(
      browser as unknown as Pick<Browser, 'once' | 'off' | 'isConnected'>,
      cdp as unknown as Pick<CDPSession, 'once' | 'off'>,
    );
    cdp.emit('Tracing.tracingComplete', { stream: 's1' });
    await expect(w.promise).resolves.toEqual({ stream: 's1' });
    expect(browser.listenerCount('disconnected')).toBe(0);
    expect(cdp.listenerCount('Tracing.tracingComplete')).toBe(0);
  });

  it('rejects immediately on browser disconnect and removes the tracingComplete listener', async () => {
    const browser = fakeBrowser(true);
    const cdp = new EventEmitter();
    const w = watchTracingComplete(
      browser as unknown as Pick<Browser, 'once' | 'off' | 'isConnected'>,
      cdp as unknown as Pick<CDPSession, 'once' | 'off'>,
    );
    browser.emit('disconnected');
    await expect(w.promise).rejects.toThrow(/disconnected/i);
    expect(browser.listenerCount('disconnected')).toBe(0);
    expect(cdp.listenerCount('Tracing.tracingComplete')).toBe(0);
  });

  it('rejects immediately if the browser is already disconnected', async () => {
    const browser = fakeBrowser(false);
    const cdp = new EventEmitter();
    const w = watchTracingComplete(
      browser as unknown as Pick<Browser, 'once' | 'off' | 'isConnected'>,
      cdp as unknown as Pick<CDPSession, 'once' | 'off'>,
    );
    await expect(w.promise).rejects.toThrow(/disconnected/i);
    expect(browser.listenerCount('disconnected')).toBe(0);
    expect(cdp.listenerCount('Tracing.tracingComplete')).toBe(0);
  });

  it('detaches listeners cleanly when disposed early', () => {
    const browser = fakeBrowser(true);
    const cdp = new EventEmitter();
    const w = watchTracingComplete(
      browser as unknown as Pick<Browser, 'once' | 'off' | 'isConnected'>,
      cdp as unknown as Pick<CDPSession, 'once' | 'off'>,
    );
    w.dispose();
    expect(browser.listenerCount('disconnected')).toBe(0);
    expect(cdp.listenerCount('Tracing.tracingComplete')).toBe(0);
  });

  it('isolates throwing listener removal in dispose() so both listeners detach cleanly', () => {
    const browser = fakeBrowser(true);
    let browserOffCalled = false;
    const origOff = browser.off.bind(browser);
    browser.off = ((ev: string, fn: (...a: unknown[]) => void) => {
      browserOffCalled = true;
      return origOff(ev, fn);
    }) as typeof browser.off;
    const cdp = {
      once() {},
      off() {
        throw new Error('cdp already gone');
      },
    };
    const w = watchTracingComplete(
      browser as unknown as Pick<Browser, 'once' | 'off' | 'isConnected'>,
      cdp as unknown as Pick<CDPSession, 'once' | 'off'>,
    );
    expect(() => w.dispose()).not.toThrow();
    expect(browserOffCalled).toBe(true);
    expect(browser.listenerCount('disconnected')).toBe(0);
  });
});
