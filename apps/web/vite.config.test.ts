import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import viteConfig, {
  collectorProxyOptions,
  createRolldownChunkConfig,
  createServiceWorkerBuildConfig,
  DEFAULT_MAIN_BOOT_DIRS,
  DEFAULT_WORLD_BOOT_DIRS,
} from './vite.config.ts';

function collectGroupTests(target: 'main' | 'worker') {
  const cfg = createRolldownChunkConfig(target);
  const groups = cfg.groups ?? [];
  return {
    cfg,
    groups,
    matchesGroup(groupName: string, moduleId: string): boolean {
      const group = groups.find((g) => g.name === groupName);
      if (!group?.test) return false;
      if (group.test instanceof RegExp) return group.test.test(moduleId);
      if (typeof group.test === 'function') return Boolean(group.test(moduleId));
      return moduleId.includes(group.test);
    },
  };
}

describe('apps/web/vite.config.ts (#5442)', () => {
  it('allows the resolved QuickJS Wasm file in dev without allowing its store directory', () => {
    const dev =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'serve', mode: 'development' })
        : viteConfig;
    const wasm = realpathSync(
      join(
        import.meta.dirname,
        'node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm',
      ),
    );
    expect(dev.server?.fs?.allow).toEqual([join(import.meta.dirname, '../..'), wasm]);
  });

  it('sets build.sourcemap to "hidden" on both main and Service Worker builds', () => {
    const prod =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'build', mode: 'production' })
        : viteConfig;
    expect(prod.build?.sourcemap).toBe('hidden');
    expect(prod.build?.sourcemap).not.toBe(true);
    expect(prod.build?.sourcemap).not.toBe('inline');

    const sw = createServiceWorkerBuildConfig('/tmp/arcward-dist', 'abc123def456');
    expect(sw.build?.sourcemap).toBe('hidden');
    expect(sw.build?.sourcemap).not.toBe(true);
    expect(sw.build?.sourcemap).not.toBe('inline');
  });

  it('wires createRolldownChunkConfig into build and worker rolldownOptions outputs', () => {
    const prod =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'build', mode: 'production' })
        : viteConfig;

    const mainOutput = prod.build?.rolldownOptions?.output;
    expect(mainOutput && !Array.isArray(mainOutput) ? mainOutput.codeSplitting : undefined).toEqual(
      createRolldownChunkConfig('main'),
    );
    expect(
      mainOutput && !Array.isArray(mainOutput) ? mainOutput.strictExecutionOrder : undefined,
    ).toBe(true);

    const workerOutput = prod.worker?.rolldownOptions?.output;
    expect(
      workerOutput && !Array.isArray(workerOutput) ? workerOutput.codeSplitting : undefined,
    ).toEqual(createRolldownChunkConfig('worker'));
    expect(
      workerOutput && !Array.isArray(workerOutput) ? workerOutput.strictExecutionOrder : undefined,
    ).toBe(true);
  });

  it('configures minSize >= 4096, shared layers and boot groups, and preserves opt-in lazy boundaries', () => {
    for (const target of ['main', 'worker'] as const) {
      const { cfg, groups, matchesGroup } = collectGroupTests(target);
      expect(cfg.minSize).toBeGreaterThanOrEqual(4096);

      const layers = groups.find((g) => g.name === 'layers');
      expect(layers).toBeDefined();
      expect(layers?.minShareCount).toBe(2);
      expect(layers?.minSize).toBeGreaterThanOrEqual(4096);
      expect(layers?.includeDependenciesRecursively).toBe(false);

      expect(matchesGroup('layers', '/repo/packages/worldgen/src/terrain/layers.ts')).toBe(true);
      expect(matchesGroup('layers', '/repo/packages/worldgen/src/climate/climate.ts')).toBe(true);
      expect(matchesGroup('layers', '/repo/packages/worldgen/src/water/network/tree.ts')).toBe(
        true,
      );

      // Opt-in lazy dynamic-import boundaries and worklets must never be captured into boot or
      // shared utility groups (#5442, #5607).
      const optInLazyModules = [
        '/repo/apps/web/src/onboarding/onboarding-boot.ts',
        '/repo/apps/web/bench/phone/entry.ts',
        '/repo/apps/web/src/benchmarks/entry.ts',
        '/repo/apps/web/src/benchmarks/charts.ts',
        '/repo/apps/web/src/world-lab/boot.ts',
        '/repo/apps/web/src/ring-minimap/boot.ts',
        '/repo/apps/web/src/audio-director/engines/volcanic.ts',
        '/repo/packages/render/src/bloom/pass.ts',
        '/repo/packages/render/src/boot.ts',
        '/repo/packages/sim/src/boot.ts',
        '/repo/packages/worldgen/src/generators/alpine-fjord-v1.ts',
        '/repo/packages/ui/src/i18n/locales/de.ts',
        '/repo/packages/ui/src/panels/help/panel.ts',
        '/repo/packages/audio/src/soundscape/worklet.ts',
        '/repo/packages/audio/src/worklet/wind.ts',
      ];
      for (const mod of optInLazyModules) {
        for (const group of groups) {
          expect(matchesGroup(String(group.name), mod), `${target}:${group.name} -> ${mod}`).toBe(
            false,
          );
        }
      }
    }

    const workerOnly = collectGroupTests('worker');
    expect(workerOnly.matchesGroup('core-shared', '/repo/packages/core/src/ring-spec.ts')).toBe(
      true,
    );
    expect(
      workerOnly.matchesGroup('audio-light-shared', '/repo/packages/audio/src/soundscape/dsp.ts'),
    ).toBe(true);
    expect(
      workerOnly.groups.some((g) =>
        workerOnly.matchesGroup(String(g.name), '/repo/apps/web/src/echo-stones/render-bridge.ts'),
      ),
    ).toBe(false);

    // Main consolidates always-loaded bare `/` boot modules while keeping lazy flag modules,
    // onboarding helpers, and opt-in audio/light/core payloads off the initial preload shell
    // (#5560, #5607).
    const mainOnly = collectGroupTests('main');
    expect(mainOnly.groups.some((g) => g.name === 'core-shared')).toBe(false);
    expect(mainOnly.groups.some((g) => g.name === 'audio-light-shared')).toBe(false);
    expect(mainOnly.matchesGroup('boot-shell', '/repo/apps/web/src/flags/living-explore.ts')).toBe(
      false,
    );
    expect(mainOnly.matchesGroup('boot-shell', '/repo/apps/web/src/skeleton/wire.ts')).toBe(true);
    expect(mainOnly.matchesGroup('boot-shell', '/repo/apps/web/src/base-path.ts')).toBe(true);
    expect(mainOnly.matchesGroup('boot-shell', '/repo/packages/address/src/address.ts')).toBe(true);
    for (const file of ['daily', 'pool']) {
      const mod = `/repo/packages/address/src/daily/${file}.ts`;
      expect(mainOnly.matchesGroup('boot-shell', mod)).toBe(false);
      expect(mainOnly.matchesGroup('boot-shared', mod)).toBe(true);
    }
    expect(mainOnly.matchesGroup('boot-shell', '/repo/packages/obs/src/breadcrumbs.ts')).toBe(true);
    expect(mainOnly.matchesGroup('boot-shell', '/repo/packages/obs/src/resource-errors.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-shell', '/repo/packages/obs/src/gpu.ts')).toBe(false);
    expect(
      mainOnly.matchesGroup('boot-shell', '/repo/apps/web/src/skeleton/bare-launchers.ts'),
    ).toBe(false);
    expect(
      mainOnly.matchesGroup(
        'boot-shell',
        '/repo/apps/web/src/flags/ui-onboarding-and-privacy/view.ts',
      ),
    ).toBe(false);
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/first-light/boot.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/vista-hunts/boot.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/vista-hunts/model.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/vista-hunts/ui.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/vista-hunts/stamp.ts')).toBe(
      false,
    );
    expect(mainOnly.matchesGroup('world-features', '/repo/apps/web/src/echo-stones/boot.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/flag-hub/stub.ts')).toBe(
      true,
    );
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/flag-hub/boot.ts')).toBe(
      false,
    );
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/packages/ui/src/panels/flag-hub/panel.ts'),
    ).toBe(false);
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/audio-director/boot.ts'),
    ).toBe(false);
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/audio/ambience-boot.ts'),
    ).toBe(false);
    expect(
      mainOnly.matchesGroup(
        'boot-features',
        '/repo/apps/web/src/audio-director/engines/volcanic.ts',
      ),
    ).toBe(false);
  });

  it('preserves collectorProxyOptions(true) Vitest isolation defaults without @cloudflare/vite-plugin', () => {
    expect(collectorProxyOptions(true)).toEqual({
      persistState: false,
      inspectorPort: false,
    });
    expect(collectorProxyOptions(false)).toEqual({
      persistState: { path: expect.stringContaining('apps/collector/.wrangler/state') },
    });
  });

  it('isolates active bare / boot chunks from dormant sim/worldgen/lazy kernels (#5751)', () => {
    const mainOnly = collectGroupTests('main');

    // Dormant sim kernels must stay out of `boot-sim`.
    const dormantSimModules = [
      '/repo/packages/sim/src/craft/chord/wasm/index.ts',
      '/repo/packages/sim/src/thermals/wasm/index.ts',
      '/repo/packages/sim/src/artifacts/wasm/runtime.ts',
      '/repo/packages/sim/src/building/wasm/index.ts',
      '/repo/packages/sim/src/player/capsule.ts',
      '/repo/packages/sim/src/player/wasm.ts',
      '/repo/packages/sim/src/water/wasm/index.ts',
      '/repo/packages/sim/src/weather-terminator/wasm/index.ts',
      '/repo/packages/sim/src/transit/wasm/index.ts',
      '/repo/packages/sim/src/echo-stones/state.ts',
    ];
    for (const mod of dormantSimModules) {
      expect(mainOnly.matchesGroup('boot-sim', mod), `boot-sim must exclude ${mod}`).toBe(false);
    }

    // Extracted lightweight active sim helpers belong in `boot-sim`.
    const activeSimModules = [
      '/repo/packages/sim/src/core/tick-hz.ts',
      '/repo/packages/sim/src/fauna/state.ts',
      '/repo/packages/sim/src/player/geom.ts',
      '/repo/packages/sim/src/player/ring-ground.ts',
      '/repo/packages/sim/src/transit/physics.ts',
      '/repo/packages/sim/src/weather-terminator/store.ts',
    ];
    for (const mod of activeSimModules) {
      expect(mainOnly.matchesGroup('boot-sim', mod), `boot-sim should include ${mod}`).toBe(true);
    }

    // Dormant worldgen generator WASM & optional helpers must stay out of `boot-worldgen`.
    for (const mod of [
      '/repo/packages/worldgen/src/generators/terraced-garden-wasm/bytes.ts',
      '/repo/packages/worldgen/src/generators/volcanic-caldera-wasm/bytes.ts',
      '/repo/packages/worldgen/src/life/shapes/grow.ts',
      '/repo/packages/worldgen/src/overview/plants/index.ts',
    ]) {
      expect(mainOnly.matchesGroup('boot-worldgen', mod), `boot-worldgen must exclude ${mod}`).toBe(
        false,
      );
    }

    // Dormant opt-in helpers, Worker-less fallbacks, and unlinked boot utilities must stay out of
    // `boot-features`, `boot-shared`, and `lazy-shared` (#5751, #6371).
    for (const mod of [
      '/repo/apps/web/src/ringworld-flight/compose.ts',
      '/repo/apps/web/src/integration/start-view-search.ts',
      '/repo/apps/web/src/transit/contract.ts',
    ]) {
      expect(mainOnly.matchesGroup('boot-features', mod), `boot-features excludes ${mod}`).toBe(
        false,
      );
      expect(mainOnly.matchesGroup('boot-shared', mod), `boot-shared excludes ${mod}`).toBe(false);
    }
    for (const mod of [
      '/repo/apps/web/src/integration/start-view-client.ts',
      '/repo/apps/web/src/integration/detmath-seed.ts',
    ]) {
      expect(mainOnly.matchesGroup('boot-features', mod), `boot-features excludes ${mod}`).toBe(
        false,
      );
      expect(mainOnly.matchesGroup('boot-shared', mod), `boot-shared excludes ${mod}`).toBe(false);
      expect(mainOnly.matchesGroup('lazy-shared', mod), `lazy-shared excludes ${mod}`).toBe(false);
    }
    expect(
      mainOnly.matchesGroup('detmath-seed', '/repo/apps/web/src/integration/detmath-seed.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('detmath-seed', '/repo/packages/detmath/src/wasm/runtime.ts'),
    ).toBe(true);
    expect(mainOnly.matchesGroup('boot-shell', '/repo/packages/detmath/src/wasm/elem.ts')).toBe(
      true,
    );

    // When a built `apps/web/dist` exists, assert the emitted bare `/` static closure pulls zero
    // dormant shared chunks (`sim-shared`, `worldgen-shared`, `lazy-shared`, `ringworld-flight`)
    // and zero dormant WASM sources.
    const distDir = join(import.meta.dirname, 'dist');
    const htmlPath = join(distDir, 'index.html');
    const assetsDir = join(distDir, 'assets');
    if (!existsSync(htmlPath) || !existsSync(assetsDir)) return;

    const html = readFileSync(htmlPath, 'utf8');
    const seeds = [...html.matchAll(/assets\/([^"'?#]+\.js)/g)].map((m) => m[1] as string);
    const barrel = readdirSync(assetsDir).find(
      (f) => f.startsWith('_virtual_arcward-default-boot-barrel') && f.endsWith('.js'),
    );
    if (barrel) seeds.push(barrel);

    const seen = new Set<string>();
    const queue = [...seeds];
    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || seen.has(file)) continue;
      seen.add(file);
      const full = join(assetsDir, file);
      if (!existsSync(full)) continue;
      const code = readFileSync(full, 'utf8');
      for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
        const dep = match[1];
        if (dep && !seen.has(dep)) queue.push(dep);
      }
    }

    const forbiddenChunks = [
      /^sim-shared-/,
      /^worldgen-shared-/,
      /^lazy-shared-/,
      /^ui-shared-/,
      /^ringworld-flight-/,
    ];
    const forbiddenSources = [
      'craft/chord/wasm',
      'thermals/wasm',
      'artifacts/wasm',
      'building/wasm',
      'player/wasm',
      'sim/src/water/wasm',
      'weather-terminator/wasm',
      'sim/src/transit/wasm',
      'terraced-garden-wasm',
      'volcanic-caldera-wasm',
      'src/audio-director/boot.ts',
      'src/audio/ambience-boot.ts',
      'src/flag-hub/boot.ts',
      'panels/flag-hub/panel.ts',
    ];
    for (const chunk of seen) {
      for (const re of forbiddenChunks) {
        expect(re.test(chunk), `bare / closure must not statically import ${chunk}`).toBe(false);
      }
      const mapPath = join(assetsDir, `${chunk}.map`);
      if (!existsSync(mapPath)) continue;
      const map = JSON.parse(readFileSync(mapPath, 'utf8')) as { readonly sources?: string[] };
      for (const needle of forbiddenSources) {
        const hits = (map.sources ?? []).filter((s) => s.includes(needle));
        expect(hits, `bare / chunk ${chunk} must not contain dormant source ${needle}`).toEqual([]);
      }
    }

    // `start-view-client`, `detmath-seed`, and `four-tier-quality` must remain unlinked from
    // `boot-features` and `default-boot-barrel` so bare / never blocks start-view or piles a
    // 20-chunk barrel evaluation onto `four-tier-quality` `import.then` (#6371, #6459).
    // The no-adapter and low-start paths also need independent entries (#6699).
    for (const prefix of [
      'start-view-client-',
      'detmath-seed-',
      'compat-request-',
      'mobile-quality-',
      'crash-replay-',
    ]) {
      const chunks = readdirSync(assetsDir).filter(
        (f) => f.startsWith(prefix) && f.endsWith('.js'),
      );
      expect(chunks.length, `expected emitted ${prefix} chunk(s)`).toBeGreaterThan(0);
      for (const file of chunks) {
        const code = readFileSync(join(assetsDir, file), 'utf8');
        for (const match of code.matchAll(/\bfrom\s*["']\.\/([^"']+\.js)["']/g)) {
          const dep = match[1] ?? '';
          expect(
            /^(?:boot-features|boot-shared|boot-worldgen|layers|lazy-shared|sim-shared|worldgen-shared)-/.test(
              dep,
            ),
            `${file} must not statically import ${dep}`,
          ).toBe(false);
        }
      }
    }
    const fourTierChunks = readdirSync(assetsDir).filter(
      (f) => f.startsWith('four-tier-quality-') && f.endsWith('.js'),
    );
    expect(fourTierChunks.length, 'expected emitted four-tier-quality chunk(s)').toBeGreaterThan(0);
    for (const file of fourTierChunks) {
      const code = readFileSync(join(assetsDir, file), 'utf8');
      for (const match of code.matchAll(/(?:assets\/|\.\/)([^"'?#]+\.js)/g)) {
        const dep = match[1] ?? '';
        expect(
          /^(?:boot-features|boot-shared|boot-worldgen|layers|lazy-shared|sim-shared|worldgen-shared|_virtual_arcward-default-boot-barrel)-/.test(
            dep,
          ),
          `${file} must not depend on ${dep}`,
        ).toBe(false);
      }
    }
  });

  it('keeps early flags out of boot-features (#6699)', () => {
    const mainOnly = collectGroupTests('main');
    for (const mod of [
      'compat-request/watch',
      'compat-request/probe',
      'gpu-help/text',
      'mobile/quality/apply-tier',
      'mobile/quality/governor',
      'crash-replay/boot',
      'crash-replay/playback',
    ]) {
      expect(mainOnly.matchesGroup('boot-features', `/repo/apps/web/src/${mod}.ts`), mod).toBe(
        false,
      );
    }
  });

  it('splits dropOnLowStart world chunks out of core boot-features, boot-worldgen, and default-boot-barrel (#6443)', () => {
    const mainOnly = collectGroupTests('main');
    const overlap = DEFAULT_MAIN_BOOT_DIRS.filter((d) =>
      (DEFAULT_WORLD_BOOT_DIRS as readonly string[]).includes(d),
    );
    expect(overlap).toEqual([]);

    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/first-light/boot.ts')).toBe(
      true,
    );
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/echo-stones/ancient-seed.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/echo-stones/ring-guards.ts'),
    ).toBe(true);
    for (const file of [
      '/repo/apps/web/src/a11y-settings/boot.ts',
      '/repo/apps/web/src/a11y-settings/keyboard.ts',
      '/repo/packages/ui/src/panels/a11y-settings/panel.ts',
    ]) {
      expect(mainOnly.matchesGroup('a11y-boot', file), file).toBe(true);
      expect(mainOnly.matchesGroup('world-features', file), file).toBe(false);
    }
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/four-tier-quality/boot.ts'),
    ).toBe(false);
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/ecology/boot.ts')).toBe(
      false,
    );
    expect(mainOnly.matchesGroup('world-features', '/repo/apps/web/src/ecology/boot.ts')).toBe(
      true,
    );
    expect(
      mainOnly.matchesGroup('world-features', '/repo/packages/ui/src/panels/fauna-guide/panel.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('boot-worldgen', '/repo/packages/worldgen/src/volume/foundation.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('boot-worldgen', '/repo/packages/worldgen/src/volume/profiles.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('boot-worldgen', '/repo/packages/worldgen/src/volume/wasm/runtime.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('world-worldgen', '/repo/packages/worldgen/src/volume/field.ts'),
    ).toBe(true);
    expect(
      mainOnly.matchesGroup('world-worldgen', '/repo/packages/worldgen/src/caves/profiles.ts'),
    ).toBe(true);

    const distDir = join(import.meta.dirname, 'dist');
    const assetsDir = join(distDir, 'assets');
    if (!existsSync(assetsDir)) return;

    const files = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    const coreSeeds = [
      'boot-features-',
      'boot-worldgen-',
      'boot-sim-',
      'input-boot-',
      '_virtual_arcward-default-boot-barrel-',
    ].map((prefix) => {
      const match = files.find((f) => f.startsWith(prefix));
      expect(match, `expected ${prefix} chunk in dist/assets`).toBeDefined();
      return match as string;
    });

    const seen = new Set<string>();
    const queue = [...coreSeeds];
    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || seen.has(file)) continue;
      seen.add(file);
      const full = join(assetsDir, file);
      if (!existsSync(full)) continue;
      const code = readFileSync(full, 'utf8');
      for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
        const dep = match[1];
        if (dep && !seen.has(dep)) queue.push(dep);
      }
    }

    for (const chunk of seen) {
      expect(
        /^(?:world-features|world-worldgen|_virtual_arcward-world-boot-barrel)-/.test(chunk),
        `core boot closure must not statically import ${chunk}`,
      ).toBe(false);
    }
  });

  it('keeps the chunks phones load free of lazy-shared and the desktop-only world code (#7569)', () => {
    const assetsDir = join(import.meta.dirname, 'dist', 'assets');
    if (!existsSync(assetsDir)) return;

    // Lazy modules every page loads, phones included. Chunk names such as `boot-` repeat, so find
    // each module's chunk by its source map. Low starts load all of these without `world-*`.
    const phoneModules = [
      'src/arch-flight/boot.ts',
      'src/audio/stings-boot.ts',
      'src/craft/craft-models.ts',
      'src/day-thread/boot.ts',
      'src/exploration-history/shell.ts',
      'src/immersion/keyboard-lock.ts',
      'src/options-drawer/life-density.ts',
      'src/shared-world/entry.ts',
      'src/survival/surface-sampler.ts',
    ];
    const chunkOf = new Map<string, string>();
    for (const map of readdirSync(assetsDir).filter((f) => f.endsWith('.js.map'))) {
      const { sources = [] } = JSON.parse(readFileSync(join(assetsDir, map), 'utf8')) as {
        sources?: string[];
      };
      for (const rel of phoneModules) {
        if (sources.some((source) => source.endsWith(`/${rel}`))) {
          chunkOf.set(rel, map.slice(0, -'.map'.length));
        }
      }
    }

    for (const rel of phoneModules) {
      const entry = chunkOf.get(rel);
      expect(entry, `expected a chunk holding ${rel}`).toBeDefined();
      const seen = new Set<string>();
      const queue = [entry as string];
      while (queue.length > 0) {
        const file = queue.shift();
        if (!file || seen.has(file)) continue;
        seen.add(file);
        const code = readFileSync(join(assetsDir, file), 'utf8');
        for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
          if (match[1]) queue.push(match[1]);
        }
      }
      const heavy = [...seen].filter((file) =>
        /^(?:lazy-shared|world-features|world-worldgen|_virtual_arcward-world-boot-barrel)-/.test(
          file,
        ),
      );
      expect(heavy, `${rel} must not statically import these`).toEqual([]);
    }
  });

  it('publishes only the density-patch workbench as a production HTML entry', () => {
    const cfg =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'build', mode: 'production' })
        : viteConfig;
    const input = cfg.build?.rolldownOptions?.input as Record<string, string>;
    const wb = join(import.meta.dirname, 'wb');
    const entry = join(wb, 'render/density-patch/index.html');
    expect(Object.values(input).filter((file) => file.startsWith(wb))).toEqual([entry]);
    expect(readFileSync(entry, 'utf8')).toContain(
      '../../../../../packages/render/workbench/density-patch/density-patch.ts',
    );
  });

  it('wires standalone benchmarks HTML entry and Wave 37 public-page plugins for serve and build (#5630)', () => {
    const buildCfg =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'build', mode: 'production' })
        : viteConfig;
    const serveCfg =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'serve', mode: 'development' })
        : viteConfig;

    const input = buildCfg.build?.rolldownOptions?.input as Record<string, string> | undefined;
    expect(input?.main).toBe(join(import.meta.dirname, 'index.html'));
    expect(input?.phone).toBe(join(import.meta.dirname, 'bench/phone/index.html'));
    expect(input?.benchmarks).toBe(join(import.meta.dirname, 'benchmarks/index.html'));

    for (const [label, cfg] of [
      ['build', buildCfg],
      ['serve', serveCfg],
    ] as const) {
      const names = (cfg.plugins ?? [])
        .flat()
        .map((p) => (p && typeof p === 'object' && 'name' in p ? String(p.name) : ''));
      expect(names, `${label} plugins`).toContain('arcward-changelog');
      expect(names, `${label} plugins`).toContain('arcward-benchmarks-data');
    }

    const serveNames = (serveCfg.plugins ?? [])
      .flat()
      .map((p) => (p && typeof p === 'object' && 'name' in p ? String(p.name) : ''));
    const buildNames = (buildCfg.plugins ?? [])
      .flat()
      .map((p) => (p && typeof p === 'object' && 'name' in p ? String(p.name) : ''));
    const proxyIdx = serveNames.indexOf('arcward-collector-proxy');
    expect(proxyIdx).toBeGreaterThan(-1);
    for (const devPlugin of ['arcward-sculpt-nano-banana', 'arcward-sculpt-models']) {
      const idx = serveNames.indexOf(devPlugin);
      expect(idx, `${devPlugin} must register before collectorProxy in serve`).toBeGreaterThan(-1);
      expect(idx, `${devPlugin} before collectorProxy`).toBeLessThan(proxyIdx);
      expect(buildNames, `${devPlugin} must stay out of prod build`).not.toContain(devPlugin);
    }
  });

  it('isolates dormant opt-in sim modules from sim-shared and sim-boot cold closure (#6309)', () => {
    const workerOnly = collectGroupTests('worker');
    const mainOnly = collectGroupTests('main');

    const dormantOptInModules = [
      '/repo/packages/sim/src/atlas/atlas.ts',
      '/repo/packages/sim/src/atlas/state.ts',
      '/repo/packages/sim/src/digging/state.ts',
      '/repo/packages/sim/src/digging/system.ts',
      '/repo/packages/sim/src/ecology/state.ts',
      '/repo/packages/sim/src/transit/kinematics.ts',
      '/repo/packages/sim/src/survival/model.ts',
      '/repo/packages/sim/src/inventory/pack.ts',
      '/repo/packages/sim/src/pump-basin/basin.ts',
      '/repo/packages/sim/src/thermals/field.ts',
      '/repo/packages/sim/src/weather-terminator/field.ts',
      '/repo/packages/sim/src/sidekick-build/session.ts',
      '/repo/packages/sim/src/blueprints/index.ts',
      '/repo/packages/sim/src/sidekick-terraform/session.ts',
      '/repo/packages/sim/src/agent-api/autopilot.ts',
      '/repo/packages/sim/src/craft/chord/control.ts',
    ];
    for (const mod of dormantOptInModules) {
      expect(
        workerOnly.matchesGroup('sim-optin-shared', mod),
        `worker sim-optin-shared -> ${mod}`,
      ).toBe(true);
    }

    const coreWorkerModules = [
      '/repo/packages/sim/src/core/world.ts',
      '/repo/packages/sim/src/player/capsule.ts',
      '/repo/packages/sim/src/craft/step.ts',
      '/repo/packages/sim/src/digging/excavation.ts',
      '/repo/packages/sim/src/digging/runtime-core.ts',
      '/repo/packages/sim/src/digging/system-core.ts',
      '/repo/packages/sim/src/water/controller.ts',
      '/repo/packages/sim/src/atlas/ring-key.ts',
      '/repo/packages/sim/src/atlas/survey-hook.ts',
      '/repo/packages/sim/src/clock/clock.ts',
      '/repo/packages/sim/src/fly/fly.ts',
      '/repo/packages/sim/src/survey/survey.ts',
      '/repo/packages/sim/src/survey/volume-raycast-hook.ts',
    ];
    for (const mod of coreWorkerModules) {
      expect(
        workerOnly.matchesGroup('sim-optin-shared', mod),
        `worker sim-optin-shared excludes core ${mod}`,
      ).toBe(false);
      expect(workerOnly.matchesGroup('sim-shared', mod), `worker sim-shared -> ${mod}`).toBe(true);
    }

    // Active bare `/` helpers keep higher-priority `boot-sim` (18) over `sim-optin-shared` (17).
    expect(mainOnly.matchesGroup('boot-sim', '/repo/packages/sim/src/transit/physics.ts')).toBe(
      true,
    );
    expect(
      mainOnly.matchesGroup('boot-sim', '/repo/packages/sim/src/weather-terminator/store.ts'),
    ).toBe(true);

    // `webmcp/shadow-world.ts` must never regress to eager `discoverSystems()`.
    const shadowWorldSrc = readFileSync(
      join(import.meta.dirname, 'src', 'webmcp', 'shadow-world.ts'),
      'utf8',
    );
    expect(shadowWorldSrc).not.toMatch(/\bdiscoverSystems\b/);

    // When `apps/web/dist` exists, assert `sim-boot` never pulls `sim-optin-shared` or dormant sources.
    const assetsDir = join(import.meta.dirname, 'dist', 'assets');
    if (!existsSync(assetsDir)) return;
    const simBoot = readdirSync(assetsDir).find(
      (f) => f.startsWith('sim-boot-') && f.endsWith('.js'),
    );
    if (!simBoot) return;

    const seen = new Set<string>();
    const queue = [simBoot];
    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || seen.has(file)) continue;
      seen.add(file);
      const full = join(assetsDir, file);
      if (!existsSync(full)) continue;
      const code = readFileSync(full, 'utf8');
      for (const match of code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
        const dep = match[1];
        if (dep && !seen.has(dep)) queue.push(dep);
      }
    }

    const forbiddenSimBootSources = [
      'atlas/state.ts',
      'atlas/wasm',
      'digging/state.ts',
      'digging/edit-log.ts',
      'digging/raycast.ts',
      'upcoming/forecast.ts',
      'worldgen/src/ecology/',
      'worldgen/src/features/',
      'worldgen/src/life/tree-of-life/',
      'worldgen/src/volume/',
      'worldgen/src/transit/',
      'thermals/wasm',
      'transit/wasm',
      'weather-terminator/wasm',
      'survival/system.ts',
      'inventory/system.ts',
      'pump-basin/system.ts',
      'sim/src/sidekick-build/',
      'sim/src/blueprints/',
      'sidekick-terraform/',
    ];
    for (const chunk of seen) {
      expect(
        chunk.startsWith('sim-optin-shared-') || chunk.startsWith('worldgen-optin-shared-'),
        `sim-boot closure must not statically import ${chunk}`,
      ).toBe(false);
      const mapPath = join(assetsDir, `${chunk}.map`);
      if (!existsSync(mapPath)) continue;
      const map = JSON.parse(readFileSync(mapPath, 'utf8')) as { readonly sources?: string[] };
      for (const needle of forbiddenSimBootSources) {
        const hits = (map.sources ?? []).filter((s) => s.includes(needle));
        expect(hits, `sim-boot chunk ${chunk} must not contain dormant source ${needle}`).toEqual(
          [],
        );
      }
    }
  });
});
