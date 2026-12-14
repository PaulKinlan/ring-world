# 2026-12-14 — `feature-cost-attribution` (`#5993`, `#5376`)

- **Issue:** Closes #5993 (see #5376, #5981, #5994, #5991, #5982)
- **PR:** #6012 (`antigravity/feat-5993-feature-cost-attribution`)
- **Scope:** Strictly `tools/bench/src/attribution/**`, `"bench:attribution"` script line in `tools/bench/package.json`, and this log file. Does not change feature defaults, ratchet thresholds, `packages/core`, `apps/web`, or `pnpm-lock.yaml`.

## Architecture & Building Blocks Reused

- **`tools/bench/src/attribution/types.ts` & `profiles.ts`:**
  - Curated feature attribution profiles (`caves-lighting`, `weather`, `fauna`, `atmo-hifi`, `render-shadows`, `render-water`, `taa`) and matrix presets (`living-ring`, `graphics`), recording coupled dependencies (e.g., `caves-lighting` -> `underground-caves`; `no-atmo-hifi` fallback to `render-sky` + `render-atmosphere`) and tier support (`high` vs `low` `dropOnLowStart`).
- **`tools/bench/src/attribution/metrics.ts`, `residency.ts` & `stats.ts`:**
  - Reuses `buildInterleavedSchedule` and `summarizeSamples` from `tools/bench/src/auto-research/hillclimb.ts`, `isSoftwareAdapter` / `formatAdapter` from `tools/bench/src/compare.ts`, and `validateLedgerEntry` from `tools/bench/src/ledger/schema.ts`.
  - Preserves missing/unavailable/failed counters strictly as `null` (`missing-data`) — never coercing unknown values to `0` — and distinguishes genuine numeric `0` (e.g. `0` long frames).
  - Suppresses relative percentage changes on near-zero baseline denominators (`near-zero-denominator`).
  - Evaluates paired ON/OFF distributions against within-arm IQR overlap and repeated `A/A` control noise floors (`inconclusive` when variation dominates).
  - Detects identical settings / ineffective toggles (`ineffective-toggle`: identical effective flags or absent target pass/worker activation with zero delta) and skipped tiers (`unsupported-tier`, e.g. `caves-lighting` under `quality: 'low'`).
  - Analyzes settled `A -> B -> A` ring-switch residency sequences across worker+WASM/UA memory, JS heap estimate, GPU VRAM estimate (`mem.gpu.est`), GPU resources, and resource entries, distinguishing temporary high-water mark (`high-water-mark`), one-time warm-cache plateau (`high-water-plateau`), and repeated-visit retained leaks (`continued-growth`).
  - Converts hardware-comparable runs cleanly to v1 `PerfLedgerEntry` without altering legacy `PerfLedgerEntry` schema compatibility.
- **`tools/bench/src/attribution/probe-helpers.ts` & `collect-browser.ts`:**
  - Reuses `startPrebundledBenchServer`, `startBenchServer`, `browserLaunchOptions`, `buildRunnerUrl`, and `awaitWithTimeout` from `tools/bench/src/runner.ts` / `server.ts`.
  - Separates cold fresh-context boot transfer/parse/first-frame/LoAF from first-use stalls, steady-play percentiles/GPU passes, and in-app `instant-class-switch` `A -> B -> A` ring-switching memory snapshots (omitting/labelling GPU metrics on software adapters per `2026-12-08-rr4-real-gpu-checks`).
- **`tools/bench/src/attribution/report.ts`, `run.ts`, `cli.ts`:**
  - CLI (`pnpm --filter @arcward/tool-bench bench:attribution`) supporting single `--feature`, `--matrix`, and offline `--fixture` evaluation, emitting raw JSON + Markdown reports with recommendations, remaining uncertainty, rerun commands, and downstream links (`#5991`, `#5982`).

## Stage 1 Off-GPU Verification (`0` Chromium)

- `tools/bench/src/attribution/attribution.test.ts`: `6/6` Node unit tests passing (covering all 4 phase deltas, missing/failed/near-zero denominator guards, identical/ineffective toggle & unsupported tier detection, A/A noise inconclusive classification, `A -> B -> A` high-water vs warm-cache plateau vs continued growth, software-adapter ledger rejection + v1 ledger compatibility, matrix/CLI/`--fixture` JSON + Markdown E2E).
- CLI offline `--list` and `--help` verified with zero browsers.
- Full `pnpm check --strict --browser=none` run recorded on pushed head before requesting Part-1 audit & `[chromium-slot]` for Stage 2 live Metal 3 active + dormant + A/A + `A -> B -> A` measurements.
