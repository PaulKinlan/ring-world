import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanWorkspaceCaches, evictCacheLru } from './cache-cleanup.ts';

let repo: string;
let root: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'arcward-cache-test-'));
  root = join(repo, 'host');
  vi.stubEnv('ARCWARD_CACHE_DIR', root);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
});
function entry(name: string, modified = 1, accessed = modified) {
  const path = join(repo, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '1234');
  utimesSync(path, accessed, modified);
  return path;
}
it('evicts oldest access or modification first, including nested files, to the exact limit', () => {
  const hot = entry('host/sub/hot', 1, 9);
  const cold = entry('host/cold', 2);
  const warm = entry('host/warm', 3);
  expect(evictCacheLru({ rootDir: root, maxBytes: 8 }).afterBytes).toBe(8);
  expect([hot, cold, warm].map(existsSync)).toEqual([true, false, true]);
  expect(evictCacheLru({ rootDir: root, maxBytes: 0 }).afterBytes).toBe(0);
  rmSync(root, { recursive: true, force: true });
  expect(evictCacheLru({ rootDir: root }).beforeBytes).toBe(0);
});
it('shares one budget, previews without writes, and removes legacy caches but not unrelated files', () => {
  const old = entry('host/vitest-fs/core/file');
  const recent = entry('host/vite/core-isolated/file', 5);
  const keep = entry('host/unrelated/data');
  const legacy = entry('node_modules/.vitest-cache/a');
  const copy = entry('packages/sim/node_modules/.vite-vitest-copy/a');
  const turbo = entry('.turbo/cache/a');
  expect(cleanWorkspaceCaches(repo, { maxBytes: 4, dryRun: true }).afterBytes).toBe(4);
  expect([old, legacy, copy].every(existsSync)).toBe(true);
  cleanWorkspaceCaches(repo, { maxBytes: 4 });
  expect([old, recent, keep, legacy, copy, turbo].map(existsSync)).toEqual([
    false,
    true,
    true,
    false,
    false,
    true,
  ]);
  vi.stubEnv('TMPDIR', repo);
  const stale = entry('arcward-collector-old123/state');
  utimesSync(dirname(stale), 1, 1);
  const active = entry('arcward-collector-new123/state');
  cleanWorkspaceCaches(repo, { all: true });
  expect([turbo, stale, active].map(existsSync)).toEqual([false, false, true]);
});
it('does not traverse cache or workspace symlinks', () => {
  const keep = entry('other/.vitest-cache/data');
  mkdirSync(root);
  symlinkSync(dirname(dirname(keep)), join(root, 'vite'), 'dir');
  symlinkSync(dirname(dirname(keep)), join(repo, 'node_modules'), 'dir');
  cleanWorkspaceCaches(repo, { maxBytes: 0 });
  expect(existsSync(keep)).toBe(true);
});
