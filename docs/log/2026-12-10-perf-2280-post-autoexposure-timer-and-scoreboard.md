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

## Real-GPU Checks (Apple Metal 3, Headless Chrome `159.0.8154.6`)

### 1. Paired `PostPass` `autoExposure: true` vs `false` (`workbench/post.html?scene=high-day&quality=high&hud=0&still=1&dpr=1`)

Zero WebGPU/console errors across all `6` configurations (`n = 25` timed frames per row, `apple · metal-3`, `--enable-dawn-features=disable_timestamp_query_quantization`):

| Resolution | Configuration | `gpu.post` `p50` (ms) | `gpu.post` `p95` (ms) | `gpu.post` `max` (ms) | Errors |
| --- | --- | ---: | ---: | ---: | ---: |
| `1920x1080` | `autoExposure=true, bloom=1` | 0.358 | 0.373 | 0.451 | 0 |
| `1920x1080` | `autoExposure=false, bloom=1` | 0.327 | 0.336 | 0.336 | 0 |
| `1920x1080` | `autoExposure=false, bloom=0` | 0.227 | 0.324 | 0.324 | 0 |
| `2560x1440` | `autoExposure=true, bloom=1` | 0.574 | 0.630 | 0.774 | 0 |
| `2560x1440` | `autoExposure=false, bloom=1` | 0.530 | 0.550 | 0.565 | 0 |
| `2560x1440` | `autoExposure=false, bloom=0` | 0.389 | 0.400 | 0.400 | 0 |

### 2. Live Metal 3 `buildGpuScoreboard` Markdown Snapshot (`great-noon-walk`, `1920x1080 high`, `3 s`)

```markdown
# GPU Pass Scoreboard (`3ed3b1388415`)

- **Branch:** `antigravity/perf-2280-post-autoexposure-timer-and-scoreboard` · **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6` · **Mode:** `hardware`
- **Timestamp:** `2026-12-10T15:41:31.770Z`

## Scene `great-noon-walk` (high, adapter: apple · metal-3, timestamps: yes)

- **Total `gpu.*` p50:** `8.271 ms` · **Sum p95:** `10.224 ms` · **Frame GPU budget:** `12.0 ms` (-3.729 ms, **pass**)

| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `gpu.terrain` | 65 | 3.576 | 4.747 | 4.934 | 4.952 | 43.2% | 2.200 | +1.376 | over |
| 2 | `gpu.prepass` | 65 | 1.628 | 1.861 | 2.657 | 2.735 | 19.7% | 0.400 | +1.228 | over |
| 3 | `gpu.water` | 65 | 0.685 | 0.765 | 0.765 | 0.765 | 8.3% | 1.200 | -0.515 | pass |
| 4 | `gpu.resolve` | 65 | 0.628 | 0.691 | 0.899 | 0.918 | 7.6% | 0.600 | +0.028 | over |
| 5 | `gpu.clouds` | 65 | 0.487 | 0.547 | 0.833 | 0.871 | 5.9% | 1.400 | -0.913 | pass |
| 6 | `gpu.reflections` | 65 | 0.300 | 0.319 | 0.322 | 0.322 | 3.6% | 0.500 | -0.200 | pass |
| 7 | `gpu.post` | 65 | 0.275 | 0.302 | 0.355 | 0.365 | 3.3% | 0.600 | -0.325 | pass |
| 8 | `gpu.tonemap` | 7 | 0.243 | 0.248 | 0.248 | 0.248 | 2.9% | 0.600 | -0.357 | pass |
| 9 | `gpu.contact-shadows` | 65 | 0.215 | 0.338 | 0.415 | 0.430 | 2.6% | 0.600 | -0.385 | pass |
| 10 | `gpu.ambient` | 65 | 0.102 | 0.185 | 0.202 | 0.202 | 1.2% | 0.600 | -0.498 | pass |
| 11 | `gpu.atmosphere-hifi` | 65 | 0.050 | 0.084 | 0.140 | 0.142 | 0.6% | 0.500 | -0.450 | pass |
| 12 | `gpu.atmo-hifi-apply` | 65 | 0.028 | 0.053 | 0.130 | 0.136 | 0.3% | 0.500 | -0.472 | pass |
| 13 | `gpu.horizon-skirt` | 65 | 0.027 | 0.052 | 0.899 | 0.944 | 0.3% | — | — | unknown |
| 14 | `gpu.shadows` | 65 | 0.027 | 0.032 | 0.032 | 0.032 | 0.3% | 1.200 | -1.173 | pass |
| 15..26 | *(coalesced / 0.000 ms passes)* | 65 | 0.000 | 0.000 | 0.000 | 0.000 | 0.0% | — | — | pass / unknown |
```
