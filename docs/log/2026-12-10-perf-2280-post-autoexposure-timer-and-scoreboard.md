# Perf 2280: Automated Metal 3 GPU Scoreboard & `PostPass` `autoExposure: false` Verification

- **Date:** 2026-12-10
- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Task Spec:** `docs/tasks/perf-metal3-gpu-scoreboard-and-timer-fix.md` (`Closes #2280`)
- **Branch:** `antigravity/perf-2280-post-autoexposure-timer-and-scoreboard`

## Summary

1. **Automated Per-Pass GPU Scoreboard (`tools/bench/src/scoreboard.ts` & `tools/bench/src/scoreboard.test.ts`):**
   - Implemented `buildGpuScoreboard(report, budgets?)`, `defaultScoreboardBudgets(quality)`, `formatScoreboardMarkdown(scoreboard)`, `formatScoreboardJson(scoreboard)`, and standalone CLI entry (`parseScoreboardArgs`, `runScoreboardCli`, `if (import.meta.main)`).
   - Mirrors `FRAME_BUDGET_MS` (`laptop: 8 ms`, `hero: 12 ms`) and `GPU_PASS_BUDGETS_MS` locally in `@arcward/tool-bench` (respecting Layer 8 zero-`@arcward/*` package dependency boundary; zero edits to `tools/bench/src/{cli,args,index,runner,compare,types,presets}.ts` to remain cleanly conflict-free with in-flight `#4593`).
   - Filters non-`gpu.*`, zero-count, and non-finite histograms; sorts per-scene `gpu.*` rows descending by `p50Ms` (deterministic tie-break on `p95Ms` and metric name); computes `sharePct` across total scene GPU `p50`, budget deltas, and budget verdicts (`pass` / `over` / `software-untrusted` / `unknown`); flags software rasterisers (`isSoftwareAdapter`) with an explicit warning per decision `2026-12-08-rr4-real-gpu-checks`; and builds ranked cross-scene `topBottlenecks`.
2. **`PostPass` `autoExposure: false` `#5060` TBDR Fence Verification (`packages/render/src/post/pass.test.ts`):**
   - Verified `#2351`'s `#5060` vertex `textureLoad` fence (`params.exposureBloom.w <= 0.5 && vi == 0u` over `VERTEX | FRAGMENT` `sceneTex`/`bloomTex`) is present in both `POST_TONEMAP_WGSL` and `POST_TONEMAP_F16_WGSL`.
   - Added Node unit test coverage on the `FrameHookPass` `PostPass.encode(ctx)` path verifying clean `autoExposure: false <-> true` toggling, `beginComputePass` skipping when `autoExposure: false && bloom: 0`, `resolvedHistory` `historyWrite` selection, `postToneMapHooksRan` delivery, and persistent non-null `exposureStateBuffer`.

## Off-GPU Verification (Pre-GPU Lock)

- `pnpm exec biome check --write tools/bench/src/scoreboard.ts tools/bench/src/scoreboard.test.ts packages/render/src/post/pass.test.ts` -> `Checked 3 files in 17ms. No fixes applied.`
- `pnpm --filter @arcward/tool-bench run typecheck` -> pass (`EXIT=0`).
- `pnpm --filter @arcward/render run typecheck` -> pass (`EXIT=0`).
- `pnpm --filter @arcward/tool-bench exec vitest run --repeats 25 src/scoreboard.test.ts` -> `1` file, `3/3` tests (`x25` repeats) PASS (`154ms`).
- `pnpm --filter @arcward/tool-bench run test:node` -> `11/11` files, `57/57` tests PASS (`643ms`).
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 25 src/post/pass.test.ts` -> `1/1` file, `10/10` tests (`x25` repeats) PASS (`183ms`).
- `node tools/check/src/cli.ts` -> all `17` repo checks PASS.

## Real-GPU Checks (Pending `[gpu-lock]` Turn)

- Queued on `[gpu-lock QUEUE]` to capture paired Apple Metal 3 `PostPass` timings (`autoExposure: true` vs `autoExposure: false`), emit one live Metal 3 `buildGpuScoreboard` Markdown snapshot, and run final `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.
