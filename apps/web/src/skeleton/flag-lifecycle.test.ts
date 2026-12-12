import { describe, expect, it } from 'vitest';
import {
  FLAG_LIFECYCLE_STAGES,
  type FlagLifecycleInput,
  type FlagLifecycleMeta,
  inferLegacyStage,
  isFlagLifecycleStage,
  isValidFlagReviewDate,
  validateFlagLifecycle,
} from './flag-lifecycle.ts';
import { allFlags } from './flags.ts';

describe('skeleton/flag-lifecycle (#5455)', () => {
  it('keeps apps/web/src/flags/ strictly FeatureFlag-only for allFlags() and FlagLifecycleMeta typing', () => {
    const flags = allFlags();
    expect(flags.length).toBeGreaterThan(100);
    expect(flags.some((f) => f.name === 'flag-lifecycle' || f.name === 'lifecycle')).toBe(false);
    const sampleMeta: FlagLifecycleMeta = {
      stage: 'experimental',
      ownerIssue: 5455,
      reviewBy: '2026-12-31',
    };
    const sampleInput: FlagLifecycleInput = { name: 'typed', ...sampleMeta };
    expect(validateFlagLifecycle(sampleInput)).toEqual([]);
  });

  it('accepts valid experimental, opt-in, core, and deprecated flag definitions', () => {
    expect(FLAG_LIFECYCLE_STAGES).toEqual(['experimental', 'opt-in', 'core', 'deprecated']);
    expect(
      validateFlagLifecycle({
        name: 'exp-flag',
        stage: 'experimental',
        ownerIssue: 5455,
        reviewBy: '2026-12-31',
      }),
    ).toEqual([]);
    expect(validateFlagLifecycle({ name: 'opt-flag', stage: 'opt-in' })).toEqual([]);
    expect(
      validateFlagLifecycle({
        name: 'core-flag',
        stage: 'core',
        defaultEnabled: true,
      }),
    ).toEqual([]);
    expect(
      validateFlagLifecycle({
        name: 'core-group-flag',
        stage: 'core',
        defaults: { group: 'core', order: 1 },
      }),
    ).toEqual([]);
    expect(
      validateFlagLifecycle({
        name: 'old-flag',
        stage: 'deprecated',
        ownerIssue: 1234,
        reviewBy: '2024-02-29',
      }),
    ).toEqual([]);
  });

  it('rejects invalid stages, missing/invalid ownerIssue, default-on experimental/deprecated flags, and bad dates', () => {
    expect(isFlagLifecycleStage('core')).toBe(true);
    expect(isFlagLifecycleStage('legacy')).toBe(false);

    expect(
      validateFlagLifecycle({
        name: 'bad-stage',
        stage: 'canary' as never,
      })[0],
    ).toContain('invalid lifecycle stage');

    expect(
      validateFlagLifecycle({
        name: 'exp-no-owner',
        stage: 'experimental',
      })[0],
    ).toContain('ownerIssue');

    expect(
      validateFlagLifecycle({
        name: 'dep-bad-owner',
        stage: 'deprecated',
        ownerIssue: -1,
      })[0],
    ).toContain('ownerIssue');

    expect(
      validateFlagLifecycle({
        name: 'dep-default-enabled',
        stage: 'deprecated',
        ownerIssue: 100,
        defaultEnabled: true,
      })[0],
    ).toContain('must not be default-on');

    expect(
      validateFlagLifecycle({
        name: 'exp-defaults-group',
        stage: 'experimental',
        ownerIssue: 100,
        defaults: { group: 'scenery', order: 99 },
      })[0],
    ).toContain('must not be default-on');

    expect(isValidFlagReviewDate('2026-99-99')).toBe(false);
    expect(isValidFlagReviewDate('2026-02-29')).toBe(false);
    expect(isValidFlagReviewDate('2026-12-31')).toBe(true);
    expect(
      validateFlagLifecycle({
        name: 'bad-date',
        stage: 'opt-in',
        reviewBy: '2026-99-99',
      })[0],
    ).toContain('invalid reviewBy');
  });

  it('infers core vs opt-in legacy lifecycle stage accurately', () => {
    expect(inferLegacyStage({ defaultEnabled: true })).toBe('core');
    expect(inferLegacyStage({ defaults: { group: 'core', order: 1 } })).toBe('core');
    expect(inferLegacyStage({})).toBe('opt-in');
  });
});
