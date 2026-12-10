# Session Log: SkyDelightersPass Dusk Corona ALU & `shader-f16` Optimization on Metal 3 (`#794`, `#736`)

- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-794-render-sky-delighters-dusk-metal3` (pushed off `origin/main`)
- **Refs:** `#736`, `#794`, `#2280`
- **Files Changed (strictly `sky-delighters/*` WGSL/pass/test scope; `0` edits to `bounds.ts`, `schedule.ts`, `index.ts`, `public.ts`, or `packages/core`):**
  - `packages/render/src/sky-delighters/delighters.wgsl`
  - `packages/render/src/sky-delighters/pass.ts`
  - `packages/render/src/sky-delighters/pass.test.ts`
  - `docs/log/2026-12-09-perf-794-render-sky-delighters-dusk-metal3.md`

## Root Cause (Apple Metal 3 X-Ray)

- Default dusk (`star.angularRadiusRad = 0.005`, post-`#1817` / `#2550` coalescing + Phase 2 `SD_KIND` specialization) runs at `9-19 us`, whereas a wide dusk/eclipse corona (`star.angularRadiusRad = 0.08`, `1440p` high-quality eclipse ingress) runs at `0.144-0.207 ms` (`1x`) and `0.968 ms` (`8x`).
- Nulling `fs` (`D_no_fs`) dropped `8x` wide corona from `0.9594 ms` to `0.1025 ms` (`-89.32%`), proving `89%` of GPU time sat in `evalCoronaQuad` fragment ALU (`dpdx`/`dpdy`, `acos()`, tangent subtractions `dir - starDir * cosA` & `dir - jewelDir * cosJewel`, repeated divisions, `+`/`-60 deg` ray rotation setup, and `smoothstep`/`mix`/tint products).

## Changes Implemented

1. **Conditional `shader-f16` with pure-`f32` fallback (`pass.ts`, `delighters.wgsl`):**
   - Added `buildSkyDelightersShaderWgsl(useF16)` with `sdf16` / `sdvec3` WGSL aliases (`f16` / `vec3<f16>` when `device.features.has('shader-f16')` is true, pure `f32` otherwise), keeping `SKY_DELIGHTERS_SHADER_WGSL = buildSkyDelightersShaderWgsl(false)` for callers/tests.
   - Factored HDR `baseTint = q.b.xyz` out of all four corona radiance components into one final `f32` `baseTint * vec3<f32>(accum16)` product so normalized weights (`streamers`, `penumbraArc`, relative corona tints) evaluate in `f16` without HDR quantization loss.
2. **Vertex-precomputed `flatB` + tangent basis reuse + small-angle series (`delighters.wgsl`):**
   - Packed the per-quad relative warm corona tint `mix(vec3(1.0), vec3(1.22, 0.68, 0.28), fl * 0.55)` into `flatB.xyz` and `dot(jewelDir, quad.c.xyz)` into `flatB.w` for `QUAD_KIND_CORONA` (previously unused `(0, 0, 0, 0)`).
   - Replaced unconditional `acos(cosA)` and inside-cone `acos(cosJewel)^2` with a 3-term small-angle series (`u = max(1 - cos, 0)`, error `<= 1.4e-5 rad` over `[0, 0.8] rad`, eliminating `sqrt()` inside the jewel branch too).
   - Eliminated per-fragment `rel` / `jRel` `vec3` subtractions and duplicate `dot()` calls via `px = dot(dir, diamondDir)`, shared `py = jy = dot(dir, ortho)`, and `jx = px - cosJewel * flatB.w`.
   - Replaced repeated `/ bloomW2`, `/ max(0.32, pixNorm)`, `/ max(0.62, pixNorm)`, `/ rayW2`, and `/ rayL2` divisions with hoisted reciprocals and quadratic `+/-60 deg` ray symmetry (`aR = 0.75*jx^2 + 0.25*jy^2`, `bR = 0.8660254*jx*jy`, `cR = 0.25*jx^2 + 0.75*jy^2`).
3. **Unit tests (`pass.test.ts`):**
   - Added test coverage verifying `buildSkyDelightersShaderWgsl(true/false)` `f16`/`f32` alias selection, `SkyDelightersPass.init()` feature detection, zero `pow()`, `flatB` precomputation, and `<= 2e-5` series bounds.

## Measurements (Real Apple Metal 3 Clock-Locked ABBA, `hasF16: true, hasTs: true, gpuErrors: []`)

Comparing working-tree `SkyDelightersPass` (`live_f16` on Metal 3 and `fallback_f32` forcing `shader-f16` off) against `origin/main` (`4x6` interleaved `ABBA/BAAB` rounds, `p10` and paired median delta, `rgba16float` parity over full framebuffer):

| Scene | Mode | 1x Base p10 -> Cand p10 (Delta p10 / Paired) | 8x Base p10 -> Cand p10 (Delta p10 / Paired) | `<= 1e-3` Rel Parity (`gt1e3Rel` / `maxAbs` / NaNs) |
| --- | --- | --- | --- | --- |
| `dusk_wide_corona_1440p` (`2560x1440`, `alpha=0.08`) | `live_f16` | `0.2067 -> 0.1792 ms` (`-13.31%` / `-11.12%`) | `0.9683 -> 0.8522 ms` (`-11.99%` / `-11.94%`) | `99.99238%` (`281 / 3,686,400`, `0.007813`, `0`) |
| `dusk_wide_corona_1440p` (`2560x1440`, `alpha=0.08`) | `fallback_f32` | `0.1438 -> 0.1337 ms` (`-7.04%` / `-7.60%`) | `0.9655 -> 0.8806 ms` (`-8.79%` / `-9.02%`) | `100.000%` (`0 / 3,686,400`, `0.003906`, `0`) |
| `dusk_wide_corona_1080p` (`1920x1080`, `alpha=0.08`) | `live_f16` | `0.0828 -> 0.0751 ms` (`-9.36%` / `-9.76%`) | `0.5492 -> 0.4859 ms` (`-11.52%` / `-13.76%`) | `99.99166%` (`173 / 2,073,600`, `0.007813`, `0`) |
| `dusk_wide_corona_1080p` (`1920x1080`, `alpha=0.08`) | `fallback_f32` | `0.0835 -> 0.0774 ms` (`-7.29%` / `-7.35%`) | `0.5572 -> 0.5075 ms` (`-8.91%` / `-12.63%`) | `100.000%` (`0 / 2,073,600`, `0.003906`, `0`) |
| `dusk_default_corona_1440p` (`alpha=0.005`) | `live_f16` | `0.0665 -> 0.0648 ms` (`-2.51%`) | — | `99.99997%` (`1 / 3,686,400`, `0.003906`, `0`) |
| `night_arch_1440p` (sisters + meteors + storms) | `live_f16` | `0.0112 -> 0.0107 ms` (`-4.47%`) | — | `100.000%` (`0`, `0`, `0`) |

## Verification

- `npx biome check` on changed `sky-delighters/*` files and log
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/`: `3/3` files, `22/22` tests PASS
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (Apple Metal 3): `2/2` files, `5/5` tests PASS in `2.06s` (`[sky-delighters] warm frame CPU 0.107 ms (raw=0.107 ms, factor=1.00x)`)
- `node tools/check/src/cli.ts`: all 16 checks PASS
- `pnpm --filter @arcward/web run build`: `1,740` modules, PASS
