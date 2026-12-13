// Relocates Vite and Vitest 5 disk caches out of `node_modules/` into a single bounded host cache
// root so concurrent git worktrees never duplicate gigabytes of `.vitest-cache` / `.vite-vitest-*`
// inside every checkout (`build-worktree-cache-relief`).
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { isCiEnv } from './browser-slots.ts';

/** Explicit host-wide Arcward cache root override (must be a clean absolute path). */
export const ARCWARD_CACHE_DIR_ENV = 'ARCWARD_CACHE_DIR';

/**
 * Optional boolean override (`1`/`true` or `0`/`false`) controlling Vitest's persistent
 * `test.fsModuleCache`. Defaults to `false` on CI and inside git worktrees (where `.git` is a
 * pointer file) and `true` in primary local checkouts, always writing outside `node_modules/`.
 */
export const ARCWARD_VITEST_FS_CACHE_ENV = 'ARCWARD_VITEST_FS_CACHE';

export interface VitestCacheOptions {
  /** Package working directory (`process.cwd()` by default). */
  readonly cwd?: string;
  /** Override detected workspace root (used in tests). */
  readonly workspaceRoot?: string;
  /** Environment map to read (`process.env` by default). */
  readonly env?: Record<string, string | undefined> | null;
  /** Cache sub-variant key (e.g. `'isolated'`, `'copy'`, `'node'`). */
  readonly variant?: string;
  /** Explicit caller `cacheDir` override; honored verbatim when non-empty. */
  readonly explicitCacheDir?: string;
  /** Override git-worktree detection (used in tests). */
  readonly isWorktree?: boolean;
  /** Override fallback OS temp directory (used in tests). */
  readonly fallbackTmpDir?: string;
}

export interface ResolvedVitestCache {
  readonly cacheRoot: string;
  readonly workspaceRoot: string;
  readonly cacheDir: string;
  readonly fsModuleCache: boolean;
  readonly fsModuleCachePath: string;
  readonly isWorktree: boolean;
  readonly isCi: boolean;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function readOwnEnv(
  env: Record<string, string | undefined> | null | undefined,
  key: string,
): string | undefined {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, key)) {
    return undefined;
  }
  const value = env[key];
  return typeof value === 'string' ? value : undefined;
}

function sanitizeAbsoluteEnvPath(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return undefined;
  if (trimmed.split(/[/\\]/).includes('..')) return undefined;
  if (!isAbsolute(trimmed)) return undefined;
  const normalized = normalize(trimmed);
  return normalized.length > 1 && (normalized.endsWith('/') || normalized.endsWith('\\'))
    ? normalized.slice(0, -1)
    : normalized;
}

/** Parses an optional boolean env override (`1`/`true`/`yes`/`on` or `0`/`false`/`no`/`off`). */
export function parseOptionalBoolEnv(raw: string | undefined): boolean | undefined {
  if (typeof raw !== 'string') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on') return true;
  if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'off') return false;
  return undefined;
}

/**
 * Resolves the shared host cache root OUTSIDE `node_modules/`:
 * `ARCWARD_CACHE_DIR` -> `join(XDG_CACHE_HOME, 'arcward')` -> `join(tmpdir(), 'arcward-cache')`.
 */
export function resolveArcwardCacheRoot(
  env: Record<string, string | undefined> | null | undefined = process.env,
  fallbackTmpDir: string = tmpdir(),
): string {
  const explicit = sanitizeAbsoluteEnvPath(readOwnEnv(env, ARCWARD_CACHE_DIR_ENV));
  if (explicit) return explicit;
  const xdg = sanitizeAbsoluteEnvPath(readOwnEnv(env, 'XDG_CACHE_HOME'));
  if (xdg) return join(xdg, 'arcward');
  return join(fallbackTmpDir, 'arcward-cache');
}

/** Walks upward from `startDir` to locate the enclosing workspace root (`pnpm-workspace.yaml` or `.git`). */
export function findWorkspaceRoot(startDir: string): string {
  let cur = resolve(startDir);
  for (;;) {
    if (existsSync(join(cur, 'pnpm-workspace.yaml')) || existsSync(join(cur, '.git'))) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) return resolve(startDir);
    cur = parent;
  }
}

/** True when `workspaceRoot/.git` is a regular pointer file (i.e. a linked `git worktree`). */
export function isGitWorktreeDir(workspaceRoot: string): boolean {
  try {
    return statSync(join(workspaceRoot, '.git')).isFile();
  } catch {
    return false;
  }
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function sanitizeSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || fallback;
}

/**
 * Resolves Vite `cacheDir` and Vitest 5 `test.fsModuleCache` / `test.fsModuleCachePath`
 * completely outside `node_modules/`, keyed deterministically by checkout + package path so
 * concurrent worktrees never corrupt each other's pre-bundle caches or bloat `node_modules/`.
 */
export function resolveVitestCacheConfig(options: VitestCacheOptions = {}): ResolvedVitestCache {
  const env = options.env ?? process.env;
  const cwd = resolve(options.cwd ?? process.cwd());
  const workspaceRoot = options.workspaceRoot
    ? resolve(options.workspaceRoot)
    : findWorkspaceRoot(cwd);
  const cacheRoot = resolveArcwardCacheRoot(env, options.fallbackTmpDir);
  const isWorktree =
    typeof options.isWorktree === 'boolean' ? options.isWorktree : isGitWorktreeDir(workspaceRoot);
  const isCi = isCiEnv(env ?? {});
  const explicitFsCache = parseOptionalBoolEnv(readOwnEnv(env, ARCWARD_VITEST_FS_CACHE_ENV));
  const fsModuleCache = explicitFsCache ?? (!isCi && !isWorktree);

  const pkgKey = `${sanitizeSlug(basename(cwd), 'pkg')}-${shortHash(cwd)}`;
  const wsKey = `${sanitizeSlug(basename(workspaceRoot), 'repo')}-${shortHash(workspaceRoot)}`;
  const variant = sanitizeSlug(options.variant ?? 'default', 'default');

  const explicitCacheDir =
    typeof options.explicitCacheDir === 'string' && options.explicitCacheDir.trim().length > 0
      ? options.explicitCacheDir.trim()
      : undefined;

  return {
    cacheRoot,
    workspaceRoot,
    cacheDir: explicitCacheDir ?? join(cacheRoot, 'vite', pkgKey, variant),
    fsModuleCache,
    fsModuleCachePath: join(cacheRoot, 'vitest', wsKey),
    isWorktree,
    isCi,
  };
}
