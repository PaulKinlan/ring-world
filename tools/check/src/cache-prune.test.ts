import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCWARD_CACHE_PRUNE_DISABLE_ENV,
  DEFAULT_MIN_AGE_MS,
  DEFAULT_OBSERVABILITY_CACHE_MAX_MB,
  DEFAULT_TURBO_CACHE_MAX_MB,
  DEFAULT_VITEST_CACHE_MAX_MB,
  evictCacheLru,
  pruneBuildCaches,
  resolveArcwardCacheRoot,
} from './cache-prune.ts';

const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeAgedFile(filePath: string, sizeBytes: number, mtimeMs: number): void {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, Buffer.alloc(sizeBytes, 0x61));
  const sec = mtimeMs / 1000;
  utimesSync(filePath, sec, sec);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('cache-prune LRU eviction and safety guards (#5691)', () => {
  it('resolves shared cache root identically to @arcward/testkit and validates env paths', () => {
    const fallback = resolve('/tmp/arcward-prune-fallback');
    const explicit = resolve('/var/cache/arcward-prune');
    const xdg = resolve('/var/cache/xdg-prune');

    expect(resolveArcwardCacheRoot({ ARCWARD_CACHE_DIR: `${explicit}/` }, fallback)).toBe(explicit);
    expect(resolveArcwardCacheRoot({ XDG_CACHE_HOME: xdg }, fallback)).toBe(join(xdg, 'arcward'));
    expect(resolveArcwardCacheRoot({ ARCWARD_CACHE_DIR: 'relative/path' }, fallback)).toBe(
      join(fallback, 'arcward-cache'),
    );
    expect(resolveArcwardCacheRoot({ ARCWARD_CACHE_DIR: '/tmp/../escape' }, fallback)).toBe(
      join(fallback, 'arcward-cache'),
    );
    expect(resolveArcwardCacheRoot({}, undefined, 'darwin').startsWith('/tmp/arcward-cache-')).toBe(
      true,
    );
    expect(resolveArcwardCacheRoot({}, undefined, 'win32')).toBe(join(tmpdir(), 'arcward-cache'));
  });

  it('evicts oldest files first until <= capBytes, respects 10-minute mtime safety margin, and honors dryRun', () => {
    const root = mkTmp('arcward-lru-');
    const now = 2_000_000_000_000;
    const old1 = join(root, 'a', 'oldest.bin');
    const old2 = join(root, 'b', 'older.bin');
    const recent = join(root, 'c', 'recent.bin');

    writeAgedFile(old1, 1000, now - DEFAULT_MIN_AGE_MS - 60_000);
    writeAgedFile(old2, 1000, now - DEFAULT_MIN_AGE_MS - 30_000);
    writeAgedFile(recent, 1000, now - 60_000); // 1 min old -> protected by 10-min safety margin

    // Dry-run reports exact eviction plan without mutating disk.
    const dry = evictCacheLru({ rootDir: root, maxBytes: 1500, nowMs: now, dryRun: true });
    expect(dry.beforeBytes).toBe(3000);
    expect(dry.afterBytes).toBe(1000);
    expect(dry.reclaimedBytes).toBe(2000);
    expect(dry.deletedFiles).toBe(2);
    expect(dry.skippedRecentFiles).toBe(1);
    expect(existsSync(old1)).toBe(true);
    expect(existsSync(old2)).toBe(true);
    expect(existsSync(recent)).toBe(true);

    // Real eviction deletes oldest two files, preserves recent file, and prunes empty subdirs.
    const real = evictCacheLru({ rootDir: root, maxBytes: 1500, nowMs: now });
    expect(real.beforeBytes).toBe(3000);
    expect(real.afterBytes).toBe(1000);
    expect(real.deletedFiles).toBe(2);
    expect(real.skippedRecentFiles).toBe(1);
    expect(existsSync(old1)).toBe(false);
    expect(existsSync(old2)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(join(root, 'a'))).toBe(false);

    // minAgeMs: 0 (--force) can evict even recent files down to 0 bytes.
    const forced = evictCacheLru({ rootDir: root, maxBytes: 0, minAgeMs: 0, nowMs: now });
    expect(forced.deletedFiles).toBe(1);
    expect(forced.afterBytes).toBe(0);
    expect(existsSync(recent)).toBe(false);
  });

  it('prunes turbo, shared vitest/vite, legacy node_modules caches, and wrangler observability while preserving v3/d1', () => {
    const repo = mkTmp('arcward-prune-repo-');
    const shared = mkTmp('arcward-prune-shared-');
    const outsideTarget = mkTmp('arcward-prune-symlink-target-');
    const now = 2_000_000_000_000;
    const oldMs = now - DEFAULT_MIN_AGE_MS - 120_000;

    // 1. Turbo cache (> 1 KiB cap in this test)
    const turboOld = join(repo, '.turbo/cache/old.tar.zst');
    const turboNew = join(repo, '.turbo/cache/new.tar.zst');
    writeAgedFile(turboOld, 2000, oldMs - 10_000);
    writeAgedFile(turboNew, 2000, oldMs);

    // 2. Shared Vitest/Vite cache
    const sharedOld = join(shared, 'vitest/ws-1/old.js');
    const sharedKeep = join(shared, 'vite/pkg-1/node/keep.js');
    writeAgedFile(sharedOld, 2000, oldMs - 10_000);
    writeAgedFile(sharedKeep, 500, oldMs);

    // Symlink inside shared cache must NEVER follow or unlink target outside cache.
    const protectedFile = join(outsideTarget, 'do-not-delete.txt');
    writeAgedFile(protectedFile, 2000, oldMs - 50_000);
    symlinkSync(outsideTarget, join(shared, 'vitest/link-dir'));

    // 3. Legacy node_modules/.vitest-cache and package node_modules/.vite-vitest-isolated
    const legacyRoot = join(repo, 'node_modules/.vitest-cache/chunk.js');
    const legacyPkg = join(repo, 'packages/render/node_modules/.vite-vitest-isolated/dep.js');
    writeAgedFile(legacyRoot, 1500, oldMs);
    writeAgedFile(legacyPkg, 1500, oldMs);

    // 4. Collector .wrangler: preserve v3/d1 SQLite DB, prune v3/observability and tmp.
    const d1Db = join(
      repo,
      'apps/collector/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/db.sqlite',
    );
    const obsLog = join(repo, 'apps/collector/.wrangler/state/v3/observability/trace.log');
    const tmpFile = join(repo, 'apps/collector/.wrangler/tmp/scratch.bin');
    writeAgedFile(d1Db, 4000, oldMs - 50_000);
    writeAgedFile(obsLog, 2000, oldMs);
    writeAgedFile(tmpFile, 2000, oldMs);

    const res = pruneBuildCaches({
      repoRoot: repo,
      sharedCacheRoot: shared,
      env: {},
      turboMaxMb: 0.002, // ~2097 bytes -> evicts turboOld, keeps turboNew
      vitestMaxMb: 0.001, // ~1049 bytes -> evicts sharedOld, keeps sharedKeep
      observabilityMaxMb: 0, // evicts obsLog & tmpFile, never touches d1Db
      nowMs: now,
    });

    expect(res.skippedDisabled).toBe(false);
    expect(existsSync(turboOld)).toBe(false);
    expect(existsSync(turboNew)).toBe(true);
    expect(existsSync(sharedOld)).toBe(false);
    expect(existsSync(sharedKeep)).toBe(true);
    expect(existsSync(protectedFile)).toBe(true);
    expect(existsSync(legacyRoot)).toBe(false);
    expect(existsSync(legacyPkg)).toBe(false);
    expect(existsSync(join(repo, 'node_modules/.vitest-cache'))).toBe(false);
    expect(existsSync(join(repo, 'packages/render/node_modules/.vite-vitest-isolated'))).toBe(
      false,
    );
    expect(existsSync(obsLog)).toBe(false);
    expect(existsSync(tmpFile)).toBe(false);
    expect(existsSync(d1Db)).toBe(true);
  });

  it('honors ARCWARD_CACHE_PRUNE_DISABLE=1, env cap overrides, and includeAll stale tmp sweep', () => {
    const repo = mkTmp('arcward-prune-env-');
    const shared = mkTmp('arcward-prune-shared-env-');
    const fakeTmp = mkTmp('arcward-prune-tmp-');
    const now = 2_000_000_000_000;

    const disabled = pruneBuildCaches({
      repoRoot: repo,
      sharedCacheRoot: shared,
      env: { [ARCWARD_CACHE_PRUNE_DISABLE_ENV]: '1' },
    });
    expect(disabled.skippedDisabled).toBe(true);
    expect(disabled.buckets).toEqual([]);

    // Default cap constants match Wave 41 Tier 1A spec.
    expect(DEFAULT_TURBO_CACHE_MAX_MB).toBe(1024);
    expect(DEFAULT_VITEST_CACHE_MAX_MB).toBe(512);
    expect(DEFAULT_OBSERVABILITY_CACHE_MAX_MB).toBe(64);

    // Env overrides + includeAll stale collector temp sweep (>1h old).
    const staleCollector = join(fakeTmp, 'arcward-collector-old/state/db.sqlite');
    const freshCollector = join(fakeTmp, 'arcward-collector-fresh/state/db.sqlite');
    const wbHtml = join(repo, 'apps/web/node_modules/.cache/arcward-wb/all.html');
    writeAgedFile(staleCollector, 500, now - 2 * 60 * 60 * 1000);
    writeAgedFile(freshCollector, 500, now - 5 * 60 * 1000);
    writeAgedFile(wbHtml, 500, now - 2 * 60 * 60 * 1000);

    const res = pruneBuildCaches({
      repoRoot: repo,
      sharedCacheRoot: shared,
      env: {
        ARCWARD_TURBO_CACHE_MAX_MB: '256',
        ARCWARD_VITEST_CACHE_MAX_MB: '128',
        ARCWARD_OBSERVABILITY_CACHE_MAX_MB: '16',
      },
      includeAll: true,
      tmpRoot: fakeTmp,
      nowMs: now,
    });
    const byName = new Map(res.buckets.map((b) => [b.name, b]));
    expect(byName.get('turbo')?.capBytes).toBe(256 * 1024 * 1024);
    expect(byName.get('vitest')?.capBytes).toBe(128 * 1024 * 1024);
    expect(byName.get('wrangler-observability')?.capBytes).toBe(16 * 1024 * 1024);
    expect(existsSync(staleCollector)).toBe(false);
    expect(existsSync(wbHtml)).toBe(false);
    expect(existsSync(freshCollector)).toBe(true);
  });

  it('wires best-effort post-check cache pruning into tools/check/src/run-check.ts', () => {
    const src = readFileSync(resolve(import.meta.dirname, 'run-check.ts'), 'utf8');
    expect(src).toContain("import { pruneBuildCaches } from './cache-prune.ts';");
    expect(src).toContain(
      'pruneBuildCaches({ repoRoot: ROOT, sharedTurboCacheDir: sharedCache.cacheDir })',
    );
  });
});
