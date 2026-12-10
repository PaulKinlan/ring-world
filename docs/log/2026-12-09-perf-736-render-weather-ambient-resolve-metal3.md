# Core Engine Phase-4 Metal 3 X-Ray & Optimization (`WeatherPass`, `AmbientPass`, `ResolvePass`)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-4-neon-high`, `render-post`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-weather-ambient-resolve-metal3`

## Summary

Profiled three core engine render passes on real Apple Silicon Metal 3 (`metal-3`, `shader-f16: true`, unquantized `timestamp-query`, clock-locked interleaved ABBA with full-resolution `rgba16float` / `r32uint` parity at `2560x1440` and `1920x1080`):

1. **`WeatherPass` (`packages/render/src/weather/{weather.wgsl,pass.ts,weather.test.ts}`) — KEPT (`-11.45%..-21.64%` `live_f16`, `-8.99%..-19.30%` `fallback_f32`):**
   - Hoisted uniform wind/pitch/shear/parallax scalars (`shear`, `fallScale`, `rightWind`, `fwdParallax`, including `cos(wu.coupled.w)` and `abs(sin(wu.coupled.w))`) once per triangle via a single `@location(0) @interpolate(flat) p0: vec4<f32>` varying (0 extra perspective-interpolated floats; R1 showed adding `rayClip0`/`p1` varyings pushed coupled storms over a Metal 3 occupancy cliff `+7.1%..+8.8%`, whereas a single flat `vec4` flipped coupled storms to `-3.26%..-3.41%` and pushed uncoupled rain to `-21.6%`).
   - Added `override W_IS_COUPLED: bool = false;` specialization (expanding `#specPipes` from 32 to 64 slots) so Metal/Tint dead-code-eliminates coupled storm-front azimuth, 4th precipitation sheet, gust-wave `sin`, and wet-basin paths when `?flags=weather-coupled` is inactive.
   - Shared cell hash base `(bitcast<u32>(cid.x) * 374761393u) ^ (bitcast<u32>(cid.y) * 668265263u)` across `r0`/`r1`, rejected precipitation cells in integer space (`h0 > 7046430u` rain / `h0 > 5704253u` snow) before float conversion, compared squared solid distance `dist2` against sheet thresholds (`20.25`, `121.0`, `484.0`, `1764.0`) to skip `sqrt` when wet/coupled/dust are inactive, and skipped `farClip.xyz / farClip.w` before normalizing sky rays.
   - Added `buildWeatherShaderWgsl(useF16 = false)` (preserving pure-`f32` `WEATHER_SHADER_WGSL` export) gated on `device.features?.has('shader-f16')`, keeping `dx` and `dist` in `f32` for strict `<= 1e-3` parity while running sheet shading, wet sheen, storm-front, and flash compositing in `f16`.
   - Pass hygiene & external-IP cleanup: upgraded BGL binding 1 (`WeatherUniforms`) visibility to `VERTEX | FRAGMENT`, added `!ctx.frameUniforms || !ctx.depthView` and standalone `!ctx.colorView || !ctx.encoder` guards, applied 5-arg `applySharedColorViewport` on standalone `beginRenderPass` inside nested `try/finally`, and scrubbed legacy comments in `weather.wgsl` and `weather/pass.ts`.

2. **`ResolvePass` (`packages/render/src/resolve/{resolve.wgsl,resolve-compute.wgsl,pass.ts,pass.test.ts}`) — KEPT (`-5.18%..-7.62%` `live_f16` @ `99.9993%–99.9997% <= 1e-3`, `0` NaNs):**
   - Added `buildResolveComputeWgsl(useF16 = false, hasMotion = false)` (preserving pure-`f32` `RESOLVE_WGSL` and `RESOLVE_COMPUTE_WGSL` exports) gated on `device.features?.has('shader-f16')` for both base compute and lazy motion-specialized modules.
   - Stored the 7 `rgba16float` `sceneColor` loads and 5 `rgba16float` `sampleHistory` bilinear taps in native `vec3<f16>`/`vec4<f16>` registers (lossless for `rgba16float`), cutting live register pressure across the texture fetch burst while keeping the negative-lobe cubic accumulation, `centre`, `hist`, blend, and `fromWork` in `f32`.
   - Replaced unshifted `sum2 - mean^2` in `csResolve` with shifted 6-neighbor variance around `centre` (`d = c - centreH`, `sum1d`, `sum2d`, `lo`, `hi` in `vec3<f16>`, evaluated via `resolveFinishShifted`), eliminating `f16` catastrophic cancellation (raising parity from `45.1%` in R1 to `99.9993%–99.9997% <= 1e-3`).
   - Folded `inDim`/`inSize`/`invInSize` to `outDim`/`outSize`/`invOutSize` when `R_USE_SPEC && R_SCALE_ONE`, and lowered `sampleWeight` to `exp2((-falloff * INV_LN2) * dot(...))`.
   - Pass hygiene: added `!ctx.frameUniforms || !ctx.colorView || !ctx.depthView` guard in `encode()` and nested `try { pass?.end(); } finally { this.#color.view = undefined; }` in the render fallback.

3. **`AmbientPass` (`packages/render/src/ambient/`) — Pareto-Optimal (`0` churn, untouched):**
   - Turbo-clocked Apple Metal 3 baseline measured `csGtao = 0.1332 ms` + `csTemporalBilateral = 0.1355 ms` = `0.269 ms` at `2560x1440` (`0.0693 ms + 0.0417 ms = 0.111 ms` at `1920x1080`), already ~3x under the `0.8 ms` hero budget.
   - All tested shader ablations (`GTAO_SPEC_SLICES`/`GTAO_SPEC_STEPS`, `f16` `evalGtaoTap`/`fastAcos`, `16x4` workgroups, `f16` `csTemporalBilateral`, and zero-barrier `16x4` bilateral) measured `-2.17%..+9.99%` (strictly sub-5% or slower, with `f16` depth differencing dropping parity to `96.4%–97.5%`). Left completely untouched.

## Real Apple Metal 3 Measurements (Live HEAD vs `origin/main`)

Measured via clock-locked interleaved ABBA (`metal-3`, `hasF16: true`, `gpuErrors: []`, `0` NaNs):

### `WeatherPass` (Coalesced `loadOp: 'load'`, per-draw GPU ms)

| Resolution | Scenario | Variant | `origin/main` | `HEAD` | Delta | Parity `<= 1e-3` | `gt1` | `maxAbs` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2560x1440` | `rain_uncoupled` | `live_f16` | `0.8011 ms` | `0.6277 ms` | **`-21.64%`** | `100.0000%` | `0` | `0.000977` |
| `2560x1440` | `rain_uncoupled` | `fallback_f32` | `0.8021 ms` | `0.6472 ms` | **`-19.30%`** | `100.0000%` | `0` | `0.000488` |
| `2560x1440` | `snow_uncoupled` | `live_f16` | `0.7200 ms` | `0.5987 ms` | **`-16.85%`** | `100.0000%` | `0` | `0.000488` |
| `2560x1440` | `snow_uncoupled` | `fallback_f32` | `0.7195 ms` | `0.6069 ms` | **`-15.64%`** | `100.0000%` | `0` | `0.000000` |
| `2560x1440` | `dust_uncoupled` | `live_f16` | `0.5820 ms` | `0.5154 ms` | **`-11.45%`** | `100.0000%` | `0` | `0.000732` |
| `2560x1440` | `dust_uncoupled` | `fallback_f32` | `0.5825 ms` | `0.5301 ms` | **`-8.99%`** | `100.0000%` | `0` | `0.000000` |
| `2560x1440` | `rain_coupled` | `live_f16` | `1.0257 ms` | `0.9922 ms` | **`-3.26%`** | `99.9975%` | `369` | `0.001953` |
| `1920x1080` | `rain_uncoupled` | `live_f16` | `0.4570 ms` | `0.3582 ms` | **`-21.62%`** | `100.0000%` | `0` | `0.000977` |
| `1920x1080` | `rain_uncoupled` | `fallback_f32` | `0.4567 ms` | `0.3699 ms` | **`-19.02%`** | `100.0000%` | `0` | `0.000488` |
| `1920x1080` | `snow_uncoupled` | `live_f16` | `0.4063 ms` | `0.3382 ms` | **`-16.78%`** | `100.0000%` | `0` | `0.000488` |
| `1920x1080` | `snow_uncoupled` | `fallback_f32` | `0.4058 ms` | `0.3439 ms` | **`-15.24%`** | `100.0000%` | `0` | `0.000000` |
| `1920x1080` | `dust_uncoupled` | `live_f16` | `0.3288 ms` | `0.2901 ms` | **`-11.77%`** | `100.0000%` | `0` | `0.000488` |
| `1920x1080` | `dust_uncoupled` | `fallback_f32` | `0.3282 ms` | `0.2980 ms` | **`-9.18%`** | `100.0000%` | `0` | `0.000000` |
| `1920x1080` | `rain_coupled` | `live_f16` | `0.5910 ms` | `0.5708 ms` | **`-3.41%`** | `99.9976%` | `200` | `0.001953` |

### `ResolvePass` (`csResolve`, per-dispatch GPU ms)

| Resolution | Scenario | Variant | `origin/main` | `HEAD` | Delta | Parity `<= 1e-3` | `gt1` | `maxAbs` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `2560x1440` | `moving_mixed` | `live_f16` | `0.5892 ms` | `0.5571 ms` | **`-5.44%`** | `99.9997%` | `49` | `0.001953` |
| `2560x1440` | `moving_mixed` | `fallback_f32` | `0.5833 ms` | `0.5863 ms` | `+0.52%` | `100.0000%` | `0` | `0.000977` |
| `2560x1440` | `nomotion_reproj` | `live_f16` | `0.5067 ms` | `0.4681 ms` | **`-7.62%`** | `99.9997%` | `48` | `0.001953` |
| `2560x1440` | `nomotion_reproj` | `fallback_f32` | `0.5067 ms` | `0.5138 ms` | `+1.40%` | `100.0000%` | `0` | `0.000977` |
| `1920x1080` | `moving_mixed` | `live_f16` | `0.3423 ms` | `0.3210 ms` | **`-6.24%`** | `99.9993%` | `56` | `0.001953` |
| `1920x1080` | `moving_mixed` | `fallback_f32` | `0.3388 ms` | `0.3403 ms` | `+0.44%` | `100.0000%` | `0` | `0.000977` |
| `1920x1080` | `nomotion_reproj` | `live_f16` | `0.2942 ms` | `0.2741 ms` | **`-6.84%`** | `99.9995%` | `44` | `0.001953` |
| `1920x1080` | `nomotion_reproj` | `fallback_f32` | `0.2927 ms` | `0.2968 ms` | `+1.41%` | `100.0000%` | `0` | `0.000977` |
| `1920x1080 -> 2560x1440` | `moving_dynres` (R3) | `live_f16` | `0.5807 ms` | `0.5507 ms` | **`-5.18%`** | `99.9996%` | `52` | `0.001953` |

## Verification

- `pnpm exec biome check packages/render/src/weather/ packages/render/src/resolve/`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/weather/ src/resolve/`: PASS (`6/6` files, `63/63` tests)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/weather/pass.browser.test.ts src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (`4/4` files, `19/19` tests in `4.25s`)
- `node tools/check/src/cli.ts`: PASS (`17/17`)
- `pnpm --filter @arcward/web run build`: PASS
