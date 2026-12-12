import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ensureMigratedD1Template,
  isTransientWranglerError,
  resetMigratedD1TemplateCache,
  runWithTransientRetry,
} from './d1-template.ts';

const createdDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-d1-template-test-'));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetMigratedD1TemplateCache();
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('D1 migration template & transient retry helper (#5184)', () => {
  it('classifies local socket/startup errors as transient and SQL syntax errors as non-transient', () => {
    expect(
      isTransientWranglerError(
        Object.assign(new Error('Command failed: wrangler d1 migrations apply'), {
          stderr: '✘ [ERROR] connect ETIMEDOUT 127.0.0.1:59835',
        }),
      ),
    ).toBe(true);
    expect(isTransientWranglerError(new Error('connect ECONNREFUSED 127.0.0.1:8787'))).toBe(true);
    expect(isTransientWranglerError(new Error('listen EADDRINUSE: address already in use'))).toBe(
      true,
    );
    expect(isTransientWranglerError(new Error('SQLITE_ERROR: near "SELECT": syntax error'))).toBe(
      false,
    );
  });

  it('retries transient errors with backoff and fails immediately on non-transient errors', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const result = await runWithTransientRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error('wrangler failed'), {
            stderr: 'connect ETIMEDOUT 127.0.0.1:59835',
          });
        }
        return 'migrated';
      },
      {
        maxAttempts: 3,
        baseDelayMs: 100,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    expect(result).toBe('migrated');
    expect(attempts).toBe(3);
    expect(delays).toEqual([100, 200]);

    let sqlAttempts = 0;
    await expect(
      runWithTransientRetry(
        async () => {
          sqlAttempts += 1;
          throw new Error('SQLITE_ERROR: duplicate column name');
        },
        { maxAttempts: 3, baseDelayMs: 10, sleep: async () => {} },
      ),
    ).rejects.toThrow('duplicate column name');
    expect(sqlAttempts).toBe(1);
  });

  it('runs migrations strictly once across concurrent in-process callers and retries cleanly after failure', async () => {
    const root = makeTempRoot();
    let runs = 0;
    const apply = async (stateDir: string) => {
      runs += 1;
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(join(stateDir, 'schema.txt'), `run-${runs}`);
    };

    const dirs = await Promise.all(
      Array.from({ length: 5 }, () =>
        ensureMigratedD1Template(root, apply, { sleep: async () => {} }),
      ),
    );
    expect(runs).toBe(1);
    expect(new Set(dirs).size).toBe(1);
    const firstDir = dirs[0];
    if (!firstDir) throw new Error('expected state dir');
    expect(readFileSync(join(firstDir, 'schema.txt'), 'utf8')).toBe('run-1');

    // A failing run must clear its lock and cache so a follow-up call can succeed cleanly.
    const root2 = makeTempRoot();
    await expect(
      ensureMigratedD1Template(
        root2,
        async () => {
          throw new Error('SQLITE_ERROR: bad migration');
        },
        { maxAttempts: 1, sleep: async () => {} },
      ),
    ).rejects.toThrow('bad migration');

    const recovered = await ensureMigratedD1Template(
      root2,
      async (stateDir) => {
        mkdirSync(stateDir, { recursive: true });
        writeFileSync(join(stateDir, 'schema.txt'), 'recovered');
      },
      { maxAttempts: 1, sleep: async () => {} },
    );
    expect(readFileSync(join(recovered, 'schema.txt'), 'utf8')).toBe('recovered');
  });

  it('waits for a cross-process lock holder to publish state + ready without re-running migrations', async () => {
    const root = makeTempRoot();
    const lockDir = join(root, 'lock');
    mkdirSync(lockDir);

    let pollCount = 0;
    let localRuns = 0;
    const stateDir = await ensureMigratedD1Template(
      root,
      async () => {
        localRuns += 1;
      },
      {
        pollMs: 1,
        sleep: async () => {
          pollCount += 1;
          if (pollCount === 2) {
            // Simulate sibling Vitest worker publishing state + ready and releasing lock.
            mkdirSync(join(root, 'state'), { recursive: true });
            writeFileSync(join(root, 'state', 'db.sqlite'), 'migrated-by-sibling');
            writeFileSync(join(root, 'ready'), 'ok\n');
            rmSync(lockDir, { recursive: true, force: true });
          }
        },
      },
    );
    expect(localRuns).toBe(0);
    expect(pollCount).toBe(2);
    expect(readFileSync(join(stateDir, 'db.sqlite'), 'utf8')).toBe('migrated-by-sibling');
  });
});
