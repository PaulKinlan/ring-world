# Performance Log: `IceHaloPass` Apple Metal 3 GPU Optimization (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`swarm-render-sky`)
- **Branch:** `antigravity/perf-736-render-ice-halo-metal3`
- **Scope:** `packages/render/src/ice-halo/{ice-halo.wgsl,pass.ts,pass.test.ts}`, `docs/log/2026-12-09-perf-736-render-ice-halo-metal3.md` (`0` edits outside `ice-halo/` and `docs/log/`).

## What Changed

1. **Vertex-Stage Cone-Ellipse Bounding Quad & Linear Projection Hoist (`packages/render/src/ice-halo/ice-halo.wgsl`):**
   - Computes the exact screen-space NDC bounding rectangle (`x0..x1`, `y0..y1`) of the halo visibility cone (`cosAngle >= 0.795`, margin around the `cosAngle >= 0.80` annulus) whenever `sz = dot(sunDir, camForward) > 0.625` (falling back seamlessly to fullscreen `[-1, 1]^2` for `sz <= 0.625` and clipping off-screen cones at `z = 2.0`), rasterizing a `draw(6)` bounding quad (`1` draw call) instead of a fullscreen triangle.
   - Hoists `out.ray` and linear scalar products `out.linDots = vec2<f32>(dot(ray, sunDir), dot(ray.xy, parhelicRight.xy))` into the vertex shader (`1` extra `vec2` varying, eliminating per-pixel `rawDir` reconstruction and both world-space dot products across all fragments) and checks `[0.80, 0.945]` `cosAngle` early-out before `horizonFade` or dispersion math.
   - Replaces 7 per-fragment Gaussian `d / sigma` divisions with vectorized pre-inverted `ihBandProfile3`, narrows the sundog branch via `absDElev < 0.16 && sideDot > 0.22`, and introduces `override IH_USE_SPEC: bool` and `override IH_HAS_SUNDOG: bool`.

2. **`shader-f16` Feature Gate, `pure-f32` Fallback, Specialized Pipelines & Viewport Hygiene (`packages/render/src/ice-halo/pass.ts`):**
   - Exports `buildIceHaloShaderWgsl(useShaderF16 = false)` keeping `ICE_HALO_SHADER_WGSL = buildIceHaloShaderWgsl(false)` as the pure-`f32` fallback (`0` `enable f16;`). Under `device.features?.has('shader-f16') === true`, uses `f16` dispersion/shading with `exp2(norm * norm * f16(-0.72134752))` and `f32`-cycle-reduced 1-parameter Bhaskara `f16` `sin` for cirrus veil shimmer.
   - Compiles specialized `[noSundog, withSundog]` render pipelines (`IH_USE_SPEC = 1`, `IH_HAS_SUNDOG = 0 | 1`) alongside the unspecialized fallback (`IH_USE_SPEC = 0`), guarded by `#initToken` and cleared in `destroy()`.
   - Upgrades both coalesced `sharedColorPass` and standalone `beginRenderPass` to 5-argument `applySharedColorViewport(..., targetW, targetH, ctx.width, ctx.height)` inside nested `try/finally`.

3. **Unit Tests (`packages/render/src/ice-halo/pass.test.ts`):**
   - Covers `buildIceHaloShaderWgsl(true)` vs `(false)` fallback invariants, `device.features.has('shader-f16')` gating, specialized `IH_HAS_SUNDOG = 0 | 1` dispatch, standalone dynamic-resolution viewport/scissor application, and cached `#passDesc` reuse.

## Measurements (Apple Metal 3 Clock-Locked Interleaved ABBA vs `origin/main`)

Measured via WebGPU timestamp queries (`10` quads x `4` `[A,B,B,A]`/`[B,A,A,B]` passes x `8` draws/pass, `gpuErrors: []`, `arch: metal-3`, `shader-f16` + `timestamp-query`, `rgba16float` parity over `1,382,400` / `777,600` sampled pixels):

| Scenario | Candidate | Baseline -> Cand Median (ms) | Paired Median Delta | `<= 1e-3` Parity | `gt1e3` | Max Abs Diff | NaNs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `IH_1440_sun` (`2560x1440`) | `IH_origin_main` | `0.21752 -> 0.21246` | `+0.19%` | `100.0000%` | `0` | `0.00000` | `0` |
| `IH_1440_sun` (`2560x1440`) | `IH_live_f16` | `0.16355 -> 0.16061` | **`-10.42%`** | `100.0000%` | `0` | `0.00073` | `0` |
| `IH_1440_sun` (`2560x1440`) | `IH_fallback_f32` | `0.18912 -> 0.15773` | **`-7.91%`** | `100.0000%` | `0` | `0.00024` | `0` |
| `IH_1440_side` (`2560x1440`) | `IH_origin_main` | `0.14646 -> 0.16147` | `+0.01%` | `100.0000%` | `0` | `0.00000` | `0` |
| `IH_1440_side` (`2560x1440`) | `IH_live_f16` | `0.11775 -> 0.10658` | **`-12.92%`** | `100.0000%` | `0` | `0.00049` | `0` |
| `IH_1440_side` (`2560x1440`) | `IH_fallback_f32` | `0.12427 -> 0.12156` | **`-10.95%`** | `100.0000%` | `0` | `0.00024` | `0` |
| `IH_1440_low_sz` (`sz <= 0.625`) | `IH_live_f16` | `0.13900 -> 0.11853` | **`-6.13%`** | `100.0000%` | `0` | `0.00049` | `0` |
| `IH_1440_low_sz` (`sz <= 0.625`) | `IH_fallback_f32` | `0.12984 -> 0.12389` | **`-4.66%`** | `100.0000%` | `0` | `0.00024` | `0` |
| `IH_1440_nosundog` (`IH_HAS_SUNDOG=0`) | `IH_live_f16` | `0.13567 -> 0.12472` | **`-10.01%`** | `100.0000%` | `0` | `0.00049` | `0` |
| `IH_1440_nosundog` (`IH_HAS_SUNDOG=0`) | `IH_fallback_f32` | `0.13798 -> 0.12866` | **`-7.45%`** | `100.0000%` | `0` | `0.00024` | `0` |
| `IH_1080_sun` (`1920x1080`) | `IH_live_f16` | `0.09523 -> 0.08586` | **`-10.51%`** | `100.0000%` | `0` | `0.00049` | `0` |
| `IH_1080_sun` (`1920x1080`) | `IH_fallback_f32` | `0.10027 -> 0.09273` | **`-7.67%`** | `100.0000%` | `0` | `0.00024` | `0` |

## Other Sky/Atmosphere Passes Profiled & Left Untouched (`0` Churn)

- **`NoctilucentPass` (`noctilucent/`):** Hard threshold cutoffs (`veilMask <= 0.004`, `filament <= 0.005`) introduce `0.002` step cliffs under `f16` trig/shade (`N_POLY3_F16_NOFP` `-4.88% / -5.00%` at `99.968% <= 1e-3`, `gt1e3 = 882/489`; `N_POLY3_HYB_NOFP` `-3.23%` at `99.986%`); stays cleanly untouched.
- **`GalacticBandPass` (`galactic-band/`):** `-3.85%` (`1440p`) / `-3.95%` (`1080p`) at `100.0000%` (`< 5%` threshold); untouched.
- **`ValleyMistPass` (`valley-mist/`):** `-1.96%` (`1440p`) / `-1.87%` (`1080p`, TBDR blend-ROP bound); untouched.
- **`ResolvePass` (`resolve/`):** `R1_wgcol` `+13.28%` regression, `R_DELTA_F16` `-3.5%` at `96.75%`; untouched.
- **`TerminatorWeatherPass` (`weather-terminator/`):** `+1.21%` (`1440p`, blend-ROP + discrete cell-hash cliff); untouched.
- **`WeatherPass` (`weather/`), `ArchOpticsPass` (`arch-optics/`):** TBDR ROP / depth-compare bound (`-0.14%..+0.07%`; `discard` regresses `+40.48%`); untouched.

## Verification

- `pnpm exec biome check packages/render/src/ice-halo/ docs/log/2026-12-09-perf-736-render-ice-halo-metal3.md` -> PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` -> PASS (`0` errors)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/ice-halo/` -> PASS (`1/1` file, `4/4` tests)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/ice-halo/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` -> PASS on Metal 3 (`2/2` files, `2/2` tests in `2.67s`, `warm frame CPU=0.045 ms`)
- `node tools/check/src/cli.ts` -> PASS (`16/16` checks)
- `pnpm --filter @arcward/web run build` -> PASS

## Unfinished

- Ready for coordinator review/PR creation; worktree detached cleanly onto `origin/main`.
