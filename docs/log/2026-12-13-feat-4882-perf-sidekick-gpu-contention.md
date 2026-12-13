# Work Log: Sidekick On-Device AI & Per-Plan Capture GPU Contention Harness (`#4882`)

- **Date:** 2026-12-13
- **Issue:** `#4882` (`docs/tasks/perf-sidekick-gpu-contention.md`)
- **Design:** `docs/design/39-ai-sidekicks.md` (§8)
- **Branch:** `antigravity/feat-4882-perf-sidekick-gpu-contention`

## Summary

Implemented the paired GPU contention harness and unit-tested analytics under `tools/bench/src/sidekick/`:

- `tools/bench/src/sidekick/stats.ts`: Window-aligned frame interval slicer (`extractWindowAlignedSamples`), `> 16.6 ms` stall rate calculator (`summarizeIntervalStats`), paired baseline-vs-active evaluator (`evaluateContentionPair`) refusing software GPU adapters, mismatched scene/tier pairs, zero completed plans, missing capture WebP bytes, or unavailable Prompt API models when `requireModel` is enabled, explicit `null` handling for unavailable GPU timestamp counters, default recommendations (`recommendSidekickDefaults`), and Markdown report formatter (`formatSidekickContentionMarkdown`).
- `tools/bench/src/sidekick/run.ts`: Live Chromium + `startBenchServer` contention runner driving fixed ring poses across Laptop (`low`, `1280x720`, `256 px` capture) and Hero (`high`, `2560x1440`, `256/512 px` capture) arms while alternating idle vs real WebGPU capture & Prompt API (`LanguageModel`) bursts.
- `tools/bench/src/sidekick/sidekick.test.ts`: Unit test suite covering percentile/window math, unavailable counters, refusal guards, recommendations, and Markdown output.
- `docs/perf/sidekick-gpu-contention.md`: Contention measurement report & recommended defaults (`no defaults modified`).

## Verification

- Part-1 off-GPU checks (`pnpm check --strict --browser=none`) and `sidekick.test.ts` run on branch before requesting `[chromium-slot]` for live Apple Metal 3 measurements.
