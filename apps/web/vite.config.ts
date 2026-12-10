// The game page's Vite config. `pnpm dev` serves it over plain HTTP with the collector Worker
// (apps/collector) running in the local Workers runtime in front of every request, so the
// page gets the same isolation and reporting headers as production, and telemetry lands
// in the collector's local D1 database (apps/collector/.wrangler/state).
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';
import { models } from './dev/models.ts';
import { surfaces } from './dev/surfaces.ts';
import { workbenches } from './dev/workbenches.ts';

const repo = resolve(import.meta.dirname, '../..');
/** Shared with `pnpm --filter @arcward/collector dev:fixture` and `pnpm logs`. */
export const COLLECTOR_STATE = resolve(repo, 'apps/collector/.wrangler/state');
export const COLLECTOR_CONFIG = resolve(repo, 'apps/collector/wrangler.jsonc');

/**
 * The build id every telemetry record carries (08): the commit Workers Builds is building,
 * else the local checkout's commit, else `dev`. A local build with uncommitted changes
 * gets `-dirty`.
 */
function buildId(command: string): string {
  if (command === 'serve') return 'dev';
  const ci = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.GITHUB_SHA;
  if (ci) return ci.slice(0, 12);
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const sha = git('rev-parse', '--short=12', 'HEAD');
    return git('status', '--porcelain').length > 0 ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

function buildCommitSha(): string {
  const ci =
    process.env.WORKERS_CI_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA ?? process.env.GITHUB_SHA;
  if (ci && COMMIT_SHA_RE.test(ci.trim())) return ci.trim().toLowerCase();
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    return COMMIT_SHA_RE.test(sha) ? sha.toLowerCase() : '';
  } catch {
    return '';
  }
}

export default defineConfig(({ command }) => ({
  define: {
    'import.meta.env.ARCWARD_BUILD': JSON.stringify(buildId(command)),
    'import.meta.env.ARCWARD_BUILD_COMMIT': JSON.stringify(buildCommitSha()),
    'import.meta.env.ARCWARD_BUILD_TIME': JSON.stringify(new Date().toISOString()),
  },
  // Workers are ES modules in development and in the build.
  worker: { format: 'es' },
  build: {
    target: 'es2023',
    sourcemap: true,
    // The game, and the phone report page at /bench/phone/ (task bench-phone-report).
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        phone: resolve(import.meta.dirname, 'bench/phone/index.html'),
      },
    },
  },
  server: {
    // Workbenches live in packages/*/workbench.
    fs: { allow: [repo] },
  },
  // The build is plain static files in dist/; the collector Worker serves them in
  // production (apps/collector/wrangler.jsonc, task deploy-pipeline).
  plugins:
    command === 'serve'
      ? [
          surfaces(repo),
          models(repo),
          workbenches(repo, resolve(import.meta.dirname, 'node_modules/.cache/arcward-wb')),
          cloudflare({
            configPath: COLLECTOR_CONFIG,
            // wrangler.jsonc's top level is production; local runs set ENV=dev themselves
            // (docs/ops/cloudflare.md), which turns on /_/dev/recent.
            config: (c) => ({ vars: { ...c.vars, ENV: 'dev' } }),
            persistState: { path: COLLECTOR_STATE },
          }),
        ]
      : [surfaces(repo), models(repo)],
}));
