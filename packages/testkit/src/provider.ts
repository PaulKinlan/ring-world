// Resilient Playwright browser provider wrapper for Vitest browser mode (issue #354).
//
// Wraps `@vitest/browser-playwright` to fix three failure modes under concurrent test runs:
// 1. Disables Vitest's unguarded `prewarm` hook so Chromium processes are never spawned
//    before a cross-process browser slot is acquired.
// 2. Acquires a cross-process browser slot inside `providerFactory` — BEFORE Vitest calls
//    `_openBrowserPage` and BEFORE `connectTimeout` starts ticking — so queued packages
//    never time out waiting for a busy host.
// 3. Launches Chromium inside `providerFactory` behind a brief cross-process launch gate
//    with a bounded launch timeout (default 20 s instead of Playwright's 180 s default)
//    and automatic retries on transient startup deadlocks.
import {
  PlaywrightBrowserProvider,
  type PlaywrightProviderOptions,
  playwright,
} from '@vitest/browser-playwright';
import type { Browser, LaunchOptions } from 'playwright';
import type {
  BrowserProvider,
  BrowserProviderCloseOptions,
  BrowserProviderOption,
  TestProject,
} from 'vitest/node';
import { type AcquireSlotOptions, acquireBrowserSlot, type SlotLease } from './browser-slots.ts';

/**
 * Per-attempt timeout for `playwright.chromium.launch()`.
 * Playwright's default is 180 s (longer than Vitest's 60 s connectTimeout), so a Chromium
 * process that deadlocks during macOS startup otherwise burns the full connect timeout and
 * then hangs `close()` for another 30 s. Healthy launches finish in 0.5-4 s.
 */
export const BROWSER_LAUNCH_TIMEOUT_MS = 20_000;

/** Maximum Chromium launch attempts before failing the run. */
export const BROWSER_LAUNCH_MAX_ATTEMPTS = 3;

/** Lease cap for the short-lived cross-process launch gate (covers a single launch attempt). */
const LAUNCH_GATE_MAX_LEASE_MS = 60_000;

/** Base delay between retry attempts after a failed/timed-out launch. */
const LAUNCH_RETRY_BACKOFF_MS = 250;

export interface ResilientPlaywrightOptions extends PlaywrightProviderOptions {
  /** Override per-attempt launch timeout in ms (default: `BROWSER_LAUNCH_TIMEOUT_MS`). */
  launchTimeoutMs?: number;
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
  const message = error instanceof Error ? error.message : String(error);
  return !NON_RETRYABLE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Launches Chromium behind an optional cross-process launch gate, retrying transient
 * startup timeouts or deadlocks up to `maxAttempts` times.
 */
export async function launchChromiumWithRetry(options: LaunchWithRetryOptions): Promise<Browser> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? BROWSER_LAUNCH_MAX_ATTEMPTS);
  const retryBackoffMs = options.retryBackoffMs ?? LAUNCH_RETRY_BACKOFF_MS;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const gate = options.acquireLaunchGate ? await options.acquireLaunchGate() : null;
    try {
      const browser = await options.launch(options.launchOptions);
      if (browser.isConnected()) {
        return browser;
      }
      await browser.close().catch(() => {});
      throw new Error('Chromium launched but disconnected before session setup');
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isRetryableLaunchError(error)) {
        throw error;
      }
      options.onRetry?.(attempt, error);
    } finally {
      gate?.release();
    }
    if (retryBackoffMs > 0) {
      await sleep(retryBackoffMs * attempt);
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
    timeout: baseLaunch.timeout ?? launchTimeoutMs,
  };
  if (typeof browser.trace === 'object' && browser.trace.tracesDir) {
    resolved.tracesDir = browser.trace.tracesDir;
  }
  return resolved;
}

class ResilientPlaywrightProvider extends PlaywrightBrowserProvider {
  private readonly slot: SlotLease;

  constructor(project: TestProject, options: PlaywrightProviderOptions, slot: SlotLease) {
    super(project, options);
    this.slot = slot;
  }

  override async close(options?: BrowserProviderCloseOptions): Promise<void> {
    try {
      // Never keep a browser warm across slot release: releasing the slot only after
      // Chromium exits keeps active host browser count strictly within the slot cap.
      await super.close({ ...options, keepWarm: false });
    } finally {
      this.slot.release();
    }
  }
}

/**
 * Drop-in replacement for `@vitest/browser-playwright`'s `playwright()` provider that
 * coordinates cross-process Chromium concurrency and retries transient startup hangs.
 */
export function resilientPlaywright(
  options: ResilientPlaywrightOptions = {},
): BrowserProviderOption<PlaywrightProviderOptions> {
  const {
    launchTimeoutMs = BROWSER_LAUNCH_TIMEOUT_MS,
    maxLaunchAttempts = BROWSER_LAUNCH_MAX_ATTEMPTS,
    slotOptions,
    retryBackoffMs = LAUNCH_RETRY_BACKOFF_MS,
    ...providerOptions
  } = options;

  const effectiveProviderOptions: PlaywrightProviderOptions = {
    ...providerOptions,
    launchOptions: {
      timeout: launchTimeoutMs,
      ...providerOptions.launchOptions,
    },
  };

  const base = playwright(effectiveProviderOptions);

  // Vitest's `getBrowserProvider` awaits `providerFactory(project)` before opening any
  // browser session or starting `connectTimeout`, though its TS declaration omits `Awaitable`.
  const asyncProviderFactory = async (project: TestProject): Promise<BrowserProvider> => {
    let cancelled = false;
    const offCancel = project.vitest.onCancel(() => {
      cancelled = true;
    });
    const shouldAbort = () => cancelled;

    let slot: SlotLease | null = null;
    let browser: Browser | null = null;
    try {
      slot = await acquireBrowserSlot({
        ...slotOptions,
        prefix: slotOptions?.prefix ?? 'browser',
        shouldAbort,
      });

      const shouldPrelaunchChromium =
        project.config.browser.name === 'chromium' &&
        !effectiveProviderOptions.connectOptions &&
        !effectiveProviderOptions.persistentContext;

      if (shouldPrelaunchChromium) {
        const pw = await import('playwright');
        const launchOptions = resolveChromiumLaunchOptions(
          project,
          effectiveProviderOptions,
          launchTimeoutMs,
        );
        browser = await launchChromiumWithRetry({
          launch: (opts) => pw.chromium.launch(opts),
          launchOptions,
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

      const provider = new ResilientPlaywrightProvider(project, effectiveProviderOptions, slot);
      if (browser) {
        provider.browser = browser;
      }
      return provider;
    } catch (error) {
      await browser?.close().catch(() => {});
      slot?.release();
      throw error;
    } finally {
      offCancel();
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
