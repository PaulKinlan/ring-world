import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const WAVE_3_FLAGS = ['audio-ambience', 'audio-stings', 'ui-adaptive-scrim'] as const;
const WAVE_3_DEMOTED_OPT_IN_FLAGS = ['field-journal', 'ring-thermals'] as const;

describe('flag graduation wave 3: core comfort & audio defaults + Slice 2B-1 demotions (#5374)', () => {
  it('keeps kept Wave 3 flags defaultEnabled: true and demotes field-journal & ring-thermals to opt-in', () => {
    const byName = new Map(allFlags().map((flag) => [flag.name, flag]));

    for (const name of WAVE_3_FLAGS) {
      const flag = byName.get(name);
      expect(flag, `${name} must be registered by allFlags()`).toBeDefined();
      expect(flag?.defaultEnabled, `${name} should be defaultEnabled: true`).toBe(true);
      expect(flag?.configure, `${name} should stay apply()-only`).toBeUndefined();
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);
    }

    for (const name of WAVE_3_DEMOTED_OPT_IN_FLAGS) {
      const flag = byName.get(name);
      expect(flag, `${name} must be registered by allFlags()`).toBeDefined();
      expect(flag?.defaultEnabled, `${name} should be opt-in`).toBeUndefined();
      expect(flag?.configure, `${name} should stay apply()-only`).toBeUndefined();
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);
    }
  });

  it('activates kept flags on bare boot, keeps demoted flags opt-in, and honors independent opt-outs', () => {
    const flags = allFlags();
    const defaultActive = new Set(flagsOn([], flags).map((flag) => flag.name));

    for (const name of WAVE_3_FLAGS) {
      expect(defaultActive.has(name), `${name} must be active by default`).toBe(true);

      for (const prefix of ['no-', '-'] as const) {
        const activeAfterOptOut = new Set(
          flagsOn([`${prefix}${name}`], flags).map((flag) => flag.name),
        );
        expect(activeAfterOptOut.has(name)).toBe(false);
        for (const sibling of WAVE_3_FLAGS) {
          if (sibling === name) continue;
          expect(activeAfterOptOut.has(sibling)).toBe(true);
        }
      }
    }

    for (const name of WAVE_3_DEMOTED_OPT_IN_FLAGS) {
      expect(defaultActive.has(name)).toBe(false);
      expect(new Set(flagsOn([name], flags).map((flag) => flag.name)).has(name)).toBe(true);
    }
  });
});
