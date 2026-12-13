import { createHash } from 'node:crypto';
import { availableParallelism, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { defineConfig } from 'vitest/config';

function resolveMaxWorkers(): number {
  const cores = Math.max(1, availableParallelism());
  const ciRaw = process.env.CI?.trim().toLowerCase() ?? '';
  const isCi = ciRaw.length > 0 && ciRaw !== '0' && ciRaw !== 'false';
  const raw = Number(process.env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : isCi ? 2 : 3;
  return Math.max(1, Math.min(cores, requested));
}

function resolveStandaloneCache(pkg: string) {
  const cleanAbs = (raw: string | undefined): string | undefined => {
    const s = raw?.trim() ?? '';
    if (!s || !isAbsolute(s) || s.split(/[/\\]/).includes('..')) return undefined;
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) < 0x20 || s.charCodeAt(i) === 0x7f) return undefined;
    }
    return s;
  };
  const explicit = cleanAbs(process.env.ARCWARD_CACHE_DIR);
  const xdg = cleanAbs(process.env.XDG_CACHE_HOME);
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const root =
    explicit ??
    (xdg ? join(xdg, 'arcward') : undefined) ??
    (process.platform === 'win32'
      ? join(tmpdir(), 'arcward-cache')
      : join('/tmp', `arcward-cache-${uid}`));
  const key = `${pkg}-${createHash('sha256').update(process.cwd()).digest('hex').slice(0, 12)}`;
  const ephemeral = /^(1|true|yes|on)$/i.test((process.env.ARCWARD_EPHEMERAL_CACHE ?? '').trim());
  const optIn = /^(1|true|yes|on)$/i.test((process.env.ARCWARD_VITEST_FS_CACHE ?? '').trim());
  return {
    cacheDir: join(root, 'vite', key, 'node'),
    fsModuleCache: !ephemeral && optIn,
    fsModuleCachePath: join(root, 'vitest', key),
  };
}

const cache = resolveStandaloneCache('tool-bench');

export default defineConfig({
  cacheDir: cache.cacheDir,
  test: {
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
    fsModuleCache: cache.fsModuleCache,
    fsModuleCachePath: cache.fsModuleCachePath,
    // Real budget: <= 3_000 ms for bench Node tests and Vite dev-server hooks; fail only at 10x
    // under shared-VM CPU/disk contention (AGENTS.md rule 9, #5357). Heavier tests (prebundled
    // runner build, visual browser suite) pass explicit per-test timeouts that override this.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
