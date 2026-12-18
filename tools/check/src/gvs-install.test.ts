import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSafeInstallPlan,
  buildSafeReadPlan,
  GVS_LOCK_ENV,
  GVS_READER_HELD_ENV,
  INSTALL_ISOLATED_ENV,
  isGvsLockEnabled,
  isPathInsideDir,
  PNPM_BIN_ENV,
  resolveInstallIsolation,
  runSafeGvsRead,
  runSafePnpmInstall,
  withGvsStoreAccess,
} from './gvs-install.ts';
import { readWorkspace } from './workspace.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('gvs-install cross-worktree reader-writer lock (#5724)', () => {
  it('guards direct Vitest commands, including later commands in compound scripts (#7163)', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const unguarded: string[] = [];
    for (const { dir } of readWorkspace(root)) {
      const { scripts } = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
      for (const [name, command] of Object.entries<string>(scripts ?? {})) {
        // Core changes land separately (#7171).
        if (dir === 'packages/core' && (name === 'test' || name === 'test:node')) continue;
        if (/(?:^|\s)vitest\s/.test(command)) unguarded.push(`${dir}:${name}`);
      }
    }
    expect(unguarded).toEqual([]);
  });

  it('protects focused UI tests before Vitest loads and releases the reader on exit (#7158)', () => {
    const dir = makeTempDir('gvs-focused-');
    const probe = join(makeTempDir('gvs-probe-'), 'probe.cjs');
    // Observe the actual CLI handoff without running a second test suite.
    writeFileSync(
      probe,
      `if (require('node:path').basename(process.argv[1] ?? '') === 'vitest.mjs') {
        const locks = require('node:fs').readdirSync(process.env.ARCWARD_CHECK_SLOT_DIR);
        console.log('vitest-reader:', process.env.ARCWARD_GVS_READER_HELD, ...locks);
      }`,
    );
    const child = spawnSync('pnpm', ['--filter', '@arcward/ui', 'test:node', '--help'], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      env: {
        ...process.env,
        ARCWARD_CHECK_SLOT_DIR: dir,
        ARCWARD_GVS_LOCK: '1',
        ARCWARD_GVS_READER_HELD: undefined,
        NODE_OPTIONS: `--require ${JSON.stringify(probe)}`,
      },
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toMatch(/vitest-reader: 1 gvs-reader-[a-f0-9]+-0\.lock/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('holds the gate until plain pnpm exits, but skips isolated and already guarded installs', () => {
    const dir = makeTempDir('gvs-hook-');
    const hook = fileURLToPath(new URL('../../../.pnpmfile.cjs', import.meta.url));
    for (const [shared, guarded] of [
      [true, false],
      [false, false],
      [true, true],
    ]) {
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          `
        const { hooks } = require(${JSON.stringify(hook)});
        hooks.updateConfig({ enableGlobalVirtualStore: ${shared} });
        (async () => {
          await hooks.preResolution();
          await hooks.preResolution(); // multiple resolutions in one pnpm process
          console.log(JSON.stringify(require('node:fs').readdirSync(process.env.ARCWARD_CHECK_SLOT_DIR)));
        })().catch(err => { console.error(err); process.exitCode = 1; });
      `,
        ],
        {
          env: {
            ...process.env,
            ARCWARD_CHECK_SLOT_DIR: dir,
            ARCWARD_GVS_LOCK: '1',
            ARCWARD_GVS_WRITER_HELD: guarded ? '1' : undefined,
          },
          encoding: 'utf8',
          timeout: 15_000,
        },
      );
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toEqual(
        shared && !guarded ? ['gvs-install-gate-0.lock'] : [],
      );
      expect(readdirSync(dir)).toEqual([]);
    }
  });

  it('allows concurrent readers, drains active readers before write, and blocks readers during write', async () => {
    const dir = makeTempDir('gvs-rw-');
    const noWait = { dir, waitTimeoutMs: 0, env: {} };

    await withGvsStoreAccess('read', noWait, async (readerEnv) => {
      expect(readerEnv).toEqual({ [GVS_READER_HELD_ENV]: '1' });
      expect(await withGvsStoreAccess('read', noWait, async () => 'parallel-reader')).toBe(
        'parallel-reader',
      );
      await expect(withGvsStoreAccess('write', noWait, async () => 'blocked')).rejects.toThrow(
        /Timed out/,
      );
    });

    await expect(
      withGvsStoreAccess('write', noWait, async (writerEnv) => {
        expect(writerEnv).toEqual({});
        await expect(withGvsStoreAccess('read', noWait, async () => 'blocked')).rejects.toThrow(
          /Timed out/,
        );
        await expect(withGvsStoreAccess('write', noWait, async () => 'blocked')).rejects.toThrow(
          /Timed out/,
        );
        throw new Error('install failed');
      }),
    ).rejects.toThrow('install failed');

    // A queued writer must drain all active readers before running, then leave zero lockfiles.
    const order: string[] = [];
    const waited: Array<{ mode: string; activeReaders: number }> = [];
    let writerPromise: Promise<void> | undefined;

    await withGvsStoreAccess('read', noWait, async () => {
      await withGvsStoreAccess('read', noWait, async () => {
        writerPromise = withGvsStoreAccess(
          'write',
          {
            dir,
            pollIntervalMs: 10,
            env: {},
            onWait: (info) => {
              waited.push(info);
            },
          },
          async () => {
            order.push('writer');
          },
        );
        await new Promise((r) => setTimeout(r, 40));
        order.push('reader-2');
      });
      order.push('reader-1');
    });

    await writerPromise;
    expect(order).toEqual(['reader-2', 'reader-1', 'writer']);
    expect(waited).toEqual([{ mode: 'write', activeReaders: 2 }]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('reclaims stale gate and reader locks from dead PIDs or expired leases', async () => {
    const dir = makeTempDir('gvs-stale-');
    const expired = JSON.stringify({
      pid: process.pid,
      acquiredAt: Date.now() - 31 * 60_000,
      token: 'old',
    });
    const dead = JSON.stringify({
      pid: 999_999_999,
      acquiredAt: Date.now(),
      token: 'dead',
    });
    writeFileSync(join(dir, 'gvs-install-gate-0.lock'), expired);
    writeFileSync(join(dir, 'gvs-reader-abcdef12-0.lock'), dead);

    let waited = false;
    const result = await withGvsStoreAccess(
      'write',
      {
        dir,
        waitTimeoutMs: 0,
        env: {},
        isPidAlive: (pid) => pid === process.pid,
        onWait: () => {
          waited = true;
        },
      },
      async () => 'reclaimed',
    );
    expect(result).toBe('reclaimed');
    expect(waited).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('supports nested reader re-entrancy and explicit ARCWARD_GVS_LOCK opt-out', async () => {
    const dir = makeTempDir('gvs-reentrant-');
    expect(isGvsLockEnabled({})).toBe(true);
    expect(isGvsLockEnabled({ [GVS_LOCK_ENV]: '0' })).toBe(false);
    expect(isGvsLockEnabled({ [GVS_LOCK_ENV]: 'off' })).toBe(false);
    expect(isGvsLockEnabled({ [GVS_LOCK_ENV]: '1' })).toBe(true);

    // Even when the gate is held by a writer, a nested reader with GVS_READER_HELD_ENV=1 proceeds.
    await withGvsStoreAccess('write', { dir, waitTimeoutMs: 0, env: {} }, async () => {
      const nested = await withGvsStoreAccess(
        'read',
        { dir, waitTimeoutMs: 0, env: { [GVS_READER_HELD_ENV]: '1' } },
        async (env) => env,
      );
      expect(nested).toEqual({ [GVS_READER_HELD_ENV]: '1' });

      const disabled = await withGvsStoreAccess(
        'write',
        { dir, waitTimeoutMs: 0, env: { [GVS_LOCK_ENV]: 'false' } },
        async () => 'bypassed',
      );
      expect(disabled).toBe('bypassed');
    });
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('gvs-install isolation and plan builder (#5724)', () => {
  it('resolves isolated vs shared modes deterministically', () => {
    const fakeTmp = makeTempDir('gvs-tmproot-');
    const verifyCheckout = join(fakeTmp, 'verify-5724');
    mkdirSync(verifyCheckout, { recursive: true });

    const persistentCheckout = makeTempDir('gvs-worktree-');
    expect(isPathInsideDir(verifyCheckout, fakeTmp)).toBe(true);
    expect(isPathInsideDir(persistentCheckout, fakeTmp)).toBe(false);

    expect(resolveInstallIsolation({ cwd: verifyCheckout, env: {}, tempRoot: fakeTmp }).mode).toBe(
      'isolated',
    );
    expect(
      resolveInstallIsolation({ cwd: persistentCheckout, env: {}, tempRoot: fakeTmp }).mode,
    ).toBe('shared');
    expect(
      resolveInstallIsolation({
        cwd: persistentCheckout,
        env: { CI: 'true' },
        tempRoot: fakeTmp,
      }).mode,
    ).toBe('isolated');
    expect(
      resolveInstallIsolation({
        cwd: persistentCheckout,
        env: { [INSTALL_ISOLATED_ENV]: '1' },
        tempRoot: fakeTmp,
      }).mode,
    ).toBe('isolated');
    expect(
      resolveInstallIsolation({
        cwd: verifyCheckout,
        env: { CI: 'true' },
        sharedFlag: true,
        tempRoot: fakeTmp,
      }).mode,
    ).toBe('shared');
    expect(() =>
      resolveInstallIsolation({
        cwd: persistentCheckout,
        env: {},
        isolatedFlag: true,
        sharedFlag: true,
        tempRoot: fakeTmp,
      }),
    ).toThrow(/Cannot pass both --isolated and --shared/);
  });

  it('builds safe pnpm argv, respects --no-frozen-lockfile, and rejects control characters', () => {
    const fakeTmp = makeTempDir('gvs-plan-tmp-');
    const persistent = makeTempDir('gvs-plan-repo-');

    const isolatedPlan = buildSafeInstallPlan(
      ['--isolated', 'install', '--offline', '--frozen-lockfile'],
      { cwd: persistent, env: {}, tempRoot: fakeTmp },
    );
    expect(isolatedPlan.mode).toBe('isolated');
    expect(isolatedPlan.args).toEqual([
      '--config.enable-global-virtual-store=false',
      'install',
      '--offline',
      '--frozen-lockfile',
    ]);
    expect(isolatedPlan.env.CI).toBe('true');

    const unlockedIsolated = buildSafeInstallPlan(['--isolated', '--no-frozen-lockfile'], {
      cwd: persistent,
      env: {},
      tempRoot: fakeTmp,
    });
    expect(unlockedIsolated.args).toEqual([
      '--config.enable-global-virtual-store=false',
      'install',
      '--no-frozen-lockfile',
    ]);
    expect(unlockedIsolated.env.CI).toBeUndefined();

    const sharedPlan = buildSafeInstallPlan(['--offline', '--frozen-lockfile'], {
      cwd: persistent,
      env: {},
      tempRoot: fakeTmp,
    });
    expect(sharedPlan.mode).toBe('shared');
    expect(sharedPlan.args).toEqual(['install', '--offline', '--frozen-lockfile']);
    expect(sharedPlan.env.ARCWARD_GVS_WRITER_HELD).toBe('1');

    expect(() => buildSafeInstallPlan(['--frozen-lockfile\n--bad'])).toThrow(/control characters/);
    expect(() => buildSafeInstallPlan(['--wait-timeout-ms=-1'])).toThrow(
      /Invalid --wait-timeout-ms/,
    );
  });

  it('executes isolated installs without waiting on readers and serializes shared installs until readers drain', async () => {
    const slotDir = makeTempDir('gvs-proc-slots-');
    const fakeTmp = makeTempDir('gvs-proc-tmproot-');
    const workDir = makeTempDir('gvs-proc-repo-');
    const mockBin = join(workDir, 'mock-pnpm.mjs');
    const captureFile = join(workDir, 'capture.json');

    writeFileSync(
      mockBin,
      [
        `#!${process.execPath}`,
        "import { writeFileSync } from 'node:fs';",
        'const out = process.env.MOCK_CAPTURE_FILE;',
        'writeFileSync(out, JSON.stringify({ argv: process.argv.slice(2), ci: process.env.CI ?? null }));',
        'process.exit(Number(process.env.MOCK_EXIT_CODE ?? 0));',
      ].join('\n'),
      'utf8',
    );
    chmodSync(mockBin, 0o755);

    const baseEnv = {
      ...process.env,
      CI: undefined,
      [PNPM_BIN_ENV]: mockBin,
      MOCK_CAPTURE_FILE: captureFile,
    };

    // 1. Isolated install succeeds immediately while a reader lock is actively held.
    await withGvsStoreAccess('read', { dir: slotDir, waitTimeoutMs: 0, env: {} }, async () => {
      const logs: string[] = [];
      const code = await runSafePnpmInstall(
        [
          '--isolated',
          `--slot-dir=${slotDir}`,
          '--wait-timeout-ms=0',
          '--offline',
          '--frozen-lockfile',
        ],
        { cwd: workDir, env: baseEnv, tempRoot: fakeTmp, log: (l) => logs.push(l) },
      );
      expect(code).toBe(0);
      const captured = JSON.parse(readFileSync(captureFile, 'utf8')) as {
        argv: string[];
        ci: string | null;
      };
      expect(captured.argv).toEqual([
        '--config.enable-global-virtual-store=false',
        'install',
        '--offline',
        '--frozen-lockfile',
      ]);
      expect(captured.ci).toBe('true');
      expect(logs.some((l) => l.includes('isolated mode'))).toBe(true);
    });

    // 2. Shared install waits for active reader to release, then executes and propagates exit code.
    const timeline: string[] = [];
    const logs: string[] = [];
    let installPromise: Promise<number> | undefined;

    await withGvsStoreAccess('read', { dir: slotDir, waitTimeoutMs: 0, env: {} }, async () => {
      installPromise = runSafePnpmInstall(
        [`--slot-dir=${slotDir}`, '--wait-timeout-ms=5000', '--offline', '--frozen-lockfile'],
        {
          cwd: workDir,
          env: { ...baseEnv, MOCK_EXIT_CODE: '7' },
          tempRoot: fakeTmp,
          log: (l) => logs.push(l),
        },
      ).then((code) => {
        timeline.push(`install:${code}`);
        return code;
      });
      await new Promise((r) => setTimeout(r, 120));
      timeline.push('reader:done');
    });

    expect(await installPromise).toBe(7);
    expect(timeline).toEqual(['reader:done', 'install:7']);
    expect(logs.some((l) => l.includes('waiting for 1 active worktree check'))).toBe(true);
    expect(readdirSync(slotDir)).toEqual([]);
  });

  it('supports --read command wrapping with ARCWARD_GVS_READER_HELD and writer exclusion (#6206)', async () => {
    const slotDir = makeTempDir('gvs-read-slots-');
    const workDir = makeTempDir('gvs-read-work-');
    const mockCmd = join(workDir, 'mock-vitest.mjs');
    const captureFile = join(workDir, 'capture-read.json');

    writeFileSync(
      mockCmd,
      [
        `#!${process.execPath}`,
        "import { readdirSync, writeFileSync } from 'node:fs';",
        'writeFileSync(process.env.MOCK_CAPTURE_FILE, JSON.stringify({',
        '  argv: process.argv.slice(2),',
        '  held: process.env.ARCWARD_GVS_READER_HELD ?? null,',
        '  locks: readdirSync(process.env.MOCK_SLOT_DIR),',
        '}));',
        'process.exit(Number(process.env.MOCK_EXIT_CODE ?? 0));',
      ].join('\n'),
      'utf8',
    );
    chmodSync(mockCmd, 0o755);

    const plan = buildSafeReadPlan(
      [
        '--read',
        `--slot-dir=${slotDir}`,
        '--',
        'pnpm',
        '--filter',
        '@arcward/web',
        'exec',
        'vitest',
        'run',
      ],
      { cwd: workDir, env: {} },
    );
    expect(plan.command).toBe('pnpm');
    expect(plan.args).toEqual(['--filter', '@arcward/web', 'exec', 'vitest', 'run']);
    expect(() => buildSafeReadPlan(['--read', '--isolated', '--', 'pnpm'])).toThrow(
      /Cannot combine/,
    );
    expect(() => buildSafeReadPlan(['--read'])).toThrow(/Missing command/);
    expect(() => buildSafeInstallPlan(['--read', '--', 'pnpm'])).toThrow(
      /--read cannot be combined/,
    );

    const readEnv = {
      ...process.env,
      [GVS_READER_HELD_ENV]: undefined,
      MOCK_CAPTURE_FILE: captureFile,
      MOCK_SLOT_DIR: slotDir,
    };

    const timeline: string[] = [];
    const logs: string[] = [];
    let readPromise: Promise<number> | undefined;

    await withGvsStoreAccess('write', { dir: slotDir, waitTimeoutMs: 0, env: {} }, async () => {
      readPromise = runSafeGvsRead(
        [
          '--read',
          `--slot-dir=${slotDir}`,
          '--wait-timeout-ms=5000',
          '--',
          mockCmd,
          'install',
          'arg1',
        ],
        { cwd: workDir, env: { ...readEnv, MOCK_EXIT_CODE: '3' }, log: (l) => logs.push(l) },
      ).then((code) => {
        timeline.push(`read:${code}`);
        return code;
      });
      await new Promise((r) => setTimeout(r, 120));
      timeline.push('writer:done');
    });

    expect(await readPromise).toBe(3);
    expect(timeline).toEqual(['writer:done', 'read:3']);
    expect(logs.some((l) => l.includes('waiting for active worktree pnpm install'))).toBe(true);
    const captured = JSON.parse(readFileSync(captureFile, 'utf8')) as {
      argv: string[];
      held: string | null;
      locks: string[];
    };
    expect(captured.argv).toEqual(['install', 'arg1']);
    expect(captured.held).toBe('1');
    expect(captured.locks.some((f) => /^gvs-reader-[a-f0-9]+-0\.lock$/.test(f))).toBe(true);
    expect(readdirSync(slotDir)).toEqual([]);
  });
});
