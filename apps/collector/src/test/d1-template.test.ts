import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectorMaxWorkers, DEFAULT_COLLECTOR_WORKERS } from '../../vitest.config.ts';
import {
  createAsyncSerializer,
  ensureMigratedD1Template,
  isTransientWranglerError,
  resetMigratedD1TemplateCache,
  runWithTransientRetry,
} from './d1-template.ts';

const createdDirs: string[] = [];

describe('ephemeral collector state', () => {
  it.each(['exit', 'SIGINT', 'SIGTERM'])('cleans up temporary roots on %s', (event) => {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import setup, { D1_TEMPLATE_ROOT_ENV } from './src/test/global-setup.ts';
      import { createCollectorTemp } from './src/test/d1-template.ts';
      setup();
      console.log(JSON.stringify([process.env[D1_TEMPLATE_ROOT_ENV],createCollectorTemp().root]));
      if ('${event}' !== 'exit') {
        setInterval(()=>{}, 1000);
        process.kill(process.pid, '${event}');
      }
    `,
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal ?? result.status, result.stderr).toBe(event === 'exit' ? 0 : event);
    for (const dir of JSON.parse(result.stdout) as string[]) {
      expect(dir.startsWith(join(tmpdir(), 'arcward-collector-'))).toBe(true);
      expect(existsSync(dir)).toBe(false);
    }
  });
  it('starts and disposes a real Worker without touching developer Wrangler state', async () => {
    const { packageDir, startTestWorker } = await import('./worker.ts');
    const dir = join(packageDir, '.wrangler/state');
    const snapshot = () =>
      existsSync(dir)
        ? readdirSync(dir, { recursive: true, encoding: 'utf8' })
            .sort()
            .map((file) => [file, statSync(join(dir, file)).mtimeMs])
        : [];
    const before = snapshot();
    const worker = await startTestWorker();
    try {
      expect(snapshot()).toEqual(before);
    } finally {
      await worker.dispose();
    }
    expect(snapshot()).toEqual(before);
  });
});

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

  it('serializes overlapping worker startup tasks without poisoning the queue after failure (#5475)', async () => {
    const serialize = createAsyncSerializer();
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;

    const runTask = (name: string, shouldFail = false) =>
      serialize(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        events.push(`start:${name}`);
        await new Promise<void>((r) => queueMicrotask(r));
        events.push(`end:${name}`);
        active -= 1;
        if (shouldFail) throw new Error(`boom:${name}`);
        return name;
      });

    const results = await Promise.allSettled([
      runTask('first'),
      runTask('second', true),
      runTask('third'),
    ]);

    expect(maxActive).toBe(1);
    expect(events).toEqual([
      'start:first',
      'end:first',
      'start:second',
      'end:second',
      'start:third',
      'end:third',
    ]);
    expect(results[0]).toEqual({ status: 'fulfilled', value: 'first' });
    expect(results[1]?.status).toBe('rejected');
    expect(results[2]).toEqual({ status: 'fulfilled', value: 'third' });
  });

  it('caps collector Vitest workers at 1 even when ARCWARD_NODE_WORKERS is higher (#5475)', () => {
    expect(DEFAULT_COLLECTOR_WORKERS).toBe(1);
    expect(collectorMaxWorkers(undefined, 14)).toBe(1);
    expect(collectorMaxWorkers('4', 14)).toBe(1);
    expect(collectorMaxWorkers('0', 14)).toBe(1);
    expect(collectorMaxWorkers('invalid', 14)).toBe(1);
  });
});
