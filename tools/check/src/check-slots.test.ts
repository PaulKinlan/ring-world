import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHECK_WAIT_MS_ENV,
  type CheckSlotWaitProgress,
  formatCheckSlotWaitStatus,
  isLowMemoryHost,
  LOW_MEMORY_THRESHOLD_BYTES,
  MAX_CHECK_WAIT_TIMEOUT_MS,
  resolveCheckNodeWorkers,
  resolveCheckWaitTimeoutMs,
} from './check-budget.ts';
import {
  acquireCheckSlot,
  CI_CHECK_SLOTS,
  DEFAULT_CHECK_SLOT_MAX_LEASE_MS,
  DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS,
  DEFAULT_CHECK_SLOTS,
  defaultCheckSlotDir,
  resolveCheckConcurrency,
  resolveCheckSlots,
} from './check-slots.ts';

const GIB = 1024 * 1024 * 1024;
const HIGH_RAM = 16 * GIB;
const LOW_RAM = 8 * GIB;

const tempDirs: string[] = [];

function makeSlotDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-check-slots-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveCheckSlots, resolveCheckConcurrency & memory-aware budgets (#5752)', () => {
  it('defaults to 2 slots on >10 GiB hosts, 1 on CI or <=10 GiB hosts, and honors ARCWARD_CHECK_SLOTS', () => {
    expect(resolveCheckSlots({}, { totalMemBytes: HIGH_RAM })).toBe(DEFAULT_CHECK_SLOTS);
    expect(resolveCheckSlots({ CI: 'true' }, { totalMemBytes: HIGH_RAM })).toBe(CI_CHECK_SLOTS);
    expect(resolveCheckSlots({ CI: 'false' }, { totalMemBytes: HIGH_RAM })).toBe(
      DEFAULT_CHECK_SLOTS,
    );
    expect(resolveCheckSlots({}, { totalMemBytes: LOW_RAM })).toBe(1);
    expect(resolveCheckSlots({}, { totalMemBytes: LOW_MEMORY_THRESHOLD_BYTES })).toBe(1);
    expect(resolveCheckSlots({}, { totalMemBytes: LOW_MEMORY_THRESHOLD_BYTES + 1 })).toBe(
      DEFAULT_CHECK_SLOTS,
    );
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: '3' }, { totalMemBytes: LOW_RAM })).toBe(3);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: '0' }, { totalMemBytes: HIGH_RAM })).toBe(0);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'off' }, { totalMemBytes: HIGH_RAM })).toBe(0);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'NONE' }, { totalMemBytes: HIGH_RAM })).toBe(0);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: '999' }, { totalMemBytes: HIGH_RAM })).toBe(64);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'invalid' }, { totalMemBytes: HIGH_RAM })).toBe(
      DEFAULT_CHECK_SLOTS,
    );
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'invalid' }, { totalMemBytes: LOW_RAM })).toBe(
      1,
    );
  });

  it('bounds DAG concurrency on low-memory hosts and multi-slot hosts, honoring ARCWARD_CHECK_CONCURRENCY', () => {
    expect(resolveCheckConcurrency({ slots: 2, cores: 16, totalMemBytes: HIGH_RAM, env: {} })).toBe(
      2,
    );
    expect(resolveCheckConcurrency({ slots: 1, cores: 16, totalMemBytes: HIGH_RAM, env: {} })).toBe(
      4,
    );
    expect(resolveCheckConcurrency({ slots: 1, cores: 4, totalMemBytes: HIGH_RAM, env: {} })).toBe(
      2,
    );
    expect(resolveCheckConcurrency({ slots: 0, cores: 16, totalMemBytes: HIGH_RAM, env: {} })).toBe(
      4,
    );
    // Low-memory (<= 10 GiB) hosts serialize DAG tasks to 1 to eliminate tsc + Vitest swap thrash.
    expect(resolveCheckConcurrency({ slots: 1, cores: 16, totalMemBytes: LOW_RAM, env: {} })).toBe(
      1,
    );
    expect(
      resolveCheckConcurrency({
        slots: 1,
        cores: 16,
        totalMemBytes: LOW_MEMORY_THRESHOLD_BYTES,
        env: {},
      }),
    ).toBe(1);
    expect(
      resolveCheckConcurrency({
        slots: 2,
        cores: 16,
        totalMemBytes: LOW_RAM,
        env: { ARCWARD_CHECK_CONCURRENCY: '3' },
      }),
    ).toBe(3);
    expect(
      resolveCheckConcurrency({
        slots: 2,
        cores: 16,
        totalMemBytes: HIGH_RAM,
        env: { ARCWARD_CHECK_CONCURRENCY: '5' },
      }),
    ).toBe(5);
    expect(
      resolveCheckConcurrency({
        slots: 2,
        cores: 16,
        totalMemBytes: HIGH_RAM,
        env: { ARCWARD_CHECK_CONCURRENCY: '0' },
      }),
    ).toBe(2);
  });

  it('caps ARCWARD_NODE_WORKERS to 1 on <=10 GiB hosts unless caller overrides it', () => {
    expect(isLowMemoryHost(LOW_RAM)).toBe(true);
    expect(isLowMemoryHost(LOW_MEMORY_THRESHOLD_BYTES)).toBe(true);
    expect(isLowMemoryHost(HIGH_RAM)).toBe(false);

    expect(resolveCheckNodeWorkers({ totalMemBytes: LOW_RAM, env: {} })).toBe(1);
    expect(resolveCheckNodeWorkers({ totalMemBytes: HIGH_RAM, env: {} })).toBeUndefined();
    expect(
      resolveCheckNodeWorkers({ totalMemBytes: LOW_RAM, env: { ARCWARD_NODE_WORKERS: '2' } }),
    ).toBeUndefined();
  });

  it('resolves ARCWARD_CHECK_WAIT_MS and ARCWARD_CHECK_SLOT_DIR overrides cleanly (#5733)', () => {
    expect(DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS).toBe(25 * 60_000);
    expect(DEFAULT_CHECK_SLOT_MAX_LEASE_MS).toBe(30 * 60_000);
    expect(resolveCheckWaitTimeoutMs({})).toBe(DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS);
    expect(resolveCheckWaitTimeoutMs({ [CHECK_WAIT_MS_ENV]: '0' })).toBe(0);
    expect(resolveCheckWaitTimeoutMs({ [CHECK_WAIT_MS_ENV]: '1200000' })).toBe(1_200_000);
    expect(resolveCheckWaitTimeoutMs({ [CHECK_WAIT_MS_ENV]: '999999999' })).toBe(
      MAX_CHECK_WAIT_TIMEOUT_MS,
    );
    expect(resolveCheckWaitTimeoutMs({ [CHECK_WAIT_MS_ENV]: '-5' })).toBe(
      DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS,
    );
    expect(resolveCheckWaitTimeoutMs({ [CHECK_WAIT_MS_ENV]: 'abc' })).toBe(
      DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS,
    );

    expect(defaultCheckSlotDir({})).toBe(join(tmpdir(), 'arcward-check-slots'));
    expect(defaultCheckSlotDir({ ARCWARD_CHECK_SLOT_DIR: ' /tmp/custom-slots ' })).toBe(
      '/tmp/custom-slots',
    );
  });
});

describe('acquireCheckSlot', () => {
  it('returns null when disabled via slots=0 or ARCWARD_CHECK_SLOTS=off', async () => {
    const dir = makeSlotDir();
    expect(await acquireCheckSlot({ slots: 0, dir })).toBeNull();
    expect(await acquireCheckSlot({ env: { ARCWARD_CHECK_SLOTS: 'off' }, dir })).toBeNull();
  });

  it('bounds concurrency to N slots, blocks until release, and cleans up idempotently', async () => {
    const dir = makeSlotDir();
    const lease1 = await acquireCheckSlot({ slots: 2, dir, prefix: 'check' });
    const lease2 = await acquireCheckSlot({ slots: 2, dir, prefix: 'check' });
    expect(lease1).not.toBeNull();
    expect(lease2).not.toBeNull();
    if (!lease1 || !lease2) return;

    expect(lease1.slot).not.toBe(lease2.slot);
    expect(existsSync(lease1.lockPath)).toBe(true);
    expect(existsSync(lease2.lockPath)).toBe(true);

    let thirdAcquired = false;
    const thirdPromise = acquireCheckSlot({
      slots: 2,
      dir,
      prefix: 'check',
      pollIntervalMs: 10,
      waitTimeoutMs: 2_000,
    }).then((lease) => {
      thirdAcquired = true;
      return lease;
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(thirdAcquired).toBe(false);

    lease1.release();
    lease1.release(); // idempotent
    expect(existsSync(lease1.lockPath)).toBe(false);

    const lease3 = await thirdPromise;
    expect(thirdAcquired).toBe(true);
    expect(lease3?.slot).toBe(lease1.slot);

    lease2.release();
    lease3?.release();
  });

  it('reclaims stale dead-PID locks and honors token-verified release', async () => {
    const dir = makeSlotDir();
    const lockPath = join(dir, 'check-0.lock');
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999, acquiredAt: Date.now(), token: 'dead-token' }),
      'utf8',
    );

    const lease = await acquireCheckSlot({
      slots: 1,
      dir,
      prefix: 'check',
      isPidAlive: () => false,
    });
    expect(lease).not.toBeNull();
    if (!lease) return;

    const current = JSON.parse(readFileSync(lease.lockPath, 'utf8')) as {
      pid: number;
      token: string;
    };
    expect(current.pid).toBe(process.pid);
    expect(current.token).toBe(lease.token);

    lease.release();
    expect(existsSync(lease.lockPath)).toBe(false);
  });

  it('reclaims expired live-PID locks and refuses to let expired holders unlink replacement locks', async () => {
    const dir = makeSlotDir();
    let clock = 1_000;
    const first = await acquireCheckSlot({
      slots: 1,
      dir,
      prefix: 'check',
      now: () => clock,
      maxLeaseMs: 100,
    });
    expect(first).not.toBeNull();
    if (!first) return;

    clock = 1_200;
    const replacement = await acquireCheckSlot({
      slots: 1,
      dir,
      prefix: 'check',
      now: () => clock,
      maxLeaseMs: 100,
      isPidAlive: () => true,
    });
    expect(replacement).not.toBeNull();
    if (!replacement) return;

    first.release();
    expect(existsSync(replacement.lockPath)).toBe(true);
    const payload = JSON.parse(readFileSync(replacement.lockPath, 'utf8')) as { token: string };
    expect(payload.token).toBe(replacement.token);

    replacement.release();
    expect(existsSync(replacement.lockPath)).toBe(false);
  });

  it('emits periodic queue diagnostics with active PIDs, honors ARCWARD_CHECK_WAIT_MS, and reports holders on timeout (#5733)', async () => {
    const dir = makeSlotDir();
    const holderStart = 10_000;
    writeFileSync(
      join(dir, 'check-0.lock'),
      JSON.stringify({ pid: 42424, acquiredAt: holderStart, token: 'holder-0' }),
      'utf8',
    );
    writeFileSync(
      join(dir, 'check-1.lock'),
      JSON.stringify({ pid: 42425, acquiredAt: holderStart - 24_000, token: 'holder-1' }),
      'utf8',
    );

    const events: CheckSlotWaitProgress[] = [];
    let clock = holderStart + 640_000; // 10m40s elapsed on slot 0, 11m04s on slot 1
    let firstCall = true;
    let reads = 0;

    await expect(
      acquireCheckSlot({
        slots: 2,
        dir,
        prefix: 'check',
        pollIntervalMs: 1,
        progressIntervalMs: 30_000,
        env: { [CHECK_WAIT_MS_ENV]: '65000' },
        isPidAlive: () => true,
        now: () => {
          // Advance 2s per clock probe (~10s per poll cycle across 2 slots) so progress fires
          // multiple times before hitting the 65s ARCWARD_CHECK_WAIT_MS deadline.
          const current = clock;
          if (reads++ > 0) clock += 2_000;
          return current;
        },
        onProgress: (info) => {
          events.push(info);
          if (firstCall) {
            firstCall = false;
            // Verify throwing in diagnostic callback never aborts waiting.
            throw new Error('logger failure');
          }
        },
      }),
    ).rejects.toThrow(/Timed out after 65000ms.*active: slot 0 pid=42424.*slot 1 pid=42425/);

    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[1]?.waitedMs).toBeGreaterThanOrEqual(30_000);
    expect(events[0]?.holders.map((h) => h.pid)).toEqual([42424, 42425]);
    const formatted = formatCheckSlotWaitStatus(events[0] as CheckSlotWaitProgress);
    expect(formatted).toContain('waiting for check slot (0/2 free');
    expect(formatted).toContain('slot 0 pid=42424');
    expect(formatted).toContain('slot 1 pid=42425');
    expect(formatted).toContain(CHECK_WAIT_MS_ENV);
  });

  it('aborts promptly when shouldAbort returns true and times out cleanly when full', async () => {
    const dir = makeSlotDir();
    const held = await acquireCheckSlot({ slots: 1, dir, prefix: 'check' });
    expect(held).not.toBeNull();
    if (!held) return;

    let aborted = false;
    setTimeout(() => {
      aborted = true;
    }, 20);
    await expect(
      acquireCheckSlot({
        slots: 1,
        dir,
        prefix: 'check',
        pollIntervalMs: 5,
        waitTimeoutMs: 5_000,
        shouldAbort: () => aborted,
      }),
    ).rejects.toThrow(/Aborted waiting/);

    let clock = 0;
    await expect(
      acquireCheckSlot({
        slots: 1,
        dir,
        prefix: 'check',
        pollIntervalMs: 5,
        waitTimeoutMs: 10,
        now: () => {
          clock += 20;
          return clock;
        },
      }),
    ).rejects.toThrow(/Timed out/);

    held.release();
  });
});
