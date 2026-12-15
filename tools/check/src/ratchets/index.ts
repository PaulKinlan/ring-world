// Combined entry point for the anti-bloat ratchets (#5445).
import { type BundleBudgetOptions, checkBundleBudget } from './bundle-budget.ts';
import { checkDeadPassesAndExports, type DeadCodeOptions } from './dead-code.ts';
import { checkDefaultFlagsCeiling, type DefaultFlagsOptions } from './default-flags-ceiling.ts';
import { checkDependencyBudget } from './dependency-budget.ts';
import { checkMaxSourceLoc, type MaxLocOptions } from './max-loc.ts';

export interface RatchetOptions {
  /** Skip `checkBundleBudget` (used by Phase 1 `pnpm check` before Phase 2a `@arcward/web:build`, #5477). */
  readonly skipBundleBudget?: boolean;
  readonly bundleBudget?: BundleBudgetOptions;
  readonly defaultFlags?: DefaultFlagsOptions;
  readonly maxLoc?: MaxLocOptions;
  readonly deadCode?: DeadCodeOptions;
}

/** Runs the anti-bloat ratchets on the active `RepoSnapshot`. */
export function runRatchets(root: string, options: RatchetOptions = {}): string[] {
  return [
    ...(options.skipBundleBudget ? [] : checkBundleBudget(root, options.bundleBudget)),
    ...checkDependencyBudget(root),
    ...checkDefaultFlagsCeiling(root, options.defaultFlags),
    ...checkMaxSourceLoc(root, options.maxLoc),
    ...checkDeadPassesAndExports(root, options.deadCode),
  ];
}
