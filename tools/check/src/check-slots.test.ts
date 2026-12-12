import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireCheckSlot,
  CI_CHECK_SLOTS,
  DEFAULT_CHECK_SLOTS,
  defaultCheckSlotDir,
  resolveCheckConcurrency,
  resolveCheckSlots,
} from './check-slots.ts';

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

describe('resolveCheckSlots & resolveCheckConcurrency', () => {
  it('defaults to 2 slots locally, 1 on CI, and honors ARCWARD_CHECK_SLOTS', () => {
    expect(resolveCheckSlots({})).toBe(DEFAULT_CHECK_SLOTS);
    expect(resolveCheckSlots({ CI: 'true' })).toBe(CI_CHECK_SLOTS);
    expect(resolveCheckSlots({ CI: 'false' })).toBe(DEFAULT_CHECK_SLOTS);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: '3' })).toBe(3);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: '0' })).toBe(0);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'off' })).toBe(0);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'NONE' })).toBe(0);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: '999' })).toBe(64);
    expect(resolveCheckSlots({ ARCWARD_CHECK_SLOTS: 'invalid' })).toBe(DEFAULT_CHECK_SLOTS);
  });

  it('bounds Turbo concurrency to 2 in multi-slot mode and respects ARCWARD_CHECK_CONCURRENCY', () => {
    expect(resolveCheckConcurrency({ slots: 2, cores: 16, env: {} })).toBe(2);
    expect(resolveCheckConcurrency({ slots: 1, cores: 16, env: {} })).toBe(4);
    expect(resolveCheckConcurrency({ slots: 1, cores: 4, env: {} })).toBe(2);
    expect(resolveCheckConcurrency({ slots: 0, cores: 16, env: {} })).toBe(4);
    expect(
      resolveCheckConcurrency({ slots: 2, cores: 16, env: { ARCWARD_CHECK_CONCURRENCY: '5' } }),
    ).toBe(5);
    expect(
      resolveCheckConcurrency({ slots: 2, cores: 16, env: { ARCWARD_CHECK_CONCURRENCY: '0' } }),
    ).toBe(2);
  });

  it('resolves ARCWARD_CHECK_SLOT_DIR overrides cleanly', () => {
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
