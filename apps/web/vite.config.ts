// The game page's Vite config. `pnpm dev` serves it over plain HTTP with `collectorProxy`
// applying production-parity COOP/COEP/CORP/Reporting-Endpoints/CSP-Report-Only headers and
// proxying collector routes (`/_/*`, `/admin/*`, `/mcp`, `/api/*`, `/r/*/fires`, `/r/*/repairs`,
// `/day/*/atlas`) to the local collector Worker (`apps/collector`, `#5695`).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig, type InlineConfig, type Plugin, build as viteBuild } from 'vite';
import { benchmarksDataPlugin } from './dev/benchmarks.ts';
import { changelogPlugin } from './dev/changelog.ts';
import { collectorProxy } from './dev/collector-proxy.ts';
import { cssStrip } from './dev/css-strip.ts';
import { defaultBootBarrelPlugin } from './dev/default-boot-barrel.ts';
import { flagManifest } from './dev/flag-manifest.ts';
import { models } from './dev/models.ts';
import {
  createRolldownChunkConfig,
  DEFAULT_MAIN_BOOT_DIRS,
  DEFAULT_WORLD_BOOT_DIRS,
  MIN_SHARED_CHUNK_BYTES,
  type RolldownCodeSplittingConfig,
} from './dev/rolldown-chunks.ts';
import { sculptModelsMiddleware } from './dev/sculpt-models-middleware.ts';
import { sculptNanoBananaMiddleware } from './dev/sculpt-nano-banana-middleware.ts';
import { sharedWorkers } from './dev/shared-workers.ts';
import { surfaces } from './dev/surfaces.ts';
import { wgslStrip } from './dev/wgsl-strip.ts';
import { workbenches } from './dev/workbenches.ts';

const repo = resolve(import.meta.dirname, '../..');
/** Shared with `pnpm --filter @arcward/collector dev:fixture` and `pnpm logs`. */
export const COLLECTOR_STATE = resolve(repo, 'apps/collector/.wrangler/state');
export const COLLECTOR_CONFIG = resolve(repo, 'apps/collector/wrangler.jsonc');

/**
 * Shared dev collector proxy options. Under Vitest (`VITEST` set), uses ephemeral Worker state
 * and disables the fixed `9229` inspector port so concurrent worktrees and parallel test runners
 * never contend on `SQLITE_BUSY` or `EADDRINUSE 127.0.0.1:9229` (#5200, #5695).
 */
export function collectorProxyOptions(isVitest = Boolean(process.env.VITEST)): {
  readonly persistState: false | { readonly path: string };
  readonly inspectorPort?: false;
} {
  if (isVitest) {
    return { persistState: false, inspectorPort: false };
  }
  return { persistState: { path: COLLECTOR_STATE } };
}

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

function buildCommitSha(command: string): string {
  const ci =
    process.env.WORKERS_CI_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA ?? process.env.GITHUB_SHA;
  if (ci && COMMIT_SHA_RE.test(ci.trim())) return ci.trim().toLowerCase();
  if (command === 'serve' && process.env.VITEST) return '';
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

export {
  createRolldownChunkConfig,
  DEFAULT_MAIN_BOOT_DIRS,
  DEFAULT_WORLD_BOOT_DIRS,
  MIN_SHARED_CHUNK_BYTES,
  type RolldownCodeSplittingConfig,
};

/** Builds the standalone Service Worker bundle config with hidden sourcemaps (`#5442`). */
export function createServiceWorkerBuildConfig(outDir: string, buildIdValue: string): InlineConfig {
  const swEntry = resolve(import.meta.dirname, 'src/sw.ts');
  return {
    configFile: false,
    logLevel: 'silent',
    define: {
      'import.meta.env.ARCWARD_BUILD': JSON.stringify(buildIdValue),
    },
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: 'hidden',
      target: 'es2023',
      lib: {
        entry: swEntry,
        name: 'ArcwardServiceWorker',
        formats: ['iife'],
        fileName: () => 'sw.js',
      },
    },
  };
}

/**
 * Emits the standalone, zero-import COOP/COEP-safe Service Worker at `/sw.js` (`dist/sw.js`)
 * with `import.meta.env.ARCWARD_BUILD` baked into the script so every deploy triggers a
 * clean byte-diff update, and serves `/sw.js` in `vite dev` when `?sw=1` is tested locally.
 */
function serviceWorker(buildIdValue: string): Plugin {
  let outDir = resolve(import.meta.dirname, 'dist');
  let emitted = false;

  return {
    name: 'arcward-service-worker',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/sw.js', async (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        try {
          const transformed = await server.transformRequest('/src/sw.ts');
          if (!transformed) {
            next();
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
          res.end(req.method === 'HEAD' ? '' : transformed.code);
        } catch (err) {
          next(err);
        }
      });
    },
    async closeBundle() {
      if (emitted) return;
      emitted = true;
      await viteBuild(createServiceWorkerBuildConfig(outDir, buildIdValue));
    },
  };
}

export default defineConfig(({ command }) => {
  const currentBuildId = buildId(command);
  const publicPagesPlugins: Plugin[] = [changelogPlugin(repo), benchmarksDataPlugin(repo)];
  const define = {
    'import.meta.env.ARCWARD_BUILD': JSON.stringify(currentBuildId),
    // `off` in static copy builds (`apps/web/dev/build-pages.ts`): there is no collector to send to.
    'import.meta.env.ARCWARD_TELEMETRY': JSON.stringify(process.env.ARCWARD_TELEMETRY ?? 'on'),
    'import.meta.env.ARCWARD_BUILD_COMMIT': JSON.stringify(buildCommitSha(command)),
    'import.meta.env.ARCWARD_BUILD_TIME': JSON.stringify(new Date().toISOString()),
  };
  return {
    define,
    // Workers are ES modules in development and in the build.
    worker: {
      format: 'es',
      // Worker bundles have their own plugin pipeline; the render worker's passes embed most
      // of the WGSL, so strip it there too (#6534).
      plugins: () => (command === 'build' ? [wgslStrip()] : []),
      rolldownOptions: {
        output: {
          // Shared worker chunks can import each other. Preserve module order so
          // top-level initializers never read uninitialized bindings (#5565).
          strictExecutionOrder: true,
          codeSplitting: createRolldownChunkConfig('worker'),
        },
      },
    },
    build: {
      target: 'es2023',
      sourcemap: 'hidden',
      // Every browser with WebGPU preloads modules itself; elsewhere a preload is only skipped.
      modulePreload: { polyfill: false },
      // Public pages only. Workbench discovery stays in the dev server.
      rolldownOptions: {
        input: {
          main: resolve(import.meta.dirname, 'index.html'),
          phone: resolve(import.meta.dirname, 'bench/phone/index.html'),
          benchmarks: resolve(import.meta.dirname, 'benchmarks/index.html'),
          densityPatch: resolve(import.meta.dirname, 'wb/render/density-patch/index.html'),
        },
        output: {
          // Shared client chunks can import each other (e.g. ecology grid and
          // worldgen-shared). Preserve module order so top-level initializers
          // never read uninitialized bindings (#5587).
          strictExecutionOrder: true,
          codeSplitting: createRolldownChunkConfig('main'),
        },
      },
    },
    server: {
      // Workbenches live in the repo. pnpm can link QuickJS outside it, so allow
      // the worker's Wasm file by real path, not its enclosing store directory.
      fs: {
        allow: [
          repo,
          createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm'),
        ],
      },
    },
    // The build is plain static files in dist/; the collector Worker serves them in
    // production (apps/collector/wrangler.jsonc, task deploy-pipeline).
    plugins:
      command === 'serve'
        ? [
            sculptNanoBananaMiddleware(repo),
            sculptModelsMiddleware(repo),
            collectorProxy({
              configPath: COLLECTOR_CONFIG,
              ...collectorProxyOptions(),
            }),
            surfaces(repo),
            models(repo),
            flagManifest(repo),
            ...publicPagesPlugins,
            serviceWorker(currentBuildId),
            workbenches(repo, resolve(import.meta.dirname, 'node_modules/.cache/arcward-wb')),
          ]
        : [
            sharedWorkers(import.meta.dirname, define),
            cssStrip(),
            wgslStrip(),
            surfaces(repo),
            models(repo),
            flagManifest(repo),
            ...publicPagesPlugins,
            defaultBootBarrelPlugin(import.meta.dirname),
            serviceWorker(currentBuildId),
          ],
  };
});
