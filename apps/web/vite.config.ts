// The game page's Vite config. `pnpm dev` serves it over plain HTTP with the collector Worker
// (apps/collector) running in the local Workers runtime in front of every request, so the
// page gets the same isolation and reporting headers as production, and telemetry lands
// in the collector's local D1 database (apps/collector/.wrangler/state).
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import {
  type BuildOptions,
  defineConfig,
  type InlineConfig,
  type Plugin,
  build as viteBuild,
} from 'vite';
import { defaultBootBarrelPlugin } from './dev/default-boot-barrel.ts';
import { flagManifest } from './dev/flag-manifest.ts';
import { models } from './dev/models.ts';
import { surfaces } from './dev/surfaces.ts';
import { workbenches } from './dev/workbenches.ts';

const repo = resolve(import.meta.dirname, '../..');
/** Shared with `pnpm --filter @arcward/collector dev:fixture` and `pnpm logs`. */
export const COLLECTOR_STATE = resolve(repo, 'apps/collector/.wrangler/state');
export const COLLECTOR_CONFIG = resolve(repo, 'apps/collector/wrangler.jsonc');

/**
 * Shared Cloudflare Vite plugin options. Under Vitest (`VITEST` set), uses ephemeral Worker state
 * and disables the fixed `9229` inspector port so concurrent worktrees and parallel test runners
 * never contend on `SQLITE_BUSY` or `EADDRINUSE 127.0.0.1:9229` (#5200).
 */
export function cloudflareDevOptions(isVitest = Boolean(process.env.VITEST)): {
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

type RolldownOutputConfig = Exclude<
  NonNullable<NonNullable<BuildOptions['rolldownOptions']>['output']>,
  readonly unknown[]
>;
export type RolldownCodeSplittingConfig = Exclude<
  NonNullable<RolldownOutputConfig['codeSplitting']>,
  boolean
>;

/** Minimum target byte size for grouped shared chunks (`#5442`). */
export const MIN_SHARED_CHUNK_BYTES = 4096;

/** Default-on main-thread feature directories whose `boot.ts` runs on bare `/` (`#5607`). */
export const DEFAULT_MAIN_BOOT_DIRS = [
  'a11y-settings',
  'atlas-store',
  'audio-director',
  'caves-lighting',
  'contextual-hud',
  'crash-replay',
  'echo-stones',
  'ecology',
  'fauna',
  'first-lap',
  'first-light',
  'flag-hub',
  'four-tier-quality',
  'models',
  'season-look',
  'tool-dock',
  'underground-caves',
  'vista-hunts',
  'weather',
  'weather-coupled',
  'world-screens',
] as const;

const DEFAULT_MAIN_BOOT_RE = new RegExp(
  `(?:apps[\\\\/]web[\\\\/]src[\\\\/](?:(?:${DEFAULT_MAIN_BOOT_DIRS.join('|')})[\\\\/](?!.*\\.worker\\.ts$|engines[\\\\/](?!loaders\\.ts$)).+\\.ts$|skeleton[\\\\/](?:bare-launchers|spa-ring-nav)\\.ts$|(?:controls-guide|photo-mode|live-presence)[\\\\/]stub\\.ts$|audio[\\\\/](?:a11y-bridge|ambience-boot|moments|soundscape-boot|stings-boot|world-probe)\\.ts$|mobile[\\\\/]quality[\\\\/](?:apply-tier|governor)\\.ts$|options-drawer[\\\\/]bindings-editor\\.ts$|perf-offer[\\\\/](?:card|detector|offer)\\.ts$|perf-profiler[\\\\/](?:model|toggle)\\.ts$|glass-hud[\\\\/]options-toggle\\.ts$|save-registry[\\\\/](?:persistence|persistence-ui)\\.ts$|pressure[\\\\/](?:record|watch)\\.ts$|compat-request[\\\\/](?:probe|watch)\\.ts$|postcard[\\\\/](?:png-meta|compose|worker-capture)\\.ts$|gpu-help[\\\\/]text\\.ts$|instant-class-switch[\\\\/]transform\\.ts$|flight-deck[\\\\/]telemetry\\.ts$|ring-real-time[\\\\/]arrival\\.ts$|shared[\\\\/](?:generator-lineage|raf-loop)\\.ts$|integration[\\\\/](?:arrival-sightline|detmath-seed|start-view-client|start-view-search)\\.ts$)|packages[\\\\/]ui[\\\\/]src[\\\\/]panels[\\\\/](?:a11y-settings|caves-hud|echo-stones|fauna-guide|flag-hub)[\\\\/]panel\\.ts$)`,
);

/**
 * Modules already statically reachable from `index.html` (`main.ts` -> `app.ts` -> `wire.ts` ->
 * `flag-manifest.ts`). Consolidating them into one `boot-shell` chunk eliminates ~30 tiny
 * preloaded fragments without pulling any lazy flag or opt-in module onto the initial preload
 * graph (`#5607`, preserving `#5560` lazy flag splitting).
 */
const MAIN_BOOT_SHELL_RE =
  /(?:apps[\\/]web[\\/]src[\\/](?:skeleton[\\/](?:bare-launcher-flags|chunk-reload|cpu-performance|crash-report|default-flags|explicit-flag|flag-helpers|flag-manifest|frame-yield|lazy-detmath-seed|low-start|query-extras|scenery-defaults|speculation-rules|stale-chunk|wire)\.ts$|(?:app|world|quality|build-info|keyboard-guards|sw-register|url-sync)\.ts$|audio[\\/](?:gesture-unlock|slab)\.ts$|craft[\\/]bridge\.ts$|gpu-help[\\/]classify\.ts$|hdr-sky[\\/]settings\.ts$|instant-class-switch[\\/]bridge\.ts$|mobile[\\/](?:shell|quality[\\/](?:configure|unsupported))\.ts$|perf-offer[\\/](?:configure|memory)\.ts$|perf-profiler[\\/]device\.ts$|pressure-governor[\\/]configure\.ts$|ring-of-the-day[\\/]route\.ts$|worldgen-notable-features[\\/]layout\.ts$)|packages[\\/](?:core[\\/]src[\\/].+\.ts$|obs[\\/]src[\\/](?:batch|browser-sources|consent|hist|hub|recorder|scrub|sinks[\\/](?:console|network|user-timing))\.ts$|address[\\/]src[\\/](?:address|daily[\\/](?:daily|pool)|names|sector|syllables)\.ts$|ringspec[\\/]src[\\/](?:constants|draw|generate|key|presets)\.ts$|rng[\\/]src[\\/](?:fingerprint|fnv|pcg32|seed)\.ts$|transport[\\/]src[\\/](?:channel|port|snapshot)\.ts$|input[\\/]src[\\/](?:bindings|capture|gamepad|wheel)\.ts$|detmath[\\/]src[\\/](?:atan|basic|bits|exp|hypot|log|wasm[\\/](?:bytes-elem|common|elem))\.ts$|light[\\/]src[\\/](?:clock|constants|guard)\.ts$))/;

const MAIN_BOOT_SHELL_GROUP = {
  name: 'boot-shell',
  test: MAIN_BOOT_SHELL_RE,
  minShareCount: 1,
  minSize: 0,
  priority: 40,
  includeDependenciesRecursively: false,
} as const;

const MAIN_BOOT_FEATURES_GROUP = {
  name: 'boot-features',
  test: DEFAULT_MAIN_BOOT_RE,
  minShareCount: 1,
  minSize: 0,
  priority: 30,
  includeDependenciesRecursively: false,
} as const;

const MAIN_UI_SHARED_GROUP = {
  name: 'ui-shared',
  test: /packages[\\/]ui[\\/]src[\\/](?!i18n[\\/]locales[\\/]|panels[\\/][^\\/]+[\\/]panel\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 22,
  includeDependenciesRecursively: false,
} as const;

const MAIN_AUDIO_SHARED_GROUP = {
  name: 'audio-shared',
  test: /packages[\\/]audio[\\/]src[\\/](?!(?:.*[\\/])?(?:worklet(?:[\\/]wind)?|panel|start)\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 22,
  includeDependenciesRecursively: false,
} as const;

const MAIN_LIGHT_LAZY_SHARED_GROUP = {
  name: 'light-shared',
  test: /packages[\\/]light[\\/]src[\\/](?!(?:clock|constants|guard)\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 22,
  includeDependenciesRecursively: false,
} as const;

const MAIN_LAZY_SHARED_GROUP = {
  name: 'lazy-shared',
  test: /(?:apps[\\/]web[\\/]src[\\/](?!(?:onboarding|workers|bench|flags|skeleton)[\\/]|audio-director[\\/]engines[\\/](?!loaders\.ts$)|integration[\\/]start-view\.ts$|world-lab[\\/]boot\.ts$|ring-minimap[\\/]boot\.ts$|.*\.worker\.ts$)|packages[\\/](?:detmath|rng|noise|ringspec|address|input|transport)[\\/]src[\\/])/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 10,
  includeDependenciesRecursively: false,
} as const;

const LAYERS_CHUNK_GROUP = {
  name: 'layers',
  test: /packages[\\/]worldgen[\\/]src[\\/](?:terrain[\\/](?:layers|wasm[\\/])|water[\\/](?:carve|fine|network|wasm)|climate[\\/]|generators[\\/]dispatch\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  priority: 20,
  includeDependenciesRecursively: false,
} as const;

const RENDER_SHARED_GROUP = {
  name: 'render-shared',
  test: /packages[\\/]render[\\/]src[\\/](?!(?:.*[\\/])?(?:pass|boot)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 15,
  includeDependenciesRecursively: false,
} as const;

const SIM_SHARED_GROUP = {
  name: 'sim-shared',
  test: /packages[\\/]sim[\\/]src[\\/](?!(?:.*[\\/])?boot\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 15,
  includeDependenciesRecursively: false,
} as const;

const WORLDGEN_SHARED_GROUP = {
  name: 'worldgen-shared',
  test: /packages[\\/]worldgen[\\/]src[\\/](?!generators[\\/][^\\/]+-v\d+\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 5,
  includeDependenciesRecursively: false,
} as const;

const WORKER_CORE_SHARED_GROUP = {
  name: 'core-shared',
  test: /packages[\\/](?:core|detmath|rng|noise|ringspec|address|content|obs|transport)[\\/]src[\\/]/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 25,
  includeDependenciesRecursively: false,
} as const;

const WORKER_AUDIO_LIGHT_SHARED_GROUP = {
  name: 'audio-light-shared',
  test: /packages[\\/](?:audio|light)[\\/]src[\\/](?!(?:.*[\\/])?(?:worklet(?:[\\/]wind)?|panel|start|player)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 15,
  includeDependenciesRecursively: false,
} as const;

/**
 * Rolldown `codeSplitting` configuration consolidating shared `layers`, default-on main boot
 * chunks (`boot-shell`, `boot-features`), and internal package fragments while keeping opt-in
 * feature/route/pass/generator/worklet boundaries intact (`#5442`, `#5607`). Worker builds also
 * consolidate core/audio/light helpers without bloating the main page's cold-boot preload graph.
 */
export function createRolldownChunkConfig(
  target: 'main' | 'worker' = 'main',
): RolldownCodeSplittingConfig {
  const groups =
    target === 'worker'
      ? [
          WORKER_CORE_SHARED_GROUP,
          LAYERS_CHUNK_GROUP,
          RENDER_SHARED_GROUP,
          SIM_SHARED_GROUP,
          WORLDGEN_SHARED_GROUP,
          WORKER_AUDIO_LIGHT_SHARED_GROUP,
        ]
      : [
          MAIN_BOOT_SHELL_GROUP,
          MAIN_BOOT_FEATURES_GROUP,
          MAIN_UI_SHARED_GROUP,
          MAIN_AUDIO_SHARED_GROUP,
          MAIN_LIGHT_LAZY_SHARED_GROUP,
          LAYERS_CHUNK_GROUP,
          RENDER_SHARED_GROUP,
          SIM_SHARED_GROUP,
          MAIN_LAZY_SHARED_GROUP,
          WORLDGEN_SHARED_GROUP,
        ];
  return {
    minSize: MIN_SHARED_CHUNK_BYTES,
    groups,
  };
}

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
  return {
    define: {
      'import.meta.env.ARCWARD_BUILD': JSON.stringify(currentBuildId),
      'import.meta.env.ARCWARD_BUILD_COMMIT': JSON.stringify(buildCommitSha()),
      'import.meta.env.ARCWARD_BUILD_TIME': JSON.stringify(new Date().toISOString()),
    },
    // Workers are ES modules in development and in the build.
    worker: {
      format: 'es',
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
      // The game, and the phone report page at /bench/phone/ (task bench-phone-report).
      rolldownOptions: {
        input: {
          main: resolve(import.meta.dirname, 'index.html'),
          phone: resolve(import.meta.dirname, 'bench/phone/index.html'),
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
            flagManifest(repo),
            serviceWorker(currentBuildId),
            workbenches(repo, resolve(import.meta.dirname, 'node_modules/.cache/arcward-wb')),
            cloudflare({
              configPath: COLLECTOR_CONFIG,
              // wrangler.jsonc's top level is production; local runs set ENV=dev themselves
              // (docs/ops/cloudflare.md), which turns on /_/dev/recent, and route every Vite dev
              // request through the collector Worker since `dist/_headers` only exists in builds (#5471).
              config: (c) => ({
                vars: { ...c.vars, ENV: 'dev' },
                assets: { ...c.assets, run_worker_first: true },
              }),
              ...cloudflareDevOptions(),
            }),
          ]
        : [
            surfaces(repo),
            models(repo),
            flagManifest(repo),
            defaultBootBarrelPlugin(import.meta.dirname),
            serviceWorker(currentBuildId),
          ],
  };
});
