import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';

const WAVE_3_FLAGS = [
  'audio-stings',
  'field-journal',
  'ring-thermals',
  'ui-adaptive-scrim',
  'ui-survey-callouts',
] as const;

describe('flag graduation wave 3: core exploration, comfort & audio stings defaults', () => {
  it('marks all 5 Wave 3 flags defaultEnabled: true with configure() undefined and keeps SKELETON_DEFAULT_FLAGS slim', () => {
    const byName = new Map(allFlags().map((flag) => [flag.name, flag]));

    for (const name of WAVE_3_FLAGS) {
      const flag = byName.get(name);
      expect(flag, `${name} must be registered by allFlags()`).toBeDefined();
      expect(flag?.defaultEnabled, `${name} should be defaultEnabled: true`).toBe(true);
      expect(flag?.configure, `${name} should stay apply()-only`).toBeUndefined();
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);
    }
  });

  it('activates all 5 flags on bare boot and supports independent no-<name> and -<name> opt-outs', () => {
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
  });
});
