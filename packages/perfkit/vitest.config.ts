import { defineConfig } from 'vitest/config';

type NodeProcessLike = {
  env?: Record<string, string | undefined>;
  platform?: string;
  cwd?: () => string;
  getuid?: () => number;
  getBuiltinModule?: (id: string) => Record<string, unknown> | undefined;
};

function resolveMaxWorkers(): number {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const env = proc?.env ?? {};
  const osMod = proc?.getBuiltinModule?.('node:os') as
    | { availableParallelism?: () => number }
    | undefined;
  const cores = Math.max(1, osMod?.availableParallelism?.() ?? 4);
  const ciRaw = env.CI?.trim().toLowerCase() ?? '';
  const isCi = ciRaw.length > 0 && ciRaw !== '0' && ciRaw !== 'false';
  const raw = Number(env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : isCi ? 2 : 3;
  return Math.max(1, Math.min(cores, requested));
}

// Layer 0 package: keep cache resolution inline (never import `@arcward/testkit`).
function resolveStandaloneCache(pkg: string) {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const env = proc?.env ?? {};
  const osMod = proc?.getBuiltinModule?.('node:os') as { tmpdir?: () => string } | undefined;
  const pathMod = proc?.getBuiltinModule?.('node:path') as
    | { isAbsolute?: (p: string) => boolean; join?: (...parts: string[]) => string }
    | undefined;
  const cryptoMod = proc?.getBuiltinModule?.('node:crypto') as
    | {
        createHash?: (alg: string) => {
          update: (s: string) => { digest: (enc: string) => string };
        };
      }
    | undefined;
  const join = pathMod?.join ?? ((...parts: string[]) => parts.join('/'));
  const isAbsolute = pathMod?.isAbsolute ?? ((p: string) => p.startsWith('/'));
  const cleanAbs = (raw: string | undefined): string | undefined => {
    const s = raw?.trim() ?? '';
    if (!s || !isAbsolute(s) || s.split(/[/\\]/).includes('..')) return undefined;
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) < 0x20 || s.charCodeAt(i) === 0x7f) return undefined;
    }
    return s;
  };
  const explicit = cleanAbs(env.ARCWARD_CACHE_DIR);
  const xdg = cleanAbs(env.XDG_CACHE_HOME);
  const uid = typeof proc?.getuid === 'function' ? String(proc.getuid()) : 'user';
  const root =
    explicit ??
    (xdg ? join(xdg, 'arcward') : undefined) ??
    (proc?.platform === 'win32'
      ? join(osMod?.tmpdir?.() ?? '/tmp', 'arcward-cache')
      : join('/tmp', `arcward-cache-${uid}`));
  const cwd = proc?.cwd?.() ?? pkg;
  const hash = cryptoMod?.createHash?.('sha256').update(cwd).digest('hex').slice(0, 12) ?? 'local';
  const key = `${pkg}-${hash}`;
  const ephemeral = /^(1|true|yes|on)$/i.test((env.ARCWARD_EPHEMERAL_CACHE ?? '').trim());
  const optIn = /^(1|true|yes|on)$/i.test((env.ARCWARD_VITEST_FS_CACHE ?? '').trim());
  return {
    cacheDir: join(root, 'vite', key, 'node'),
    fsModuleCache: !ephemeral && optIn,
    fsModuleCachePath: join(root, 'vitest', key),
  };
}

const cache = resolveStandaloneCache('perfkit');

export default defineConfig({
  cacheDir: cache.cacheDir,
  test: {
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
    fsModuleCache: cache.fsModuleCache,
    fsModuleCachePath: cache.fsModuleCachePath,
  },
});
