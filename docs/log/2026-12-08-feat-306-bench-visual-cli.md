# Session log: feat #306 Part 2 (`pnpm bench --visual` CLI routing & `bench-reference-views` gpu-check)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Date:** 2026-12-08
- **Issue:** #306 (`found`, `size-S`; Part 1 merged in PR #311 and `#153` merged in PR #329)
- **Branch:** `antigravity/feat-306-bench-visual-cli`

## Problem

Issue #306 tracked four follow-up items outside `#153`'s `owns` list. Part 1 (PR #311) updated
`tools/bench/src/discover.test.ts` and `tools/bench/tsconfig.json`, leaving Part 2 undone after
`#153` landed:

1. Routing `pnpm bench --visual` to `tools/bench/visual/cli.ts` in
   `tools/bench/src/{args,cli,index}.ts`.
2. Adding the declarative real-GPU check spec `tools/bench/gpu-checks/bench-reference-views.ts`
   for `pnpm bench --gpu-check bench-reference-views` (`docs/tasks/bench-reference-views.md`,
   "Needs a real GPU").

## Changes

1. **`tools/bench/src/args.ts`:**
   - Added `visual: boolean` and `visualArgs: string[]` to `BenchCliArgs` and documented
     `pnpm bench --visual [visual-options]` in `USAGE`.
   - When `--visual` is present (excluding values passed to `--chrome-arg`), `parseBenchArgs`
     collects all remaining flags into `visualArgs` so visual CLI options (`--hardware`,
     `--software`, `--update`, `--shots`, `--out`, `--threshold`, `--max-diff`, `--settle-ms`,
     `--help`) pass cleanly through `pnpm bench --visual ...`.
   - Rejects combining `--visual` with `--gpu-check` with an explicit error.
2. **`tools/bench/src/cli.ts` & `tools/bench/src/index.ts`:**
   - Wired `if (args.visual)` in `cli.ts` to call `runVisualCli(args.visualArgs)` and propagate
     any non-zero exit code via `process.exitCode`.
   - Re-exported `parseVisualArgs`, `runVisualCli`, `VisualCliArgs`, `discoverReferenceScenes`,
     `runVisualSuite`, `VisualMode`, `VisualRunOptions`, and `VisualSuiteResult` from
     `tools/bench/src/index.ts`.
3. **`tools/bench/gpu-checks/bench-reference-views.ts`:**
   - Added the declarative `GpuCheckSpec` for `taskId: 'bench-reference-views'`, dynamically
     discovering all `tools/bench/scenes/ref-*.ts` scenes via `discoverReferenceScenes()` (no
     hand-edited scene list) and capturing full-resolution `1920x1080` `high`-quality
     screenshots (`settleMs: 3000`).
4. **Tests (`tools/bench/src/{args,discover,index}.test.ts`):**
   - Added unit tests covering `--visual` flag forwarding, `--visual --help`, `--chrome-arg --visual`,
     `--visual` + `--gpu-check` rejection, `bench-reference-views` discovery/loading/checklist,
     and `@arcward/tool-bench` visual helper re-exports.
   - Left `tools/bench/visual/**` and `tools/bench/gpu-checks/render-atmosphere-hifi.ts`
     untouched.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/tool-bench typecheck` & `lint` (43 files): 0 errors, 0 warnings.
- `pnpm bench --help`, `pnpm bench --visual --help`, and `pnpm bench --list`: all exited 0
  (`bench-reference-views` listed under GPU checks).
- `pnpm bench --visual --shots ref-first-light`: captured and verified `ref-first-light` end-to-end
  and wrote `.logs/bench/visual/index.html`.
- `TURBO_SCM_BASE=origin/main pnpm check`: passed all affected tasks (`@arcward/tool-bench` 6/6
  test files / 27/27 tests, incl. all 4 visual reference baseline checks).
