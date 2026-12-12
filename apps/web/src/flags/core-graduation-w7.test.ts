// Deterministic unit tests for Flag Graduation Wave 7: the Ring-Native Travel Mechanics
// (Coriolis hops, rim ascender, hydro-skimmer) become core defaults whose gauges stay hidden
// on a default boot until their hotkey (decision 2026-12-09-graduate-flags-to-core-with-options).
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachCoriolisHops } from '../coriolis-hops/boot.ts';
import { attachHydroSkimmer } from '../hydro-skimmer/boot.ts';
import { attachRimAscender } from '../rim-ascender/boot.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const FLAG_SOURCES = import.meta.glob<string>('./*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const WAVE_7_FLAGS = ['coriolis-hops', 'hydro-skimmer'] as const;

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
});

function liveApp(): Parameters<typeof attachCoriolisHops>[0] {
  const spec = ringSpecFromName('bishop', presets.bishop).spec;
  return {
    spec,
    readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 1200, u: 0, h: 0 }, look: [0, 0] as const }),
    readCurrentView: () => null,
  } as Parameters<typeof attachCoriolisHops>[0];
}

describe('flag graduation wave 7: ring-native travel mechanics as hidden-until-hotkey core defaults', () => {
  it('marks all 3 Wave 7 flags defaultEnabled: true with apply()-only, lazy import(), and no eager heavy imports', () => {
    const byName = new Map(allFlags().map((flag) => [flag.name, flag]));
    for (const name of WAVE_7_FLAGS) {
      const flag = byName.get(name);
      expect(flag, `${name} must be registered by allFlags()`).toBeDefined();
      expect(flag?.defaultEnabled, `${name} should be defaultEnabled: true`).toBe(true);
      expect(flag?.configure, `${name} should stay apply()-only`).toBeUndefined();
      expect(typeof flag?.apply, `${name} should define apply()`).toBe('function');
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);

      const src = FLAG_SOURCES[`./${name}.ts`];
      expect(src, `${name}.ts raw source must exist`).toBeDefined();
      expect(src).toMatch(/\bimport\(/);
      expect(src).not.toMatch(
        /^\s*import\s+(?!type\b)[^;\n]*['"]@arcward\/(render|sim|worldgen|ui|audio|light)['"]/m,
      );
      // Default boots keep the gauge hidden; only an explicit `?flags=<name>` link shows it at once.
      expect(src).toMatch(/initialVisible:\s*isExplicitFlag\(app,/);
    }
  });

  it('activates all 3 on bare boot and honors independent no-<name> and -<name> opt-outs', () => {
    const flags = allFlags();
    const defaultActive = new Set(flagsOn([], flags).map((flag) => flag.name));
    for (const name of WAVE_7_FLAGS) {
      expect(defaultActive.has(name), `${name} must be active by default`).toBe(true);
      for (const prefix of ['no-', '-'] as const) {
        const after = new Set(flagsOn([`${prefix}${name}`], flags).map((flag) => flag.name));
        expect(after.has(name)).toBe(false);
        for (const sibling of WAVE_7_FLAGS) {
          if (sibling !== name) expect(after.has(sibling)).toBe(true);
        }
      }
    }
    // `rim-ascender` is demoted to opt-in (`?flags=rim-ascender`) under Deep Sweep (#5374).
    const rim = flags.find((flag) => flag.name === 'rim-ascender');
    expect(rim?.defaultEnabled).toBeUndefined();
    expect(defaultActive.has('rim-ascender')).toBe(false);
    expect(
      new Set(flagsOn(['rim-ascender'], flags).map((flag) => flag.name)).has('rim-ascender'),
    ).toBe(true);
  });

  it('starts each gauge hidden with initialVisible: false, reveals it on toggle, and keeps the visible default', () => {
    const attachers = [attachCoriolisHops, attachRimAscender, attachHydroSkimmer] as const;
    for (const attach of attachers) {
      const hidden = attach(liveApp() as never, { initialVisible: false, intervalMs: 100 });
      try {
        expect(hidden.visible).toBe(false);
        hidden.toggleVisible();
        expect(hidden.visible).toBe(true);
      } finally {
        hidden.stop();
      }

      const shown = attach(liveApp() as never, { intervalMs: 100 });
      try {
        expect(shown.visible).toBe(true);
      } finally {
        shown.stop();
      }
    }
  });

  it('fires zero network fetches and tears down cleanly when applied on an untouched /r/ world', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected network fetch on /r/')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const byName = new Map(allFlags().map((flag) => [flag.name, flag]));
      const fakeApp = {
        ...liveApp(),
        flags: [...WAVE_7_FLAGS],
        address: { ring: 'tessaly-dawn', overrides: {}, flags: [] },
        started: Promise.resolve(true),
        onRingChange: () => () => {},
        sim: { on: () => () => {}, send: () => {} },
        render: { on: () => () => {}, send: () => {} },
      } as unknown as App;

      const cleanups: Array<() => void> = [];
      for (const name of WAVE_7_FLAGS) {
        const cleanup = byName.get(name)?.apply?.(fakeApp);
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
      expect(cleanups).toHaveLength(WAVE_7_FLAGS.length);

      // Stop all 3 before their lazy import resolves, then drain every `import()` (#4723).
      for (const stop of cleanups) stop();
      await vi.dynamicImportSettled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await vi.dynamicImportSettled();
      vi.unstubAllGlobals();
    }
  });
});
