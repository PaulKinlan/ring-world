// Deterministic content-hash task cache & bounded <= 1 GiB LRU evictor for the native DAG runner.
// Stores compact JSON pass receipts + bounded log tails only — NEVER tarballs `dist/**` (#5694).
import { createHash } from 'node:crypto';
import {
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, normalize, relative } from 'node:path';
import { type DagNode, resolveUpstreamPackages, type WorkspaceGraph } from './graph.ts';

export const DAG_CACHE_VERSION = 1;
export const DEFAULT_DAG_CACHE_MAX_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const DEFAULT_DAG_CACHE_MIN_AGE_MS = 10 * 60 * 1000; // 10 min safety margin
const MAX_LOG_TAIL_BYTES = 64 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', '.turbo', 'dist']);

interface OutputManifest {
  readonly roots: readonly string[];
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly anchorRel?: string;
  readonly anchorSha256?: string;
}

interface DagCacheReceipt {
  readonly version: number;
  readonly hash: string;
  readonly pkg: string;
  readonly task: string;
  readonly timestamp: string;
  readonly durationMs: number;
  readonly outputManifest?: OutputManifest;
  readonly logTail: string;
}

interface DagHashContext {
  readonly env: Record<string, string | undefined>;
  readonly fileHashes: Map<string, string>;
  readonly pkgSourceHashes: Map<string, string>;
  readonly nodeHashes: Map<string, string>;
  readonly lockfileHash: string;
  readonly nodeMinor: string;
}

interface DagLruResult {
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly reclaimedBytes: number;
  readonly deletedFiles: number;
  readonly skippedRecentFiles: number;
}

function ownEnv(
  env: Record<string, string | undefined> | null | undefined,
  key: string,
): string | undefined {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, key)) {
    return undefined;
  }
  const value = env[key];
  return typeof value === 'string' ? value : undefined;
}

function cleanAbs(raw: string | undefined): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || !isAbsolute(s) || s.split(/[/\\]/).includes('..')) return undefined;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 0x20 || s.charCodeAt(i) === 0x7f) return undefined;
  }
  const n = normalize(s);
  return n.length > 1 && (n.endsWith('/') || n.endsWith('\\')) ? n.slice(0, -1) : n;
}

/**
 * Resolves the external shared DAG cache directory outside the worktree:
 * `explicitDir` -> `ARCWARD_DAG_CACHE_DIR` -> `ARCWARD_TURBO_CACHE_DIR` ->
 * `<ARCWARD_CACHE_DIR>/dag` -> `<XDG_CACHE_HOME>/arcward/dag` ->
 * POSIX `/tmp/arcward-cache-<uid>/dag` (or `<tmpdir>/arcward-cache/dag` on Windows).
 */
export function resolveDagCacheDir(
  env: Record<string, string | undefined> = process.env,
  explicitDir?: string,
  fallbackTmp?: string,
  platform: string = process.platform,
): string {
  const direct =
    cleanAbs(explicitDir) ??
    cleanAbs(ownEnv(env, 'ARCWARD_DAG_CACHE_DIR')) ??
    cleanAbs(ownEnv(env, 'ARCWARD_TURBO_CACHE_DIR'));
  if (direct) return direct;
  const cacheRoot = cleanAbs(ownEnv(env, 'ARCWARD_CACHE_DIR'));
  if (cacheRoot) return join(cacheRoot, 'dag');
  const xdg = cleanAbs(ownEnv(env, 'XDG_CACHE_HOME'));
  if (xdg) return join(xdg, 'arcward', 'dag');
  if (typeof fallbackTmp === 'string' && fallbackTmp.trim().length > 0) {
    return join(fallbackTmp, 'arcward-cache', 'dag');
  }
  if (platform !== 'win32') {
    const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
    return join('/tmp', `arcward-cache-${uid}`, 'dag');
  }
  return join(tmpdir(), 'arcward-cache', 'dag');
}

/** True when `ARCWARD_DAG_FORCE` or legacy `TURBO_FORCE` requests bypassing cache reads. */
export function isForceBypassEnv(env: Record<string, string | undefined> = process.env): boolean {
  for (const key of ['ARCWARD_DAG_FORCE', 'TURBO_FORCE']) {
    const v = (ownEnv(env, key) ?? '').trim().toLowerCase();
    if (v === '1' || v === 'true' || v === 'yes') return true;
  }
  return false;
}

/** Zero-dep glob matcher supporting `**`, `*`, and `?` over POSIX relative paths. */
export function matchGlob(relPath: string, pattern: string): boolean {
  const normPath = relPath.replace(/\\/g, '/');
  const normPat = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  let i = 0;
  while (i < normPat.length) {
    const ch = normPat[i];
    if (ch === '*') {
      if (normPat[i + 1] === '*') {
        if (normPat[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
      } else {
        re += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      re += '[^/]';
      i += 1;
    } else if (ch && /[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch ?? '';
      i += 1;
    }
  }
  re += '$';
  return new RegExp(re).test(normPath);
}

function walkNonSymlinkFiles(
  baseAbs: string,
  curAbs: string,
  out: string[],
  skipDist: boolean,
): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(curAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const name = String(entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(name) && (skipDist || name !== 'dist')) continue;
      walkNonSymlinkFiles(baseAbs, join(curAbs, name), out, skipDist);
    } else if (entry.isFile()) {
      out.push(relative(baseAbs, join(curAbs, name)).replace(/\\/g, '/'));
    }
  }
}

function collectPatternFiles(
  root: string,
  pkgDir: string,
  rawPattern: string,
  out: Set<string>,
): void {
  const isRootScoped = rawPattern.startsWith('$TURBO_ROOT$/') || rawPattern.startsWith('$ROOT$/');
  const pattern = isRootScoped
    ? rawPattern.replace(/^\$(?:TURBO_ROOT|ROOT)\$\//, '')
    : rawPattern.replace(/^\.\//, '');
  const baseAbs = isRootScoped ? root : join(root, pkgDir);

  if (!pattern.includes('*') && !pattern.includes('?')) {
    const full = join(baseAbs, pattern);
    try {
      const st = lstatSync(full);
      if (st.isFile() && !st.isSymbolicLink()) {
        out.add(relative(root, full).replace(/\\/g, '/'));
      }
    } catch {
      // Missing optional input file is simply omitted.
    }
    return;
  }

  // Narrow traversal to the static prefix before the first wildcard segment.
  const segments = pattern.split('/');
  const prefixSegs: string[] = [];
  for (const seg of segments) {
    if (seg.includes('*') || seg.includes('?')) break;
    prefixSegs.push(seg);
  }
  const scanDir = prefixSegs.length > 0 ? join(baseAbs, ...prefixSegs) : baseAbs;
  if (!existsSync(scanDir)) return;

  const isTopLevelOnly = !pattern.includes('/');
  if (isTopLevelOnly) {
    try {
      for (const entry of readdirSync(baseAbs, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) continue;
        if (matchGlob(entry.name, pattern)) {
          out.add(relative(root, join(baseAbs, entry.name)).replace(/\\/g, '/'));
        }
      }
    } catch {
      // Ignore unreadable dir.
    }
    return;
  }

  const found: string[] = [];
  walkNonSymlinkFiles(baseAbs, scanDir, found, true);
  for (const rel of found) {
    if (matchGlob(rel, pattern)) {
      out.add(relative(root, join(baseAbs, rel)).replace(/\\/g, '/'));
    }
  }
}

function hashFileMemo(root: string, relPath: string, memo: Map<string, string>): string {
  const cached = memo.get(relPath);
  if (cached !== undefined) return cached;
  const full = join(root, relPath);
  let digest = 'missing';
  try {
    digest = createHash('sha256').update(readFileSync(full)).digest('hex');
  } catch {
    digest = 'missing';
  }
  memo.set(relPath, digest);
  return digest;
}

function hashPackageSourcesMemo(
  graph: WorkspaceGraph,
  pkgName: string,
  ctx: DagHashContext,
): string {
  const cached = ctx.pkgSourceHashes.get(pkgName);
  if (cached !== undefined) return cached;
  const pkg = graph.byName.get(pkgName);
  if (!pkg) return 'missing';
  const files = new Set<string>();
  for (const pat of ['src/**', 'wasm/**', 'package.json', 'tsconfig.json']) {
    collectPatternFiles(graph.root, pkg.dir, pat, files);
  }
  const h = createHash('sha256');
  for (const rel of [...files].sort()) {
    h.update(rel);
    h.update('\0');
    h.update(hashFileMemo(graph.root, rel, ctx.fileHashes));
    h.update('\n');
  }
  const digest = h.digest('hex');
  ctx.pkgSourceHashes.set(pkgName, digest);
  return digest;
}

/** Creates a shared per-run hashing context so shared files are hashed at most once. */
export function createDagHashContext(
  root: string,
  env: Record<string, string | undefined> = process.env,
): DagHashContext {
  const fileHashes = new Map<string, string>();
  const lockfileHash = hashFileMemo(root, 'pnpm-lock.yaml', fileHashes);
  const nodeMinor = process.versions.node.split('.').slice(0, 2).join('.');
  return {
    env,
    fileHashes,
    pkgSourceHashes: new Map(),
    nodeHashes: new Map(),
    lockfileHash,
    nodeMinor,
  };
}

/** Computes a deterministic SHA-256 cache key for a single DAG node. */
export function computeTaskHash(graph: WorkspaceGraph, node: DagNode, ctx: DagHashContext): string {
  const h = createHash('sha256');
  h.update(`arcward-dag-v${DAG_CACHE_VERSION}\n`);
  h.update(`pkg=${node.pkg.name}\ntask=${node.task}\n`);
  h.update(`script=${node.pkg.scripts[node.task] ?? ''}\n`);
  h.update(`node=${ctx.nodeMinor}\nlock=${ctx.lockfileHash}\n`);

  const patterns =
    node.rule.inputs.length > 0 ? node.rule.inputs : ['src/**', 'package.json', 'tsconfig.json'];
  const matched = new Set<string>();
  for (const pat of patterns) {
    collectPatternFiles(graph.root, node.pkg.dir, pat, matched);
  }
  for (const rel of [...matched].sort()) {
    h.update(`in:${rel}=${hashFileMemo(graph.root, rel, ctx.fileHashes)}\n`);
  }

  for (const key of [...node.rule.env].sort()) {
    const val = ownEnv(ctx.env, key) ?? '';
    h.update(`env:${key}=${val}\n`);
  }

  if (node.rule.dependsOn.includes('transit') || node.rule.dependsOn.includes('^transit')) {
    for (const up of resolveUpstreamPackages(graph, node.pkg.name)) {
      h.update(`up:${up}=${hashPackageSourcesMemo(graph, up, ctx)}\n`);
    }
  }

  for (const depId of node.deps) {
    h.update(`dep:${depId}=${ctx.nodeHashes.get(depId) ?? 'unhashed'}\n`);
  }

  const digest = h.digest('hex').slice(0, 32);
  ctx.nodeHashes.set(node.id, digest);
  return digest;
}

function resolveOutputRoots(outputs: readonly string[]): string[] {
  const roots = new Set<string>();
  for (const raw of outputs) {
    const clean = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    const first = clean.split('/')[0];
    if (first && !first.includes('*') && first !== '..') roots.add(first);
  }
  return [...roots].sort();
}

/** Captures a lightweight local fingerprint of output dirs without copying or tarballing bytes. */
export function captureOutputManifest(
  pkgAbsDir: string,
  outputs: readonly string[],
): OutputManifest | undefined {
  const roots = resolveOutputRoots(outputs);
  if (roots.length === 0) return undefined;
  const relFiles: string[] = [];
  for (const r of roots) {
    const abs = join(pkgAbsDir, r);
    if (!existsSync(abs)) return undefined;
    const st = lstatSync(abs);
    if (st.isFile()) {
      relFiles.push(r);
    } else if (st.isDirectory()) {
      walkNonSymlinkFiles(pkgAbsDir, abs, relFiles, false);
    }
  }
  relFiles.sort();
  if (relFiles.length === 0) return undefined;

  let totalBytes = 0;
  for (const rel of relFiles) {
    try {
      totalBytes += lstatSync(join(pkgAbsDir, rel)).size;
    } catch {
      return undefined;
    }
  }
  const anchorRel =
    relFiles.find((f) => f === 'dist/index.html') ??
    relFiles.find((f) => f.endsWith('/index.html')) ??
    relFiles[0];
  let anchorSha256: string | undefined;
  if (anchorRel) {
    anchorSha256 = createHash('sha256')
      .update(readFileSync(join(pkgAbsDir, anchorRel)))
      .digest('hex');
  }
  return { roots, fileCount: relFiles.length, totalBytes, anchorRel, anchorSha256 };
}

/** Verifies local worktree output artifacts match a recorded manifest before accepting a hit. */
export function verifyOutputManifest(pkgAbsDir: string, manifest: OutputManifest): boolean {
  const current = captureOutputManifest(pkgAbsDir, manifest.roots);
  if (!current) return false;
  return (
    current.fileCount === manifest.fileCount &&
    current.totalBytes === manifest.totalBytes &&
    current.anchorRel === manifest.anchorRel &&
    current.anchorSha256 === manifest.anchorSha256
  );
}

/** Looks up a valid cached pass receipt, verifying local output presence when outputs exist. */
export function readDagCacheReceipt(
  cacheDir: string,
  hash: string,
  pkgAbsDir: string,
  hasOutputs: boolean,
): DagCacheReceipt | undefined {
  const filePath = join(cacheDir, `${hash}.json`);
  if (!existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<DagCacheReceipt>;
    if (parsed.version !== DAG_CACHE_VERSION || parsed.hash !== hash) return undefined;
    if (hasOutputs) {
      if (!parsed.outputManifest || !verifyOutputManifest(pkgAbsDir, parsed.outputManifest)) {
        return undefined;
      }
    }
    const nowSec = Date.now() / 1000;
    try {
      utimesSync(filePath, nowSec, nowSec);
    } catch {
      // Touching mtime for LRU freshness is best-effort.
    }
    return parsed as DagCacheReceipt;
  } catch {
    return undefined;
  }
}

/** Atomically writes a compact JSON pass receipt (bounded log tail, zero artifact tarballs). */
export function writeDagCacheReceipt(cacheDir: string, receipt: DagCacheReceipt): void {
  mkdirSync(cacheDir, { recursive: true });
  const trimmedLog =
    Buffer.byteLength(receipt.logTail, 'utf8') > MAX_LOG_TAIL_BYTES
      ? receipt.logTail.slice(-MAX_LOG_TAIL_BYTES)
      : receipt.logTail;
  const payload = JSON.stringify({ ...receipt, logTail: trimmedLog });
  const tmpPath = join(cacheDir, `.${receipt.hash}.${process.pid}.tmp`);
  const finalPath = join(cacheDir, `${receipt.hash}.json`);
  writeFileSync(tmpPath, payload, 'utf8');
  renameSync(tmpPath, finalPath);
}

/** Enforces deterministic oldest-mtime-first LRU ceiling over `cacheDir` (default <= 1 GiB). */
export function evictDagCacheLru(opts: {
  readonly cacheDir: string;
  readonly maxBytes?: number;
  readonly minAgeMs?: number;
  readonly nowMs?: number;
  readonly dryRun?: boolean;
}): DagLruResult {
  const maxBytes =
    typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes >= 0
      ? Math.round(opts.maxBytes)
      : DEFAULT_DAG_CACHE_MAX_BYTES;
  const minAgeMs =
    typeof opts.minAgeMs === 'number' && Number.isFinite(opts.minAgeMs) && opts.minAgeMs >= 0
      ? opts.minAgeMs
      : DEFAULT_DAG_CACHE_MIN_AGE_MS;
  const nowMs =
    typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const dryRun = opts.dryRun === true;

  const files: { path: string; size: number; mtimeMs: number }[] = [];
  try {
    const rootSt = lstatSync(opts.cacheDir);
    if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) {
      return {
        beforeBytes: 0,
        afterBytes: 0,
        reclaimedBytes: 0,
        deletedFiles: 0,
        skippedRecentFiles: 0,
      };
    }
    for (const entry of readdirSync(opts.cacheDir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const full = join(opts.cacheDir, entry.name);
      try {
        const st = lstatSync(full);
        if (st.isFile() && !st.isSymbolicLink()) {
          files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {
        // Ignore racing deletions.
      }
    }
  } catch {
    return {
      beforeBytes: 0,
      afterBytes: 0,
      reclaimedBytes: 0,
      deletedFiles: 0,
      skippedRecentFiles: 0,
    };
  }

  const beforeBytes = files.reduce((sum, f) => sum + f.size, 0);
  let afterBytes = beforeBytes;
  let reclaimedBytes = 0;
  let deletedFiles = 0;
  let skippedRecentFiles = 0;

  if (beforeBytes > maxBytes) {
    const eligible = files.filter((f) => nowMs - f.mtimeMs >= minAgeMs);
    skippedRecentFiles = files.length - eligible.length;
    eligible.sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));
    for (const f of eligible) {
      if (afterBytes <= maxBytes) break;
      if (!dryRun) {
        try {
          unlinkSync(f.path);
        } catch {
          continue;
        }
      }
      afterBytes -= f.size;
      reclaimedBytes += f.size;
      deletedFiles++;
    }
  }

  return { beforeBytes, afterBytes, reclaimedBytes, deletedFiles, skippedRecentFiles };
}
