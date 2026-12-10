# Wave 57 Phase-4 Metal 3 X-Ray: ArchOptics, Building, SkyLivingArtefact, GalacticBand

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Date:** 2026-12-09
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-archoptics-building-living-galactic-metal3`
- **Hardware Baseline:** Apple Metal 3 (`vendor=apple, arch=metal-3, hasF16=true`, Chrome WebGPU `channel: 'chromium'`, ABBA `batch=24, rounds=11`, `rgba16float` parity at `640x360`, `0` NaNs)

## 1. Stage Profiling & Ablation Summary

| Pass | Baseline 1440p / 1080p | Trivial / Ceiling | Stage Bottleneck | Decision |
| --- | --- | --- | --- | --- |
| `ArchOpticsPass` | `0.9083 ms` / `0.5250 ms` | `0.0792 ms` (`-91.36%`) / `0.0542 ms` (`-89.92%`) | `aoFbm3` / `aoNoise3` (`glint` `-17.01%`, `cloud` `-66.89%`) | **Kept** (`-14.68%` `1440p`, `-13.49%` `1080p`, `100% <= 1e-3`) + hygiene |
| `GalacticBandPass` | `0.4042 ms` / `0.2417 ms` | `0.0792 ms` (`-81.00%`) / `0.0500 ms` (`-78.95%`) | `bandCol` `gbFbm2` (`stageBand` `0.3250 ms` vs `mask` `0.1000 ms`, `neb+dust` `-27.94%`) | **Kept** (`-5.15%` `1440p` / `-5.17%` `1080p` `f16`, `-6.73%` / `-6.56%` `f32`, `100% <= 1e-3`) + hygiene |
| `BuildingPass` | `0.1667 ms` (`N=64`) / `0.1375 ms` (`N=256`) | `0.0542 ms` (`-55.17%` `N=64`) | Pure-`f32` `exp2` `0.00%`; `f16` weathering dropped parity to `99.9536%` (`< 99.99%`) & `0.00%` at `1080p` | **Pareto WGSL** (`0` `.wgsl` edits) + `pass.ts` hygiene |
| `SkyLivingArtefactPass` | `0.1250 ms` / `0.0833 ms` | `0.0792 ms` (`-26.92%`) / `0.0500 ms` (`-25.00%`) | `exp2` + `shader-f16` both measured `0.00%` at `1440p` & `1080p` | **Pareto WGSL** (`0` `.wgsl` edits) + `pass.ts` hygiene |

## 2. Kept Shader Optimizations

### `packages/render/src/arch-optics/` (`arch-optics.wgsl`, `pass.ts`, `pass.test.ts`)
- Replaced `exp(-nearAir * 0.45)` with `exp2(-nearAir * ARCH_NEAR_EXP2_K)` (`0.6492127684`) and exited early on `outAtten <= 1e-4`.
- Reduced `aoNoise3` register pressure by blending the `z=0` slice (`nxy0`) completely before evaluating the `z=1` slice (`nxy1`) rather than holding all 8 corner `sin()` hashes live at once (`~3%` gain over unsplit early-skip alone).
- Reordered glint evaluation to compute geometric Fresnel + specular lobe (`glintSpec * outAtten * maxCol > 5e-5`) before running 3D FBM + swell `aoNoise3` hashes, skipping 32 scalar `sin()` evaluations outside specular glint lobes, plus octave-by-octave mathematical bounds (`bMin0 + 0.44 > tLo`, `bMin0 >= tHi`, etc.) on `waterMask`.
- Gated cloud evaluation with `peakC > 5e-5`, analytical envelope early-exit (`zonalEnv > 0.42`), and octave-by-octave mathematical bounds (`cMin0 + 0.44 > loBand`, `cMin1 + 0.16 > loBand`, `bandNoise > loBand`).
- Added conditional `shader-f16` (`ARCH_OPTICS_SHADER_F16_WGSL`, `buildArchOpticsShaderWgsl(useF16)`, `usingF16`) for color accumulation/attenuation while preserving pure-`f32` `ARCH_OPTICS_SHADER_WGSL` fallback and all WGSL noise/threshold precision (`100.0000% <= 1e-3`, `maxAbs = 0.0004883`, `0` NaNs across both `f16` and `f32`).
- **Live Metal 3 ABBA (`verify-w57-live.mjs` vs `origin/main`):**
  - `2560x1440`: `0.9083 -> 0.7750 ms` (**`-14.68%`** `f16`, **`-14.68%`** `f32`; parity `100.0000% <= 1e-3`, `maxAbs = 0.0004883`, `0` NaNs).
  - `1920x1080`: `0.5250 -> 0.4542 ms` (**`-13.49%`** `f16`, **`-13.49%`** `f32`).

### `packages/render/src/galactic-band/` (`galactic-band.wgsl`, `pass.ts`, `pass.test.ts`)
- Replaced double `floor(p)` (`fract(p)`) in `gbVnoise2` with `p - f` and factored corner integer multiplications (`saltK`, `ux0`, `ux1`, `iy0`, `iy1`) so each grid coordinate is multiplied twice instead of four times.
- Gated dust rift and nebula FBM evaluation with combined latitude + transmittance weight thresholds (`gn2 < 0.48` core cutoff, `bandEnv * bandVis > 0.001`, `gn2 < 0.038 && rExp * bandEnv * bandVis > 0.0015`, `gn2 < 0.24 && nebWeight > 0.0035`) plus mathematical octave-1 early-exit (`neb0 * 0.64 + 0.36 > 0.54`) and `nebMask > 1e-4`.
- **Live Metal 3 ABBA (`verify-w57-live.mjs` vs `origin/main`):**
  - `2560x1440`: `f16` `0.4042 -> 0.3833 ms` (**`-5.15%`**), `f32` `0.4333 -> 0.4042 ms` (**`-6.73%`**); multi-view parity `100.0000% <= 1e-3` on high sky (`maxAbs = 0.0006104`, `0` NaNs) and galactic-equator dust/nebula view (`maxAbs = 0.0006104`, `0` NaNs).
  - `1920x1080`: `f16` `0.2417 -> 0.2292 ms` (**`-5.17%`**), `f32` `0.2542 -> 0.2375 ms` (**`-6.56%`**).

## 3. Pass Lifecycle & Guard Hygiene (`pass.ts` + unit tests)
- **`arch-optics/pass.ts` + `pass.test.ts`:** Added `!ctx.frameUniforms || !ctx.encoder` and pre-`writeBuffer` standalone `!ctx.colorView || !ctx.depthView || typeof ctx.encoder.beginRenderPass !== 'function'` guards, required `shared.encoder` for coalescing, unified 5-arg `applySharedColorViewport(...)` for both coalesced and standalone passes, added conditional `shader-f16` + `usingF16` lifecycle, and added unit coverage.
- **`galactic-band/pass.ts` + `pass.test.ts`:** Added pre-`absS` `!ctx?.view || !ctx.frameUniforms || !ctx.encoder` guard, resolved `shared?.hasDepth && shared.encoder` and standalone `beginRenderPass`/`colorView`/`depthView` guards prior to `writeBuffer`, wrapped `rp?.end()` in nested `try/finally` so attachment views always clear, and added unit coverage.
- **`building/pass.ts` + `building.test.ts`:** Added `!ctx?.view || !ctx.frameUniforms || !ctx.encoder`, `shared.encoder` check, pre-`writeBuffer` standalone render-pass/view guards, upgraded 3-arg `applySharedColorViewport(pass, fbW, fbH)` to 5-arg `applySharedColorViewport(pass, hifi.targets?.internalWidth, hifi.targets?.internalHeight, ctx.width, ctx.height)` (handling invalid `internalHeight = 0` per-axis fallback), and added unit coverage.
- **`sky-living-artefact/pass.ts` + `lifecycle.test.ts`:** Added `!ctx.frameUniforms || !ctx.encoder`, `shared.encoder` check, and pre-`writeBuffer` standalone render-pass/view guards with unit coverage.

## 4. Verification
- `pnpm exec biome check`: Clean (`0` fixes).
- `pnpm --filter @arcward/render exec tsc --noEmit`: Clean (`exit 0`).
- Targeted unit tests (`arch-optics`, `building`, `sky-living-artefact`, `galactic-band`): `7/7` files, `45/45` tests passed.
- Per-file `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated`:
  - `src/arch-optics/pass.browser.test.ts`: `1/1` (`0.083 ms` warm CPU)
  - `src/building/pass.browser.test.ts`: `3/3` (`1080p p50=0.1364 ms`, `1440p p50=0.2957 ms`)
  - `src/galactic-band/pass.browser.test.ts`: `3/3` (`f16=true sw=false p50=0.2018ms`, `0.0220 ms/frame` CPU)
  - `src/sky-living-artefact/pass.browser.test.ts`: `2/2`
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1`
- Full `@arcward/render` node suite (`vitest run --project node`), `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web run build`, `#8544` IP check, and `git merge-tree --write-tree origin/main HEAD`: all re-verified after final rebase/edit before push.
