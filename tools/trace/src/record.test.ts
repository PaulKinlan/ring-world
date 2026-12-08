// End to end: record a real headless trace of the fixture page and check what is in it.
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArgs } from './args.ts';
import { recordTrace } from './record.ts';

const FIXTURE = resolve(import.meta.dirname, '../fixtures/page');
let server: Server;
let base = '';

beforeAll(async () => {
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

afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  cat: string;
  args?: { name?: string };
}

describe('recordTrace (headless Chromium)', () => {
  it('writes a gzipped JSON trace with renderer, worker, GPU process and User Timing events', async () => {
    const args = parseArgs(
      [
        `${base}/`,
        '--headless',
        '--seconds',
        '2',
        '--preset',
        'all',
        '--out',
        join(tmpdir(), 'arcward-trace-test'),
      ],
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

  it('saves the trace when the page never finishes loading', async () => {
    const args = parseArgs(
      [
        `${base}/hang`,
        '--headless',
        '--seconds',
        '1',
        '--preset',
        'light',
        '--out',
        join(tmpdir(), 'arcward-trace-test'),
      ],
      process.env,
    );
    const r = await recordTrace(args, { navTimeoutMs: 1500 });
    expect(r.navError).toMatch(/Timeout/i);
    const json = JSON.parse(gunzipSync(await readFile(r.file)).toString('utf8')) as {
      traceEvents: unknown[];
    };
    expect(json.traceEvents.length).toBeGreaterThan(100);
  }, 90_000);
});
