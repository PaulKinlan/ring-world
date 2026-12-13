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

  it('configures minSize >= 4096, shared layers group, and preserves lazy boundaries', () => {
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

      // Lazy dynamic-import boundaries must never be captured into shared utility groups
      const lazyModules = [
        '/repo/apps/web/src/flags/living-explore.ts',
        '/repo/apps/web/src/onboarding/onboarding-boot.ts',
        '/repo/apps/web/bench/phone/entry.ts',
        '/repo/apps/web/src/echo-stones/boot.ts',
        '/repo/apps/web/src/echo-stones/render-bridge.ts',
        '/repo/packages/render/src/bloom/pass.ts',
        '/repo/packages/render/src/boot.ts',
        '/repo/packages/sim/src/boot.ts',
        '/repo/packages/worldgen/src/generators/alpine-fjord-v1.ts',
        '/repo/packages/ui/src/i18n/locales/de.ts',
        '/repo/packages/ui/src/panels/help/panel.ts',
        '/repo/packages/audio/src/soundscape/worklet.ts',
        '/repo/packages/audio/src/worklet/wind.ts',
      ];
      for (const mod of lazyModules) {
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

    // Main keeps cold-boot core/audio modules out of shared lazy groups to avoid cold-boot bloat
    const mainOnly = collectGroupTests('main');
    expect(mainOnly.groups.some((g) => g.name === 'core-shared')).toBe(false);
    expect(mainOnly.groups.some((g) => g.name === 'audio-light-shared')).toBe(false);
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
