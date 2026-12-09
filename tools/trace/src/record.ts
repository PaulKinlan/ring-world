// Launches Chrome, starts a browser-wide trace before the page exists (so tab start-up,
// worker start, shader compiles and GPU process work are all in it), loads the target,
// waits, and streams the trace to a file.

import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { type Browser, type CDPSession, chromium, type LaunchOptions } from 'playwright';
import type { TraceArgs } from './args.ts';
import { PRESETS, withCategories } from './presets.ts';

/** WebGPU in headless Chrome without a GPU: SwiftShader over Vulkan. */
export const HEADLESS_GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader',
];
/** Headed: the real GPU. WebGPU is on by default on macOS and Windows; this also unlocks Linux. */
export const HEADED_GPU_ARGS = ['--enable-unsafe-webgpu'];

const CHANNELS = new Set([
  'chrome',
  'chrome-beta',
  'chrome-dev',
  'chrome-canary',
  'msedge',
  'chromium',
]);

export interface TraceResult {
  file: string;
  bytes: number;
  recordedS: number;
  categories: number;
  /** Set when the page failed to load; the trace up to that point is still saved. */
  navError?: string;
}

export function launchOptions(args: TraceArgs): LaunchOptions {
  const opts: LaunchOptions = {
    headless: args.headless,
    args: [...(args.headless ? HEADLESS_GPU_ARGS : HEADED_GPU_ARGS), ...args.chromeArgs],
  };
  if (args.chrome && CHANNELS.has(args.chrome)) opts.channel = args.chrome;
  else if (args.chrome) opts.executablePath = args.chrome;
  // Headless: full Chromium (new headless), not the stripped shell, so the GPU process runs.
  else if (args.headless) opts.channel = 'chromium';
  return opts;
}

/** The Tracing.start parameters for a run. */
export function tracingParams(args: TraceArgs): Record<string, unknown> {
  const preset = PRESETS[args.preset];
  const traceConfig: Record<string, unknown> = {
    recordMode: 'recordUntilFull',
    traceBufferSizeInKb: preset.bufferKb,
    includedCategories: withCategories(preset.categories, args.categories),
    excludedCategories: ['*'],
  };
  if (preset.memoryDumps) {
    traceConfig.memoryDumpConfig = {
      triggers: [{ mode: preset.memoryDumps.mode, periodic_interval_ms: preset.memoryDumps.ms }],
    };
  }
  return {
    traceConfig,
    transferMode: 'ReturnAsStream',
    streamFormat: args.format,
    streamCompression: 'none',
  };
}

function stamp(d: Date): string {
  const safe = Number.isFinite(d.getTime()) ? d : new Date();
  return safe.toISOString().replace(/[:]/g, '').replace(/\..+/, '');
}

/** Time, host, path and preset, plus a random suffix so parallel runs never share a file. */
export function traceFileName(args: TraceArgs, ext: string, now = new Date()): string {
  let host = 'local';
  try {
    host = new URL(args.url).hostname.replace(/[^a-zA-Z0-9.-]+/g, '-') || 'file';
  } catch {}
  const rand = randomBytes(3).toString('hex');
  return `${stamp(now)}-${host}-${args.slug}-${args.preset}-${rand}.${ext}`;
}

export function readStream(cdp: Pick<CDPSession, 'send'>, handle: string): Readable {
  if (typeof handle !== 'string' || handle.trim().length === 0) {
    return new Readable({
      read() {
        this.destroy(new Error('Invalid Chrome trace IO stream handle'));
      },
    });
  }
  let closing: Promise<void> | undefined;
  let reading = false;
  let ended = false;
  const close = (): Promise<void> => {
    if (!closing) {
      closing = (async () => {
        try {
          await cdp.send('IO.close', { handle });
        } catch {
          // Browser/CDP session may already be gone; never mask the original read/write error.
        }
      })();
    }
    return closing;
  };
  return new Readable({
    read() {
      if (reading || ended || closing) return;
      reading = true;
      void (async () => {
        try {
          while (!ended && !closing && !this.destroyed) {
            const r = await cdp.send('IO.read', { handle, size: 1 << 20 });
            if (ended || closing || this.destroyed) return;
            const buf = r?.data
              ? r.base64Encoded
                ? Buffer.from(r.data, 'base64')
                : Buffer.from(r.data, 'utf8')
              : undefined;
            if (!r || r.eof) {
              ended = true;
              await close();
              if (this.destroyed) return;
              if (buf) this.push(buf);
              if (!this.destroyed) this.push(null);
              return;
            }
            if (buf && !this.push(buf)) return;
          }
        } catch (err) {
          if (this.destroyed || closing) return;
          this.destroy(err instanceof Error ? err : new Error(String(err)));
        } finally {
          reading = false;
        }
      })();
    },
    destroy(err, cb) {
      ended = true;
      void close().finally(() => cb(err));
    },
  });
}

export interface TracingCompletion {
  promise: Promise<{ stream?: string }>;
  dispose(): void;
}

export function watchTracingComplete(
  browser: Pick<Browser, 'once' | 'off' | 'isConnected'>,
  cdp: Pick<CDPSession, 'once' | 'off'>,
): TracingCompletion {
  let onComplete: ((e: unknown) => void) | undefined;
  let onDisconnect: (() => void) | undefined;
  const dispose = (): void => {
    if (onComplete) {
      cdp.off('Tracing.tracingComplete', onComplete);
      onComplete = undefined;
    }
    if (onDisconnect) {
      browser.off('disconnected', onDisconnect);
      onDisconnect = undefined;
    }
  };
  const promise = new Promise<{ stream?: string }>((resolve, reject) => {
    if (!browser.isConnected()) {
      reject(new Error('Browser disconnected before tracing completed'));
      return;
    }
    onComplete = (e: unknown) => {
      dispose();
      resolve(e as { stream?: string });
    };
    onDisconnect = () => {
      dispose();
      reject(new Error('Browser disconnected before tracing completed'));
    };
    cdp.once('Tracing.tracingComplete', onComplete);
    browser.once('disconnected', onDisconnect);
  });
  // Prevent unhandled rejection if the browser disconnects before `await complete.promise`
  // is reached (e.g. during Tracing.start, page.goto, or Tracing.end).
  promise.catch(() => {});
  return { promise, dispose };
}

export interface RecordHooks {
  log?: (line: string) => void;
  /** How long to wait for the load event. Default 60 s. */
  navTimeoutMs?: number;
}

export async function recordTrace(args: TraceArgs, hooks: RecordHooks = {}): Promise<TraceResult> {
  const log = hooks.log ?? (() => {});
  const preset = PRESETS[args.preset];
  const categories = withCategories(preset.categories, args.categories);
  await mkdir(args.out, { recursive: true });
  const ext = args.format === 'json' ? 'json.gz' : 'pftrace';
  const file = resolve(join(args.out, traceFileName(args, ext)));

  let browser: Browser | undefined;
  let complete: TracingCompletion | undefined;
  try {
    browser = await chromium.launch(launchOptions(args));
    log(`chrome ${browser.version()} ${args.headless ? 'headless' : 'headed'}`);
    const cdp = await browser.newBrowserCDPSession();
    complete = watchTracingComplete(browser, cdp);
    await cdp.send('Tracing.start', tracingParams(args) as never);
    const t0 = performance.now();
    log(`tracing (${args.preset}, ${categories.length} categories), opening ${args.url}`);

    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    page.on('pageerror', (e) => log(`page error: ${e.message}`));
    let navError: string | undefined;
    try {
      await page.goto(args.url, { waitUntil: 'load', timeout: hooks.navTimeoutMs ?? 60_000 });
      log(`loaded; recording ${args.seconds} s`);
      await page.waitForTimeout(args.seconds * 1000);
    } catch (e) {
      // A page that never loads is exactly what a trace should explain: keep it.
      navError = e instanceof Error ? e.message.split('\n')[0] : String(e);
      log(`navigation failed (${navError}); saving the trace so far`);
    }

    await cdp.send('Tracing.end');
    const done = await complete.promise;
    const recordedS = (performance.now() - t0) / 1000;
    if (!done.stream) throw new Error('Chrome returned no trace stream');
    const src = readStream(cdp, done.stream);
    try {
      const sink = createWriteStream(file, { flags: 'wx' });
      if (args.format === 'json') await pipeline(src, createGzip(), sink);
      else await pipeline(src, sink);
    } finally {
      src.destroy();
    }
    const { size } = await stat(file);
    const result: TraceResult = { file, bytes: size, recordedS, categories: categories.length };
    if (navError) result.navError = navError;
    return result;
  } finally {
    complete?.dispose();
    await browser?.close();
  }
}

export function howToOpen(r: TraceResult, format: 'json' | 'proto'): string {
  const bytes = Number.isFinite(r.bytes) && r.bytes >= 0 ? r.bytes : 0;
  const recordedS = Number.isFinite(r.recordedS) && r.recordedS >= 0 ? r.recordedS : 0;
  const categories =
    Number.isFinite(r.categories) && r.categories >= 0 ? Math.round(r.categories) : 0;
  const mb = (bytes / 1e6).toFixed(1);
  const lines = [
    ...(r.navError ? [`page did not finish loading: ${r.navError}`] : []),
    `wrote ${r.file} (${mb} MB, ${recordedS.toFixed(1)} s, ${categories} categories)`,
    'Perfetto: open https://ui.perfetto.dev and drag the file in (it stays in your browser).',
  ];
  if (format === 'json') {
    lines.push('DevTools: Performance panel > Load profile (the up-arrow button), pick the file.');
  } else {
    lines.push('DevTools cannot open proto traces; record with --format json for that.');
  }
  return lines.join('\n');
}
