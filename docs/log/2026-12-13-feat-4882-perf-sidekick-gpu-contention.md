# Work Log: Sidekick On-Device AI & Per-Plan Capture GPU Contention Harness (`#4882`)

- **Date:** 2026-12-13
- **Issue:** `#4882` (`docs/tasks/perf-sidekick-gpu-contention.md`)
- **Design:** `docs/design/39-ai-sidekicks.md` (§8)
- **Branch:** `antigravity/feat-4882-perf-sidekick-gpu-contention`

## Summary

Implemented the paired GPU contention harness and recorded verified Apple Silicon Metal 3 measurements in `docs/perf/sidekick-gpu-contention.md`:

- `tools/bench/src/sidekick/stats.ts`: Window-aligned frame interval slicer (`extractWindowAlignedSamples`), `> 20.0 ms` missed-VSync drop rate calculator (`summarizeIntervalStats`), paired baseline-vs-active evaluator (`evaluateContentionPair`) refusing software GPU adapters, mismatched scene/tier pairs, zero completed plans, missing capture WebP bytes, or unavailable Prompt API models when `requireModel` is set, explicit `null` preservation for unavailable GPU timestamp counters, `recommendSidekickDefaults`, and `formatSidekickContentionMarkdown`.
- `tools/bench/src/sidekick/run.ts`: Live Chromium + `startBenchServer` contention runner driving fixed `/r/amber-hollow?class=great&t=0.5&flags=sidekick,...` camera poses across Laptop (`1280x720`, `low`, `256 px` capture) and Hero (`2560x1440`, `high`, `256/512 px` capture) while alternating idle vs active WebGPU capture + Prompt API (`LanguageModel`) bursts.
- `tools/bench/src/sidekick/sidekick.test.ts`: Pure Node test suite (`5/5` tests passing).
- `docs/perf/sidekick-gpu-contention.md`: Measured Metal 3 (`chromium 159.0.8154.6`, `apple · metal-3`, `timestamp-query: available`) results + recommended defaults (`no defaults modified`).

## Measured Apple Metal 3 Capture Results (`capture-only`)

- **Laptop (`1280x720`, `low`, `256 px`):** `idle 16.665 / 16.67 ms` vs `active 16.665 / 16.67 ms` (`+0 / +0 ms`, `0.0%` drops `> 20 ms`), `gpu.frame` `5.189 / 6.064 ms` (`<= 8.0 ms` budget), capture `5.972 ms / 11,296 B`.
- **Hero (`2560x1440`, `high`, `256 px`):** `idle 16.665 / 16.67 ms` vs `active 16.665 / 16.67 ms` (`0.0%` drops `> 20 ms`), `gpu.frame` `6.206 / 6.206 ms`, capture `5.831 ms / 11,271 B`.
- **Hero (`2560x1440`, `high`, `512 px`):** `idle 16.665 / 16.67 ms` vs `active 16.665 / 16.67 ms` (`0.0%` drops `> 20 ms`), `gpu.frame` `6.049 / 6.049 ms` (`<= 12.0 ms` budget), capture `15.456 ms / 29,914 B`.
- **Pending (`needs-gpu-check`):** On-device Prompt API (`LanguageModel`) reported `unavailable` in Chromium 159 Chrome for Testing; live Nano inference contention and mid-PC Windows/Linux GPU capture remain pending.

## Verification

- `node tools/bench/src/sidekick/run.ts --tier=all --allow-no-model --out=docs/perf/sidekick-gpu-contention.md`: PASS on `apple · metal-3`.
- `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`: exact-head run recorded on PR.
