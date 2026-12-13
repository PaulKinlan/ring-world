// Deterministic unit tests for Flag Graduation Wave 5:
// Core Persistence, Sub-Orbital Chord Drive, Crash Replay & Shared-World (/w/) Sync/Presence
// (decision 2026-12-09-graduate-flags-to-core-with-options).
import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const FLAG_SOURCES = import.meta.glob<string>('./*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const WAVE_5_FLAGS = ['app-atlas-store', 'crash-replay', 'live-presence'] as const;
const WAVE_5_DEMOTED_OPT_IN_FLAGS = ['chord-drive', 'shared-world-sync'] as const;

describe('flag graduation wave 5: core persistence, crash replay & live-presence + Slice 2B-1 demotions (#5374)', () => {
  it('keeps app-atlas-store, crash-replay & live-presence defaultEnabled: true and demotes chord-drive & shared-world-sync to opt-in', () => {
    const byName = new Map(allFlags().map((flag) => [flag.name, flag]));

    for (const name of [...WAVE_5_FLAGS, ...WAVE_5_DEMOTED_OPT_IN_FLAGS]) {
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

    for (const name of WAVE_5_FLAGS) {
      expect(byName.get(name)?.defaultEnabled, `${name} should be defaultEnabled: true`).toBe(true);
    }
    for (const name of WAVE_5_DEMOTED_OPT_IN_FLAGS) {
      expect(byName.get(name)?.defaultEnabled, `${name} should be opt-in`).toBeUndefined();
    }
  });

  it('activates kept Wave 5 flags on bare boot, keeps demoted flags opt-in, and honors independent opt-outs', () => {
    const flags = allFlags();
    const defaultActive = new Set(flagsOn([], flags).map((flag) => flag.name));

    for (const name of WAVE_5_FLAGS) {
      expect(defaultActive.has(name), `${name} must be active by default`).toBe(true);

      for (const prefix of ['no-', '-'] as const) {
        const activeAfterOptOut = new Set(
          flagsOn([`${prefix}${name}`], flags).map((flag) => flag.name),
        );
        expect(activeAfterOptOut.has(name)).toBe(false);
        for (const sibling of WAVE_5_FLAGS) {
          if (sibling === name) continue;
          expect(activeAfterOptOut.has(sibling)).toBe(true);
        }
      }
    }

    for (const name of WAVE_5_DEMOTED_OPT_IN_FLAGS) {
      expect(defaultActive.has(name)).toBe(false);
      expect(new Set(flagsOn([name], flags).map((flag) => flag.name)).has(name)).toBe(true);
    }
  });
});
