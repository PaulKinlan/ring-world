import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestProject } from 'vitest/node';
import {
  acquireBrowserSlot,
  acquireGvsReaderLease,
  acquireProcessGvsReader,
  defaultGvsSlotDir,
  GVS_LOCK_ENV,
  GVS_READER_HELD_ENV,
  importPlaywrightWithRetry,
  isTransientGvsPlaywrightError,
  resilientPlaywright,
} from './index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('gvs-reader cross-worktree protection (#6206)', () => {
  it('resolves defaultGvsSlotDir from ARCWARD_CHECK_SLOT_DIR or os.tmpdir()', () => {
    expect(defaultGvsSlotDir({})).toBe(join(tmpdir(), 'arcward-check-slots'));
    expect(defaultGvsSlotDir({ ARCWARD_CHECK_SLOT_DIR: '  /tmp/custom-slots  ' })).toBe(
      '/tmp/custom-slots',
    );
  });

  it('skips locking when ARCWARD_GVS_LOCK=0 or ARCWARD_GVS_READER_HELD=1', async () => {
    const dir = makeTempDir('testkit-gvs-skip-');
    const disabled = await acquireGvsReaderLease({
      dir,
      env: { [GVS_LOCK_ENV]: '0' },
      waitTimeoutMs: 0,
    });
    expect(disabled.lockPath).toBe('');
    disabled.release();

    const parentHeld = await acquireGvsReaderLease({
      dir,
      env: { [GVS_READER_HELD_ENV]: '1' },
      waitTimeoutMs: 0,
    });
    expect(parentHeld.lockPath).toBe('');
    parentHeld.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('allows concurrent readers, matches tool-check lock format, and blocks while install gate is held', async () => {
    const dir = makeTempDir('testkit-gvs-gate-');
    const gate = await acquireBrowserSlot({
      dir,
      slots: 1,
      prefix: 'gvs-install-gate',
      waitTimeoutMs: 0,
      pollIntervalMs: 5,
    });

    const timeline: string[] = [];
    const readerPending = acquireGvsReaderLease({
      dir,
      env: {},
      waitTimeoutMs: 2_000,
      pollIntervalMs: 10,
    }).then((lease) => {
      timeline.push('reader:acquired');
      return lease;
    });

    await new Promise((r) => setTimeout(r, 80));
    timeline.push('gate:releasing');
    gate.release();

    const lease1 = await readerPending;
    expect(timeline).toEqual(['gate:releasing', 'reader:acquired']);
    expect(lease1.lockPath).toMatch(/gvs-reader-[a-f0-9]+-0\.lock$/);

    // Parallel reader succeeds without waiting for lease1.
    const lease2 = await acquireGvsReaderLease({ dir, env: {}, waitTimeoutMs: 0 });
    expect(readdirSync(dir).sort()).toHaveLength(2);

    lease1.release();
    lease2.release();
    expect(readdirSync(dir)).toEqual([]);

    // Waiting behind a held gate throws cleanly when waitTimeoutMs=0.
    const heldGate = await acquireBrowserSlot({
      dir,
      slots: 1,
      prefix: 'gvs-install-gate',
      waitTimeoutMs: 0,
    });
    try {
      await expect(acquireGvsReaderLease({ dir, env: {}, waitTimeoutMs: 0 })).rejects.toThrow(
        /Timed out/,
      );
    } finally {
      heldGate.release();
    }
  });

  it('shares one process-wide GVS reader lease across concurrent browser projects', async () => {
    const dir = makeTempDir('testkit-gvs-proc-');
    const [leaseA, leaseB] = await Promise.all([
      acquireProcessGvsReader({ dir, env: {}, waitTimeoutMs: 200 }),
      acquireProcessGvsReader({ dir, env: {}, waitTimeoutMs: 200 }),
    ]);
    expect(leaseA.lockPath).toBe(leaseB.lockPath);
    expect(readdirSync(dir)).toHaveLength(1);

    leaseA.release();
    expect(readdirSync(dir)).toHaveLength(1);

    leaseB.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('retries only transient GVS Playwright module-not-found misses', async () => {
    const gvsErr = Object.assign(
      new Error(
        "Cannot find module '<pnpm-store>/v10/links/@/playwright-core/1.65.1/abc/node_modules/playwright-core/package.json' from lib/coreBundle.js",
      ),
      { code: 'MODULE_NOT_FOUND' },
    );
    expect(isTransientGvsPlaywrightError(gvsErr)).toBe(true);
    expect(
      isTransientGvsPlaywrightError(
        new Error('Outer load failure', {
          cause: Object.assign(new Error('ENOENT: .../v10/links/@/playwright/lib/index.js'), {
            code: 'ENOENT',
          }),
        }),
      ),
    ).toBe(true);
    expect(
      isTransientGvsPlaywrightError(
        new Error("browserType.launch: Executable doesn't exist at /cache/chromium"),
      ),
    ).toBe(false);
    expect(
      isTransientGvsPlaywrightError(
        new Error('Please run the following command to download new browsers'),
      ),
    ).toBe(false);

    let attempts = 0;
    const fakeModule = { chromium: {} } as unknown as typeof import('playwright');
    const loaded = await importPlaywrightWithRetry({
      importer: async () => {
        attempts++;
        if (attempts < 3) throw gvsErr;
        return fakeModule;
      },
      maxAttempts: 4,
      backoffMs: 1,
    });
    expect(loaded).toBe(fakeModule);
    expect(attempts).toBe(3);

    const deterministic = new SyntaxError('Unexpected token in playwright config');
    let detAttempts = 0;
    await expect(
      importPlaywrightWithRetry({
        importer: async () => {
          detAttempts++;
          throw deterministic;
        },
        maxAttempts: 4,
        backoffMs: 1,
      }),
    ).rejects.toThrow('Unexpected token');
    expect(detAttempts).toBe(1);
  });

  it('holds gvsReader before acquiring browser slot and across ResilientPlaywrightProvider lifetime', async () => {
    const gvsDir = makeTempDir('testkit-provider-gvs-');
    const slotDir = makeTempDir('testkit-provider-browser-');
    const pw = await import('playwright');
    const fakeBrowser = {
      isConnected: () => true,
      close: vi.fn(async () => {}),
    } as unknown as Awaited<ReturnType<typeof pw.chromium.connect>>;
    const connectSpy = vi.spyOn(pw.chromium, 'connect').mockResolvedValueOnce(fakeBrowser);

    const gate = await acquireBrowserSlot({
      dir: gvsDir,
      slots: 1,
      prefix: 'gvs-install-gate',
      waitTimeoutMs: 0,
    });

    const project = {
      config: { browser: { name: 'chromium', headless: true } },
      vitest: { config: { inspector: { enabled: false } }, onCancel: () => () => {} },
      browser: { registerCommand: vi.fn() },
    } as unknown as TestProject;

    const providerOpt = resilientPlaywright({
      connectOptions: { wsEndpoint: 'ws://127.0.0.1:49999/shared' },
      slotOptions: { dir: slotDir, slots: 1, pollIntervalMs: 5 },
      gvsSlotOptions: { dir: gvsDir, env: {}, waitTimeoutMs: 2_000, pollIntervalMs: 10 },
    });

    const pendingProvider = providerOpt.providerFactory(project);
    await new Promise((r) => setTimeout(r, 80));
    // Must wait behind GVS install gate WITHOUT locking any Chromium browser slot yet.
    expect(readdirSync(slotDir)).toEqual([]);
    expect(connectSpy).not.toHaveBeenCalled();

    gate.release();
    const provider = await pendingProvider;
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(readdirSync(gvsDir).some((f) => /^gvs-reader-[a-f0-9]+-0\.lock$/.test(f))).toBe(true);
    expect(readdirSync(slotDir)).toHaveLength(1);

    await provider.close();
    expect(readdirSync(gvsDir)).toEqual([]);
    expect(readdirSync(slotDir)).toEqual([]);
  });
});
