# 2026-12-08 — Real-GPU compact JSON summary & `--compare` support (#286)

- **Agent:** Antigravity `gemini-pro-next` (`player-controller`)
- **Branch:** `antigravity/feat-286-bench-json-compare` (off `origin/main` `5d263ef`)
- **Issue:** `Closes #286`

## What I did

Extended `tools/bench/src/**` (zero breaking changes to `BenchRunReport` and zero edits to
individual `tools/bench/gpu-checks/*.ts` or `tools/bench/scenes/*.ts` files, keeping complete
separation from open render PRs):

- **[tools/bench/src/summary.ts](../../tools/bench/src/summary.ts):**
  - `formatResolution()` & `DEFAULT_BENCH_RESOLUTION` (`'1920x1080'`).
  - `buildBenchSummary()` producing `{ v: 1, commit, adapter, isSoftwareAdapter, resolution, timestamp, taskId?, timestamps, scenes: { [scene]: { [metric]: { group, count, p50, p95, p99, max, budget } } } }` with deterministic sorted keys, `budget: null` when unbudgeted, skipping empty/non-finite histograms, and omitting `gpu.*` histograms for software adapters per decision `2026-12-08-rr4-real-gpu-checks`.
  - `isBenchJsonSummary()` & `normalizeBaselineReport()` accepting either full `BenchRunReport` (`scenes: SceneReport[]`) or compact `BenchJsonSummary` (including minimal hand-authored baselines omitting `group`, `count`, or `isSoftwareAdapter`), inferring software adapters conservatively (`raw.isSoftwareAdapter === true || isSoftwareAdapter(adapter)`), skipping non-finite metric entries, and throwing a descriptive `Error` on invalid inputs.
  - `formatDeltaHighlights()` formatting concise p95 delta lines (regressions first, then largest absolute percentage shift).
- **[tools/bench/src/compare.ts](../../tools/bench/src/compare.ts):**
  - Allowed `compareReports()` to fall back across `threads`/`passes` (deduplicated per scene via `seenMetrics`) so minimal hand-authored JSON summaries omitting `group` match cleanly.
  - Extended `formatGpuCheckMarkdown()` with optional `summaryFile` metadata line and optional `comparison` `Delta (p50 / p95)` column showing `PASS`, `OVER`, `**REGRESSION**` (flagged for regressions `> thresholdPct%` even when `p95 <= budget`), or `skipped (software baseline)` without altering existing output when omitted.
- **[tools/bench/src/runner.ts](../../tools/bench/src/runner.ts):**
  - Updated `runGpuCheck()` (both declarative spec checks and standalone metadata scripts) to emit the companion `docs/log/gpu/YYYY-MM-DD-<task-id>.json` beside `docs/log/gpu/YYYY-MM-DD-<task-id>.md` and return `jsonFile`, `summary`, and optional `comparison` when `opts.baseline` is passed.
- **[tools/bench/src/args.ts](../../tools/bench/src/args.ts) & [tools/bench/src/cli.ts](../../tools/bench/src/cli.ts):**
  - Added `--summary-json <file>` flag (supported in both scene-runner and `--gpu-check` modes, deduplicating resolved write targets).
  - Updated `readBaselineBeforeSave()` to validate & normalise parsed JSON via `normalizeBaselineReport()`.
  - Wired `--compare`, `--fail-on-regression`, `--out` / `--summary-json`, and `--json` into `--gpu-check` mode, reading the baseline **before** running so comparing against same-day `docs/log/gpu/YYYY-MM-DD-<task-id>.json` compares against the prior run before overwriting it, printing p95 highlights (or explaining when a standalone script emitted no structured scene histograms), and setting exit code `2` when `--fail-on-regression` trips.
- **[tools/bench/src/types.ts](../../tools/bench/src/types.ts) & [tools/bench/src/index.ts](../../tools/bench/src/index.ts):**
  - Additive public exports for `BenchJsonSummary`, `CompactMetricSummary`, and the `summary.ts` helpers.
- **[tools/bench/src/summary.test.ts](../../tools/bench/src/summary.test.ts):**
  - 5 unit tests covering resolution formatting, compact summary layout & software GPU omission, minimal hand-authored baseline interop & under-budget `> 10%` regression flagging (`+41.7%` under `1.5 ms` budget), software adapter inference & malformed baseline rejection, `readBaselineBeforeSave()` disk round-trip, and `--summary-json` CLI arg parsing.

## Verification

- `pnpm exec biome check` (`8` files in `tools/bench/src/`) — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/tool-bench typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/args.test.ts src/compare.test.ts src/discover.test.ts src/index.test.ts src/runner.test.ts src/summary.test.ts` — PASS (`6/6` files, `25/25` tests).
- `0` Mac GPU touched; `packages/core`, `tools/bench/gpu-checks/*`, and `tools/bench/scenes/*` untouched.
