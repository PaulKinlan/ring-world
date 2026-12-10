import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlaywrightBrowserProvider } from '@vitest/browser-playwright';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestProject } from 'vitest/node';
import { acquireBrowserSlot, type SlotLease } from './browser-slots.ts';
import {
  acquireProcessBrowserSlot,
  BROWSER_LAUNCH_TIMEOUT_MS,
  isRetryableLaunchError,
  launchChromiumWithRetry,
  probeBrowserReady,
  ResilientPlaywrightProvider,
  resilientPlaywright,
} from './provider.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-testkit-provider-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function fakeBrowser(connected = true): Browser {
  return {
    isConnected: vi.fn(() => connected),
    close: vi.fn(async () => {}),
  } as unknown as Browser;
}

describe('resilientPlaywright provider', () => {
  it('omits Vitest prewarm and sets a bounded launch timeout by default', () => {
    const provider = resilientPlaywright();
    expect(provider.name).toBe('playwright');
    expect(provider.prewarm).toBeUndefined();
    expect(provider.options?.launchOptions?.timeout).toBe(BROWSER_LAUNCH_TIMEOUT_MS);

    const custom = resilientPlaywright({ launchOptions: { timeout: 12_345 } });
    expect(custom.options?.launchOptions?.timeout).toBe(12_345);
  });

  it('classifies transient launch failures as retryable and missing-binary errors as fatal', () => {
    expect(isRetryableLaunchError(new Error('browserType.launch: Timeout 20000ms exceeded.'))).toBe(
      true,
    );
    expect(
      isRetryableLaunchError(new Error('Target page, context or browser has been closed')),
    ).toBe(true);
    expect(
      isRetryableLaunchError(
        new Error("browserType.launch: Executable doesn't exist at /missing/chrome"),
      ),
    ).toBe(false);
    expect(isRetryableLaunchError(new Error('spawn EACCES'))).toBe(false);
    expect(
      isRetryableLaunchError(
        new Error('Please run the following command to download new browsers'),
      ),
    ).toBe(false);
  });

  it('retries transient launch timeouts and disconnected browsers before succeeding', async () => {
    const disconnected = fakeBrowser(false);
    const healthy = fakeBrowser(true);
    let calls = 0;
    const retries: number[] = [];

    const browser = await launchChromiumWithRetry({
      launch: async () => {
        calls++;
        if (calls === 1) throw new Error('browserType.launch: Timeout 20000ms exceeded.');
        if (calls === 2) return disconnected;
        return healthy;
      },
      launchOptions: { headless: true, timeout: 5_000 },
      maxAttempts: 3,
      retryBackoffMs: 0,
      onRetry: (attempt) => retries.push(attempt),
    });

    expect(browser).toBe(healthy);
    expect(calls).toBe(3);
    expect(retries).toEqual([1, 2]);
    expect(disconnected.close).toHaveBeenCalledTimes(1);
  });

  it('does not retry fatal missing-executable errors', async () => {
    let calls = 0;
    await expect(
      launchChromiumWithRetry({
        launch: async () => {
          calls++;
          throw new Error("Executable doesn't exist at /nope/chromium");
        },
        launchOptions: { headless: true },
        maxAttempts: 3,
        retryBackoffMs: 0,
      }),
    ).rejects.toThrow(/Executable doesn't exist/);
    expect(calls).toBe(1);
  });

  it('serializes concurrent launches behind the launch gate and releases the gate on failure', async () => {
    const dir = makeTempDir();
    let inFlight = 0;
    let peakInFlight = 0;

    const runOne = (failFirst: boolean) => {
      let attempt = 0;
      return launchChromiumWithRetry({
        launch: async () => {
          attempt++;
          inFlight++;
          peakInFlight = Math.max(peakInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 20));
          inFlight--;
          if (failFirst && attempt === 1) {
            throw new Error('browserType.launch: Timeout 20000ms exceeded.');
          }
          return fakeBrowser(true);
        },
        launchOptions: { headless: true },
        maxAttempts: 2,
        retryBackoffMs: 5,
        acquireLaunchGate: () =>
          acquireBrowserSlot({ dir, slots: 1, prefix: 'gate', pollIntervalMs: 5 }),
      });
    };

    const browsers = await Promise.all([runOne(true), runOne(false), runOne(true), runOne(false)]);
    expect(browsers).toHaveLength(4);
    expect(peakInFlight).toBe(1);
    expect(inFlight).toBe(0);
  });

  it('retries when the post-launch readiness probe times out and disposes the wedged browser', async () => {
    const wedged = fakeBrowser(true);
    const healthy = fakeBrowser(true);
    let launches = 0;
    let probes = 0;

    const browser = await launchChromiumWithRetry({
      launch: async () => {
        launches++;
        return launches === 1 ? wedged : healthy;
      },
      launchOptions: { headless: true },
      probe: async () => {
        probes++;
        if (probes === 1) throw new Error('Chromium readiness probe timed out after 15000ms');
      },
      maxAttempts: 2,
      retryBackoffMs: 0,
    });

    expect(browser).toBe(healthy);
    expect(launches).toBe(2);
    expect(probes).toBe(2);
    expect(wedged.close).toHaveBeenCalledTimes(1);
  });

  it('probes a browser context/page/evaluate cycle and closes the probe context', async () => {
    const closeContext = vi.fn(async () => {});
    const evaluate = vi.fn(async () => 1);
    const newPage = vi.fn(async () => ({ evaluate }));
    const newContext = vi.fn(async () => ({ newPage, close: closeContext }));
    const browser = { newContext } as unknown as Browser;

    await probeBrowserReady(browser, 5_000);
    expect(newContext).toHaveBeenCalledTimes(1);
    expect(newPage).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(closeContext).toHaveBeenCalledTimes(1);

    const hungBrowser = {
      newContext: () => new Promise(() => {}),
    } as unknown as Browser;
    await expect(probeBrowserReady(hungBrowser, 25)).rejects.toThrow(
      /Chromium readiness probe timed out after 25ms/,
    );
  });

  it('deduplicates concurrent openPage browser replacements so no Chromium process leaks', async () => {
    const project = {
      config: { browser: { name: 'chromium', headless: true } },
      browser: { registerCommand: vi.fn() },
    } as unknown as TestProject;
    const slot: SlotLease = {
      slot: 0,
      lockPath: '/tmp/fake.lock',
      token: 'tok',
      release: vi.fn(),
    };
    const initialBrowser = fakeBrowser(true);
    const replacementBrowser = fakeBrowser(true);
    const launchFresh = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return replacementBrowser;
    });

    const provider = new ResilientPlaywrightProvider(project, {}, slot, 30, launchFresh);
    provider.browser = initialBrowser;

    const failedOnce = new Set<string>();
    const openPageSpy = vi
      .spyOn(PlaywrightBrowserProvider.prototype, 'openPage')
      .mockImplementation(async (sessionId: string) => {
        if (!failedOnce.has(sessionId)) {
          failedOnce.add(sessionId);
          throw new Error('transient openPage hang');
        }
      });

    try {
      await Promise.all([
        provider.openPage('s1', 'http://localhost:23315/', { parallel: true }),
        provider.openPage('s2', 'http://localhost:23315/', { parallel: true }),
      ]);
      expect(launchFresh).toHaveBeenCalledTimes(1);
      expect(initialBrowser.close).toHaveBeenCalledTimes(1);
      expect(provider.browser).toBe(replacementBrowser);
      await provider.close();
      expect(slot.release).toHaveBeenCalledTimes(1);
    } finally {
      openPageSpy.mockRestore();
    }
  });

  it('disposes an in-flight replacement browser if close() runs mid-relaunch', async () => {
    const project = {
      config: { browser: { name: 'chromium', headless: true } },
      browser: { registerCommand: vi.fn() },
    } as unknown as TestProject;
    const slot: SlotLease = {
      slot: 0,
      lockPath: '/tmp/fake.lock',
      token: 'tok',
      release: vi.fn(),
    };
    const onCloseStart = vi.fn();
    const offCancel = vi.fn();
    const lateBrowser = fakeBrowser(true);
    let resolveLaunch!: (browser: Browser) => void;
    const launchFresh = vi.fn(
      () =>
        new Promise<Browser>((resolve) => {
          resolveLaunch = resolve;
        }),
    );

    const provider = new ResilientPlaywrightProvider(
      project,
      {},
      slot,
      30,
      launchFresh,
      onCloseStart,
      offCancel,
    );
    provider.browser = fakeBrowser(true);

    const openPageSpy = vi
      .spyOn(PlaywrightBrowserProvider.prototype, 'openPage')
      .mockRejectedValue(new Error('transient openPage hang'));

    try {
      const openPromise = provider.openPage('s1', 'http://localhost:23315/', { parallel: false });
      await new Promise((r) => setTimeout(r, 15));
      expect(launchFresh).toHaveBeenCalledTimes(1);

      const closePromise = provider.close();
      expect(onCloseStart).toHaveBeenCalledTimes(1);

      resolveLaunch(lateBrowser);
      await expect(openPromise).rejects.toThrow(/provider was closed/i);
      await closePromise;

      expect(lateBrowser.close).toHaveBeenCalledTimes(1);
      expect(provider.browser).toBeNull();
      expect(offCancel).toHaveBeenCalledTimes(1);
      expect(slot.release).toHaveBeenCalledTimes(1);
    } finally {
      openPageSpy.mockRestore();
    }
  });

  it('shares one host slot across multiple browser projects in the same process without deadlocking when slots=1', async () => {
    const dir = makeTempDir();
    // Simulate Vitest 5.1 initializing two browser projects via Promise.all with slots=1.
    const [leaseA, leaseB] = await Promise.all([
      acquireProcessBrowserSlot({
        dir,
        slots: 1,
        prefix: 'multi-project',
        waitTimeoutMs: 2_000,
        pollIntervalMs: 10,
      }),
      acquireProcessBrowserSlot({
        dir,
        slots: 1,
        prefix: 'multi-project',
        waitTimeoutMs: 2_000,
        pollIntervalMs: 10,
      }),
    ]);

    expect(leaseA.slot).toBe(0);
    expect(leaseB.slot).toBe(0);
    expect(leaseA.token).toBe(leaseB.token);
    expect(existsSync(leaseA.lockPath)).toBe(true);

    // Releasing the first project keeps the host lock until the second project finishes.
    leaseA.release();
    leaseA.release();
    expect(existsSync(leaseA.lockPath)).toBe(true);

    leaseB.release();
    expect(existsSync(leaseA.lockPath)).toBe(false);
  });

  it('guards NaN maxAttempts, throwing gate.release/onRetry/onCloseStart, and null-prototype launch errors', async () => {
    // Null-prototype and throwing-toString errors must not crash isRetryableLaunchError().
    expect(isRetryableLaunchError(Object.create(null))).toBe(true);
    expect(
      isRetryableLaunchError({
        toString() {
          throw new Error('no string');
        },
      }),
    ).toBe(true);

    // maxAttempts: NaN must fall back to default positive attempts instead of skipping the loop.
    const healthy = fakeBrowser(true);
    let attempts = 0;
    const b = await launchChromiumWithRetry({
      launch: async () => {
        attempts++;
        if (attempts === 1) throw new Error('transient');
        return healthy;
      },
      launchOptions: { headless: true },
      maxAttempts: Number.NaN,
      retryBackoffMs: 0,
      onRetry: () => {
        throw new Error('callback exploded');
      },
      acquireLaunchGate: async () => ({
        slot: 0,
        lockPath: '/tmp/fake',
        token: 'tok',
        release() {
          throw new Error('gate release exploded');
        },
      }),
    });
    expect(b).toBe(healthy);
    expect(attempts).toBe(2);

    // Throwing onCloseStart in ResilientPlaywrightProvider.close() must still release the host slot.
    let slotReleased = false;
    let offCancelCalled = false;
    const slot: SlotLease = {
      slot: 0,
      lockPath: '/tmp/fake-close',
      token: 'tok',
      release() {
        slotReleased = true;
      },
    };
    const superCloseSpy = vi
      .spyOn(PlaywrightBrowserProvider.prototype, 'close')
      .mockResolvedValue(undefined);
    try {
      const project = {
        config: { browser: { name: 'chromium', headless: true } },
        browser: { registerCommand: vi.fn() },
      } as unknown as TestProject;
      const provider = new ResilientPlaywrightProvider(
        project,
        {},
        slot,
        1_000,
        null,
        () => {
          throw new Error('onCloseStart boom');
        },
        () => {
          offCancelCalled = true;
        },
      );
      await expect(provider.close()).rejects.toThrow('onCloseStart boom');
      expect(slotReleased).toBe(true);
      expect(offCancelCalled).toBe(true);
    } finally {
      superCloseSpy.mockRestore();
    }
  });

  it('closes late probe BrowserContext after timeout, isolates throwing abort checks, and sanitizes launch timeout overrides', async () => {
    // 1. Late-resolving browser.newContext() after probeBrowserReady times out must still be closed.
    const lateClose = vi.fn(async () => {});
    let resolveContext!: (ctx: {
      newPage: () => Promise<never>;
      close: () => Promise<void>;
    }) => void;
    const slowBrowser = {
      newContext: () =>
        new Promise((resolve) => {
          resolveContext = resolve;
        }),
    } as unknown as Browser;
    await expect(probeBrowserReady(slowBrowser, 15)).rejects.toThrow(/timed out after 15ms/);
    resolveContext({
      newPage: () => new Promise(() => {}),
      close: lateClose,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(lateClose).toHaveBeenCalledTimes(1);

    // 2. Invalid/undefined launchOptions.timeout must not wipe out the bounded default timeout.
    const sanitized = resilientPlaywright({
      launchOptions: { timeout: undefined },
    });
    expect(sanitized.options?.launchOptions?.timeout).toBe(BROWSER_LAUNCH_TIMEOUT_MS);
    const nanTimeout = resilientPlaywright({
      launchOptions: { timeout: Number.NaN },
    });
    expect(nanTimeout.options?.launchOptions?.timeout).toBe(BROWSER_LAUNCH_TIMEOUT_MS);

    // 3. Throwing shouldAbort on one waiter must not crash a sibling acquireProcessBrowserSlot waiter.
    const dir = makeTempDir();
    const blocker = await acquireBrowserSlot({
      dir,
      slots: 1,
      prefix: 'iso-abort',
      pollIntervalMs: 10,
    });
    setTimeout(() => blocker.release(), 35);
    const [a, b] = await Promise.all([
      acquireProcessBrowserSlot({
        dir,
        slots: 1,
        prefix: 'iso-abort',
        pollIntervalMs: 10,
        waitTimeoutMs: 2_000,
        shouldAbort: () => {
          throw new Error('abort check boom');
        },
      }),
      acquireProcessBrowserSlot({
        dir,
        slots: 1,
        prefix: 'iso-abort',
        pollIntervalMs: 10,
        waitTimeoutMs: 2_000,
        shouldAbort: () => false,
      }),
    ]);
    expect(a.slot).toBe(0);
    expect(b.slot).toBe(0);
    a.release();
    b.release();

    // 4. Null/invalid launch options throw TypeError cleanly instead of unhandled property access.
    await expect(
      launchChromiumWithRetry(null as unknown as import('./provider.ts').LaunchWithRetryOptions),
    ).rejects.toThrow(TypeError);
  });

  it('connects to a shared BrowserServer wsEndpoint when reachable and falls back cleanly when unreachable', async () => {
    const pw = await import('playwright');
    const sharedBrowser = fakeBrowser(true);
    const localBrowser = fakeBrowser(true);
    const connectSpy = vi.spyOn(pw.chromium, 'connect');
    const launchSpy = vi.spyOn(pw.chromium, 'launch');
    const dir = makeTempDir();
    const makeProject = () =>
      ({
        config: { browser: { name: 'chromium', headless: true } },
        vitest: { config: { inspector: { enabled: false } }, onCancel: () => () => {} },
        browser: { registerCommand: vi.fn() },
      }) as unknown as TestProject;

    try {
      // 1. Happy path: connects to wsEndpoint without invoking chromium.launch().
      connectSpy.mockResolvedValueOnce(sharedBrowser);
      const connectedOpt = resilientPlaywright({
        connectOptions: { wsEndpoint: 'ws://127.0.0.1:49999/shared' },
        slotOptions: { dir, slots: 2, pollIntervalMs: 5 },
      });
      const provider1 = (await connectedOpt.providerFactory(
        makeProject(),
      )) as ResilientPlaywrightProvider;
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(launchSpy).not.toHaveBeenCalled();
      expect(provider1.browser).toBe(sharedBrowser);
      await provider1.close();

      // 2. Fallback path: unreachable wsEndpoint seamlessly falls back to local chromium.launch().
      connectSpy.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      const closeContext = vi.fn(async () => {});
      const probeLocal = {
        ...localBrowser,
        newContext: vi.fn(async () => ({
          newPage: vi.fn(async () => ({ evaluate: vi.fn(async () => 1) })),
          close: closeContext,
        })),
      } as unknown as Browser;
      launchSpy.mockResolvedValueOnce(probeLocal);
      const fallbackOpt = resilientPlaywright({
        connectOptions: { wsEndpoint: 'ws://127.0.0.1:1/dead' },
        slotOptions: { dir, slots: 2, pollIntervalMs: 5 },
      });
      const provider2 = (await fallbackOpt.providerFactory(
        makeProject(),
      )) as ResilientPlaywrightProvider;
      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(launchSpy).toHaveBeenCalledTimes(1);
      expect(provider2.browser).toBe(probeLocal);
      await provider2.close();
    } finally {
      connectSpy.mockRestore();
      launchSpy.mockRestore();
    }
  });

  it('binds startSharedBrowserServer() to IPv4 loopback 127.0.0.1 by default', async () => {
    const pw = await import('playwright');
    const closeSpy = vi.fn(async () => {});
    const launchServerSpy = vi.spyOn(pw.chromium, 'launchServer').mockResolvedValueOnce({
      wsEndpoint: () => 'ws://127.0.0.1:49998/mock',
      close: closeSpy,
    } as unknown as Awaited<ReturnType<typeof pw.chromium.launchServer>>);
    try {
      const { startSharedBrowserServer } = await import('./provider.ts');
      const handle = await startSharedBrowserServer();
      expect(launchServerSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          host: '127.0.0.1',
          headless: true,
        }),
      );
      expect(handle.wsEndpoint).toBe('ws://127.0.0.1:49998/mock');
      await handle.close();
      await handle.close();
      expect(closeSpy).toHaveBeenCalledTimes(1);
    } finally {
      launchServerSpy.mockRestore();
    }
  });
});
