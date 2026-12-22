// Runs every repository check. Exit code 1 on any problem. Used by `pnpm check` and CI.
import { resolve } from 'node:path';
import { checkBinaryEvidence } from './binary-evidence.ts';
import { checkCommentHygiene } from './comment-hygiene.ts';
import { checkCompatWgsl } from './compat-wgsl.ts';
import { checkContentManifest } from './content-manifest.ts';
import { checkDecisions } from './decisions.ts';
import { checkDeterminism } from './determinism.ts';
import { checkExports } from './exports.ts';
import { checkFlagLifecycle } from './flag-lifecycle.ts';
import { checkHudZLadder } from './hud-z-ladder.ts';
import { checkImports } from './imports.ts';
import { checkIpHygiene } from './ip-hygiene.ts';
import { checkLayers } from './layers.ts';
import { checkLockfile } from './lockfile.ts';
import { checkModels } from './models.ts';
import { checkNoAwUiHidden } from './no-aw-ui-hidden.ts';
import { checkNoInnerHtml } from './no-innerhtml.ts';
import { checkNoModelNames } from './no-model-names.ts';
import { checkTestPerfNow } from './perf-now.ts';
import { checkPrQualityGuards } from './pr-quality-guards.ts';
import { runRatchets } from './ratchets/index.ts';
import { checkSharedBrowserSync } from './shared-browser.ts';
import { withRepoSnapshot } from './snapshot.ts';
import { checkSoftwareTimingLimits } from './software-timing-limits.ts';
import { readTasks } from './tasks.ts';
import { checkTestHygiene } from './test-hygiene.ts';
import { checkUiHygiene } from './ui-hygiene.ts';
import { checkWasmBounds } from './wasm-bounds.ts';
import { checkWasmBudget } from './wasm-budget.ts';
import { checkWgsl } from './wgsl.ts';
import { readWorkspace } from './workspace.ts';

export function runAll(
  root: string,
  options: { readonly skipBundleBudget?: boolean } = {},
): string[] {
  return withRepoSnapshot(root, () => {
    const pkgs = readWorkspace(root);
    return [
      ...checkLayers(pkgs),
      ...checkImports(root, pkgs),
      ...checkDeterminism(root),
      ...readTasks(root).errors,
      ...checkWgsl(root),
      ...checkCompatWgsl(root),
      ...checkLockfile(root),
      ...checkDecisions(root),
      ...checkModels(root),
      ...checkTestPerfNow(root),
      ...checkExports(root),
      ...checkWasmBudget(root),
      ...checkWasmBounds(root),
      ...checkNoInnerHtml(root),
      ...checkNoAwUiHidden(root),
      ...checkUiHygiene(root),
      ...checkHudZLadder(root),
      ...checkIpHygiene(root),
      ...checkContentManifest(root),
      ...checkTestHygiene(root),
      ...checkCommentHygiene(root),
      ...checkSoftwareTimingLimits(root),
      ...checkPrQualityGuards(root),
      ...checkFlagLifecycle(root),
      ...checkSharedBrowserSync(root),
      ...checkNoModelNames(root),
      ...checkBinaryEvidence(root),
      ...runRatchets(root, { skipBundleBudget: options.skipBundleBudget === true }),
    ];
  });
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '../../..');
  const skipBundleBudget = process.argv.includes('--skip-bundle-budget');
  const errors = runAll(root, { skipBundleBudget });
  if (errors.length) {
    console.error(`repo checks failed (${errors.length}):`);
    for (const e of errors) console.error(`  ${e}`);
    process.exit(1);
  }
  console.log(
    'repo checks passed: layers, imports, determinism, task files, wgsl, compat-wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, wasm-bounds, no-innerhtml, no-aw-ui-hidden, ui-hygiene, hud-z-ladder, ip-hygiene, content-manifest, test-hygiene, comment-hygiene, software-timing-limits, pr-quality-guards, flag-lifecycle, shared-browser-sync, no-model-names, binary-evidence, ratchets',
  );
}
