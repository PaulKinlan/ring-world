// Feature-flag lifecycle governance metadata and validation (#5455, Wave D #5422).
// Lives in `src/skeleton/` rather than `src/flags/` so `src/flags/*.ts` stays 100%
// `export default FeatureFlag` modules for Vite/Rolldown globs (`flags.ts`, `clean-view-coverage`).
import type { FeatureFlag } from './flags.ts';

/** Canonical governance lifecycle stages for registered page feature flags. */
export const FLAG_LIFECYCLE_STAGES = ['experimental', 'opt-in', 'core', 'deprecated'] as const;

export type FlagLifecycleStage = (typeof FLAG_LIFECYCLE_STAGES)[number];

/** Explicit lifecycle metadata carried on a {@link FeatureFlag}. */
export interface FlagLifecycleMeta {
  readonly stage: FlagLifecycleStage;
  readonly ownerIssue?: number;
  /** ISO calendar date (`YYYY-MM-DD`) by which the flag should graduate, move to opt-in, or be deleted. */
  readonly reviewBy?: string;
}

export type FlagLifecycleInput = Pick<
  FeatureFlag,
  'name' | 'defaults' | 'defaultEnabled' | 'stage' | 'ownerIssue' | 'reviewBy'
>;

const STAGE_SET: ReadonlySet<string> = new Set(FLAG_LIFECYCLE_STAGES);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Type guard for canonical {@link FlagLifecycleStage} values. */
export function isFlagLifecycleStage(value: unknown): value is FlagLifecycleStage {
  return typeof value === 'string' && STAGE_SET.has(value);
}

/** Checks that `value` is a valid ISO calendar date string (`YYYY-MM-DD`). */
export function isValidFlagReviewDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/** Validates lifecycle metadata invariants on a flag definition, returning diagnostic strings. */
export function validateFlagLifecycle(flag: FlagLifecycleInput): string[] {
  if (!flag || typeof flag !== 'object') {
    return ['flag: expected an object'];
  }
  const label = typeof flag.name === 'string' && flag.name.length > 0 ? flag.name : '<unnamed>';
  const errors: string[] = [];

  if (!isFlagLifecycleStage(flag.stage)) {
    errors.push(
      `flag "${label}": invalid lifecycle stage "${String(flag.stage)}" (expected experimental | opt-in | core | deprecated)`,
    );
  }

  const needsOwner = flag.stage === 'experimental' || flag.stage === 'deprecated';
  const hasValidOwner =
    typeof flag.ownerIssue === 'number' &&
    Number.isSafeInteger(flag.ownerIssue) &&
    flag.ownerIssue > 0;

  if (needsOwner && !hasValidOwner) {
    errors.push(`flag "${label}": "${flag.stage}" stage requires a positive integer ownerIssue`);
  } else if (flag.ownerIssue !== undefined && !hasValidOwner) {
    errors.push(
      `flag "${label}": invalid ownerIssue "${String(flag.ownerIssue)}" (expected a positive integer)`,
    );
  }

  const isDefaultOn = flag.defaultEnabled === true || flag.defaults !== undefined;
  if (needsOwner && isDefaultOn) {
    errors.push(
      `flag "${label}": "${flag.stage}" flags must not be default-on (remove defaults / defaultEnabled)`,
    );
  }

  if (flag.reviewBy !== undefined && !isValidFlagReviewDate(flag.reviewBy)) {
    errors.push(
      `flag "${label}": invalid reviewBy "${String(flag.reviewBy)}" (expected valid YYYY-MM-DD date)`,
    );
  }

  return errors;
}

/** Infers the fallback lifecycle stage for a legacy unannotated flag from its default state. */
export function inferLegacyStage(
  flag: Pick<FeatureFlag, 'defaults' | 'defaultEnabled'>,
): FlagLifecycleStage {
  if (
    flag &&
    typeof flag === 'object' &&
    (flag.defaultEnabled === true || flag.defaults !== undefined)
  ) {
    return 'core';
  }
  return 'opt-in';
}
