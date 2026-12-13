import { describe, expect, it } from 'vitest';
import viteConfig, {
  collectorProxyOptions,
  createRolldownChunkConfig,
  createServiceWorkerBuildConfig,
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
    expect(
      mainOnly.matchesGroup('boot-shell', '/repo/apps/web/src/skeleton/bare-launchers.ts'),
    ).toBe(false);
    expect(
      mainOnly.matchesGroup(
        'boot-shell',
        '/repo/apps/web/src/flags/ui-onboarding-and-privacy/view.ts',
      ),
    ).toBe(false);
    expect(mainOnly.matchesGroup('boot-features', '/repo/apps/web/src/echo-stones/boot.ts')).toBe(
      true,
    );
    expect(
      mainOnly.matchesGroup('boot-features', '/repo/packages/ui/src/panels/flag-hub/panel.ts'),
    ).toBe(true);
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
});
