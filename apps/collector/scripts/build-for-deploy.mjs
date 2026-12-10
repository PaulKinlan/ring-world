#!/usr/bin/env node
// Build step for Cloudflare Workers Builds (task deploy-pipeline, docs/ops/cloudflare.md).
// Runs with apps/collector as the working directory, before `wrangler deploy` (main) or
// `wrangler preview` (any other branch). Plain Node, no dependencies, so it works before
// anything is installed.
//
// 1. Installs the pnpm workspace from the repository root. Workers Builds' own install
//    is switched off (build variable SKIP_DEPENDENCY_INSTALL=1): it would run in
//    apps/collector, which has no lockfile of its own and `workspace:` dependencies.
// 2. Builds the web app (`apps/web` `build` script), if it has one.
// 3. If that produced no apps/web/dist/index.html (true until task app-shell adds the
//    build), copies the collector's fixture page there, so the Worker always has assets
//    to serve and the pipeline works from day one.
//
// Locally: `node scripts/build-for-deploy.mjs` does steps 2 and 3, and step 1 only when
// node_modules is missing. Set ARCWARD_FORCE_INSTALL=1 to force it.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const collectorDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(collectorDir, '..', '..');
const webDist = join(repoRoot, 'apps', 'web', 'dist');
const fixtures = join(collectorDir, 'fixtures');
const PRIVATE_SOURCEMAP_DIR = '__sourcemaps__';
const BUILD_META_FILENAME = '__build-meta.json';
const GITHUB_COMMIT_BASE_URL = 'https://github.com/PaulKinlan/ring-world/commit/';
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const SOURCE_MAPPING_COMMENT_RE = /\r?\n\/\/# sourceMappingURL=[^\r\n]+\.map\s*$/;

function runGit(args, cwd) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (res.status !== 0 || typeof res.stdout !== 'string') return null;
  const trimmed = res.stdout.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolves the hosted commit SHA & build metadata from Cloudflare Workers Builds / CI env vars
 * (falling back to `git rev-parse HEAD`) and writes `distDir/__build-meta.json` so `GET /health`
 * reports the exact deployed commit SHA without mutating any tracked files or `wrangler.jsonc`.
 */
export function writeBuildMeta(distDir, opts = {}) {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? repoRoot;
  const rawCommit =
    opts.commit ??
    env.WORKERS_CI_COMMIT_SHA ??
    env.CF_PAGES_COMMIT_SHA ??
    env.GITHUB_SHA ??
    runGit(['rev-parse', 'HEAD'], cwd);
  const cleanCommit =
    typeof rawCommit === 'string' && COMMIT_SHA_RE.test(rawCommit.trim())
      ? rawCommit.trim().toLowerCase()
      : null;

  const rawBranch =
    opts.branch ??
    env.WORKERS_CI_BRANCH ??
    env.CF_PAGES_BRANCH ??
    env.GITHUB_REF_NAME ??
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const cleanBranch =
    typeof rawBranch === 'string' && rawBranch.trim() && rawBranch.trim() !== 'HEAD'
      ? rawBranch.trim().slice(0, 128)
      : null;

  const meta = {
    commit: cleanCommit,
    shortCommit: cleanCommit ? cleanCommit.slice(0, 8) : null,
    commitUrl: cleanCommit ? `${GITHUB_COMMIT_BASE_URL}${cleanCommit}` : null,
    branch: cleanBranch,
    builtAt: opts.builtAt ?? new Date().toISOString(),
  };

  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, BUILD_META_FILENAME), `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

/**
 * Moves emitted `.map` files from `distDir` into `distDir/__sourcemaps__/` so the collector
 * Worker can read them via `env.ASSETS` while `router.ts` returns 404 publicly (#37).
 * Strips the trailing `//# sourceMappingURL=` line from `.js`/`.mjs`/`.cjs` bundles without
 * altering preceding line or column numbers.
 */
export function relocateSourceMaps(distDir) {
  const privateRoot = join(distDir, PRIVATE_SOURCEMAP_DIR);
  let moved = 0;

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir === distDir && entry.name === PRIVATE_SOURCEMAP_DIR) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.map')) {
        const rel = relative(distDir, fullPath);
        const target = join(privateRoot, rel);
        mkdirSync(dirname(target), { recursive: true });
        renameSync(fullPath, target);
        moved++;
      } else if (/\.(?:m?js|cjs)$/i.test(entry.name)) {
        const src = readFileSync(fullPath, 'utf8');
        const stripped = src.replace(SOURCE_MAPPING_COMMENT_RE, '');
        if (stripped !== src) {
          writeFileSync(fullPath, stripped);
        }
      }
    }
  }

  if (existsSync(distDir)) walk(distDir);
  return moved;
}

/** Runs pnpm through Corepack when pnpm itself is not on PATH. */
function pnpm(args, cwd) {
  const tries = [
    ['pnpm', args],
    ['corepack', ['pnpm', ...args]],
  ];
  for (const [cmd, a] of tries) {
    console.log(`> ${cmd} ${a.join(' ')}`);
    const r = spawnSync(cmd, a, { cwd, stdio: 'inherit', env: process.env });
    if (r.error && r.error.code === 'ENOENT') continue;
    if (r.status !== 0) process.exit(r.status ?? 1);
    return;
  }
  console.error('build-for-deploy: neither pnpm nor corepack is available');
  process.exit(1);
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const inCi = Boolean(process.env.WORKERS_CI || process.env.CI);
  if (process.env.ARCWARD_FORCE_INSTALL || inCi || !existsSync(join(repoRoot, 'node_modules'))) {
    pnpm(['install', '--frozen-lockfile'], repoRoot);
  }

  pnpm(['--filter', '@arcward/web', 'run', '--if-present', 'build'], repoRoot);

  if (existsSync(join(webDist, 'index.html'))) {
    const movedMaps = relocateSourceMaps(webDist);
    const meta = writeBuildMeta(webDist);
    console.log(
      `build-for-deploy: serving the web app build from apps/web/dist (${movedMaps} source maps relocated to /${PRIVATE_SOURCEMAP_DIR}/, commit=${meta.shortCommit ?? 'unknown'})`,
    );
  } else {
    mkdirSync(webDist, { recursive: true });
    cpSync(fixtures, webDist, { recursive: true });
    const meta = writeBuildMeta(webDist);
    console.log(
      `build-for-deploy: apps/web has no build yet; serving the collector fixture page (${readdirSync(webDist).join(', ')}, commit=${meta.shortCommit ?? 'unknown'})`,
    );
  }
}
