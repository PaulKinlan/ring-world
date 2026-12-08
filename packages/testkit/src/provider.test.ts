import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireBrowserSlot } from './browser-slots.ts';
import {
  BROWSER_LAUNCH_TIMEOUT_MS,
  isRetryableLaunchError,
  launchChromiumWithRetry,
  probeBrowserReady,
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
});
