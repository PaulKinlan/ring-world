// Resilient Playwright browser provider wrapper for Vitest browser mode (issue #354).
//
// Wraps `@vitest/browser-playwright` to fix four failure modes under concurrent test runs:
// 1. Disables Vitest's unguarded `prewarm` hook so Chromium processes are never spawned
//    before a cross-process browser slot is acquired.
// 2. Acquires a cross-process browser slot inside `providerFactory` — BEFORE Vitest calls
//    `_openBrowserPage` and BEFORE `connectTimeout` starts ticking — so queued packages
//    never time out waiting for a busy host.
// 3. Launches Chromium AND runs a quick `newContext -> newPage -> evaluate` readiness probe
//    behind a brief cross-process launch gate with bounded timeouts (20 s launch / 15 s
//    probe instead of Playwright's 180 s default) and automatic retries on startup/GPU
//    deadlocks. Because Chromium is launched with `--no-startup-window`, the first page
//    is what initializes the renderer and macOS Metal GPU process.
// 4. Bounds `openPage` (avoiding Vitest's `page.goto(url, { timeout: 0 })` infinite hang)
//    and `close` (avoiding 30 s hangs before releasing the cross-process slot).
import {
  PlaywrightBrowserProvider,
  type PlaywrightProviderOptions,
  playwright,
} from '@vitest/browser-playwright';
import type { Browser, BrowserContext, LaunchOptions } from 'playwright';
import type {
  BrowserProvider,
  BrowserProviderCloseOptions,
  BrowserProviderOption,
  TestProject,
} from 'vitest/node';
import {
  type AcquireSlotOptions,
  acquireBrowserSlot,
  defaultSlotDir,
  type SlotLease,
} from './browser-slots.ts';

/**
 * Per-attempt timeout for `playwright.chromium.launch()`.
 * Playwright's default is 180 s (longer than Vitest's 60 s connectTimeout), so a Chromium
 * process that deadlocks during macOS startup otherwise burns the full connect timeout and
 * then hangs `close()` for another 30 s. Healthy launches finish in 0.5-4 s.
 */
export const BROWSER_LAUNCH_TIMEOUT_MS = 20_000;

/**
 * Per-attempt timeout for the post-launch readiness probe (`newContext -> newPage -> evaluate`).
 * Proves the renderer and GPU process initialized cleanly before handing the browser to Vitest.
 */
export const BROWSER_PROBE_TIMEOUT_MS = 15_000;

/**
 * Per-attempt timeout for `openPage` (Vitest calls `page.goto(url, { timeout: 0 })`, which
 * can otherwise hang for the full `connectTimeout` if a tab stalls).
 */
export const BROWSER_OPEN_PAGE_TIMEOUT_MS = 30_000;

/** Per-attempt timeout when connecting to a shared Chromium BrowserServer (`ARCWARD_BROWSER_WS_ENDPOINT`). */
export const BROWSER_CONNECT_ENDPOINT_TIMEOUT_MS = 5_000;

/** Bounded close timeout when discarding a wedged browser or releasing a slot. */
const BROWSER_CLOSE_TIMEOUT_MS = 10_000;

/** Short close timeout when cleaning up a failed launch/probe attempt before retrying. */
const RETRY_DISPOSE_TIMEOUT_MS = 3_000;

/** Maximum Chromium launch attempts before failing the run. */
export const BROWSER_LAUNCH_MAX_ATTEMPTS = 3;

/** Maximum `openPage` attempts per session before propagating an error. */
const OPEN_PAGE_MAX_ATTEMPTS = 2;

/** Lease cap for the short-lived cross-process launch gate (covers one launch + probe). */
const LAUNCH_GATE_MAX_LEASE_MS = 60_000;

/** Base delay between retry attempts after a failed/timed-out launch. */
const LAUNCH_RETRY_BACKOFF_MS = 250;

/** Maximum safe 32-bit signed delay for `setTimeout`. */
const MAX_TIMEOUT_MS = 2_147_483_647;

function sanitizeTimeoutMs(ms: number | undefined, fallback: number): number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0
    ? Math.min(Math.floor(ms), MAX_TIMEOUT_MS)
    : fallback;
}

export interface ResilientPlaywrightOptions extends PlaywrightProviderOptions {
  /** Override per-attempt launch timeout in ms (default: `BROWSER_LAUNCH_TIMEOUT_MS`). */
  launchTimeoutMs?: number;
  /** Override post-launch readiness probe timeout in ms (default: `BROWSER_PROBE_TIMEOUT_MS`). */
  probeTimeoutMs?: number;
  /** Override per-attempt `openPage` timeout in ms (default: `BROWSER_OPEN_PAGE_TIMEOUT_MS`). */
  openPageTimeoutMs?: number;
  /** Override max launch attempts (default: `BROWSER_LAUNCH_MAX_ATTEMPTS`). */
  maxLaunchAttempts?: number;
  /** Override cross-process browser slot options (primarily for tests). */
  slotOptions?: AcquireSlotOptions;
  /** Override launch retry backoff base in ms (primarily for tests). */
  retryBackoffMs?: number;
}

export interface LaunchWithRetryOptions {
  launch: (options: LaunchOptions) => Promise<Browser>;
  launchOptions: LaunchOptions;
  /** Optional post-launch probe to confirm renderer + GPU startup did not deadlock. */
  probe?: (browser: Browser) => Promise<void>;
  maxAttempts?: number;
  retryBackoffMs?: number;
  acquireLaunchGate?: () => Promise<SlotLease>;
  onRetry?: (attempt: number, error: unknown) => void;
}

const NON_RETRYABLE_ERROR_PATTERNS = [
  /executable doesn't exist/i,
  /failed to launch.*enoent/i,
  /eacces/i,
  /permission denied/i,
  /please run the following command to download new browsers/i,
];

/** Returns false for deterministic configuration errors that retrying cannot fix. */
export function isRetryableLaunchError(error: unknown): boolean {
  let message = '';
  if (error instanceof Error) {
    try {
      message = error.message;
    } catch {
      message = '';
    }
  } else {
    try {
      message = String(error);
    } catch {
      message = '';
    }
  }
  return !NON_RETRYABLE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  const safeMs = sanitizeTimeoutMs(timeoutMs, BROWSER_PROBE_TIMEOUT_MS);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message));
    }, safeMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function safeDispose(fn: () => Promise<unknown>, timeoutMs: number): Promise<void> {
  try {
    await withTimeout(fn(), timeoutMs, 'dispose timed out');
  } catch {
    // Best-effort cleanup of a wedged browser/context/page.
  }
}

/**
 * Verifies that a newly launched Chromium instance can create a context, open a page,
 * and evaluate JavaScript — proving that its renderer and GPU processes initialized cleanly.
 */
export async function probeBrowserReady(
  browser: Browser,
  timeoutMs: number = BROWSER_PROBE_TIMEOUT_MS,
): Promise<void> {
  const holder: { context: BrowserContext | null } = { context: null };
  let finished = false;
  const runProbe = async (): Promise<void> => {
    const context = await browser.newContext();
    if (finished) {
      void safeDispose(() => context.close(), RETRY_DISPOSE_TIMEOUT_MS);
      return;
    }
    holder.context = context;
    const page = await context.newPage();
    if (finished) return;
    await page.evaluate(() => 1);
  };
  try {
    await withTimeout(
      runProbe(),
      timeoutMs,
      `Chromium readiness probe timed out after ${timeoutMs}ms`,
    );
  } finally {
    finished = true;
    const toClose = holder.context;
    holder.context = null;
    if (toClose) {
      await safeDispose(() => toClose.close(), RETRY_DISPOSE_TIMEOUT_MS);
    }
  }
}

/**
 * Launches Chromium behind an optional cross-process launch gate, optionally probes
 * page readiness, and retries transient startup timeouts or deadlocks up to `maxAttempts`.
 */
export async function launchChromiumWithRetry(options: LaunchWithRetryOptions): Promise<Browser> {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    typeof options.launch !== 'function'
  ) {
    throw new TypeError('launchChromiumWithRetry: options.launch must be a function');
  }
  const maxAttempts =
    typeof options.maxAttempts === 'number' && Number.isFinite(options.maxAttempts)
      ? Math.max(1, Math.floor(options.maxAttempts))
      : BROWSER_LAUNCH_MAX_ATTEMPTS;
  const retryBackoffMs =
    typeof options.retryBackoffMs === 'number' &&
    Number.isFinite(options.retryBackoffMs) &&
    options.retryBackoffMs >= 0
      ? Math.min(options.retryBackoffMs, MAX_TIMEOUT_MS)
      : LAUNCH_RETRY_BACKOFF_MS;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const gate = options.acquireLaunchGate ? await options.acquireLaunchGate() : null;
    let browser: Browser | null = null;
    try {
      browser = await options.launch(options.launchOptions);
      if (!browser || typeof browser.isConnected !== 'function' || !browser.isConnected()) {
        throw new Error('Chromium launched but disconnected before session setup');
      }
      if (options.probe) {
        await options.probe(browser);
      }
      return browser;
    } catch (error) {
      lastError = error;
      if (browser && typeof browser.close === 'function') {
        const failedBrowser = browser;
        await safeDispose(() => failedBrowser.close(), RETRY_DISPOSE_TIMEOUT_MS);
      }
      if (attempt >= maxAttempts || !isRetryableLaunchError(error)) {
        throw error;
      }
      try {
        options.onRetry?.(attempt, error);
      } catch {
        // Retry callbacks must not abort retries or mask launch errors.
      }
    } finally {
      try {
        gate?.release();
      } catch {
        // Best-effort gate release must not leak a launched browser or mask launch errors.
      }
    }
    if (retryBackoffMs > 0) {
      await sleep(Math.min(MAX_TIMEOUT_MS, retryBackoffMs * attempt));
    }
  }

  throw lastError;
}

function resolveChromiumLaunchOptions(
  project: TestProject,
  providerOptions: PlaywrightProviderOptions,
  launchTimeoutMs: number,
): LaunchOptions {
  const browser = project.config.browser;
  const inspector = project.vitest.config.inspector;
  const baseLaunch = providerOptions.launchOptions ?? {};
  const args = [...(baseLaunch.args ?? [])];

  if (inspector.enabled) {
    const port = inspector.port || 9229;
    args.push(`--remote-debugging-port=${port}`);
  }
  if (browser.ui && !args.includes('--start-maximized') && !args.includes('--start-fullscreen')) {
    args.push('--start-maximized');
  }

  const resolved: LaunchOptions = {
    ...baseLaunch,
    args,
    headless: browser.headless,
    timeout: sanitizeTimeoutMs(baseLaunch.timeout, launchTimeoutMs),
  };
  if (typeof browser.trace === 'object' && browser.trace.tracesDir) {
    resolved.tracesDir = browser.trace.tracesDir;
  }
  return resolved;
}

export class ResilientPlaywrightProvider extends PlaywrightBrowserProvider {
  private readonly slot: SlotLease;
  private readonly openPageTimeoutMs: number;
  private readonly launchFreshBrowser: (() => Promise<Browser>) | null;
  private readonly onCloseStart?: () => void;
  private readonly offCancel?: () => void;
  private replacingBrowser: Promise<Browser> | null = null;
  private isClosing = false;

  constructor(
    project: TestProject,
    options: PlaywrightProviderOptions,
    slot: SlotLease,
    openPageTimeoutMs: number,
    launchFreshBrowser: (() => Promise<Browser>) | null,
    onCloseStart?: () => void,
    offCancel?: () => void,
  ) {
    super(project, options);
    this.slot = slot;
    this.openPageTimeoutMs = openPageTimeoutMs;
    this.launchFreshBrowser = launchFreshBrowser;
    this.onCloseStart = onCloseStart;
    this.offCancel = offCancel;
  }

  private async replaceBrowser(): Promise<void> {
    if (!this.launchFreshBrowser) return;
    if (this.isClosing) {
      throw new Error('[vitest] The provider was closed.');
    }
    if (!this.replacingBrowser) {
      const launch = this.launchFreshBrowser;
      const oldBrowser = this.browser;
      this.browser = null;
      this.replacingBrowser = (async () => {
        if (oldBrowser) {
          await safeDispose(() => oldBrowser.close(), RETRY_DISPOSE_TIMEOUT_MS);
        }
        if (this.isClosing) {
          throw new Error('[vitest] The provider was closed.');
        }
        const fresh = await launch();
        if (this.isClosing) {
          await safeDispose(() => fresh.close(), RETRY_DISPOSE_TIMEOUT_MS);
          throw new Error('[vitest] The provider was closed.');
        }
        this.browser = fresh;
        return fresh;
      })().finally(() => {
        this.replacingBrowser = null;
      });
    }
    await this.replacingBrowser;
  }

  override async openPage(
    sessionId: string,
    url: string,
    options: { parallel: boolean },
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= OPEN_PAGE_MAX_ATTEMPTS; attempt++) {
      try {
        if (this.replacingBrowser) {
          await this.replacingBrowser;
        }
        await withTimeout(
          super.openPage(sessionId, url, options),
          this.openPageTimeoutMs,
          `Opening browser page for session "${sessionId}" timed out after ${this.openPageTimeoutMs}ms`,
        );
        return;
      } catch (error) {
        lastError = error;
        if (this.isClosing || attempt >= OPEN_PAGE_MAX_ATTEMPTS) {
          throw error;
        }
        // Clean up any half-opened page/context for this session before retrying.
        const stuckPage = this.pages.get(sessionId);
        if (stuckPage) {
          this.pages.delete(sessionId);
          await safeDispose(() => stuckPage.close(), RETRY_DISPOSE_TIMEOUT_MS);
        }
        const stuckContext = this.contexts.get(sessionId);
        if (stuckContext) {
          this.contexts.delete(sessionId);
          await safeDispose(() => stuckContext.close(), RETRY_DISPOSE_TIMEOUT_MS);
        }
        // If no other sessions are using this browser (or a replacement is already in
        // flight), share a single replacement launch so concurrent retries never leak a
        // duplicate Chromium process.
        if (
          this.replacingBrowser ||
          (this.pages.size === 0 && this.contexts.size === 0 && this.launchFreshBrowser)
        ) {
          await this.replaceBrowser();
        }
      }
    }
    throw lastError;
  }

  override async close(options?: BrowserProviderCloseOptions): Promise<void> {
    this.isClosing = true;
    try {
      this.onCloseStart?.();
      if (this.replacingBrowser) {
        const pending = this.replacingBrowser;
        await safeDispose(() => pending, BROWSER_CLOSE_TIMEOUT_MS);
      }
      // Never keep a browser warm across slot release, and bound close() so a wedged
      // Chromium process cannot hold the cross-process slot for Vitest's full 30 s timeout.
      await safeDispose(
        () => super.close({ ...options, keepWarm: false }),
        BROWSER_CLOSE_TIMEOUT_MS,
      );
    } finally {
      try {
        this.offCancel?.();
      } catch {
        // Best-effort cancellation unsubscribe.
      }
      try {
        this.slot.release();
      } catch {
        // Best-effort slot release.
      }
    }
  }
}

interface SharedProcessSlot {
  lease: SlotLease | null;
  pending: Promise<SlotLease> | null;
  refs: number;
  abortChecks: Set<() => boolean>;
}

const sharedProcessSlots = new Map<string, SharedProcessSlot>();

/**
 * Acquires a host browser slot shared (ref-counted) across all browser projects inside the
 * same Node/Vitest process. Vitest 5.1 initializes all browser projects' `providerFactory`
 * calls concurrently via `Promise.all` before scheduling any tests; sharing one host slot
 * per Vitest process prevents self-deadlock when a single Vitest run defines more browser
 * projects than `ARCWARD_BROWSER_SLOTS` (e.g. 2 browser projects with `slots = 1`), while
 * still enforcing the host-wide cap across separate Vitest processes and agents.
 */
export async function acquireProcessBrowserSlot(
  options: AcquireSlotOptions = {},
): Promise<SlotLease> {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const dir =
    typeof opts.dir === 'string' && opts.dir.trim().length > 0 ? opts.dir.trim() : defaultSlotDir();
  const prefix =
    typeof opts.prefix === 'string' && opts.prefix.trim().length > 0
      ? opts.prefix.trim()
      : 'browser';
  const key = `${dir}\0${prefix}`;
  const check = typeof opts.shouldAbort === 'function' ? opts.shouldAbort : () => false;

  let entry = sharedProcessSlots.get(key);
  if (!entry) {
    entry = { lease: null, pending: null, refs: 0, abortChecks: new Set() };
    sharedProcessSlots.set(key, entry);
  }
  const activeEntry = entry;
  activeEntry.refs++;
  activeEntry.abortChecks.add(check);

  if (!activeEntry.lease && !activeEntry.pending) {
    activeEntry.pending = acquireBrowserSlot({
      ...opts,
      dir,
      prefix,
      shouldAbort: () =>
        activeEntry.abortChecks.size > 0 &&
        Array.from(activeEntry.abortChecks).every((predicate) => {
          try {
            return Boolean(predicate());
          } catch {
            return false;
          }
        }),
    });
  }
  const pendingPromise = activeEntry.pending;

  let lease: SlotLease;
  try {
    lease = activeEntry.lease ?? (await (pendingPromise as Promise<SlotLease>));
    if (sharedProcessSlots.get(key) === activeEntry) {
      activeEntry.lease = lease;
      if (activeEntry.pending === pendingPromise) {
        activeEntry.pending = null;
      }
    }
  } catch (error) {
    activeEntry.abortChecks.delete(check);
    if (activeEntry.pending === pendingPromise) {
      activeEntry.pending = null;
    }
    activeEntry.refs--;
    if (activeEntry.refs === 0 && sharedProcessSlots.get(key) === activeEntry) {
      sharedProcessSlots.delete(key);
    }
    throw error;
  } finally {
    activeEntry.abortChecks.delete(check);
  }

  let released = false;
  return {
    slot: lease.slot,
    lockPath: lease.lockPath,
    token: lease.token,
    release() {
      if (released) return;
      released = true;
      activeEntry.refs--;
      if (activeEntry.refs <= 0) {
        if (sharedProcessSlots.get(key) === activeEntry) {
          sharedProcessSlots.delete(key);
        }
        lease.release();
      }
    },
  };
}

export interface SharedBrowserServer {
  /** WebSocket endpoint to pass via `ARCWARD_BROWSER_WS_ENDPOINT`. */
  readonly wsEndpoint: string;
  /** Closes the shared Chromium BrowserServer idempotently with a bounded timeout. */
  close(): Promise<void>;
}

export interface SharedBrowserServerOptions {
  /** Bind address for the WebSocket server (default: `'127.0.0.1'` to avoid macOS IPv6 `::1` connect/openPage stalls). */
  host?: string;
  /** Playwright launch options (defaults to headless Chromium with WebGPU flags). */
  launchOptions?: LaunchOptions;
  /** Per-attempt launch timeout in ms (default: `BROWSER_LAUNCH_TIMEOUT_MS`). */
  launchTimeoutMs?: number;
}

/**
 * Starts one warm Playwright Chromium `BrowserServer` that multiple Vitest packages can
 * connect to via `ARCWARD_BROWSER_WS_ENDPOINT`, avoiding repeated Chromium + GPU process
 * cold launches across a multi-package `pnpm check` run.
 *
 * Binds IPv4 loopback (`127.0.0.1`) by default because Playwright's default IPv6 `ws://[::1]`
 * bind triggers 5–30 s connect/openPage stalls under Vitest browser mode on macOS.
 */
export async function startSharedBrowserServer(
  options: SharedBrowserServerOptions = {},
): Promise<SharedBrowserServer> {
  const safeOpts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const launchTimeoutMs = sanitizeTimeoutMs(safeOpts.launchTimeoutMs, BROWSER_LAUNCH_TIMEOUT_MS);
  const host =
    typeof safeOpts.host === 'string' && safeOpts.host.trim().length > 0
      ? safeOpts.host.trim()
      : '127.0.0.1';
  const pw = await import('playwright');
  const server = await pw.chromium.launchServer({
    host,
    headless: true,
    ...safeOpts.launchOptions,
    timeout: sanitizeTimeoutMs(safeOpts.launchOptions?.timeout, launchTimeoutMs),
  });
  const wsEndpoint = server.wsEndpoint();
  let closed = false;
  return {
    wsEndpoint,
    async close() {
      if (closed) return;
      closed = true;
      await safeDispose(() => server.close(), BROWSER_CLOSE_TIMEOUT_MS);
    },
  };
}

/**
 * Drop-in replacement for `@vitest/browser-playwright`'s `playwright()` provider that
 * coordinates cross-process Chromium concurrency and retries transient startup hangs.
 */
export function resilientPlaywright(
  options: ResilientPlaywrightOptions = {},
): BrowserProviderOption<PlaywrightProviderOptions> {
  const safeOpts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const {
    launchTimeoutMs: rawLaunchTimeoutMs,
    probeTimeoutMs: rawProbeTimeoutMs,
    openPageTimeoutMs: rawOpenPageTimeoutMs,
    maxLaunchAttempts: rawMaxLaunchAttempts,
    slotOptions,
    retryBackoffMs: rawRetryBackoffMs,
    ...providerOptions
  } = safeOpts;
  const launchTimeoutMs = sanitizeTimeoutMs(rawLaunchTimeoutMs, BROWSER_LAUNCH_TIMEOUT_MS);
  const probeTimeoutMs = sanitizeTimeoutMs(rawProbeTimeoutMs, BROWSER_PROBE_TIMEOUT_MS);
  const openPageTimeoutMs = sanitizeTimeoutMs(rawOpenPageTimeoutMs, BROWSER_OPEN_PAGE_TIMEOUT_MS);
  const maxLaunchAttempts =
    typeof rawMaxLaunchAttempts === 'number' && Number.isFinite(rawMaxLaunchAttempts)
      ? Math.max(1, Math.floor(rawMaxLaunchAttempts))
      : BROWSER_LAUNCH_MAX_ATTEMPTS;
  const retryBackoffMs =
    typeof rawRetryBackoffMs === 'number' &&
    Number.isFinite(rawRetryBackoffMs) &&
    rawRetryBackoffMs >= 0
      ? Math.min(rawRetryBackoffMs, MAX_TIMEOUT_MS)
      : LAUNCH_RETRY_BACKOFF_MS;

  const baseLaunchOptions =
    providerOptions.launchOptions &&
    typeof providerOptions.launchOptions === 'object' &&
    !Array.isArray(providerOptions.launchOptions)
      ? providerOptions.launchOptions
      : undefined;
  const effectiveProviderOptions: PlaywrightProviderOptions = {
    ...providerOptions,
    launchOptions: {
      ...baseLaunchOptions,
      timeout: sanitizeTimeoutMs(baseLaunchOptions?.timeout, launchTimeoutMs),
    },
  };

  const base = playwright(effectiveProviderOptions);

  // Vitest's `getBrowserProvider` awaits `providerFactory(project)` before opening any
  // browser session or starting `connectTimeout`, though its TS declaration omits `Awaitable`.
  const asyncProviderFactory = async (project: TestProject): Promise<BrowserProvider> => {
    let cancelled = false;
    let closing = false;
    const offCancel = project.vitest.onCancel(() => {
      cancelled = true;
    });
    const shouldAbort = () => cancelled || closing;

    let slot: SlotLease | null = null;
    let browser: Browser | null = null;
    try {
      slot = await acquireProcessBrowserSlot({
        ...slotOptions,
        prefix: slotOptions?.prefix ?? 'browser',
        shouldAbort,
      });

      const wsEndpoint =
        typeof effectiveProviderOptions.connectOptions?.wsEndpoint === 'string' &&
        effectiveProviderOptions.connectOptions.wsEndpoint.trim().length > 0
          ? effectiveProviderOptions.connectOptions.wsEndpoint.trim()
          : undefined;

      const shouldLaunchLocalChromium =
        project.config.browser.name === 'chromium' && !effectiveProviderOptions.persistentContext;

      const launchFreshBrowser = shouldLaunchLocalChromium
        ? async (): Promise<Browser> => {
            const pw = await import('playwright');
            const launchOptions = resolveChromiumLaunchOptions(
              project,
              effectiveProviderOptions,
              launchTimeoutMs,
            );
            return launchChromiumWithRetry({
              launch: (opts) => pw.chromium.launch(opts),
              launchOptions,
              probe: (launched) => probeBrowserReady(launched, probeTimeoutMs),
              maxAttempts: maxLaunchAttempts,
              retryBackoffMs,
              acquireLaunchGate: () =>
                acquireBrowserSlot({
                  ...slotOptions,
                  slots: 1,
                  prefix: 'launch-gate',
                  maxLeaseMs: LAUNCH_GATE_MAX_LEASE_MS,
                  shouldAbort,
                }),
            });
          }
        : null;

      let activeProviderOptions: PlaywrightProviderOptions = effectiveProviderOptions;
      const connectOpts = effectiveProviderOptions.connectOptions;
      if (wsEndpoint && connectOpts && project.config.browser.name === 'chromium') {
        try {
          const pw = await import('playwright');
          const { wsEndpoint: _ignored, ...restConnect } = connectOpts;
          const connected = await withTimeout(
            pw.chromium.connect(wsEndpoint, {
              ...restConnect,
              timeout: sanitizeTimeoutMs(restConnect.timeout, BROWSER_CONNECT_ENDPOINT_TIMEOUT_MS),
            }),
            BROWSER_CONNECT_ENDPOINT_TIMEOUT_MS,
            `Connecting to shared Chromium server timed out after ${BROWSER_CONNECT_ENDPOINT_TIMEOUT_MS}ms`,
          );
          if (connected.isConnected()) {
            browser = connected;
          } else {
            await safeDispose(() => connected.close(), RETRY_DISPOSE_TIMEOUT_MS);
          }
        } catch {
          // Shared Chromium server unreachable or stale: fall back seamlessly to a local launch.
          browser = null;
        }
        if (!browser) {
          const { connectOptions: _drop, ...fallbackProviderOptions } = effectiveProviderOptions;
          activeProviderOptions = fallbackProviderOptions;
        }
      }

      if (!browser && launchFreshBrowser && !activeProviderOptions.connectOptions) {
        browser = await launchFreshBrowser();
      }

      const provider = new ResilientPlaywrightProvider(
        project,
        activeProviderOptions,
        slot,
        openPageTimeoutMs,
        launchFreshBrowser,
        () => {
          closing = true;
        },
        offCancel,
      );
      if (browser) {
        provider.browser = browser;
      }
      return provider;
    } catch (error) {
      try {
        offCancel();
      } catch {
        // Best-effort cancellation unsubscribe must not skip browser/slot cleanup.
      }
      if (browser && typeof browser.close === 'function') {
        const failedBrowser = browser;
        await safeDispose(() => failedBrowser.close(), RETRY_DISPOSE_TIMEOUT_MS);
      }
      try {
        slot?.release();
      } catch {
        // Best-effort slot release must not mask the original launch error.
      }
      throw error;
    }
  };

  return {
    ...base,
    // Omit `prewarm`: Vitest's prewarm launches Chromium immediately before the browser
    // pool runs and outside our cross-process slot semaphore / retry wrapper.
    prewarm: undefined,
    providerFactory: asyncProviderFactory as unknown as (project: TestProject) => BrowserProvider,
  };
}
