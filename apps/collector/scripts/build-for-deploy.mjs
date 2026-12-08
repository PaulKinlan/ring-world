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
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const collectorDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(collectorDir, '..', '..');
const webDist = join(repoRoot, 'apps', 'web', 'dist');
const fixtures = join(collectorDir, 'fixtures');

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

const inCi = Boolean(process.env.WORKERS_CI || process.env.CI);
if (process.env.ARCWARD_FORCE_INSTALL || inCi || !existsSync(join(repoRoot, 'node_modules'))) {
  pnpm(['install', '--frozen-lockfile'], repoRoot);
}

pnpm(['--filter', '@arcward/web', 'run', '--if-present', 'build'], repoRoot);

if (existsSync(join(webDist, 'index.html'))) {
  console.log('build-for-deploy: serving the web app build from apps/web/dist');
} else {
  mkdirSync(webDist, { recursive: true });
  cpSync(fixtures, webDist, { recursive: true });
  console.log(
    `build-for-deploy: apps/web has no build yet; serving the collector fixture page (${readdirSync(webDist).join(', ')})`,
  );
}
