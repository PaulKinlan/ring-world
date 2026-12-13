import { createHash } from 'node:crypto';
import { availableParallelism, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Empirically faster even unloaded (28.6 s vs 31.6 s with 2 workers) and eliminates 2-12x per-file
// workerd/esbuild/D1-lock contention and RAM spikes on loaded shared VMs (#5475).
export const DEFAULT_COLLECTOR_WORKERS = 1;

export function collectorMaxWorkers(
  rawEnv: string | undefined = process.env.ARCWARD_NODE_WORKERS,
  cores: number = Math.max(1, availableParallelism()),
): number {
  const raw = Number(rawEnv);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_COLLECTOR_WORKERS;
  return Math.max(1, Math.min(cores, DEFAULT_COLLECTOR_WORKERS, requested));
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

const cache = resolveStandaloneCache('collector');

export default defineConfig({
  cacheDir: cache.cacheDir,
  test: {
    // Integration tests start the local Workers runtime; globalSetup provides a single per-run
    // temp root so `startTestWorker()` applies real Wrangler D1 migrations once lazily (#5184).
    // Bounding `maxWorkers` to 1 avoids concurrent workerd + esbuild + D1 template contention
    // under full workspace checks (#5379, #5389, #5475).
    globalSetup: ['./src/test/global-setup.ts'],
    pool: 'forks',
    maxWorkers: collectorMaxWorkers(),
    isolate: false,
    fsModuleCache: cache.fsModuleCache,
    fsModuleCachePath: cache.fsModuleCachePath,
    // Rule 9 10x ceilings: live workerd test <= 9 s -> 90 s; cold D1 migration + worker boot <= 12 s -> 120 s.
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});
