// Combined entry point for all four anti-bloat ratchets (#5445).
import { type BundleBudgetOptions, checkBundleBudget } from './bundle-budget.ts';
import { checkDeadPassesAndExports, type DeadCodeOptions } from './dead-code.ts';
import { checkDefaultFlagsCeiling, type DefaultFlagsOptions } from './default-flags-ceiling.ts';
import { checkMaxSourceLoc, type MaxLocOptions } from './max-loc.ts';

export interface RatchetOptions {
  readonly bundleBudget?: BundleBudgetOptions;
  readonly defaultFlags?: DefaultFlagsOptions;
  readonly maxLoc?: MaxLocOptions;
  readonly deadCode?: DeadCodeOptions;
}

/** Runs all four anti-bloat ratchets on the active `RepoSnapshot`. */
export function runRatchets(root: string, options: RatchetOptions = {}): string[] {
  return [
    ...checkBundleBudget(root, options.bundleBudget),
    ...checkDefaultFlagsCeiling(root, options.defaultFlags),
    ...checkMaxSourceLoc(root, options.maxLoc),
    ...checkDeadPassesAndExports(root, options.deadCode),
  ];
}
