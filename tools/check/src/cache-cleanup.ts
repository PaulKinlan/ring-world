import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_VITEST_CACHE_MAX_BYTES = 512 * 1024 * 1024;

// Mirrors testkit/src/cache-dir.ts. The repository checker cannot depend on testkit.
export function cacheRoot(): string {
  const valid = (p?: string): p is string =>
    !!p &&
    isAbsolute(p) &&
    !/\p{Cc}/u.test(p) &&
    !p.split(/[\\/]/).includes('..') &&
    resolve(p) !== dirname(resolve(p));
  const { ARCWARD_CACHE_DIR, XDG_CACHE_HOME } = process.env;
  if (valid(ARCWARD_CACHE_DIR)) return resolve(ARCWARD_CACHE_DIR);
  if (valid(XDG_CACHE_HOME)) return join(XDG_CACHE_HOME, 'arcward');
  try {
    const home = homedir();
    if (valid(home)) {
      const root = join(home, '.cache', 'arcward');
      let parent = root;
      while (parent !== home && !existsSync(parent)) parent = dirname(parent);
      accessSync(parent, constants.W_OK | constants.X_OK);
      return root;
    }
  } catch {
    /* No writable home. */
  }
  return join(tmpdir(), `arcward-cache-${process.getuid?.() ?? 'user'}`);
}

interface Entry {
  path: string;
  bytes: number;
  used: number;
  bucket: boolean;
}
interface EvictResult {
  beforeBytes: number;
  afterBytes: number;
  evicted: number;
}
interface CleanCachesOptions {
  maxBytes?: number;
  dryRun?: boolean;
  all?: boolean;
  allWorktrees?: boolean;
}
interface CleanCachesSummary extends EvictResult {
  pruned: string[];
}

function raced(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== 'ENOENT' && code !== 'EBUSY' && code !== 'ENOTDIR' && code !== 'ENOTEMPTY')
    throw error;
  return code;
}
function directory(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch (error) {
    raced(error);
    return false;
  }
}
function children(path: string) {
  if (!directory(path)) return [];
  try {
    return readdirSync(path);
  } catch (error) {
    raced(error);
    return [];
  }
}

// Vite's generated chunks reference one another. Evict a prebundle as a unit rather
// than leaving an apparently valid metadata file pointing at missing chunks.
function scan(dir: string, entries: Entry[], groupVite = false, bucket?: Entry) {
  for (const name of children(dir)) {
    const path = join(dir, name);
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isDirectory()) {
        if (groupVite) {
          const group = { path, bytes: 0, used: 0, bucket: true };
          scan(path, entries, false, group);
          entries.push(group);
        } else scan(path, entries, false, bucket);
      } else if (stat?.isFile()) {
        const used = Math.max(stat.mtimeMs, stat.atimeMs);
        if (bucket) {
          bucket.bytes += stat.size;
          bucket.used = Math.max(bucket.used, used);
        } else entries.push({ path, bytes: stat.size, used, bucket: false });
      }
    } catch (error) {
      raced(error);
    }
  }
}
function evict(
  entries: Entry[],
  { maxBytes = DEFAULT_VITEST_CACHE_MAX_BYTES, dryRun }: CleanCachesOptions,
): EvictResult {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid cache limit');
  const beforeBytes = entries.reduce((sum, item) => sum + item.bytes, 0);
  let afterBytes = beforeBytes;
  let evicted = 0;
  if (beforeBytes > maxBytes || maxBytes === 0) {
    entries.sort((a, b) => a.used - b.used);
    for (const item of entries) {
      if (maxBytes && afterBytes <= maxBytes) break;
      try {
        if (!dryRun) {
          if (item.bucket) rmSync(item.path, { recursive: true, force: true });
          else unlinkSync(item.path);
        }
      } catch (error) {
        if (raced(error) !== 'ENOENT') continue;
      }
      afterBytes -= item.bytes;
      evicted++;
    }
  }
  return { beforeBytes, afterBytes, evicted };
}
export function evictCacheLru(opts: {
  rootDir: string;
  maxBytes?: number;
  dryRun?: boolean;
}): EvictResult {
  const entries: Entry[] = [];
  scan(opts.rootDir, entries);
  return evict(entries, opts);
}

function workspaces(repo: string) {
  const dirs = [repo];
  for (const parent of ['apps', 'packages', 'tools']) {
    const path = join(repo, parent);
    for (const child of children(path)) {
      const pkg = join(path, child);
      if (directory(pkg)) dirs.push(pkg);
    }
  }
  return dirs;
}
function worktrees(repo: string) {
  const output = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
    cwd: repo,
    encoding: 'utf8',
  });
  return output
    .split('\0')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}
export function cleanWorkspaceCaches(
  repoRoot: string,
  opts: CleanCachesOptions = {},
): CleanCachesSummary {
  const entries: Entry[] = [];
  const root = cacheRoot();
  if (directory(root)) {
    scan(join(root, 'vitest-fs'), entries);
    scan(join(root, 'vite'), entries, true);
  }
  const result = evict(entries, opts);
  const pruned: string[] = [];
  function prune(path: string) {
    if (!directory(path)) return;
    try {
      if (!opts.dryRun) rmSync(path, { recursive: true, force: true });
      pruned.push(path);
    } catch (error) {
      raced(error);
    }
  }
  for (const repo of opts.allWorktrees ? worktrees(repoRoot) : [repoRoot]) {
    if (!directory(repo)) continue;
    for (const pkg of workspaces(repo)) {
      const modules = join(pkg, 'node_modules');
      if (!directory(modules)) continue;
      for (const name of children(modules)) {
        if (
          name === '.vitest-cache' ||
          name.startsWith('.vite-vitest-') ||
          (opts.all && ['.vite', '.vite-temp'].includes(name))
        )
          prune(join(modules, name));
      }
      if (opts.all && pkg === join(repo, 'apps/web') && directory(join(modules, '.cache')))
        prune(join(modules, '.cache/arcward-wb'));
    }
    if (opts.all && directory(join(repo, '.turbo'))) prune(join(repo, '.turbo/cache'));
  }
  if (opts.all) {
    const tmp = tmpdir();
    for (const name of children(tmp)) {
      if (!/^arcward-collector-(?:d1-)?[\w-]{6}$/.test(name)) continue;
      const path = join(tmp, name);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (
        stat?.isDirectory() &&
        (!process.getuid || stat.uid === process.getuid()) &&
        Date.now() - stat.mtimeMs > 3600000
      )
        prune(path);
    }
  }
  return { ...result, pruned };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opts: CleanCachesOptions = {};
  for (const arg of process.argv.slice(2)) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--all') opts.all = true;
    else if (arg === '--all-worktrees') opts.allWorktrees = true;
    else if (/^--max-mb=\d+$/.test(arg))
      opts.maxBytes = Number(arg.slice('--max-mb='.length)) * 1024 * 1024;
    else throw new Error(`Invalid cache cleanup option: ${arg}`);
  }
  const result = cleanWorkspaceCaches(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../..'),
    opts,
  );
  console.log(opts.dryRun ? 'Cache preview' : 'Cache cleanup', result);
}
