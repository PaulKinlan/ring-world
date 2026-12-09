# Session log — Issue #736 / #1298: Apple Metal 3 profiling & coalescing audit of `WeatherPass`

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-weather` (rebased onto `origin/main@f12e3201`)
- **Refs:** #736, #1298
- **Related found issue:** #1987 (`tools/bench/gpu-checks/render-weather.ts` recorded `0.000 ms` across all 3 scenes because `WeatherPass` early-outs at `(s=0, u=0)` with `sample=null`)

## Summary

Profiled `WeatherPass` (`packages/render/src/weather/**`) under serialized headless Chromium Apple Metal 3 (`apple · metal-3`, `Chrome 159.0.8154.6`) across `1920x1080` (`low`) and `2560x1440` (`high`) in clear-sky fast-skip, active `rain` (horizon, close-up wet terrain, sky-up), `snow`, `dust`, and deterministic analytic-storm scenes, plus coalesced vs standalone pass modes.

- **Key architectural finding:** When `WeatherPass` (`order = PASS_ORDER.clouds + 20 = 330`) coalesces into a depth-less `ctx.sharedColorPass` opened in `[PASS_ORDER.water .. PASS_ORDER.resolve)` (e.g. `AtmoHifiApplyPass` / `CloudsPass` / `WeatherTerminatorPass`), its isolated `2560x1440` `weather.wgsl` fragment + depth-load marginal GPU cost over the shared `0.901 ms` `rgba16float` carrier pass is already **`+0.030 ms` (dust) to `+0.292 ms` (snow) p50** (`+0.127 ms` rain horizon, `+0.247 ms` close-up wet terrain). When run standalone without an open depth-less `sharedColorPass` (e.g. M1 `Terrain + Sky + Weather`, where `TerrainPass` leaves `hasDepth: true` and WebGPU forbids sampling `depthTex` in a depth-writable pass), `~0.85–0.90 ms` at `1440p` is fixed `rgba16float` `loadOp: 'load'` + `storeOp: 'store'` DRAM tile traffic (matching fullscreen `tonemap` `0.930–1.323 ms` and an empty `load/store` carrier pass `0.901 ms`).
- **Clear / vacuum skip verified:** `WeatherPass.encode()` skips drawing cleanly (`drawnFrames = 0`, `gpu.weather = 0.000 ms`).
- **Ablation & zero wasted churn:** Tested `weather.wgsl` early-return optimizations (`r1` hash deferred after `r0` threshold in `rainLayer`/`snowLayer`, `dx >= 0.065` rain streak exit, squared radius `d2 >= 0.0256` before `sqrt`/`smoothstep` in `snowLayer`, `REVERSED_Z_NEAR_M / depth` guard on `unprojectReversedZ`, and `dustLayer` pre-guard). Although visual diff was `0.0000%` (`maxCh <= 1` across 7 scenes), a paired same-session Metal 3 A/B test showed deltas inside `+/-0.07 ms` GPU clock jitter (`empty 0.910 -> 0.853 ms`, `snow 1.090 -> 1.104 ms`, `rain-horizon 1.073 -> 1.193 ms`, `rain-closeup 1.094 -> 1.022 ms`, `dust 1.148 -> 1.092 ms`). Reverted `weather.wgsl` cleanly so no redundant shader branching lands without a verified Metal 3 win.

## Found Bug Outside Scope

- Filed **#1987** (`found`, `bug`, `size-S`): running `node tools/bench/gpu-checks/render-weather.ts --headless` exited `0` (`flashPassed: true`) with `gpu.weather count=68/60/68, p50=p95=p99=max=0.000 ms` across `weather-rain-storm-laptop`, `weather-snow-squall-hero`, and `weather-clear-skip-hero`. At `s=0, u=0` with `sample = null`, `evaluateWeatherVisualInto` (`packages/render/src/weather/model.ts`) falls below `rawDrive <= 0.62`, so `WeatherPass.encode()` early-outs with zero draws (`lastDrawn === false`). Left `tools/bench/gpu-checks/render-weather.ts` untouched (outside task `owns`); analytic rain on `debugRing()` peaks at `s=1905000, u=-5000` (`precipRate=1, wetSurface=0.85`).

## Apple Metal 3 Measurements (`apple · metal-3`, `Chrome 159.0.8154.6`, `0` errors)

### 1. Isolated Marginal Cost When Coalesced (`probe-weather-coalesce.mts`, continuous `rAF`, `2560x1440 high`, depthless `order=320` carrier -> `WeatherPass` `330` `coalesced=121/121`)

| Scenario (`override`) | Carrier `p50` (ms) | Carrier `p95` (ms) | Carrier `max` (ms) | Marginal `WeatherPass` `p50` delta |
| --- | ---: | ---: | ---: | ---: |
| `empty (skip, drawn=0)` | `0.901` | `1.340` | `1.425` | `0.000 ms` (base `rgba16float` load+store) |
| `dust-horizon` | `0.931` | `1.564` | `2.051` | **`+0.030 ms`** |
| `rain-horizon` | `1.028` | `1.696` | `1.696` | **`+0.127 ms`** |
| `rain-closeup` (wet ground) | `1.148` | `1.609` | `1.681` | **`+0.247 ms`** |
| `snow-horizon` | `1.193` | `2.091` | `2.148` | **`+0.292 ms`** |

### 2. Standalone Uncoalesced Cost (`probe-weather.mts`, `80` GPU samples / `320` frames per scene, `Terrain + Sky + Weather`, `coalescedFrames=0`)

| Scene (`res`, `quality`) | `drawn` | `gpu.weather` `p50 / p95 / max` (ms) | `tonemap` `p50` (ms) | Notes |
| --- | ---: | ---: | ---: | --- |
| `rain-laptop-1080p` (`1920x1080`, `low`) | `320/320` | `0.460 / 0.810 / 1.364` | `0.498` | Standalone `rgba16float` load+store |
| `rain-hero-1440p` (`2560x1440`, `high`) | `320/320` | `0.858 / 1.340 / 2.025` | `0.930` | Wet surface + 3 rain layers |
| `rain-closeup-1440p` (`2560x1440`, `high`) | `320/320` | `0.856 / 1.104 / 1.808` | `0.924` | Heavy `< 140 m` wet sheen |
| `rain-sky-1440p` (`2560x1440`, `high`) | `320/320` | `0.734 / 1.022 / 1.373` | `0.841` | Sky-dominant (`depth == 0`) |
| `snow-hero-1440p` (`2560x1440`, `high`) | `320/320` | `0.857 / 1.148 / 1.586` | `0.928` | 3 snow sheets |
| `dust-hero-1440p` (`2560x1440`, `high`) | `320/320` | `0.855 / 1.104 / 1.550` | `0.923` | Horizon desert dust |
| `analytic-storm-1440p` (`s=1905000, u=-5000`) | `320/320` | `0.630 / 1.193 / 1.310` | `0.733` | No override (`sky=0.422`, `terrain=0`) |
| `clear-skip-1440p` (`s=0, u=0`) | `0/320` | `0.000 / 0.000 / 0.000` | `0.680` | Exact zero-draw skip |

- Sustained continuous `rAF` (`probe-weather-raf.mts`, `145` frames / `36–37` GPU samples, `0` errors) showed the same standalone bandwidth scaling (`1080p rain`: `0.670 / 0.889 ms` vs `tonemap 0.724 ms`; `1440p`: `rain 1.224 / 1.576 ms`, `snow 1.249 / 1.718 ms`, `dust 1.280 / 1.522 ms` vs `tonemap 1.282–1.340 ms`; `atmo+rain`: `coalescedFrames=0`, `1.366 / 1.927 ms`).

### 3. Paired Same-Session Metal 3 Ablation (`probe-weather-ab.mts`, `2560x1440 high`, coalesced, `3` rounds x `72` frames, `0` errors)

| Coalesced Scenario | Baseline WGSL `p50` med (ms) | Candidate WGSL `p50` med (ms) | Delta (ms) | Verdict |
| --- | ---: | ---: | ---: | --- |
| `empty carrier` (both skipped) | `0.910` | `0.853` | `-0.057` | Noise floor |
| `snow-horizon` | `1.090` | `1.104` | `+0.014` | Rejected |
| `rain-horizon` | `1.073` | `1.193` | `+0.120` | Rejected |
| `rain-closeup` | `1.094` | `1.022` | `-0.072` | Rejected |
| `dust-horizon` | `1.148` | `1.092` | `-0.056` | Rejected |

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm exec biome check docs/log/2026-12-09-perf-736-render-weather.md packages/render/src/weather/` — PASS
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/weather/` — `1/1` file (`5/5` tests) PASS (`WeatherPass CPU model+pack` `347 ns/frame` baseline; re-verified on `origin/main@f12e3201`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/weather/pass.browser.test.ts` — `1/1` file (`2/2` tests) PASS (`1.60 s` on `origin/main@20bbbc88` baseline; `apple · metal-3`, `0` errors)
- `node tools/bench/gpu-checks/render-weather.ts --headless` — exited `0`, `flashPassed: true`, `apple · metal-3`, `0` errors (revealed `#1987`)
