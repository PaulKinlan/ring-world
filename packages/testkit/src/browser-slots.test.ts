import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireBrowserSlot,
  CI_BROWSER_SLOTS,
  DEFAULT_BROWSER_SLOTS,
  defaultBrowserSlots,
  defaultSlotDir,
  isCiEnv,
  isPidAlive,
  MAX_BROWSER_SLOTS,
} from './browser-slots.ts';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-testkit-slots-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('browser-slots', () => {
  it('parses ARCWARD_BROWSER_SLOTS or falls back to CI_BROWSER_SLOTS / DEFAULT_BROWSER_SLOTS', () => {
    expect(isCiEnv({})).toBe(false);
    expect(isCiEnv({ CI: '' })).toBe(false);
    expect(isCiEnv({ CI: '0' })).toBe(false);
    expect(isCiEnv({ CI: 'false' })).toBe(false);
    expect(isCiEnv({ CI: 'FALSE' })).toBe(false);
    expect(isCiEnv({ CI: 'true' })).toBe(true);
    expect(isCiEnv({ CI: '1' })).toBe(true);

    expect(defaultBrowserSlots({})).toBe(DEFAULT_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ CI: 'false' })).toBe(DEFAULT_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ CI: 'true' })).toBe(CI_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ CI: '1' })).toBe(CI_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ CI: 'true', ARCWARD_BROWSER_SLOTS: '3' })).toBe(3);
    expect(defaultBrowserSlots({ CI: 'true', ARCWARD_BROWSER_SLOTS: '0' })).toBe(CI_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '5' })).toBe(5);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: ' 2 ' })).toBe(2);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '0' })).toBe(DEFAULT_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '-3' })).toBe(DEFAULT_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: 'abc' })).toBe(DEFAULT_BROWSER_SLOTS);
  });

  it('uses shared /tmp path on POSIX unless ARCWARD_BROWSER_SLOT_DIR overrides it', () => {
    expect(defaultSlotDir({ ARCWARD_BROWSER_SLOT_DIR: '/custom/dir' }, 'darwin')).toBe(
      '/custom/dir',
    );
    expect(defaultSlotDir({}, 'darwin')).toMatch(/^\/tmp\/arcward-testkit-browser-slots-/);
    expect(defaultSlotDir({}, 'linux')).toMatch(/^\/tmp\/arcward-testkit-browser-slots-/);
    expect(defaultSlotDir({}, 'win32')).toContain('arcward-testkit-browser-slots');
  });

  it('detects live vs dead PIDs accurately', () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(-1)).toBe(false);
    expect(isPidAlive(1.5)).toBe(false);

    // Spawn a short-lived process that exits immediately so we get a genuinely dead PID.
    const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    expect(exited.status).toBe(0);
    expect(exited.pid).toBeGreaterThan(0);
    expect(isPidAlive(exited.pid)).toBe(false);
  });

  it('enforces the slot cap and hands off freed slots cleanly', async () => {
    const dir = makeTempDir();
    const first = await acquireBrowserSlot({ dir, slots: 2, pollIntervalMs: 10 });
    const second = await acquireBrowserSlot({ dir, slots: 2, pollIntervalMs: 10 });
    expect(first.slot).not.toBe(second.slot);

    let thirdAcquired = false;
    const thirdPromise = acquireBrowserSlot({
      dir,
      slots: 2,
      pollIntervalMs: 10,
      waitTimeoutMs: 5_000,
    }).then((lease) => {
      thirdAcquired = true;
      return lease;
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(thirdAcquired).toBe(false);

    first.release();
    // Releasing twice must be a safe no-op.
    first.release();

    const third = await thirdPromise;
    expect(third.slot).toBe(first.slot);

    second.release();
    third.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('reclaims stale locks owned by dead PIDs', async () => {
    const dir = makeTempDir();
    const stalePath = join(dir, 'slot-0.lock');
    writeFileSync(
      stalePath,
      JSON.stringify({ pid: 999_999_999, acquiredAt: Date.now(), token: 'dead-owner' }),
    );

    const lease = await acquireBrowserSlot({
      dir,
      slots: 1,
      pollIntervalMs: 10,
      isPidAlive: () => false,
    });
    expect(lease.slot).toBe(0);
    expect(lease.token).not.toBe('dead-owner');
    lease.release();
    expect(existsSync(stalePath)).toBe(false);
  });

  it('reclaims expired leases without allowing the old holder to delete the new lock', async () => {
    const dir = makeTempDir();
    let clock = 1_000_000;
    const oldLease = await acquireBrowserSlot({
      dir,
      slots: 1,
      maxLeaseMs: 5_000,
      now: () => clock,
      pollIntervalMs: 10,
    });

    clock += 10_000;
    const newLease = await acquireBrowserSlot({
      dir,
      slots: 1,
      maxLeaseMs: 5_000,
      now: () => clock,
      pollIntervalMs: 10,
    });
    expect(newLease.slot).toBe(0);
    expect(newLease.token).not.toBe(oldLease.token);

    // Delayed release by the old holder must not remove the new holder's lock file.
    oldLease.release();
    expect(existsSync(newLease.lockPath)).toBe(true);
    const onDisk = JSON.parse(readFileSync(newLease.lockPath, 'utf8')) as { token: string };
    expect(onDisk.token).toBe(newLease.token);

    newLease.release();
    expect(existsSync(newLease.lockPath)).toBe(false);
  });

  it('aborts promptly when shouldAbort returns true or waitTimeoutMs expires', async () => {
    const dir = makeTempDir();
    const holder = await acquireBrowserSlot({ dir, slots: 1, pollIntervalMs: 10 });
    try {
      let abort = false;
      setTimeout(() => {
        abort = true;
      }, 25);
      await expect(
        acquireBrowserSlot({
          dir,
          slots: 1,
          pollIntervalMs: 10,
          waitTimeoutMs: 5_000,
          shouldAbort: () => abort,
        }),
      ).rejects.toThrow(/Aborted waiting for browser test slot/);

      await expect(
        acquireBrowserSlot({
          dir,
          slots: 1,
          pollIntervalMs: 10,
          waitTimeoutMs: 40,
        }),
      ).rejects.toThrow(/Timed out after 40ms/);
    } finally {
      holder.release();
    }
  });

  it('bounds concurrency across 8 parallel child processes without collisions or leaks', async () => {
    const dir = makeTempDir();
    const eventsFile = join(dir, 'events.ndjson');
    const slotModulePath = new URL('./browser-slots.ts', import.meta.url).href;
    const workerScript = `
      import { appendFileSync } from 'node:fs';
      import { acquireBrowserSlot } from ${JSON.stringify(slotModulePath)};
      const lease = await acquireBrowserSlot({
        dir: process.env.TEST_SLOT_DIR,
        slots: 2,
        prefix: 'stress',
        pollIntervalMs: 15,
        waitTimeoutMs: 15_000,
      });
      try {
        appendFileSync(process.env.TEST_EVENTS, JSON.stringify({ ev: 'enter', pid: process.pid, slot: lease.slot, t: Date.now() }) + '\\n');
        await new Promise((r) => setTimeout(r, 35));
        appendFileSync(process.env.TEST_EVENTS, JSON.stringify({ ev: 'exit', pid: process.pid, slot: lease.slot, t: Date.now() }) + '\\n');
      } finally {
        lease.release();
      }
    `;

    const children = Array.from(
      { length: 8 },
      () =>
        new Promise<number>((resolve, reject) => {
          const child = spawn(process.execPath, ['--input-type=module', '-e', workerScript], {
            env: { ...process.env, TEST_SLOT_DIR: dir, TEST_EVENTS: eventsFile },
            stdio: ['ignore', 'ignore', 'pipe'],
          });
          let stderr = '';
          child.stderr.on('data', (d) => {
            stderr += d.toString();
          });
          child.on('error', reject);
          child.on('close', (code) => {
            if (code !== 0) reject(new Error(`child exited ${code}: ${stderr}`));
            else resolve(code);
          });
        }),
    );

    await Promise.all(children);

    const events = readFileSync(eventsFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { ev: 'enter' | 'exit'; pid: number; slot: number });
    expect(events).toHaveLength(16);

    const activeSlots = new Set<number>();
    let peakActive = 0;
    for (const e of events) {
      if (e.ev === 'enter') {
        expect(activeSlots.has(e.slot)).toBe(false);
        activeSlots.add(e.slot);
        peakActive = Math.max(peakActive, activeSlots.size);
      } else {
        activeSlots.delete(e.slot);
      }
    }
    expect(peakActive).toBeLessThanOrEqual(2);
    expect(activeSlots.size).toBe(0);

    const remainingLocks = readdirSync(dir).filter(
      (name) => name.endsWith('.lock') || name.endsWith('.reclaim'),
    );
    expect(remainingLocks).toEqual([]);
  });

  it('guards nullish env/options and non-finite slots, waitTimeoutMs, maxLeaseMs, and pollIntervalMs', async () => {
    expect(isCiEnv(null as unknown as Record<string, string | undefined>)).toBe(false);
    expect(defaultBrowserSlots(null as unknown as Record<string, string | undefined>)).toBe(
      DEFAULT_BROWSER_SLOTS,
    );
    expect(typeof defaultSlotDir(null as unknown as Record<string, string | undefined>)).toBe(
      'string',
    );

    // slots: NaN must fall back to default positive slot count instead of probing 0 slots.
    const dir = makeTempDir();
    const lease = await acquireBrowserSlot({
      dir,
      slots: Number.NaN,
      waitTimeoutMs: 500,
      maxLeaseMs: Number.NaN,
      pollIntervalMs: Number.NaN,
    });
    expect(lease.slot).toBeGreaterThanOrEqual(0);
    lease.release();

    // Corrupted lock payload with non-positive/fractional pid must be treated as invalid/reclaimable.
    writeFileSync(
      join(dir, 'slot-0.lock'),
      JSON.stringify({ pid: -5, acquiredAt: 0, token: 'bad-pid' }),
    );
    const reclaimed = await acquireBrowserSlot({
      dir,
      slots: 1,
      waitTimeoutMs: 500,
      pollIntervalMs: 10,
      now: () => Date.now() + 60_000,
    });
    expect(reclaimed.slot).toBe(0);
    reclaimed.release();
  });

  it('enforces strict env parsing, MAX_BROWSER_SLOTS cap, path-traversal prefix guard, prototype safety, and throwing isPidAlive isolation', async () => {
    // Reject partial/malformed numbers, arrays, and prototype-inherited env keys; cap extreme integers.
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '2abc' })).toBe(DEFAULT_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '1.9' })).toBe(DEFAULT_BROWSER_SLOTS);
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '9999999999999999999999' })).toBe(
      DEFAULT_BROWSER_SLOTS,
    );
    expect(defaultBrowserSlots({ ARCWARD_BROWSER_SLOTS: '500' })).toBe(MAX_BROWSER_SLOTS);
    expect(defaultBrowserSlots([] as unknown as Record<string, string | undefined>)).toBe(
      DEFAULT_BROWSER_SLOTS,
    );
    expect(isCiEnv(Object.create({ CI: 'true' }) as Record<string, string | undefined>)).toBe(
      false,
    );
    expect(
      defaultBrowserSlots(
        Object.create({ ARCWARD_BROWSER_SLOTS: '8' }) as Record<string, string | undefined>,
      ),
    ).toBe(DEFAULT_BROWSER_SLOTS);

    // Path-traversal / separator prefixes must fall back to 'slot' inside dir, never escaping dir.
    const dir = makeTempDir();
    const safeLease = await acquireBrowserSlot({
      dir,
      slots: 1000,
      prefix: '../escaped/prefix',
      pollIntervalMs: 10,
      waitTimeoutMs: 500,
    });
    expect(safeLease.slot).toBeGreaterThanOrEqual(0);
    expect(safeLease.slot).toBeLessThan(MAX_BROWSER_SLOTS);
    expect(safeLease.lockPath).toBe(join(dir, `slot-${safeLease.slot}.lock`));
    safeLease.release();

    // Throwing custom isPidAlive probe must not crash acquisition (conservatively waits/times out).
    const holder = await acquireBrowserSlot({ dir, slots: 1, pollIntervalMs: 10 });
    try {
      await expect(
        acquireBrowserSlot({
          dir,
          slots: 1,
          pollIntervalMs: 10,
          waitTimeoutMs: 30,
          isPidAlive: () => {
            throw new Error('probe exploded');
          },
        }),
      ).rejects.toThrow(/Timed out/);
    } finally {
      holder.release();
    }
  });
});
