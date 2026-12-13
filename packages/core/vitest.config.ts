import { createHash } from 'node:crypto';
import { availableParallelism, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { defineConfig } from 'vitest/config';

const DEFAULT_NODE_WORKERS = 3;
const CI_NODE_WORKERS = 2;

function resolveNodeMaxWorkers(): number {
  const ciRaw = (process.env.CI ?? '').trim().toLowerCase();
  const isCi = Boolean(ciRaw && ciRaw !== '0' && ciRaw !== 'false');
  const fallback = isCi ? CI_NODE_WORKERS : DEFAULT_NODE_WORKERS;
  const raw = (process.env.ARCWARD_NODE_WORKERS ?? '').trim();
  const cores = Math.max(1, availableParallelism());
  if (!raw || !/^[1-9]\d*$/.test(raw)) {
    return Math.min(cores, fallback);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return Math.min(cores, fallback);
  }
  return Math.min(cores, parsed);
}

// Layer 0 package: keep cache resolution inline (never import `@arcward/testkit`).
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

const cache = resolveStandaloneCache('core');

export default defineConfig({
  cacheDir: cache.cacheDir,
  test: {
    pool: 'forks',
    maxWorkers: resolveNodeMaxWorkers(),
    isolate: false,
    fsModuleCache: cache.fsModuleCache,
    fsModuleCachePath: cache.fsModuleCachePath,
  },
});
