// Deterministic unit tests for Flag Graduation Wave 4:
// Core Exploration, Comfort HUD, Class Switching, Photo Studio & Audio Director defaults
// (decision 2026-12-09-graduate-flags-to-core-with-options).
// `sky-arch-beacons` graduated here but went back off by default on 2026-12-11
// (decision 2026-12-11-hide-demo-presence-until-real, #4852).
import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const FLAG_SOURCES = import.meta.glob<string>('./*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const WAVE_4_FLAGS = [
  'audio-director',
  'contextual-hud',
  'instant-class-switch',
  'photo-mode',
] as const;

describe('flag graduation wave 4: core exploration, comfort HUD & atmosphere defaults', () => {
  it('marks all 4 Wave 4 flags defaultEnabled: true with configure() undefined, lazy dynamic import(), and slim SKELETON_DEFAULT_FLAGS', () => {
    const byName = new Map(allFlags().map((flag) => [flag.name, flag]));

    for (const name of WAVE_4_FLAGS) {
      const flag = byName.get(name);
      expect(flag, `${name} must be registered by allFlags()`).toBeDefined();
      expect(flag?.defaultEnabled, `${name} should be defaultEnabled: true`).toBe(true);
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
  });

  it('activates all 4 Wave 4 flags on bare boot and honors independent no-<name> and -<name> opt-outs', () => {
    const flags = allFlags();
    const defaultActive = new Set(flagsOn([], flags).map((flag) => flag.name));

    for (const name of WAVE_4_FLAGS) {
      expect(defaultActive.has(name), `${name} must be active by default`).toBe(true);

      for (const prefix of ['no-', '-'] as const) {
        const activeAfterOptOut = new Set(
          flagsOn([`${prefix}${name}`], flags).map((flag) => flag.name),
        );
        expect(activeAfterOptOut.has(name)).toBe(false);
        for (const sibling of WAVE_4_FLAGS) {
          if (sibling === name) continue;
          expect(activeAfterOptOut.has(sibling)).toBe(true);
        }
      }
    }
  });

  it('keeps sky-arch-beacons (demo presence feed) off on bare boot but available by ?flags=', () => {
    const flags = allFlags();
    const beacons = flags.find((flag) => flag.name === 'sky-arch-beacons');
    expect(beacons, 'sky-arch-beacons must stay registered').toBeDefined();
    expect(beacons?.defaultEnabled).toBe(false);
    expect(flagsOn([], flags).map((flag) => flag.name)).not.toContain('sky-arch-beacons');
    expect(flagsOn(['sky-arch-beacons'], flags).map((flag) => flag.name)).toContain(
      'sky-arch-beacons',
    );
  });
});
