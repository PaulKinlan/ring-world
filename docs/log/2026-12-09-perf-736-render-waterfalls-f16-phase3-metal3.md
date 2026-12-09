# 2026-12-09 — Phase 3 Metal 3 Optimization: `WaterfallsPass` (`Refs #736, #2280`)

**Agent / Model:** `antigravity hydrogen-l-tf-high` (`render-taa`)  
**Branch:** `antigravity/perf-736-render-waterfalls-f16-phase3-metal3`

## Summary of Changes

1. **Conditional `shader-f16` `vnoise2W` Interpolation (`packages/render/src/waterfalls/waterfalls.wgsl`, `pass.ts`):**
   - Added `alias wf16 = f32; alias wf16v2 = vec2<f32>;` in `waterfalls.wgsl` and wired `WF_F16_ALIAS_F32` -> `WF_F16_ALIAS_F16` (`f16` / `vec2<f16>`) inside `buildWaterfallsShaderWgsl(useF16)` alongside `#2439`'s ribbon Fresnel `f16` snippet (`shader-f16` gated; pure-`f32` fallback preserved identically).
   - Upgraded `vnoise2W` fractional interpolation (`f`, `u = f * f * (3 - 2*f)`, lattice corner values `a..d`, and bilinear `mix`) to `wf16`/`wf16v2` while keeping `floor(p)` and chaotic `hash21W(i)` in `f32` so lattice coordinates and hashes never quantize across `fract(...)` seams.

2. **`fsVolume` Raymarch Early-Outs (`packages/render/src/waterfalls/waterfalls.wgsl`):**
   - **Radial density threshold skip:** Skip `verticalShape` (`exp()` + two `smoothstep`s) whenever `radialFalloff * densityScale <= 0.002` (strict since `verticalShape <= 1.0`).
   - **`plumeCurl` dead-fetch guard:** Guard `plumeCurl = vnoise2W(...)` behind `if (basePlumeMask > 0.0)` so upper-cylinder steps (`!isRim && q.z >= 0.45`, where `basePlumeMask === 0.0`) avoid evaluating an unused 4-corner noise octave.

3. **Empirically Rejected on Apple Metal 3:**
   - **SIMD `hash21W4` in `vnoise2W` (`ablate-waterfalls-r2`):** `+0.39%` regression on `1440_hero_rainbow` + `23k` `gt1e3` (`maxAbs = 0.830078`).
   - **`fsVolume` loop accumulation & `stepT = exp(-stepTau)` in `f16` (`ablate-waterfalls-r2/r3`):** Multi-step `transmittance` drift across 24–32 steps (`259k` `gt1e3`, `maxAbs = 0.008789` when full loop in `f16`; `26.5k` `gt1e3` when shape in `f16`). Kept all `fsVolume` accumulators, `exp()`, `evalMistRainbow`, `evalWarmMistRim`, and `#2547` rainbow spray in `f32`.
   - **Extra `wf16`/`f32` casts in `fbm2W` + `fsBillboard` (`ablate-waterfalls-r4`):** Slower (`-4.83%` vs `-7.14%`) and more HDR diffs than keeping `vnoise2W` alone in `wf16`.

## Apple Metal 3 Benchmark & Parity (`ablate-waterfalls-final.mjs`)

1-pass-per-submit interleaved ABBA (`N = 16`, `selfCheck N = 12`) with `--enable-dawn-features=disable_timestamp_query_quantization`, comparing `origin/main` vs `antigravity/perf-736-render-waterfalls-f16-phase3-metal3`:

| Scene | Resolution | `selfCheck` | `main -> curr` | `rgba16float` Parity (`f16` / pure-`f32`) |
| --- | --- | --- | --- | --- |
| `1440_cataract_rainbow` (`high`, 42° rainbow) | `2560x1440` | `+0.43%` | `0.8098 -> 0.7722 ms` (**`-5.31%`**) | `99.995% < 1e-3` (`193 gt1e3`, `maxAbs=0.006348`) / `bitDiffs=0` |
| `1440_cataract_default` (`high`) | `2560x1440` | `-2.33%` | `0.2382 -> 0.2273 ms` (`+0.34%` paired) | `99.990% < 1e-3` (`356 gt1e3`, `maxAbs=0.011719`) / `bitDiffs=0` |
| `1080_cataract_laptop` (`low`, 9 billboards) | `1920x1080` | `-3.58%` | `0.1537 -> 0.1466 ms` (**`-3.58%`**) | `99.997% < 1e-3` (`63 gt1e3`, `maxAbs=0.003418`) / `bitDiffs=0` |

`gpuErrors: []`, `nans: 0` across all scenes.

## Verification

- `pnpm exec biome check packages/render/src/waterfalls/ docs/log/2026-12-09-perf-736-render-waterfalls-f16-phase3-metal3.md`
- `pnpm --filter @arcward/render typecheck`
- `pnpm --filter @arcward/render exec vitest run --project node src/waterfalls/` (`7/7` files, `39/39` tests PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts` (`1/1` file, `6/6` tests PASS on Metal 3: `golden 0.88% pixels differ`, `rainbow chromaDelta=58 encodeCpuMs=0.040`, `reducedMotion` `0`-byte freeze)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
