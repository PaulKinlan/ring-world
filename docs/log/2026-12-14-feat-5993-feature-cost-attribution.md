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

## Stage 2 Live Apple Metal 3 Verification

- **Command (on `103470804` + prebundled residency `collect-browser.ts` update):**
  `pnpm --filter @arcward/tool-bench bench:attribution --feature caves-lighting --quality high --duration 4 --pairs 2 --order abba --residency-cycles 2 --host-class "apple-m3-pro-darwin-arm64" --out .logs/bench/attribution-caves-lighting.json --md .logs/bench/attribution-caves-lighting.md` (exited `0`).
- **Environment:** `apple · metal-3`, `software=false`, `timestamps=true`, `Chrome 159.0.8154.6`, `darwin-arm64`, `1280x720@1x`, `duration=4s`.
- **Active Case (`great-noon-walk`, `high`, `4` runs `off -> on -> on -> off`, `0` failed, `status=measured`, coupled dependency `underground-caves`):**
  - `coldBoot.transferredJsBytes`: `5.26 MiB` -> `5.29 MiB` (`+39.3 KiB +/-494 B`, `+0.7%`, `cost-increase`).
  - `coldBoot.totalTransferredBytes`: `5.41 MiB` -> `5.44 MiB` (`+39.1 KiB +/-334 B`, `+0.7%`, `cost-increase`).
  - `coldBoot.firstFrameMs`: `112.288 ms` -> `83.045 ms` (`-29.243 ms +/-29.427 ms`, `-26.0%`, `inconclusive`); `parseCompileMs`: `30.530` -> `33.148 ms` (`+2.618 ms +/-4.185 ms`, `inconclusive`); `firstMovementMs` & `workerReadinessMs`: `n/a (n=0)` (`missing-data`); `coldLoafMaxMs`: `165.383` -> `73.260 ms` (`-92.123 ms +/-68.158 ms`, `cost-decrease`).
  - `steadyPlay.frameTimeP50Ms`: `17.236 ms` -> `17.231 ms` (`-0.005 ms +/-0.005 ms`, `+0.0%`, `neutral`); `frameTimeP95Ms`: `17.866 ms` -> `17.856 ms` (`-0.010 ms +/-0.010 ms`, `-0.1%`, `neutral`).
  - `steadyPlay.renderEncodeP50Ms`: `1.408` -> `1.422 ms` (`+0.014 ms +/-0.069 ms`, `inconclusive`); `gpuSumP50Ms`: `5.957` -> `5.821 ms` (`-0.136 ms +/-0.830 ms`, `-2.3%`, `inconclusive`); `gpuSumP95Ms`: `8.592` -> `8.427 ms` (`-0.165 ms +/-0.228 ms`, `-1.9%`, `inconclusive`); `targetPassP50Ms` / `targetPassP95Ms`: `n/a` (`missing-data`, coalesced pass).
- **Dormant Control (`orbital-sunset-pan`, `high`, `2` runs `off -> on`, `0` failed, `status=measured`):**
  - `steadyPlay.frameTimeP50Ms`: `17.229 ms` -> `17.232 ms` (`+0.003 ms +/-0.005 ms`, `neutral`); `frameTimeP95Ms`: `17.853 ms` -> `17.858 ms` (`+0.005 ms +/-0.010 ms`, `neutral`); `totalTransferredBytes`: `5.41 MiB` -> `5.44 MiB` (`+38.8 KiB`, `+0.7%`, `cost-increase`); `gpuSumP50Ms`: `7.132` -> `3.939 ms`.
- **A/A Noise Control (`great-noon-walk`, `4` runs, `0` failed):**
  - `coldBoot.firstFrameMs` noise floor `29.427 ms`; `steadyPlay.frameTimeP50Ms` `0.005 ms`; `steadyPlay.frameTimeP95Ms` `0.010 ms`.
- **Residency `A -> B -> A` (`2` cycles, `/r/amber-hollow?class=great&t=0.5` <-> `/r/cobalt-tide?class=small&t=0.5`, `overall=continued-growth`):**
  - `Worker + WASM / UA Memory` (`ua-memory`): `A0=282.80 MiB`, `Peak B=292.00 MiB`, `Final A=312.59 MiB`, `highWaterDelta=+9.20 MiB`, `retainedGrowth=+29.79 MiB (+10.5%)` (`continued-growth`, step deltas `12534873 -> 18701751`).
  - `JS Heap Used (estimate)`: `A0=53.67 MiB`, `Peak B=84.72 MiB`, `Final A=88.56 MiB`, `highWaterDelta=+31.05 MiB`, `retainedGrowth=+34.89 MiB (+65.0%)` (`continued-growth`).
  - `GPU VRAM` & `GPU Resource Count`: `n/a` (`missing-data`); `Network/Page Resource Entries`: `250 -> 250` (`flat`).
- **Recommendation:** `optimize-or-guard` (flags retained `A -> B -> A` memory growth for `#5982`/`#5991` follow-up while steady frame/GPU cost on `great-noon-walk` stays neutral within noise).
