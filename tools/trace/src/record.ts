// Launches Chrome, starts a browser-wide trace before the page exists (so tab start-up,
// worker start, shader compiles and GPU process work are all in it), loads the target,
// waits, and streams the trace to a file.

import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { type Browser, type CDPSession, chromium, type LaunchOptions } from 'playwright';
import type { TraceArgs } from './args.ts';
import { isPreset, PRESETS, withCategories } from './presets.ts';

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
  const extraArgs = Array.isArray(args?.chromeArgs) ? args.chromeArgs : [];
  const opts: LaunchOptions = {
    headless: Boolean(args?.headless),
    args: [...(args?.headless ? HEADLESS_GPU_ARGS : HEADED_GPU_ARGS), ...extraArgs],
  };
  if (args?.chrome && CHANNELS.has(args.chrome)) opts.channel = args.chrome;
  else if (args?.chrome) opts.executablePath = args.chrome;
  // Headless: full Chromium (new headless), not the stripped shell, so the GPU process runs.
  else if (args?.headless) opts.channel = 'chromium';
  return opts;
}

/** The Tracing.start parameters for a run. */
export function tracingParams(args: TraceArgs): Record<string, unknown> {
  const preset = isPreset(args?.preset) ? PRESETS[args.preset] : PRESETS.all;
  const traceConfig: Record<string, unknown> = {
    recordMode: 'recordUntilFull',
    traceBufferSizeInKb: preset.bufferKb,
    includedCategories: withCategories(preset.categories, args?.categories),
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
    streamFormat: args?.format === 'proto' ? 'proto' : 'json',
    streamCompression: 'none',
  };
}

function stamp(d: Date): string {
  const valid = d instanceof Date && Number.isFinite(d.getTime()) ? d : new Date();
  return valid.toISOString().replace(/[:]/g, '').replace(/\..+/, '');
}

function safeToken(raw: string, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const clean = raw
    .replace(/[^a-zA-Z0-9.-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || fallback;
}

/** Time, host, path and preset, plus a random suffix so parallel runs never share a file. */
export function traceFileName(args: TraceArgs, ext: string, now = new Date()): string {
  let host = 'local';
  try {
    host = new URL(args?.url ?? '').hostname.replace(/[^a-zA-Z0-9.-]+/g, '-') || 'file';
  } catch {}
  const slug = safeToken(args?.slug ?? '', 'root');
  const presetName = isPreset(args?.preset) ? args.preset : 'all';
  const safeExt = safeToken(ext, 'json.gz');
  const rand = randomBytes(3).toString('hex');
  return `${stamp(now)}-${host}-${slug}-${presetName}-${rand}.${safeExt}`;
}

export function readStream(cdp: Pick<CDPSession, 'send'>, handle: string): Readable {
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
            if (!r || typeof r !== 'object') {
              ended = true;
              await close();
              if (!this.destroyed) this.push(null);
              return;
            }
            const buf = r.data
              ? r.base64Encoded
                ? Buffer.from(r.data, 'base64')
                : Buffer.from(r.data, 'utf8')
              : undefined;
            if (r.eof) {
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
      const fn = onComplete;
      onComplete = undefined;
      try {
        cdp.off('Tracing.tracingComplete', fn);
      } catch {
        // Ignore teardown error so browser listener removal still executes.
      }
    }
    if (onDisconnect) {
      const fn = onDisconnect;
      onDisconnect = undefined;
      try {
        browser.off('disconnected', fn);
      } catch {
        // Ignore teardown error.
      }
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
  const safeHooks: RecordHooks =
    hooks && typeof hooks === 'object' && !Array.isArray(hooks) ? hooks : {};
  const log = typeof safeHooks.log === 'function' ? safeHooks.log : () => {};
  const navTimeoutMs =
    typeof safeHooks.navTimeoutMs === 'number' &&
    Number.isFinite(safeHooks.navTimeoutMs) &&
    safeHooks.navTimeoutMs > 0
      ? Math.min(2_147_483_647, Math.floor(safeHooks.navTimeoutMs))
      : 60_000;
  const preset = isPreset(args.preset) ? PRESETS[args.preset] : PRESETS.all;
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
      await page.goto(args.url, { waitUntil: 'load', timeout: navTimeoutMs });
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
    } catch (writeErr) {
      if ((writeErr as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        await unlink(file).catch(() => {});
      }
      throw writeErr;
    } finally {
      src.destroy();
    }
    const { size } = await stat(file);
    const result: TraceResult = { file, bytes: size, recordedS, categories: categories.length };
    if (navError) result.navError = navError;
    return result;
  } finally {
    try {
      complete?.dispose();
    } catch {
      // Never prevent browser.close() from releasing Chrome.
    }
    try {
      await browser?.close();
    } catch {
      // Ignore close error during teardown.
    }
  }
}

export function howToOpen(r: TraceResult, format: 'json' | 'proto'): string {
  const safeBytes = Number.isFinite(r?.bytes) && r.bytes >= 0 ? r.bytes : 0;
  const safeS = Number.isFinite(r?.recordedS) && r.recordedS >= 0 ? r.recordedS : 0;
  const safeCats = Number.isFinite(r?.categories) && r.categories >= 0 ? r.categories : 0;
  const mb = (safeBytes / 1e6).toFixed(1);
  const lines = [
    ...(r?.navError ? [`page did not finish loading: ${r.navError}`] : []),
    `wrote ${r?.file ?? ''} (${mb} MB, ${safeS.toFixed(1)} s, ${safeCats} categories)`,
    'Perfetto: open https://ui.perfetto.dev and drag the file in (it stays in your browser).',
  ];
  if (format === 'json') {
    lines.push('DevTools: Performance panel > Load profile (the up-arrow button), pick the file.');
  } else {
    lines.push('DevTools cannot open proto traces; record with --format json for that.');
  }
  return lines.join('\n');
}
