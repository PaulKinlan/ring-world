// Bounded deterministic LRU pruner for regenerable Arcward build/test caches.
// Usage: node tools/check/src/cache-prune.ts [--dry-run] [--force] [--json]
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_TURBO_CACHE_MAX_MB = 1024;
export const DEFAULT_VITEST_CACHE_MAX_MB = 512;
export const DEFAULT_OBSERVABILITY_CACHE_MAX_MB = 64;
export const DEFAULT_MIN_AGE_MS = 10 * 60 * 1000;
export const ARCWARD_CACHE_PRUNE_DISABLE_ENV = 'ARCWARD_CACHE_PRUNE_DISABLE';
const MIB = 1024 * 1024;

export interface CachePruneOptions {
  readonly repoRoot?: string;
  readonly env?: Record<string, string | undefined>;
  readonly sharedCacheRoot?: string;
  readonly sharedTurboCacheDir?: string;
  readonly turboMaxMb?: number;
  readonly vitestMaxMb?: number;
  readonly observabilityMaxMb?: number;
  readonly minAgeMs?: number;
  readonly nowMs?: number;
  readonly dryRun?: boolean;
}

export interface BucketPruneSummary {
  readonly name: 'turbo' | 'vitest' | 'wrangler-observability';
  readonly targets: readonly string[];
  readonly capBytes: number;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly reclaimedBytes: number;
  readonly deletedFiles: number;
  readonly skippedRecentFiles: number;
}

export interface CachePruneResult {
  readonly dryRun: boolean;
  readonly skippedDisabled: boolean;
  readonly totalReclaimedBytes: number;
  readonly totalDeletedFiles: number;
  readonly buckets: readonly BucketPruneSummary[];
}

function cleanAbs(raw: string | undefined): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || !isAbsolute(s) || s.split(/[/\\]/).includes('..')) return undefined;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 0x20 || s.charCodeAt(i) === 0x7f) return;
  const n = normalize(s);
  return n.length > 1 && (n.endsWith('/') || n.endsWith('\\')) ? n.slice(0, -1) : n;
}

function own(env: Record<string, string | undefined> | undefined, k: string): string | undefined {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, k)) return;
  return typeof env[k] === 'string' ? env[k] : undefined;
}

/** Resolves the shared host cache root matching `@arcward/testkit`. */
export function resolveArcwardCacheRoot(
  env: Record<string, string | undefined> = process.env,
  fallbackTmp: string = tmpdir(),
): string {
  const explicit = cleanAbs(own(env, 'ARCWARD_CACHE_DIR'));
  if (explicit) return explicit;
  const xdg = cleanAbs(own(env, 'XDG_CACHE_HOME'));
  return xdg ? join(xdg, 'arcward') : join(fallbackTmp, 'arcward-cache');
}

function tryOr<T>(fn: () => T, fb: T): T {
  try {
    return fn();
  } catch {
    return fb;
  }
}

const ls = (dir: string) => tryOr(() => readdirSync(dir, { withFileTypes: true }), []);

function walkSafe(dir: string, files: { p: string; sz: number; mt: number }[], dirs: string[]) {
  const rootSt = tryOr(() => lstatSync(dir), undefined);
  if (!rootSt?.isDirectory() || rootSt.isSymbolicLink()) return;
  for (const e of ls(dir)) {
    if (e.isSymbolicLink()) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      walkSafe(full, files, dirs);
      dirs.push(full);
    } else if (e.isFile()) {
      const st = tryOr(() => lstatSync(full), undefined);
      if (st?.isFile() && !st.isSymbolicLink()) files.push({ p: full, sz: st.size, mt: st.mtimeMs });
    }
  }
}

function legacyViteDirs(repo: string): string[] {
  const isRealDir = (e: { isDirectory(): boolean; isSymbolicLink(): boolean }) =>
    e.isDirectory() && !e.isSymbolicLink();
  const roots = [
    join(repo, 'node_modules'),
    ...['apps', 'packages', 'tools'].flatMap((g) =>
      ls(join(repo, g))
        .filter(isRealDir)
        .map((p) => join(repo, g, p.name, 'node_modules')),
    ),
  ];
  return roots.flatMap((nm) =>
    ls(nm)
      .filter((e) => isRealDir(e) && e.name.startsWith('.vite-vitest-'))
      .map((e) => join(nm, e.name)),
  );
}

function pruneBucket(
  name: BucketPruneSummary['name'],
  dirs: readonly string[],
  capBytes: number,
  ctx: { readonly age: number; readonly now: number; readonly dryRun: boolean },
): BucketPruneSummary {
  const targets = [...new Set(dirs.map((t) => resolve(t)))].sort();
  const files: { p: string; sz: number; mt: number }[] = [];
  const subDirs: string[] = [];
  for (const t of targets) walkSafe(t, files, subDirs);
  const beforeBytes = files.reduce((s, f) => s + f.sz, 0);
  let [afterBytes, reclaimedBytes, deletedFiles, skippedRecentFiles] = [beforeBytes, 0, 0, 0];
  if (beforeBytes > capBytes) {
    const eligible = files.filter((f) => ctx.now - f.mt >= ctx.age);
    skippedRecentFiles = files.length - eligible.length;
    eligible.sort((a, b) => a.mt - b.mt || a.p.localeCompare(b.p));
    for (const f of eligible) {
      if (afterBytes <= capBytes) break;
      if (!ctx.dryRun && !tryOr(() => (unlinkSync(f.p), true), false)) continue;
      afterBytes -= f.sz;
      reclaimedBytes += f.sz;
      deletedFiles++;
    }
    if (!ctx.dryRun && deletedFiles > 0) for (const d of subDirs) tryOr(() => rmdirSync(d), undefined);
  }
  return {
    name,
    targets,
    capBytes,
    beforeBytes,
    afterBytes,
    reclaimedBytes,
    deletedFiles,
    skippedRecentFiles,
  };
}

/** Enforces deterministic LRU byte caps across regenerable Arcward build/test caches. */
export function pruneBuildCaches(opts: CachePruneOptions = {}): CachePruneResult {
  const env = opts.env ?? process.env;
  const dryRun = opts.dryRun === true;
  const off = (own(env, ARCWARD_CACHE_PRUNE_DISABLE_ENV) ?? '').trim().toLowerCase();
  if (off === '1' || off === 'true') {
    return {
      dryRun,
      skippedDisabled: true,
      totalReclaimedBytes: 0,
      totalDeletedFiles: 0,
      buckets: [],
    };
  }
  const repo = resolve(opts.repoRoot ?? join(dirname(fileURLToPath(import.meta.url)), '../../..'));
  const shared = cleanAbs(opts.sharedCacheRoot) ?? resolveArcwardCacheRoot(env);
  const turboExt = cleanAbs(opts.sharedTurboCacheDir ?? own(env, 'ARCWARD_TURBO_CACHE_DIR'));
  const ctx = {
    age:
      typeof opts.minAgeMs === 'number' && opts.minAgeMs >= 0 ? opts.minAgeMs : DEFAULT_MIN_AGE_MS,
    now: typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now(),
    dryRun,
  };
  const cap = (ex: number | undefined, k: string, fb: number) => {
    const raw = Number(own(env, k)?.trim() || Number.NaN);
    const v = typeof ex === 'number' && ex >= 0 ? ex : raw >= 0 ? raw : fb;
    return Math.round((Number.isFinite(v) ? v : fb) * MIB);
  };
  const tCap = cap(opts.turboMaxMb, 'ARCWARD_TURBO_CACHE_MAX_MB', DEFAULT_TURBO_CACHE_MAX_MB);
  const vCap = cap(opts.vitestMaxMb, 'ARCWARD_VITEST_CACHE_MAX_MB', DEFAULT_VITEST_CACHE_MAX_MB);
  const oCap = cap(
    opts.observabilityMaxMb,
    'ARCWARD_OBSERVABILITY_CACHE_MAX_MB',
    DEFAULT_OBSERVABILITY_CACHE_MAX_MB,
  );
  const vitestDirs = [
    join(repo, 'node_modules/.vitest-cache'),
    ...legacyViteDirs(repo),
    join(shared, 'vitest'),
    join(shared, 'vite'),
  ];
  // Preserves `v3/d1` (`pnpm dev`/`pnpm logs` SQLite DB); only prunes trace bloat & tmp scratch.
  const buckets = [
    pruneBucket('turbo', [join(repo, '.turbo/cache'), ...(turboExt ? [turboExt] : [])], tCap, ctx),
    pruneBucket('vitest', vitestDirs, vCap, ctx),
    pruneBucket(
      'wrangler-observability',
      [
        join(repo, 'apps/collector/.wrangler/state/v3/observability'),
        join(repo, 'apps/collector/.wrangler/tmp'),
        join(repo, 'apps/web/.wrangler/tmp'),
      ],
      oCap,
      ctx,
    ),
  ];
  return {
    dryRun,
    skippedDisabled: false,
    totalReclaimedBytes: buckets.reduce((s, b) => s + b.reclaimedBytes, 0),
    totalDeletedFiles: buckets.reduce((s, b) => s + b.deletedFiles, 0),
    buckets,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const num = (p: string) => {
    const v = Number(args.find((a) => a.startsWith(p))?.slice(p.length));
    return Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  const res = pruneBuildCaches({
    dryRun: args.includes('--dry-run'),
    minAgeMs: args.includes('--force') ? 0 : DEFAULT_MIN_AGE_MS,
    turboMaxMb: num('--turbo-max-mb='),
    vitestMaxMb: num('--vitest-max-mb='),
    observabilityMaxMb: num('--observability-max-mb='),
  });
  const mb = (b: number) => `${(b / MIB).toFixed(1)} MiB`;
  const text = args.includes('--json')
    ? JSON.stringify(res, null, 2)
    : [
        `[cache-prune] ${res.dryRun ? 'dry-run' : 'pruned'}: ${mb(res.totalReclaimedBytes)} (${res.totalDeletedFiles} files)`,
        ...res.buckets.map(
          (b) =>
            `  - ${b.name}: ${mb(b.beforeBytes)} -> ${mb(b.afterBytes)} (cap ${Math.round(b.capBytes / MIB)} MiB, del ${b.deletedFiles}, recent ${b.skippedRecentFiles})`,
        ),
      ].join('\n');
  console.log(text);
}
