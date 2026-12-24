// Production Vite build guard (#4780, #5565, #5587): verifies `vite build` produces
// initialization-safe client/worker module graphs and bundles every AudioWorklet into
// self-contained ES `.js` assets without emitting raw `.ts` files or inlining `data:video/mp2t`.
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { resolveBrowserWsEndpoint, webgpuLaunchOptions } from '@arcward/testkit';
import { chromium, devices } from 'playwright';
import { type Manifest, type PluginOption, type UserConfig, build as viteBuild } from 'vite';
import { describe, expect, it } from 'vitest';
import webViteConfig from '../vite.config.ts';

const WEB_ROOT = resolve(import.meta.dirname, '..');

// Real unloaded production build + asset-scan budget is <= 18 s (measured ~2.2-2.7 s unloaded on
// Apple Silicon; under heavy concurrent `pnpm check` load, Vite + Rolldown can exceed 60 s, #5473).
// Per AGENTS.md Rule 9, set the integration-test deadline to 10x the real budget (180 s).
const PRODUCTION_BUILD_BUDGET_MS = 18_000;
const PRODUCTION_BUILD_TIMEOUT_MS = PRODUCTION_BUILD_BUDGET_MS * 10;

// Static binary asset-copy plugins (`~136 MB` of `.ktx2`/`.png`/`.glb` files) run in `closeBundle`
// without participating in JS/TS/AudioWorklet bundling and are tested separately in
// `dev/surfaces.test.ts` and `dev/models.test.ts`. Skipping them here avoids heavy `/tmp` disk I/O
// contention during parallel `pnpm check` runs while keeping the JS/worklet/sw build identical.
const STATIC_ASSET_COPY_PLUGINS = new Set(['arcward-surfaces', 'arcward-models']);

function stripStaticAssetCopyPlugins(plugins: PluginOption[] | undefined): PluginOption[] {
  if (!plugins) return [];
  return plugins.flatMap((entry): PluginOption[] => {
    if (Array.isArray(entry)) {
      return [stripStaticAssetCopyPlugins(entry)];
    }
    if (
      entry &&
      typeof entry === 'object' &&
      'name' in entry &&
      typeof entry.name === 'string' &&
      STATIC_ASSET_COPY_PLUGINS.has(entry.name)
    ) {
      return [];
    }
    return [entry];
  });
}

async function resolveProductionBuildConfig(): Promise<UserConfig> {
  if (typeof webViteConfig === 'function') {
    return await webViteConfig({
      command: 'build',
      mode: 'production',
      isSsrBuild: false,
      isPreview: false,
    });
  }
  return await webViteConfig;
}

function collectRelativeFiles(rootDir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(join(rootDir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

// Exercise Vite's dynamic import preloads too, including post-first-frame attachments.
async function checkPhoneBoot(outDir: string, files: string[], manifest: Manifest) {
  const endpoint = resolveBrowserWsEndpoint();
  const browser = endpoint
    ? await chromium.connect(endpoint)
    : await chromium.launch(webgpuLaunchOptions());
  try {
    const page = await browser.newPage({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const requests = new Set<string>();
    const origin = 'https://phone.test';
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const file = url.pathname.slice(1) || 'index.html';
      if (url.origin !== origin || !files.includes(file)) return route.abort();
      if (file.endsWith('.js')) requests.add(file);
      return route.fulfill({
        path: join(outDir, file),
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        },
      });
    });
    await Promise.all([
      ...[
        'src/options-drawer/life-density.ts',
        'src/craft/craft-models.ts',
        'src/arch-flight/boot.ts',
        'src/day-thread/mount.ts',
      ].map((source) => {
        const entry = manifest[source];
        expect.assert(entry, `missing phone boot entry for ${source}`);
        return page.waitForResponse(`${origin}/${entry.file}`);
      }),
      page.goto(origin),
    ]);
    console.log('[phone-boot]', [...requests].sort().join(' '));
    expect([...requests]).toContainEqual(
      expect.stringMatching(/\/_virtual_arcward-default-boot-barrel-/),
    );
    expect(
      [...requests].filter((file) =>
        /^assets\/(?:world-features|world-worldgen|_virtual_arcward-world-boot-barrel)-/.test(file),
      ),
    ).toEqual([]);
  } finally {
    await browser.close();
  }
}

describe('production dist client, worker and AudioWorklet output (#4780, #5565, #5587)', () => {
  it(
    'initializes client and worker entries and emits self-contained worklets without raw TS or video URIs',
    async () => {
      const startedAt = Date.now();
      const outDir = mkdtempSync(join(tmpdir(), 'arcward-worklet-dist-'));
      try {
        const prodConfig = await resolveProductionBuildConfig();
        const plugins = stripStaticAssetCopyPlugins(prodConfig.plugins);
        // Sanity check that we are running the real production Vite config (ES workers + SW plugin).
        expect(prodConfig.worker?.format).toBe('es');
        expect(
          plugins.some(
            (p) =>
              p !== null &&
              typeof p === 'object' &&
              'name' in p &&
              p.name === 'arcward-service-worker',
          ),
        ).toBe(true);

        await viteBuild({
          ...prodConfig,
          root: WEB_ROOT,
          configFile: false,
          mode: 'production',
          logLevel: 'silent',
          plugins,
          build: {
            ...prodConfig.build,
            outDir,
            emptyOutDir: true,
            sourcemap: false,
            manifest: true,
            reportCompressedSize: false,
          },
        });
        const buildMs = Date.now() - startedAt;

        const allFiles = collectRelativeFiles(outDir);
        const tsFiles = allFiles.filter((file) => file.endsWith('.ts'));
        expect(tsFiles).toEqual([]);

        const assetsDir = join(outDir, 'assets');
        const assetFiles = readdirSync(assetsDir);
        const jsAssets = assetFiles.filter((file) => file.endsWith('.js'));

        // Exercise the actual lazy worker graphs in fresh native ESM realms, not Vitest's
        // transformed module cache. No boot messages or GPU needed to catch TDZs (#5565).
        const probes = ['sim', 'render'].map((worker) => {
          const entries = jsAssets.filter((file) => file.startsWith(`${worker}-boot-`));
          expect(entries).toHaveLength(1);
          return {
            label: `${worker}-worker`,
            file: `assets/${entries[0]}`,
            setup: 'globalThis.self = new EventTarget();',
          };
        });

        // Each lazy client feature can be the first to load the ecology grid (#5587).
        // Resolve entries through a test-only Vite manifest (distinguishing same-named
        // `boot-*.js` chunks) and stub only Vite's modulepreload support probe so top-level
        // module initialization runs in a fresh Node ESM realm without starting the game.
        const manifest: Manifest = JSON.parse(
          readFileSync(join(outDir, '.vite/manifest.json'), 'utf8'),
        );
        for (const source of [
          'src/integration/start-view.ts',
          'src/world-lab/boot.ts',
          'src/ring-minimap/boot.ts',
        ]) {
          const entry = manifest[source];
          expect.assert(entry, `missing manifest entry for ${source}`);
          probes.push({
            label: source,
            file: entry.file,
            setup:
              'globalThis.document = { createElement: () => ({ relList: { supports: () => true } }) };',
          });
        }

        // Rolldown can retain its native graph until this fork exits. Add only one
        // fresh Node process at a time, but still report every probe failure (#7364).
        const execFileAsync = promisify(execFile);
        const failures: string[] = [];
        for (const { label, file, setup } of probes) {
          try {
            await execFileAsync(
              process.execPath,
              ['--input-type=module', '-e', `${setup} await import(process.argv[1]);`, `./${file}`],
              { cwd: outDir },
            );
          } catch (error) {
            const err = error as { stderr?: string; message?: string };
            const raw = (err.stderr || err.message || String(error)).trim();
            const detail = raw
              .split('\n')
              .map((line) => (line.length > 240 ? `${line.slice(0, 240)}…` : line))
              .join('\n');
            failures.push(`${label} (${file}):\n${detail}`);
          }
        }
        expect(failures, failures.join('\n\n')).toEqual([]);

        const videoMp2tBundles: string[] = [];
        const workletJsFiles: string[] = [];
        const workletsMissingRegister: string[] = [];
        const workletsWithExternalImports: string[] = [];

        for (const file of jsAssets) {
          const code = readFileSync(join(assetsDir, file), 'utf8');
          if (code.includes('video/mp2t')) {
            videoMp2tBundles.push(file);
          }
          // Identify AudioWorklets by `registerProcessor(` so non-worklet chunks such as
          // `wind-params-*.js` or split render `wind-*.js` passes are not misclassified.
          if (/\bregisterProcessor\s*\(/.test(code)) {
            workletJsFiles.push(file);
            if (/\bimport\s+[^;]+from\s+['"][^'"]+['"]/.test(code)) {
              workletsWithExternalImports.push(file);
            }
          } else if (/^worklet-.+\.js$/.test(file)) {
            workletsMissingRegister.push(file);
          }
        }

        const totalMs = Date.now() - startedAt;

        // Cold-load JS module count & consolidated boot-chunk budget (#5607):
        // Prevents regressions back toward 46 index preloads / 329 cold-load JS requests.
        const indexHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
        const preloadJs = [
          ...new Set(
            [
              ...indexHtml.matchAll(
                /<(?:script|link)\b[^>]*(?:src|href)="\/?assets\/([^"?#]+\.js)"/gi,
              ),
            ]
              .map((m) => m[1])
              .filter((f): f is string => Boolean(f)),
          ),
        ];
        expect(preloadJs.length).toBeLessThanOrEqual(10);

        for (const singletonPrefix of [
          'boot-shell-',
          'boot-features-',
          'default-passes-',
          'default-render-bridges-',
          'default-lazy-systems-',
        ]) {
          expect(
            jsAssets.filter((file) => file.startsWith(singletonPrefix)),
            `expected exactly one ${singletonPrefix}*.js chunk`,
          ).toHaveLength(1);
        }

        const staticDeps = new Map<string, string[]>();
        for (const file of jsAssets) {
          const code = readFileSync(join(assetsDir, file), 'utf8');
          const deps = new Set<string>();
          for (const m of code.matchAll(/\b(?:from|import)\s*['"]\.\/([^'"]+\.js)['"]/g)) {
            if (m[1]) deps.add(m[1]);
          }
          staticDeps.set(file, [...deps]);
        }
        const bootClosureRoots = [
          ...preloadJs,
          ...jsAssets.filter((f) =>
            /^(?:boot-features|onboarding-boot|render-boot|default-passes|default-render-bridges|sim-boot|default-lazy-systems|worldgen-boot|start-view-worker|site-worker-boot|world-probe-worldgen-boot)-/.test(
              f,
            ),
          ),
        ];
        const bootClosure = new Set<string>();
        const queue = [...bootClosureRoots];
        while (queue.length > 0) {
          const cur = queue.shift();
          if (!cur || bootClosure.has(cur)) continue;
          bootClosure.add(cur);
          for (const dep of staticDeps.get(cur) ?? []) queue.push(dep);
        }

        // The render worker loads `@arcward/worldgen` lazily (#6538) and isolates Stage-0
        // `render-boot` helpers in `render-core-shared` (#6633): its static closure must not pull
        // worldgen chunks, Stage-1 `render-shared`, or Stage-2 `render-stage2-shared` back in
        // (#6633: 128,204 B gz measured vs 273,175 B gz baseline).
        const collectClosure = (roots: readonly string[]): Set<string> => {
          const closure = new Set<string>();
          const q = [...roots];
          while (q.length > 0) {
            const cur = q.shift();
            if (!cur || closure.has(cur)) continue;
            closure.add(cur);
            for (const dep of staticDeps.get(cur) ?? []) q.push(dep);
          }
          return closure;
        };
        const compressedSizes = new Map<string, number>();
        const closureGzipBytes = (closure: ReadonlySet<string>): number => {
          let total = 0;
          for (const chunk of closure) {
            let size = compressedSizes.get(chunk);
            if (size === undefined) {
              size = gzipSync(readFileSync(join(assetsDir, chunk))).length;
              compressedSizes.set(chunk, size);
            }
            total += size;
          }
          return total;
        };

        const renderBoot = jsAssets.filter((f) => f.startsWith('render-boot-'));
        expect(renderBoot).toHaveLength(1);
        const renderClosure = collectClosure(renderBoot);
        const renderClosureGz = closureGzipBytes(renderClosure);

        const defaultPasses = jsAssets.filter((f) => f.startsWith('default-passes-'));
        expect(defaultPasses).toHaveLength(1);
        const defaultPassesClosure = collectClosure(defaultPasses);
        const defaultPassesClosureGz = closureGzipBytes(defaultPassesClosure);

        const bootFeatures = jsAssets.filter((f) => f.startsWith('boot-features-'));
        expect(bootFeatures).toHaveLength(1);
        const bootFeaturesEntryGz = closureGzipBytes(new Set(bootFeatures));
        const bootFeaturesClosure = collectClosure(bootFeatures);
        const bootFeaturesClosureGz = closureGzipBytes(bootFeaturesClosure);

        await checkPhoneBoot(outDir, allFiles, manifest);
        const worldFeatures = jsAssets.filter((f) => f.startsWith('world-features-'));
        expect(worldFeatures).toHaveLength(1);
        const worldFeaturesClosure = collectClosure(worldFeatures);

        console.info(
          `[worklet-dist] build=${buildMs}ms total=${totalMs}ms budget=${PRODUCTION_BUILD_BUDGET_MS}ms timeout=${PRODUCTION_BUILD_TIMEOUT_MS}ms worklets=${workletJsFiles.length} jsAssets=${jsAssets.length} preloads=${preloadJs.length} bootClosure=${bootClosure.size} renderClosureGz=${renderClosureGz} defaultPassesClosureGz=${defaultPassesClosureGz} bootFeaturesGz=${bootFeaturesEntryGz} bootFeaturesClosureGz=${bootFeaturesClosureGz}`,
        );

        expect(bootClosure.size).toBeLessThanOrEqual(75);
        expect(
          [...renderClosure].filter((f) =>
            /^(?:layers|worldgen-core-shared|worldgen-shared|worldgen-optin-shared|worldgen-render-lazy|render-shared|render-stage2-shared)-/.test(
              f,
            ),
          ),
        ).toEqual([]);
        expect(
          [...renderClosure].some((f) => f.startsWith('render-core-shared-')),
          `expected render-boot closure to isolate Stage-0 helpers in render-core-shared (${[...renderClosure].join(', ')})`,
        ).toBe(true);
        expect(renderClosureGz).toBeLessThanOrEqual(155_000);
        // Stage-1 `default-passes` must never pull Stage-2 `render-stage2-shared`
        // (`reflections`, `craft`, opt-in passes; #6633: ~345 KB gz measured vs ~410 KB baseline).
        expect(
          [...defaultPassesClosure].filter((f) => f.startsWith('render-stage2-shared-')),
        ).toEqual([]);
        expect(defaultPassesClosureGz).toBeLessThanOrEqual(375_000);
        // Bare `/` `boot-features` (desktop + mobile) and `world-features` (desktop) must stay
        // isolated from dormant opt-in chunks (`lazy-shared`, `ui-shared`, `sim-shared`,
        // `worldgen-shared`, #6645: boot-features 67.7 KB gz vs 92.5 KB baseline).
        expect(
          [...bootFeaturesClosure].filter((f) =>
            /^(?:lazy-shared|ui-shared|sim-shared|worldgen-shared|world-features|world-worldgen)-/.test(
              f,
            ),
          ),
        ).toEqual([]);
        expect(bootFeaturesEntryGz).toBeLessThanOrEqual(78_000);
        expect(bootFeaturesClosureGz).toBeLessThanOrEqual(445_000);
        expect(
          [...worldFeaturesClosure].filter((f) =>
            /^(?:lazy-shared|ui-shared|sim-shared|worldgen-shared)-/.test(f),
          ),
        ).toEqual([]);
        // Tightened post-#6546 shared 8-worker chunk graph & lazy-pass consolidations (#6602: 668 measured).
        expect(jsAssets.length).toBeLessThanOrEqual(700);

        // Tree-shaking `@arcward/audio` keeps all 34 AudioWorklets imported by `apps/web` self-contained
        // while omitting the 3 unreferenced package worklets (`salar-saltflats`, `unified-worklet`, `wind`).
        expect(workletJsFiles.length).toBeGreaterThanOrEqual(34);
        expect(workletJsFiles.length).toBeLessThanOrEqual(37);
        expect(workletsMissingRegister).toEqual([]);
        expect(videoMp2tBundles).toEqual([]);
        expect(workletsWithExternalImports).toEqual([]);
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    },
    PRODUCTION_BUILD_TIMEOUT_MS,
  );
});
