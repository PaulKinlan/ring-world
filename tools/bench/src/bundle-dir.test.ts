import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createBundleDir } from './bundle-dir.ts';

it('recovers a killed worker’s bundle without disturbing a concurrent server', () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-recovery-'));
  try {
    const live = createBundleDir(root, 'arcward-bench-test-');
    utimesSync(live, 0, 0);
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { writeSync } from 'node:fs';
      import { createBundleDir } from './bundle-dir.ts';
      writeSync(1, createBundleDir(process.argv[1], 'arcward-visual-bundle-'));
      if (process.platform === 'win32') process.exit(1);
      process.kill(process.pid, 'SIGKILL');
    `,
        root,
      ],
      { cwd: import.meta.dirname, encoding: 'utf8' },
    );
    if (process.platform === 'win32') expect(child.status, child.stderr).toBe(1);
    else expect(child.signal, child.stderr).toBe('SIGKILL');
    expect(existsSync(child.stdout)).toBe(true);
    const next = createBundleDir(root);
    expect(existsSync(child.stdout)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(next)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('only sweeps old legacy bundle directories with exact temporary names', () => {
  const root = mkdtempSync(join(tmpdir(), 'bench-recovery-'));
  try {
    const stale = mkdtempSync(join(root, 'arcward-visual-bundle-'));
    const recent = mkdtempSync(join(root, 'arcward-bench-bundle-'));
    const unrelated = mkdtempSync(join(root, 'arcward-bench-test-fixture-'));
    const link = join(root, 'arcward-bench-test-abcdef');
    symlinkSync(unrelated, link, 'junction');
    utimesSync(stale, 0, 0);
    utimesSync(unrelated, 0, 0);
    createBundleDir(root);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
    expect(existsSync(link)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
