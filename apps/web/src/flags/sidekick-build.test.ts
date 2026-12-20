import { describe, expect, it } from 'vitest';
import { validateFlagLifecycle } from '../skeleton/flag-lifecycle.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import sidekickBuildFlag, { SIDEKICK_BUILD_FLAG } from './sidekick-build.ts';

describe('sidekick-build flag registration (#7249)', () => {
  it('registers sidekick-build in allFlags() as an experimental opt-in flag implying sidekick', () => {
    const flags = allFlags();
    const registered = flags.find((f) => f.name === SIDEKICK_BUILD_FLAG);
    expect(registered).toBe(sidekickBuildFlag);
    expect(sidekickBuildFlag.stage).toBe('experimental');
    expect(sidekickBuildFlag.ownerIssue).toBe(7205);
    expect(sidekickBuildFlag.hub?.implies).toEqual(['sidekick']);
    expect(validateFlagLifecycle(sidekickBuildFlag)).toEqual([]);
  });

  it('stays off by default and activates only when explicitly opted in', () => {
    const flags = allFlags();
    expect(flagsOn([], flags).some((f) => f.name === SIDEKICK_BUILD_FLAG)).toBe(false);
    expect(flagsOn([SIDEKICK_BUILD_FLAG], flags).some((f) => f.name === SIDEKICK_BUILD_FLAG)).toBe(
      true,
    );
    expect(
      flagsOn([SIDEKICK_BUILD_FLAG, `no-${SIDEKICK_BUILD_FLAG}`], flags).some(
        (f) => f.name === SIDEKICK_BUILD_FLAG,
      ),
    ).toBe(false);
  });
});
