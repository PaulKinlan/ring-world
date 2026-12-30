import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { type PluginOption, type UserConfig, build as viteBuild } from 'vite';
import { describe, expect, it } from 'vitest';
import webViteConfig, { createRolldownChunkConfig } from '../vite.config.ts';
import {
  createSharedWorkersBuildConfig,
  isWorkerUrlQuery,
  SHARED_ES_WORKER_ENTRIES,
} from './shared-workers.ts';

const WEB_ROOT = resolve(import.meta.dirname, '..');
const HARNESS_ENTRY_ID = '\0arcward-shared-workers-harness';
const execFileAsync = promisify(execFile);

function flattenPlugins(plugins: PluginOption[] | undefined): PluginOption[] {
  if (!plugins) return [];
  return plugins.flatMap((entry) => (Array.isArray(entry) ? flattenPlugins(entry) : [entry]));
}

function flattenPluginNames(plugins: PluginOption[] | undefined): string[] {
  return flattenPlugins(plugins).flatMap((entry) =>
    entry && typeof entry === 'object' && 'name' in entry && typeof entry.name === 'string'
      ? [entry.name]
      : [],
  );
}

function findPluginByName(plugins: PluginOption[] | undefined, name: string): PluginOption | null {
  for (const entry of flattenPlugins(plugins)) {
    if (entry && typeof entry === 'object' && 'name' in entry && entry.name === name) {
      return entry;
    }
  }
  return null;
}

/**
 * Minimal parent entry that imports every `SHARED_ES_WORKER_ENTRIES` specifier via `?worker&url`
 * so the real `arcward-shared-workers` plugin from `vite.config.ts` runs end-to-end (shared worker
 * child build, `emitFile`, `import.meta.ROLLUP_FILE_URL_*` + `--base` resolution, hidden `.map`s,
 * and `wgslStrip`) without compiling 3 unrelated HTML pages and 35 AudioWorklets in the same
 * Rolldown process (#7218). Full client + AudioWorklet integration stays covered by
 * `dev/worklet-dist.test.ts` and the `apps/web/dist` test below.
 */
function sharedWorkersHarnessPlugin(): PluginOption {
  return {
    name: 'arcward-shared-workers-test-harness',
    resolveId(id) {
      return id === HARNESS_ENTRY_ID ? HARNESS_ENTRY_ID : null;
    },
    load(id) {
      if (id !== HARNESS_ENTRY_ID) return null;
      const entries = Object.entries(SHARED_ES_WORKER_ENTRIES);
      const imports = entries.map(([, rel], i) => {
        const abs = resolve(WEB_ROOT, rel).replaceAll('\\', '/');
        return `import w${i} from ${JSON.stringify(`${abs}?worker&url`)};`;
      });
      const refs = entries.map(([name], i) => `${JSON.stringify(name)}: w${i}`).join(', ');
      return [...imports, `export const sharedWorkerUrls = { ${refs} };`].join('\n');
    },
  };
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function buildStaticDeps(assetsDir: string, jsFiles: readonly string[]): Map<string, string[]> {
  const deps = new Map<string, string[]>();
  for (const file of jsFiles) {
    const code = readFileSync(join(assetsDir, file), 'utf8');
    const found = new Set<string>();
    for (const m of code.matchAll(/\b(?:from|import)\s*['"]\.\/([^'"]+\.js)['"]/g)) {
      if (m[1]) found.add(m[1]);
    }
    deps.set(file, [...found]);
  }
  return deps;
}

function collectClosure(root: string, deps: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set<string>();
  const queue = [root];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    for (const dep of deps.get(cur) ?? []) queue.push(dep);
  }
  return seen;
}

function assertSharedWorkerDist(outDir: string, expectedBasePrefix: string): void {
  const assetsDir = join(outDir, 'assets');
  const allFiles = readdirSync(assetsDir);
  const jsFiles = allFiles.filter((f) => f.endsWith('.js'));
  const mapFiles = new Set(allFiles.filter((f) => f.endsWith('.js.map')));
  const deps = buildStaticDeps(assetsDir, jsFiles);

  // One shared `layers` chunk across all 6 worldgen-using workers (plus `main`'s own copy).
  const worldgenWorkers = [
    'sim-boot-',
    'worldgen-boot-',
    'start-view-worker-',
    'site-worker-boot-',
    'world-probe-worldgen-boot-',
    'patch-worker-boot-',
  ];
  const workerLayers = new Set<string>();
  for (const prefix of worldgenWorkers) {
    const matches = jsFiles.filter((f) => f.startsWith(prefix));
    expect(matches, `expected single ${prefix} chunk`).toHaveLength(1);
    const closure = collectClosure(matches[0] as string, deps);
    const layers = [...closure].filter((f) => f.startsWith('layers-'));
    expect(layers, `${prefix} must pull exactly one shared layers chunk`).toHaveLength(1);
    workerLayers.add(layers[0] as string);
    expect(
      [...closure].filter((f) => f.includes('preload-helper')),
      `${prefix} must not pull DOM preload-helper`,
    ).toEqual([]);
  }
  expect(workerLayers.size, 'all worldgen workers must share one layers URL').toBe(1);

  // Single `core-shared` and `worldgen-core-shared` across the entire worker graph.
  expect(jsFiles.filter((f) => f.startsWith('core-shared-'))).toHaveLength(1);
  expect(jsFiles.filter((f) => f.startsWith('worldgen-core-shared-'))).toHaveLength(1);
  expect(jsFiles.filter((f) => f.startsWith('worldgen-optin-shared-'))).toHaveLength(0);

  // Zero `preload-helper` in `render-boot` too.
  const renderBoot = jsFiles.filter((f) => f.startsWith('render-boot-'));
  expect(renderBoot).toHaveLength(1);
  expect(
    [...collectClosure(renderBoot[0] as string, deps)].filter((f) => f.includes('preload-helper')),
  ).toEqual([]);

  // Every emitted worker entry and shared worker chunk has a hidden `.map` and no inline URL.
  for (const prefix of [
    'render-boot-',
    'sim-boot-',
    'worldgen-boot-',
    'start-view-worker-',
    'site-worker-boot-',
    'world-probe-worldgen-boot-',
    'patch-worker-boot-',
    'core-shared-',
    'worldgen-core-shared-',
    'default-passes-',
  ]) {
    const file = jsFiles.find((f) => f.startsWith(prefix)) as string;
    expect(mapFiles.has(`${file}.map`), `missing hidden sourcemap for ${file}`).toBe(true);
    expect(readFileSync(join(assetsDir, file), 'utf8')).not.toContain('sourceMappingURL');
  }

  // No duplicate nested `net-*.js` bundle from `net.ts` -> `net-worker-host.ts` self-import.
  // One tiny main-side URL module + one emitted `net` worker entry that resolves self via `self.location.href`.
  const netFiles = jsFiles.filter((f) => /^net-[A-Za-z0-9_-]{8}\.js$/.test(f));
  const netWorkerEntries = netFiles.filter((f) =>
    readFileSync(join(assetsDir, f), 'utf8').includes('self.location.href'),
  );
  expect(netWorkerEntries, 'expected single net worker entry with self.location.href').toHaveLength(
    1,
  );
  expect(netFiles.length).toBeLessThanOrEqual(2);

  // Every `SHARED_ES_WORKER_ENTRIES` name resolves to a single hashed URL with `expectedBasePrefix`
  // (no `blob:`, no unresolved `ROLLUP_FILE_URL_`), and no `import.meta.env.ARCWARD_BUILD` or
  // `process.env.NODE_ENV` escapes replacement in core worker chunks.
  const escapedPrefix = expectedBasePrefix.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const urlRefRe = new RegExp(
    `["\`](${escapedPrefix}assets/(render|sim|worldgen|start-view|net|site-worker|world-probe\\.worker|patch-worker)-[A-Za-z0-9_-]{8}\\.js)["\`]`,
    'g',
  );
  const referencedByName = new Map<string, Set<string>>();
  for (const file of jsFiles) {
    const code = readFileSync(join(assetsDir, file), 'utf8');
    expect(code, `unresolved ROLLUP_FILE_URL in ${file}`).not.toContain('ROLLUP_FILE_URL_');
    expect(code, `unresolved ROLLDOWN_FILE_URL in ${file}`).not.toContain('ROLLDOWN_FILE_URL_');
    for (const match of code.matchAll(urlRefRe)) {
      const fullUrl = match[1] as string;
      const name = match[2] as string;
      const targetFile = fullUrl.slice(`${expectedBasePrefix}assets/`.length);
      expect(existsSync(join(assetsDir, targetFile)), `missing target ${targetFile}`).toBe(true);
      const set = referencedByName.get(name) ?? new Set<string>();
      set.add(fullUrl);
      referencedByName.set(name, set);
    }
  }
  for (const name of Object.keys(SHARED_ES_WORKER_ENTRIES)) {
    const urls = referencedByName.get(name);
    expect(urls?.size, `expected exactly one ${expectedBasePrefix}assets/${name}-*.js URL`).toBe(1);
  }

  for (const prefix of ['render-boot-', 'sim-boot-', 'worldgen-boot-', 'core-shared-']) {
    const file = jsFiles.find((f) => f.startsWith(prefix)) as string;
    const code = readFileSync(join(assetsDir, file), 'utf8');
    expect(code, `unreplaced ARCWARD_BUILD in ${file}`).not.toContain(
      'import.meta.env.ARCWARD_BUILD',
    );
    expect(code, `unreplaced NODE_ENV in ${file}`).not.toContain('process.env.NODE_ENV');
  }
}

describe('sharedWorkers build plugin (#6545)', () => {
  it('matches only non-inline, non-shared ?worker&url queries in either parameter order', () => {
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?worker&url')).toBe(true);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?url&worker')).toBe(true);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?foo=1&worker&url#frag')).toBe(true);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?worker')).toBe(false);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?url')).toBe(false);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?worker&url&inline')).toBe(false);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts?sharedworker&url')).toBe(false);
    expect(isWorkerUrlQuery('/repo/apps/web/src/workers/sim.ts')).toBe(false);
  });

  it('tracks every non-bench ?worker&url entry in apps/web/src and excludes AudioWorklets', () => {
    const tracked = new Set(
      Object.values(SHARED_ES_WORKER_ENTRIES).map((rel) => resolve(WEB_ROOT, rel)),
    );
    for (const [name, rel] of Object.entries(SHARED_ES_WORKER_ENTRIES)) {
      const abs = resolve(WEB_ROOT, rel);
      expect(existsSync(abs), `missing worker entry ${name}: ${rel}`).toBe(true);
      expect(rel.startsWith('src/'), `${name} must live under apps/web/src`).toBe(true);
      expect(rel).not.toContain('worklet');
    }

    const discovered = new Set<string>();
    const importRe = /from\s+['"]([^'"]+\?(?:[^'"]*&)?(?:worker&url|url&worker)[^'"]*)['"]/g;
    for (const file of walkTsFiles(join(WEB_ROOT, 'src'))) {
      const relFile = relative(WEB_ROOT, file).replaceAll('\\', '/');
      if (relFile.startsWith('src/bench/')) continue;
      const src = readFileSync(file, 'utf8');
      for (const match of src.matchAll(importRe)) {
        const spec = match[1] as string;
        const clean = spec.slice(0, spec.indexOf('?'));
        discovered.add(resolve(dirname(file), clean));
      }
    }
    expect(discovered).toEqual(tracked);
  });

  it('builds a hidden-sourcemap, minified ES library config with wgslStrip and forwarded defines', () => {
    const cfg = createSharedWorkersBuildConfig(WEB_ROOT, {
      base: '/ring-world/',
      define: { 'import.meta.env.ARCWARD_BUILD': '"abc123"' },
      assetsDir: 'custom-assets',
    });
    expect(cfg.configFile).toBe(false);
    expect(cfg.base).toBe('/ring-world/');
    expect(cfg.define).toEqual({
      'import.meta.env.ARCWARD_BUILD': '"abc123"',
      'process.env.NODE_ENV': '"production"',
    });
    expect(cfg.build?.write).toBe(false);
    expect(cfg.build?.sourcemap).toBe('hidden');
    expect(typeof cfg.build?.lib === 'object' ? cfg.build.lib.formats : undefined).toEqual(['es']);

    const out = cfg.build?.rolldownOptions?.output;
    expect(out && !Array.isArray(out) ? out.minify : undefined).toBe(true);
    expect(out && !Array.isArray(out) ? out.strictExecutionOrder : undefined).toBe(true);
    expect(out && !Array.isArray(out) ? out.entryFileNames : undefined).toBe(
      'custom-assets/[name]-[hash].js',
    );
    expect(out && !Array.isArray(out) ? out.codeSplitting : undefined).toEqual(
      createRolldownChunkConfig('worker'),
    );

    const pluginNames = flattenPluginNames(cfg.plugins);
    expect(pluginNames).toContain('arcward-shared-workers-nested-ref');
    expect(pluginNames).toContain('arcward-wgsl-strip');

    const overridden = createSharedWorkersBuildConfig(WEB_ROOT, { sourcemap: false });
    expect(overridden.build?.sourcemap).toBe(false);
  });

  it('registers only in vite.config.ts production build, before wgslStrip, and never in serve', async () => {
    const resolveCfg = async (command: 'build' | 'serve'): Promise<UserConfig> =>
      typeof webViteConfig === 'function'
        ? await webViteConfig({
            command,
            mode: command === 'build' ? 'production' : 'development',
            isSsrBuild: false,
            isPreview: false,
          })
        : webViteConfig;

    const buildConfig = await resolveCfg('build');
    const buildNames = flattenPluginNames(buildConfig.plugins);
    const serveNames = flattenPluginNames((await resolveCfg('serve')).plugins);
    expect(buildNames).toContain('arcward-shared-workers');
    expect(buildNames.indexOf('arcward-shared-workers')).toBeLessThan(
      buildNames.indexOf('arcward-wgsl-strip'),
    );
    expect(findPluginByName(buildConfig.plugins, 'arcward-shared-workers')).toHaveProperty(
      'closeBundle',
    );
    expect(serveNames).not.toContain('arcward-shared-workers');
  });

  it('scopes worker worldgen-core-shared to core modules and excludes opt-in worldgen', () => {
    const groups = createRolldownChunkConfig('worker').groups ?? [];
    const core = groups.find((g) => g.name === 'worldgen-core-shared');
    const layers = groups.find((g) => g.name === 'layers');
    expect(core).toBeDefined();
    expect(layers?.priority).toBeGreaterThan(core?.priority ?? 0);
    expect(groups.some((g) => g.name === 'worldgen-shared')).toBe(false);
    expect(groups.some((g) => g.name === 'worldgen-optin-shared')).toBe(false);

    const test = core?.test as RegExp;
    for (const included of [
      '/repo/packages/worldgen/src/terrain/height.ts',
      '/repo/packages/worldgen/src/context/ring.ts',
      '/repo/packages/worldgen/src/water/water-at.ts',
      '/repo/packages/worldgen/src/overview/overview.ts',
      '/repo/packages/worldgen/src/overview/overview-water-job.ts',
      '/repo/packages/worldgen/src/overview/visit-water-overlaps.ts',
      '/repo/packages/worldgen/src/overview/water-overlaps.ts',
      '/repo/packages/worldgen/src/overview/preview/wasm/fallback-ts.ts',
      '/repo/packages/worldgen/src/generators/dispatch.ts',
    ]) {
      expect(test.test(included), `expected core match: ${included}`).toBe(true);
    }
    for (const excluded of [
      '/repo/packages/worldgen/src/generators/alpine-fjord-v1.ts',
      '/repo/packages/worldgen/src/overview/plants/index.ts',
      '/repo/packages/worldgen/src/overview/preview/wasm/bytes.ts',
      '/repo/packages/worldgen/src/ecology/grid.ts',
      '/repo/packages/worldgen/src/features/sites.ts',
      '/repo/packages/worldgen/src/life/tree-of-life/index.ts',
      '/repo/packages/worldgen/src/volume/field.ts',
      '/repo/packages/worldgen/src/transit/routes.ts',
      '/repo/packages/worldgen/src/weather/state.ts',
    ]) {
      expect(test.test(excluded), `expected opt-in exclusion: ${excluded}`).toBe(false);
    }
  });

  it('emits one shared worker graph, preserves --base URLs and hidden sourcemaps, and passes TDZ probes for all 8 workers', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'arcward-shared-workers-'));
    try {
      const prodConfig =
        typeof webViteConfig === 'function'
          ? await webViteConfig({
              command: 'build',
              mode: 'production',
              isSsrBuild: false,
              isPreview: false,
            })
          : webViteConfig;

      const sharedWorkersPlugin = findPluginByName(prodConfig.plugins, 'arcward-shared-workers');
      expect(sharedWorkersPlugin).not.toBeNull();

      await viteBuild({
        root: WEB_ROOT,
        configFile: false,
        mode: 'production',
        base: '/ring-world/',
        logLevel: 'silent',
        define: prodConfig.define,
        worker: prodConfig.worker,
        plugins: [sharedWorkersHarnessPlugin(), sharedWorkersPlugin],
        build: {
          outDir,
          emptyOutDir: true,
          target: prodConfig.build?.target,
          sourcemap: 'hidden',
          reportCompressedSize: false,
          rolldownOptions: {
            input: { 'shared-workers-harness': HARNESS_ENTRY_ID },
            preserveEntrySignatures: 'strict',
          },
        },
      });

      assertSharedWorkerDist(outDir, '/ring-world/');

      // Confirm `wgslStrip()` ran inside the shared worker child build (#6534, #6545).
      const jsFiles = readdirSync(join(outDir, 'assets')).filter((f) => f.endsWith('.js'));
      const defaultPasses = jsFiles.find((f) => f.startsWith('default-passes-')) as string;
      const defaultPassesCode = readFileSync(join(outDir, 'assets', defaultPasses), 'utf8');
      expect(defaultPassesCode).not.toContain('High-fidelity ring-world water shader');
      expect(defaultPassesCode.length).toBeLessThan(700_000);

      const coldShims = [
        'render-boot-',
        'sim-boot-',
        'worldgen-boot-',
        'start-view-worker-',
        'site-worker-boot-',
        'world-probe-worldgen-boot-',
        'patch-worker-boot-',
      ];
      const netWorker = jsFiles.find(
        (f) =>
          /^net-[A-Za-z0-9_-]{8}\.js$/.test(f) &&
          readFileSync(join(outDir, 'assets', f), 'utf8').includes('self.location.href'),
      ) as string;
      const probeTargets = [
        ...coldShims.map((prefix) => ({
          label: prefix,
          file: jsFiles.find((f) => f.startsWith(prefix)) as string,
        })),
        { label: 'net-worker', file: netWorker },
      ];
      // Run TDZ probes serially instead of spawning 8 concurrent Node processes on top of the
      // Rolldown build fork's RSS, avoiding OOM SIGKILL under concurrent workspace checks (#7218).
      const failures: string[] = [];
      for (const { label, file } of probeTargets) {
        try {
          await execFileAsync(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              'globalThis.self = Object.assign(new EventTarget(), { location: { href: "https://arcward.app/assets/worker.js" } }); await import(process.argv[1]);',
              `./assets/${file}`,
            ],
            { cwd: outDir },
          );
        } catch (err) {
          failures.push(`${label}: ${String((err as { stderr?: string }).stderr || err)}`);
        }
      }
      expect(failures).toEqual([]);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('emits root-relative /assets/ shared worker URLs in apps/web/dist when built', () => {
    const distDir = join(WEB_ROOT, 'dist');
    if (!existsSync(join(distDir, 'assets'))) return;
    assertSharedWorkerDist(distDir, '/');
  });
});
