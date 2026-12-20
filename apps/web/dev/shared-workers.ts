// Build-only shared chunk graph for `apps/web`'s ES Web Workers (#6545).
// In Vite 8 (`bundleWorkerEntry`), every `?worker&url` import runs an isolated child Rolldown
// build even when `worker.format === 'es'`. The 8 ES Web Workers below therefore shipped separate
// hashed copies of `layers`, core worldgen, and `core-shared`.
//
// At build time this plugin builds those 8 ES Web Workers once in a single multi-entry Vite
// library build (`build.lib` ES format) so they share hashed chunk URLs (deduplicating cold-boot
// downloads via the HTTP cache and V8 bytecode cache). Using `build.lib` keeps Vite's DOM-only
// `preload-helper` (`document`/`window`) out of worker chunks without patching Vite internals
// (`getInsertPreload` checks `!config.isWorker && !config.build.lib`).
//
// Scope boundaries:
// - The `main` client graph is untouched (0 B change on bare `/` initial preloads; no DOM/UI
//   modules from `boot-shell`/`boot-features` can leak into worker closures).
// - AudioWorklets (`packages/audio/**/worklet*.ts?worker&url`) are NOT listed here; they stay on
//   Vite's isolated worker pipeline so every worklet stays self-contained with zero `import`s.
// - Dev (`serve`) and `tools/bench` (`configFile: false`) are untouched.
import { Buffer } from 'node:buffer';
import { resolve } from 'node:path';
import type { InlineConfig, Plugin, ResolvedConfig } from 'vite';
import { build as viteBuild } from 'vite';
import { createRolldownChunkConfig } from './rolldown-chunks.ts';
import { wgslStrip } from './wgsl-strip.ts';

/**
 * The 8 ES Web Worker entrypoints bundled by `apps/web` (6 spawn on bare `/` desktop boot;
 * `net` is `/w/`-only and `patch-worker` is opt-in `arch-telescope`). AudioWorklets under
 * `packages/audio/**` stay intentionally excluded so they remain single-file self-contained.
 */
export const SHARED_ES_WORKER_ENTRIES = {
  render: 'src/workers/render.ts',
  sim: 'src/workers/sim.ts',
  worldgen: 'src/workers/worldgen.ts',
  'start-view': 'src/workers/start-view.ts',
  net: 'src/workers/net.ts',
  'site-worker': 'src/models/site-worker.ts',
  'world-probe.worker': 'src/audio/world-probe.worker.ts',
  'patch-worker': 'src/arch-telescope/patch-worker.ts',
} as const;

interface SharedWorkersBuildOptions {
  /** Base public path forwarded from the parent Vite build (e.g. `/` or `/ring-world/`). */
  readonly base?: string;
  /** Compile-time `define` map forwarded from `vite.config.ts`. */
  readonly define?: Readonly<Record<string, unknown>>;
  /** Vite mode (e.g. `production`). */
  readonly mode?: string;
  /** Output assets directory (default `assets`). */
  readonly assetsDir?: string;
  /** Target JS syntax (default `es2023`). */
  readonly target?: NonNullable<InlineConfig['build']>['target'];
  /** Sourcemap setting (default `'hidden'`; forwarded so test builds can pass `false`). */
  readonly sourcemap?: NonNullable<InlineConfig['build']>['sourcemap'];
}

interface EmittedFile {
  readonly fileName: string;
  readonly source: string | Uint8Array;
}

interface BuiltSharedWorkers {
  /** Map from resolved absolute worker entry path -> emitted entry chunk metadata. */
  readonly entries: ReadonlyMap<string, EmittedFile>;
  /** All emitted files (chunks, `.map` files, and any non-JS assets). */
  readonly files: readonly EmittedFile[];
}

function normalizePath(file: string): string {
  return file.replaceAll('\\', '/');
}

/**
 * True when `id` carries Vite's `?worker&url` query (in either order) and is neither `?inline`
 * nor `?sharedworker`.
 */
export function isWorkerUrlQuery(id: string): boolean {
  const hashIdx = id.indexOf('#');
  const noHash = hashIdx === -1 ? id : id.slice(0, hashIdx);
  const qIdx = noHash.indexOf('?');
  if (qIdx === -1) return false;
  const params = noHash.slice(qIdx + 1).split('&');
  return (
    params.includes('worker') &&
    params.includes('url') &&
    !params.includes('inline') &&
    !params.includes('sharedworker')
  );
}

function sharedWorkersNestedRefPlugin(trackedEntries: ReadonlySet<string>): Plugin {
  const selfRefModules = new Map<string, string>();
  return {
    name: 'arcward-shared-workers-nested-ref',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      selfRefModules.clear();
    },
    load(id) {
      if (!isWorkerUrlQuery(id)) return null;
      const cleanRaw = id.slice(0, id.indexOf('?'));
      const clean = normalizePath(cleanRaw);
      if (!trackedEntries.has(clean)) return null;
      // Match Vite's `webWorkerPlugin` (`isWorker && bundleChain.at(-1) === id`): when a worker
      // transitively imports its own host module (e.g. `net.ts` -> `net-worker-runtime.ts` ->
      // `client.ts` -> `net-worker-host.ts` -> `net.ts?worker&url`), emit `self.location.href`
      // instead of spawning a redundant nested child bundle. `generateBundle` below verifies
      // this virtual URL was only ever pulled into that same worker's own chunk.
      selfRefModules.set(id, clean);
      return {
        code: 'export default self.location.href;',
        map: { mappings: '' },
        moduleType: 'js',
      };
    },
    generateBundle(_options, bundle) {
      for (const [modId, targetEntry] of selfRefModules) {
        for (const item of Object.values(bundle)) {
          if (item.type !== 'chunk' || !(modId in item.modules)) continue;
          const facade = item.facadeModuleId ? normalizePath(item.facadeModuleId) : null;
          if (!item.isEntry || facade !== targetEntry) {
            throw new Error(
              `shared-workers: cross-worker ?worker&url import ${modId} landed in ${item.fileName}`,
            );
          }
        }
      }
    },
    closeBundle() {
      selfRefModules.clear();
    },
  };
}

/**
 * Builds the `InlineConfig` for the single shared multi-entry ES worker build.
 * Exported for direct unit testing alongside `createServiceWorkerBuildConfig`.
 */
export function createSharedWorkersBuildConfig(
  webRoot: string,
  options: SharedWorkersBuildOptions = {},
): InlineConfig {
  const mode = options.mode ?? 'production';
  const assetsDir = (options.assetsDir ?? 'assets').replace(/^\/+|\/+$/g, '') || 'assets';
  const entry: Record<string, string> = {};
  const trackedEntries = new Set<string>();
  for (const [name, rel] of Object.entries(SHARED_ES_WORKER_ENTRIES)) {
    const abs = resolve(webRoot, rel);
    entry[name] = abs;
    trackedEntries.add(normalizePath(abs));
  }
  return {
    root: webRoot,
    configFile: false,
    mode,
    base: options.base ?? '/',
    logLevel: 'error',
    define: {
      ...(options.define ?? {}),
      'process.env.NODE_ENV': JSON.stringify(mode),
    },
    worker: {
      format: 'es',
    },
    build: {
      write: false,
      emptyOutDir: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      target: options.target ?? 'es2023',
      sourcemap: options.sourcemap ?? 'hidden',
      minify: 'oxc',
      lib: {
        entry,
        formats: ['es'],
      },
      rolldownOptions: {
        preserveEntrySignatures: false,
        output: {
          format: 'es',
          // ES `build.lib` disables Rolldown's output minifier unless set explicitly (#6545).
          minify: true,
          entryFileNames: `${assetsDir}/[name]-[hash].js`,
          chunkFileNames: `${assetsDir}/[name]-[hash].js`,
          assetFileNames: `${assetsDir}/[name]-[hash][extname]`,
          // Shared worker chunks can import each other; preserve module evaluation order (#5565).
          strictExecutionOrder: true,
          codeSplitting: createRolldownChunkConfig('worker'),
        },
      },
    },
    plugins: [sharedWorkersNestedRefPlugin(trackedEntries), wgslStrip()],
  };
}

function isSameSource(a: string | Uint8Array, b: string | Uint8Array): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  const bufA = typeof a === 'string' ? Buffer.from(a) : a;
  const bufB = typeof b === 'string' ? Buffer.from(b) : b;
  return Buffer.compare(bufA, bufB) === 0;
}

async function runSharedWorkersBuild(
  webRoot: string,
  options: SharedWorkersBuildOptions,
): Promise<BuiltSharedWorkers> {
  const config = createSharedWorkersBuildConfig(webRoot, options);
  const rawResult = await viteBuild(config);
  const outputs = Array.isArray(rawResult) ? rawResult : [rawResult];

  const entries = new Map<string, EmittedFile>();
  const byFileName = new Map<string, EmittedFile>();

  const record = (file: EmittedFile) => {
    const existing = byFileName.get(file.fileName);
    if (existing) {
      if (!isSameSource(existing.source, file.source)) {
        throw new Error(`shared-workers: conflicting output for ${file.fileName}`);
      }
      return;
    }
    byFileName.set(file.fileName, file);
  };

  for (const out of outputs) {
    if (!('output' in out) || !Array.isArray(out.output)) {
      throw new Error('shared-workers: expected RolldownOutput from viteBuild');
    }
    for (const item of out.output) {
      if (item.type === 'chunk') {
        const chunkFile: EmittedFile = { fileName: item.fileName, source: item.code };
        record(chunkFile);
        if (item.isEntry && item.facadeModuleId) {
          entries.set(normalizePath(item.facadeModuleId), chunkFile);
        }
        if (item.map) {
          record({ fileName: `${item.fileName}.map`, source: item.map.toString() });
        }
      } else {
        record({ fileName: item.fileName, source: item.source });
      }
    }
  }

  for (const [name, rel] of Object.entries(SHARED_ES_WORKER_ENTRIES)) {
    const abs = normalizePath(resolve(webRoot, rel));
    if (!entries.has(abs)) {
      throw new Error(`shared-workers: missing emitted entry chunk for ${name} (${rel})`);
    }
  }

  return { entries, files: [...byFileName.values()] };
}

/**
 * Build-only Vite plugin (`enforce: 'pre'`) that intercepts `?worker&url` imports matching
 * `SHARED_ES_WORKER_ENTRIES`, builds them together once in a shared ES chunk graph, and emits
 * their hashed URLs into the parent build via `import.meta.ROLLUP_FILE_URL_<ref>` so Vite's
 * asset resolver applies `base` / `renderBuiltUrl` consistently (including `--base` for Pages).
 */
export function sharedWorkers(webRoot: string, define: Readonly<Record<string, unknown>>): Plugin {
  const trackedEntries = new Set(
    Object.values(SHARED_ES_WORKER_ENTRIES).map((rel) => normalizePath(resolve(webRoot, rel))),
  );

  let resolved: ResolvedConfig | null = null;
  let builtPromise: Promise<BuiltSharedWorkers> | null = null;
  let entryRefs = new Map<string, string>();

  return {
    name: 'arcward-shared-workers',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      resolved = config;
    },
    buildStart() {
      if (resolved?.isWorker) return;
      builtPromise = null;
      entryRefs = new Map();
    },
    async load(id) {
      if (resolved?.isWorker || !isWorkerUrlQuery(id)) return null;
      const clean = normalizePath(id.slice(0, id.indexOf('?')));
      if (!trackedEntries.has(clean)) return null;

      this.addWatchFile(id.slice(0, id.indexOf('?')));
      builtPromise ??= runSharedWorkersBuild(webRoot, {
        base: resolved?.base,
        define,
        mode: resolved?.mode,
        assetsDir: resolved?.build.assetsDir,
        target: resolved?.build.target,
        sourcemap: resolved?.build.sourcemap,
      });
      const built = await builtPromise;
      const entry = built.entries.get(clean);
      if (!entry) {
        throw new Error(`shared-workers: entry not found after build: ${clean}`);
      }
      let ref = entryRefs.get(clean);
      if (!ref) {
        ref = this.emitFile({
          type: 'asset',
          fileName: entry.fileName,
          source: entry.source,
        });
        entryRefs.set(clean, ref);
      }
      return {
        code: `export default import.meta.ROLLUP_FILE_URL_${ref};`,
        map: { mappings: '' },
        moduleType: 'js',
      };
    },
    async generateBundle(_options, bundle) {
      if (resolved?.isWorker || !builtPromise) return;
      const built = await builtPromise;
      for (const file of built.files) {
        const existing = bundle[file.fileName];
        if (existing) {
          const existingSource = existing.type === 'asset' ? existing.source : existing.code;
          if (isSameSource(existingSource, file.source)) continue;
          throw new Error(`shared-workers: bundle collision on ${file.fileName}`);
        }
        this.emitFile({
          type: 'asset',
          fileName: file.fileName,
          source: file.source,
        });
      }
    },
    closeBundle() {
      if (resolved?.isWorker) return;
      // Release emitted worker chunk and sourcemap buffers once the parent build completes (#7218).
      builtPromise = null;
      entryRefs = new Map();
    },
  };
}
