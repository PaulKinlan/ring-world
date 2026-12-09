---
id: perf-metal3-gpu-scoreboard-and-timer-fix
title: "Automated Apple Metal 3 / WebGPU per-pass GPU scoreboard & PostPass autoExposure=false timestamp fix (#5060)"
milestone: M1.5
wave: 25
package: tools/bench
owns:
  - tools/bench/src/scoreboard*
  - tools/bench/src/cli.ts
  - tools/bench/src/index.ts
  - packages/render/src/post/pass.ts
  - packages/render/src/post/pass.test.ts
depends_on:
  - bench-harness
  - render-core
  - render-post
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 34-rendering-pipeline.md
---

## Goal

Close two high-leverage GPU observability & optimization feedback gaps discovered during Apple Metal 3 pass profiling (`#5060`):
1. **Fix `PostPass` `autoExposure: false` TBDR timestamp-overlap issue** in `packages/render/src/post/pass.ts`: when `autoExposure === false` and bloom is inactive, `PostPass` skips its compute pass and runs only `tonemap` render pass, which on Apple Metal 3 lets `GpuTimer` timestamp queries overlap/coalesce awkwardly with adjacent passes or drop isolated `post.exposure` accounting unless pass/resource dependencies or explicit pass boundaries are tracked cleanly. Investigate exact Metal 3 ABBA behavior, fix `PostPass` timing/barrier hygiene cleanly without adding unnecessary GPU bubbles when `autoExposure: true`, and add Node/Metal unit tests covering both `autoExposure: true` and `false`.
2. **Add an automated WebGPU / Apple Metal 3 per-pass GPU Scoreboard** to `tools/bench` (`pnpm bench scoreboard` / `--scoreboard`) that collects all `gpu.<pass>` histograms (`p50`, `p95`, `max`, share `%` of total GPU ms, budget status against `FRAME_BUDGET_MS` from `@arcward/core`) on real hardware across canonical `1080p` and `1440p` reference scenes and prints deterministic JSON + Markdown ranking tables to highlight top optimization targets in one command.

## Consumes

- From `@arcward/core` (read-only): `FRAME_BUDGET_MS`, `QUALITY_TIERS`, `gpuPassMetric`.
- From `packages/render`: `GpuTimer` (`packages/render/src/device/gpu-timer.ts`), `PostPass` (`packages/render/src/post/pass.ts`).
- From `tools/bench/src/`: `discoverScenes`, `compareReports`, `formatAdapter`, `isSoftwareAdapter`, `formatMarkdownSummary`, `BenchRunReport`, `SceneReport`.

## Produces

- `packages/render/src/post/pass.ts` & `pass.test.ts`: safe `autoExposure: false` handling and regression test verifying `exposure`/`bloom`/`tonemap` compute/render encoder sequencing and cleanup across mode toggles.
- `tools/bench/src/scoreboard.ts` & `scoreboard.test.ts`:
  - `buildGpuScoreboard(report: BenchRunReport, budgets?: Record<string, number>): GpuScoreboard` — extracts every `gpu.*` metric from `SceneReport`, computes sorted per-pass share `%`, budget delta ms, software-adapter warning flags, and `formatScoreboardMarkdown` / `formatScoreboardJson`.
- `tools/bench/src/cli.ts` & `index.ts`: additive `scoreboard` CLI flag/subcommand and public exports (`0` breaking changes to existing `pnpm bench` CLI output).

## Steps

1. Reproduce and characterize the `PostPass` `autoExposure: false` timestamp overlap behavior on Apple Metal 3 vs Node pass-sequencing tests (`pass.test.ts`).
2. Implement clean `PostPass` pass/barrier fix and unit test coverage (`0` extra per-frame allocations, zero regression on `autoExposure: true` fast path).
3. Write `scoreboard.test.ts` first (sorting by `p50` descending, share `%` sum sanity, `NaN`/`0`-sample filtering, software-adapter detection, Markdown formatting).
4. Implement `tools/bench/src/scoreboard.ts` and wire `--scoreboard` into `tools/bench/src/cli.ts` + `index.ts`.
5. Run `biome check`, `tsc --noEmit`, `@arcward/render` & `@arcward/tool-bench` Node tests, `node tools/check/src/cli.ts`, and verify on Metal 3 via `[gpu-lock]`.

## Definition of done

- `PostPass` handles `autoExposure: false` cleanly on both Node unit tests and Apple Metal 3 timestamp runs without corrupting adjacent `gpu.*` pass timings.
- `pnpm --filter @arcward/tool-bench exec vitest run` passes `scoreboard.test.ts` and all existing bench tests (`0` raw `performance.now()`).
- Running `node tools/bench/src/cli.ts --scoreboard` against a captured GPU `BenchRunReport` (or live real-GPU capture) emits deterministic ranked `gpu.<pass>` tables + budget verdicts.
- `biome check`, `@arcward/render typecheck`, `@arcward/tool-bench typecheck`, and `node tools/check/src/cli.ts` pass cleanly.

## Needs a real GPU

- Capture paired Metal 3 `PostPass` timings with `autoExposure: true` and `autoExposure: false` across `1080p` / `1440p` (`0` GPU validation errors, consistent per-pass `gpu.post` attribution), plus one real-GPU `scoreboard` Markdown snapshot in the PR log.

## Out of scope

- Changing `FRAME_BUDGET_MS` thresholds in `packages/core`.
- Editing `GpuTimer` ring buffer sizing or CI Chromium software-WebGPU test workflows.
