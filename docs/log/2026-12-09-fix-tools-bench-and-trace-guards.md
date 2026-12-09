# 2026-12-09 — Harden `tools/bench/` & `tools/trace/` CLI, Comparison, Flash & Stream Guards

- **Agent:** `render-taa` (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-tools-bench-and-trace-guards` (`Refs #1644`)
- **Scope:** Defensive CLI/URL/adapter/histogram/flash/stream guards and unit regression tests in `tools/bench/src/` and `tools/trace/src/` (`0` edits to `index.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/`, `0` `innerHTML`, `0` raw `performance.now()` in `*.test.ts`).

## What was done

1. **`tools/trace/src/`:**
   - `args.ts`: rejected empty/whitespace `--scene`, `--base`, `--chrome`, `--out`, and positional target arguments with `ArgError`; validated `--base` protocol (`http:` / `https:`) before building URLs.
   - `presets.ts` (`withCategories`): guarded nullish `base` arrays and trimmed `-<category>` tokens (`- a`).
   - `record.ts`: guarded invalid `Date` in `traceFileName` (`stamp`), rejected empty/invalid stream handles and nullish `IO.read` responses in `readStream`, and sanitized negative/non-finite `bytes`/`recordedS`/`categories` in `howToOpen`.
   - Tests (`args.test.ts`, `presets.test.ts`, `record.test.ts`): exercised blank args, invalid `--base`, invalid `Date`, trimmed `- a`, empty stream handles, and non-finite `howToOpen`.

2. **`tools/bench/src/`:**
   - `args.ts`: rejected blank values on non-dash value flags and blank scene names.
   - `compare.ts`: guarded nullish `adapter` in `isSoftwareAdapter` / `formatAdapter`, guarded non-array `scenes` / nullish scene objects and switched `compareReports` metric lookups to `Object.hasOwn` (eliminating prototype-key collisions), and guarded non-finite numbers in `fmtMs` / `fmtDelta` and `formatTable`.
   - `summary.ts` (`buildBenchSummary`, `formatDeltaHighlights`): guarded non-array/nullish `scenes` / `deltas` and replaced `metrics[metric]` truthiness check with `Object.hasOwn(metrics, metric)` so keys like `toString` work cleanly.
   - `flash.ts` (`summarizeRgbaFrameGrid`, `analyzeFlashSequence`, `analyzeRgbaFlashFrames`): guarded nullish frames/data buffers and capped grid dimensions (`MAX_FLASH_GRID_DIM = 256`) to prevent accidental OOM allocations.
   - `cli.ts` (`readBaselineBeforeSave`): wrapped `JSON.parse` to include the failing file path on corrupt baseline JSON.
   - `runner.ts`: filtered non-finite/`<= 0` `durationS` in `buildRunnerUrl` and guarded `report`/`result` & `.errors` arrays in `assertHealthySceneReport` / `validateShotReady`.
   - Tests (`args.test.ts`, `compare.test.ts`, `flash.test.ts`, `summary.test.ts`, `runner.test.ts`): added coverage for every guarded path.

## Checks

- `pnpm exec biome check --write tools/bench/src tools/trace/src`: PASS (`31` files)
- `pnpm --filter @arcward/tool-bench typecheck` & `pnpm --filter @arcward/tool-trace typecheck`: PASS
- `pnpm --filter @arcward/tool-bench exec vitest run src/`: PASS (`9/9` files, `46/46` tests; off-GPU scoped, `visual/visual.test.ts` excluded to avoid Metal 3 contention)
- `pnpm --filter @arcward/tool-trace test`: PASS (`4/4` files, `27/27` tests, SwiftShader headless trace)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
