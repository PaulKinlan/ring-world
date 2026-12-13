// Deterministic unit tests for Flag Graduation Wave 6:
// Controls Guide, World Atlas, Shared-World Edits (/w/), Sound Mixer, and World Lab
// (decision 2026-12-09-graduate-flags-to-core-with-options).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const FLAG_SOURCES = import.meta.glob<string>('./*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const WAVE_6_FLAGS = ['controls-guide'] as const;
const WAVE_6_DEMOTED_OPT_IN_FLAGS = [
  'ring-atlas',
  'shared-edits',
  'sound-mixer',
  'world-lab',
] as const;

describe('flag graduation wave 6: controls guide core default + Slice 2B-1 demotions (#5374)', () => {
  afterEach(async () => {
    // Drain lazy boot imports before environment teardown under nodeIsolate: false (#4723, #4662).
    await vi.dynamicImportSettled();
    vi.unstubAllGlobals();
  });

  it('keeps controls-guide defaultEnabled: true, demotes ring-atlas/shared-edits/sound-mixer/world-lab to opt-in, and keeps ui-tool-dock wired via wire.ts', () => {
    const byName = new Map(allFlags().map((flag) => [flag.name, flag]));

    // ui-tool-dock is wired on bare `/` by skeleton/wire.ts with lazyLaunchers and must not set defaultEnabled: true.
    expect(byName.get('ui-tool-dock')?.defaultEnabled).toBeUndefined();

    for (const name of [...WAVE_6_FLAGS, ...WAVE_6_DEMOTED_OPT_IN_FLAGS]) {
      const flag = byName.get(name);
      expect(flag, `${name} must be registered by allFlags()`).toBeDefined();
      expect(flag?.configure, `${name} should stay apply()-only`).toBeUndefined();
      expect(typeof flag?.apply, `${name} should define apply()`).toBe('function');
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);

      const src = FLAG_SOURCES[`./${name}.ts`];
      expect(src, `${name}.ts raw source must exist`).toBeDefined();
      expect(src, `${name}.ts must lazy-load its runtime via dynamic import()`).toMatch(
        /\bimport\(/,
      );
      expect(src, `${name}.ts must keep zero eager heavy-package value imports`).not.toMatch(
        /^\s*import\s+(?!type\b)[^;\n]*['"]@arcward\/(render|sim|worldgen|ui|audio|light)['"]/m,
      );
    }

    for (const name of WAVE_6_FLAGS) {
      expect(byName.get(name)?.defaultEnabled, `${name} should be defaultEnabled: true`).toBe(true);
    }
    for (const name of WAVE_6_DEMOTED_OPT_IN_FLAGS) {
      expect(byName.get(name)?.defaultEnabled, `${name} should be opt-in`).toBeUndefined();
    }
  });

  it('activates controls-guide on bare boot, keeps demoted flags opt-in, and honors no-<name> / -<name>', () => {
    const flags = allFlags();
    const defaultActive = new Set(flagsOn([], flags).map((flag) => flag.name));

    for (const name of WAVE_6_FLAGS) {
      expect(defaultActive.has(name), `${name} must be active by default`).toBe(true);

      for (const prefix of ['no-', '-'] as const) {
        const activeAfterOptOut = new Set(
          flagsOn([`${prefix}${name}`], flags).map((flag) => flag.name),
        );
        expect(activeAfterOptOut.has(name)).toBe(false);
      }
    }

    for (const name of WAVE_6_DEMOTED_OPT_IN_FLAGS) {
      expect(defaultActive.has(name)).toBe(false);
      expect(new Set(flagsOn([name], flags).map((flag) => flag.name)).has(name)).toBe(true);
    }
  });

  it('fires zero network fetches and tears down cleanly when applied on an untouched /r/ world', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected network fetch on /r/')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const byName = new Map(allFlags().map((flag) => [flag.name, flag]));
      const fakeApp = {
        flags: [...WAVE_6_FLAGS, ...WAVE_6_DEMOTED_OPT_IN_FLAGS],
        address: { ring: 'tessaly-dawn', overrides: {}, flags: [] },
        spec: undefined,
        started: Promise.resolve(true),
        onRingChange: () => () => {},
        sim: { on: () => () => {}, send: () => {} },
        render: { on: () => () => {}, send: () => {} },
      } as unknown as App;

      const cleanups: Array<() => void> = [];
      for (const name of [...WAVE_6_FLAGS, ...WAVE_6_DEMOTED_OPT_IN_FLAGS]) {
        const cleanup = byName.get(name)?.apply?.(fakeApp);
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }

      // Immediately stop all 5 flags (exercises pre-await cancellation), then drain every lazy
      // `import()` so post-await `stopped` guards run and no module load outlives the worker (#4723).
      for (const stop of cleanups) stop();
      await vi.dynamicImportSettled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await vi.dynamicImportSettled();
      vi.unstubAllGlobals();
    }
  });
});
