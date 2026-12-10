# Performance & Guard Hygiene: Meadow Fireflies, Sand Devils, Sky Flocks & Volcanic Embers (Apple Metal 3)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`render-trees`, `#10009`, `Refs #736, #2280`)
- **Branch:** `antigravity/perf-736-render-fireflies-sanddevils-skyflocks-embers-metal3`

## Summary

Profiled all 4 assigned `f16`/`f32` render passes (`meadow-fireflies`, `sand-devils`, `sky-flocks`, `volcanic-embers`) on Apple Metal 3 (`hasF16: true`, `hasTs: true`, `gpuErrors: []`) with clock-locked isolated per-round ABBA submits, keeping only `.wgsl` optimizations delivering `>= 5%` Metal 3 wins with `>= 99.99% <= 1e-3` `rgba16float` parity (`0` NaNs, pure-`f32` fallback intact), while leaving Pareto shaders untouched (`0` shader churn) and adding pre-`writeBuffer` standalone guards, sync pipeline fallbacks, and unit tests across all 4 `pass.ts` / `pass.test.ts` files.

| Pass | WGSL Action | 2560x1440 (`K=48, 12r` IQM / p50) | 1920x1080 (`K=48, 12r` IQM / p50) | Parity (`rgba16float`) |
| --- | --- | --- | --- | --- |
| `sand-devils` | **Optimized (`sdWrap2Pi` + `sdf16` math + zero `discard;`)** | `-20.72%` IQM / `-20.61%` p50 | `-18.91%` IQM / `-18.94%` p50 | `99.9991% <= 1e-3` (`t=31.5`), `99.9987%` (`t=2240`), `100%` (`f32`) |
| `meadow-fireflies` | **Optimized (VS `vis` cull + `1/wingSpread` + `mff16` color + zero `discard;`)** | Day `-11.91%` IQM / `-12.37%` p50 (Night `-3.72%`) | Day `-6.47%` IQM / `-8.28%` p50 (Night `-4.55%`) | Day `99.9970%`, Night `100%`, `100%` (`f32`) |
| `sky-flocks` | **Pareto skip (`sky-flocks.wgsl` untouched)** | `384` birds: `+0.24%` IQM (`0.02932 -> 0.02939 ms`) | `384` birds: `-0.24%` IQM (`0.00586 -> 0.00585 ms`) | N/A (`sky-flocks.wgsl` unchanged) |
| `volcanic-embers` | **Pareto skip (`volcanic-embers.wgsl` untouched)** | `-3.63%` IQM (`0.00663 -> 0.00639 ms`) | `-3.30%` IQM (`0.00637 -> 0.00616 ms`) | N/A (`volcanic-embers.wgsl` unchanged) |

## Implementation Details

### 1. `sand-devils` (`-18.9%..-20.7%` IQM / `-18.9%..-20.6%` p50)

- **`packages/render/src/sand-devils/sand-devils.wgsl`:**
  - Added VS visibility culling (`if (vis <= 0.005) { out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0); return out; }`) and VS `sdWrap2Pi` pre-wrapping of all 3 fragment harmonic offsets (`phSway`, `ph1`, `ph2`) in `[-pi, pi]` (`f32`) so `sdf16` (`f16`) fragment `sin()` remains accurate at large timestamps (verified at `timeS = 2240.0`, i.e. `43_200 % 4096`).
  - Kept `@location(0) uv: vec2<f32>`, `sway`, `halfW`, `xNorm`, and `ax` in `f32` for clean silhouette division/threshold stability while evaluating helical/veil `sin()`, `smoothstep()`, `mix()`, color, and alpha in `sdf16` (`f16` with pure-`f32` fallback), marking `@interpolate(flat)` on `traits`, `optics`, and `phases`.
  - Replaced fragment `discard;` statements with `return vec4<f32>(0.0);` (no-op under premultiplied `('one', 'one-minus-src-alpha')` blending, keeping Apple Metal 3 Early-Z active).
- **`packages/render/src/sand-devils/pass.ts` & `pass.test.ts`:**
  - Added `createRenderPipeline` sync fallback on async pipeline rejection in `init()`, moved `coalesced` resolution and standalone render-target / `beginRenderPass` checks before `lightAtInto` / `packSandDevilsInto` / `device.queue.writeBuffer` so coalesced frames work without standalone `colorView`/`depthView` and incomplete standalone frames emit zero GPU writes, and added unit tests.

### 2. `meadow-fireflies` (`-6.5%..-12.4%` daytime win; `-3.7%..-4.6%` night)

- **`packages/render/src/meadow-fireflies/meadow-fireflies.wgsl`:**
  - Added VS visibility culling (`vis <= 0.005`), skipped bank-angle `cos`/`sin` outside butterfly instances (`kind == 1`), hoisted `1.0 / (0.42 + 0.58 * abs(sin(ph)))` in VS for butterfly wing scaling, and marked `@interpolate(flat) traits: mfvec4`.
  - Kept `@location(0) uv: vec2<f32>` and butterfly silhouette `smoothstep` edge masks in `f32` (`>= 99.997% <= 1e-3` parity) while evaluating firefly, butterfly, and pollen palette/alpha math in `mff16`/`mfvec3` (`f16` with pure-`f32` fallback) and returning `vec4<f32>(0.0)` instead of `discard;` under premultiplied blending for Early-Z.
- **`packages/render/src/meadow-fireflies/pass.ts` & `pass.test.ts`:**
  - Added `createRenderPipeline` sync fallback on async rejection, moved `coalesced` and standalone render-target / `beginRenderPass` checks before `device.queue.writeBuffer`, and added unit tests.

### 3. `sky-flocks` & `volcanic-embers` (Pareto `.wgsl` skips + `pass.ts` hygiene)

- **`sky-flocks` (`sky-flocks.wgsl` untouched):** Even at full `384`-bird vertex stress (`sf_opt_opaque` dropping orthogonal `rotNorm` re-normalization vs `base_opaque`), Metal 3 clocked `+0.24%` (`1440p`: `0.02932 -> 0.02939 ms`) / `-0.24%` (`1080p`: `0.00586 -> 0.00585 ms`) (`< 5%`). Left `sky-flocks.wgsl` untouched; updated `packages/render/src/sky-flocks/pass.ts` to require `shared?.encoder` on `coalesced`, guard missing standalone `colorView`/`depthView`/`beginRenderPass` before `writeBuffer`, and add async pipeline sync fallback + unit tests.
- **`volcanic-embers` (`volcanic-embers.wgsl` untouched):** VS color hoisting + `exp2` in `f16` (`ve_vshoist_exp2f16`, `224` embers) measured `-3.63%` IQM (`0.00663 -> 0.00639 ms` `1440p`) / `-3.30%` IQM (`0.00637 -> 0.00616 ms` `1080p`), strictly `< 5%`. Left `volcanic-embers.wgsl` untouched; updated `packages/render/src/volcanic-embers/pass.ts` with `createRenderPipeline` sync fallback and pre-`writeBuffer` standalone render-target / `beginRenderPass` checks (allowing coalesced encoding without standalone `colorView`/`depthView`) + unit tests.

## Benchmark & Parity Measurements (Apple Metal 3)

Clock-locked isolated per-round ABBA submits (`xray-w64-r3.json`, `K=48, 12` rounds, `hasF16: true`, `hasTs: true`, `gpuErrors: []`):

- **`sand-devils` (`61` instances, `sd_f16_mid` kept vs `base`):**
  - `2560x1440`: `0.02564 -> 0.02033 ms` IQM (`-20.72%`), `0.02574 -> 0.02044 ms` p50 (`-20.61%`, `-20.94%` paired).
  - `1920x1080`: `0.01856 -> 0.01505 ms` IQM (`-18.91%`), `0.01840 -> 0.01491 ms` p50 (`-18.94%`, `-18.11%` paired).
- **`meadow-fireflies` (`mf_hyb` kept vs `base`):**
  - Day (`95` inst): `2560x1440` `0.00589 -> 0.00518 ms` IQM (`-11.91%`, `-12.37%` p50, `-11.20%` paired); `1920x1080` `0.00411 -> 0.00385 ms` IQM (`-6.47%`, `-8.28%` p50, `-7.03%` paired).
  - Night (`85` inst): `2560x1440` `0.00359 -> 0.00346 ms` (`-3.72%` IQM, `-3.52%` p50); `1920x1080` `0.00341 -> 0.00325 ms` (`-4.55%` IQM, `-3.78%` p50).
- **Pareto rejections:**
  - `sky-flocks` (`xray-w64-r2.json`, `384` birds, `K=24, 10r`): `2560x1440` `0.02932 -> 0.02939 ms` (`+0.24%`), `1920x1080` `0.00586 -> 0.00585 ms` (`-0.24%`).
  - `volcanic-embers` (`xray-w64-r3.json`, `224` inst, `K=48, 12r`): `2560x1440` `0.00663 -> 0.00639 ms` (`-3.63%`), `1920x1080` `0.00637 -> 0.00616 ms` (`-3.30%`).

## Verification

### Metal 3 Live Parity & Browser Suites

- **Live Metal 3 WGSL comparison (`verify-w64-live.mjs`, `hasF16: true`, `gpuErrors: []`, `640x360` `rgba16float`):**
  - `meadow-fireflies` Day (`95` inst, `litPx=274`): `f32` `100%` (`maxAbs=0`), `f16` `99.9970%` (`maxAbs=0.001953`, `0` NaNs).
  - `meadow-fireflies` Night (`85` inst, `litPx=258`): `f32` `100%` (`maxAbs=0`), `f16` `100%` (`maxAbs=0.000977`, `0` NaNs).
  - `sand-devils` `t=31.5s` (`61` inst, `litPx=4543`): `f32` `100%` (`maxAbs=0.000244`), `f16` `99.9991%` (`maxAbs=0.003601`, `0` NaNs).
  - `sand-devils` `t=2240.0s` (`43_200 % 4096`, `litPx=2509`): `f32` `100%` (`maxAbs=0.000244`), `f16` `99.9987%` (`maxAbs=0.004517`, `0` NaNs).
- **Sequential `chromium-isolated --no-file-parallelism` browser tests (`5/5` files, `11/11` PASS):**
  - `src/meadow-fireflies/pass.browser.test.ts`: `3/3` PASS (`160ms`, total `2.45s`; `gpu.meadow-fireflies 1080p high (f16=true, sw=false, drawn=81, calls=1): p50=0.1009 ms p95=0.1029 ms`).
  - `src/sand-devils/pass.browser.test.ts`: `3/3` PASS (`159ms`, total `1.94s`; `gpu.sand-devils 1080p high (f16=true, sw=false, drawn=62, calls=1): p50=0.1048 ms p95=0.1076 ms`).
  - `src/sky-flocks/pass.browser.test.ts`: `3/3` PASS (`47ms`, total `1.69s`; `gpu.sky-flocks 1080p high (f16=true, sw=false, drawn=57, calls=1): p50=0.0975 ms p95=0.0989 ms`).
  - `src/volcanic-embers/pass.browser.test.ts`: `1/1` PASS (`189ms`, total `2.69s`; `warm frame CPU=0.065 ms (f16=true, embers=224, cacheHit=true, sw=false, cap=5 ms)`).
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`40ms`, total `1.03s`).

### Post-Log Verification Scope

After writing this log file and checking against latest `origin/main`, run and verify `RC=0` across:
- `biome check` on all 8 touched `.ts` files
- `pnpm --filter @arcward/render exec tsc --noEmit`
- Targeted + full `@arcward/render` `vitest run --project node`
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
- `#8544` IP diff check, hygiene scan, and clean `git merge-tree --write-tree` vs latest `origin/main`
