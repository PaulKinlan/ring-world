import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import flag, { SYSTEM_SPACE_FLAG } from './system-space.ts';

describe('system-space feature flag entry', () => {
  it('registers uniquely in allFlags and stays strictly dormant unless requested', () => {
    const flags = allFlags();
    const matches = flags.filter((f) => f.name === SYSTEM_SPACE_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe(flag);
    expect(flagsOn([], flags).some((f) => f.name === SYSTEM_SPACE_FLAG)).toBe(false);
    expect(flagsOn([SYSTEM_SPACE_FLAG], flags).some((f) => f.name === SYSTEM_SPACE_FLAG)).toBe(
      true,
    );
  });

  it('safely tears down before dynamic import resolves', () => {
    const cleanup = flag.apply?.({
      spec: undefined,
    } as unknown as Parameters<NonNullable<typeof flag.apply>>[0]);
    expect(cleanup).toBeUndefined();
  });
});
