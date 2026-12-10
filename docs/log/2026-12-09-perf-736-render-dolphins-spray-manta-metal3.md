# Session Log: Phase-4 Metal 3 GPU Optimization (`OceanDolphinsPass`, `CliffSprayPass`, `LagoonMantaPass`, `KelpForestPass` Pareto)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-sky` worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-dolphins-spray-manta-metal3`

## Summary

Completed deep hardware Apple Metal 3 GPU profiling, parity verification (`rgba16float`, `<= 1e-3`, `0` NaNs, `0` validation errors), and pure-`f32` fallback verification across the four assigned passes (strictly `0` edits to `placement.ts` across all directories):

1. **`OceanDolphinsPass` (`packages/render/src/ocean-dolphins/`) — Optimized (`-32.36%..-34.98%`)**
   - Culled sub-threshold `gain <= 0.005` instances in `vsMain` via degenerate clip-space vertices, added tight bounding-box early-out gates around `torso`, `dorsalFin`, `tailFluke`, and the trigonometric `sprayCrescent` ripple in `fsMain` while intentionally retaining `discard;` on transparent quad margins (`combinedAlpha <= 0.005`) to avoid unnecessary `rgba16float` framebuffer blend bandwidth, and narrowed color palette / highlight / premultiplied compositing to `odf16`/`odvec3` (pure-`f32` fallback preserved).
   - Hygiene in `pass.ts` & `pass.test.ts`: added `!ctx?.view || !ctx.frameUniforms` and standalone `!ctx.colorView || !ctx.depthView || !ctx.encoder` guards with matching unit assertions (`0` edits to `placement.ts`).

2. **`CliffSprayPass` (`packages/render/src/cliff-spray/`) — Optimized (`-13.86%..-21.15%` `f16`, `-9.83%..-17.77%` `f32` occluded)**
   - Culled `gain <= 0.004` instances in `vsMain`, replaced both `discard;` exits in `fsMain` with `return vec4<f32>(0.0);` (exact no-op under `one` / `one-minus-src-alpha` fixed pipeline, unlocking Metal 3 hardware Early-Z behind occluded terrain/sea cliffs), and evaluated mist/scatter palette & premultiplied compositing in `csf16`/`csvec3` (pure-`f32` fallback preserved).
   - Hygiene in `pass.ts` & `pass.test.ts`: added `!ctx?.view || !ctx.frameUniforms` and standalone render-target/encoder guards, cleared `#colorAttachment.view`/`#depthAttachment.view` in `destroy()`, and added matching unit checks (`0` edits to `placement.ts`).

3. **`LagoonMantaPass` (`packages/render/src/lagoon-manta/`) — Optimized (`-27.19%..-27.85%` `f16`, `-14.66%..-16.91%` `f32`)**
   - Culled `alphaScale <= 0.005` instances in `vsMain`, kept transparent-margin `discard;` exits (`alphaScale <= 0.005`, `r2 > 0.95`, `mask <= 0.01`), gated `cephalicLobes` and `tailMask` bounds on `kind < 0.5` mantas, vectorized the `kind >= 0.5` reef school cluster from six scalar `length()` `sqrt` calls down to packed `lmvec4` / `lmvec2` squared distances plus a single `sqrt(minD2)`, and narrowed non-trig SDF and color blends to `lmf16`/`lmvec3`/`lmvec4` (pure-`f32` fallback preserved).
   - Hygiene in `pass.ts` & `pass.test.ts`: added `!ctx?.view || !ctx.frameUniforms` and standalone target/encoder guards, cleared `#colorAttachment.view`/`#depthAttachment.view` in `destroy()`, and added unit assertions (`0` edits to `placement.ts`).

4. **`KelpForestPass` (`packages/render/src/kelp-forest/`) — Pareto-Optimal (`0` churn, untouched)**
   - Baseline runs cleanly (`0.0187–0.0235 ms` in `K=8` net profiling); safe-`f16` color + `atan2`-free Chebyshev canopy (`KF_safe_f16`) measured `-6.97%` at `1440p` (`0.0235 -> 0.0218 ms`, `< 2 us`) and `-4.61%` at `1080p` (`+0.13% / -1.22%` on `pure-f32`), while full `f16` edge silhouette quantization drifted to `99.976%`. Left completely untouched (`0` churn).

## Apple Metal 3 Hardware Verification (`apple metal-3`, `hasF16: true`, `gpuErrors: []`)

Live-worktree vs `origin/main` Metal 3 ABBA + `rgba16float` parity (`verify-dolphins-spray-manta-final.mjs`):

| Case | Baseline -> Live (ms) | Net Median | p10 | `<= 1e-3` Parity (`gt1e3`, `max`, `nans`) |
| --- | --- | --- | --- | --- |
| `1440p OD_f16` | `0.0968 -> 0.0633` | `-34.67%` | `-34.91%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `1440p OD_f32` | `0.1072 -> 0.0721` | `-33.30%` | `-32.39%` | `100.0000%` (`0`, `0.00024`, `0`) |
| `1080p OD_f16` | `0.0709 -> 0.0466` | `-34.98%` | `-33.98%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `1080p OD_f32` | `0.0671 -> 0.0447` | `-32.36%` | `-34.01%` | `100.0000%` (`0`, `0.00000`, `0`) |
| `1440p CS_open_f16` | `0.0453 -> 0.0382` | `-13.86%` | `-19.07%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `1440p CS_open_f32` | `0.0892 -> 0.0841` | `-7.22%` | `+8.61%` | `100.0000%` (`0`, `0.00024`, `0`) |
| `1440p CS_occ_f16` | `0.1101 -> 0.0959` | `-14.21%` | `-17.26%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `1440p CS_occ_f32` | `0.1256 -> 0.1018` | `-17.77%` | `-9.62%` | `100.0000%` (`0`, `0.00024`, `0`) |
| `1080p CS_open_f16` | `0.0515 -> 0.0369` | `-21.15%` | `-14.72%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `1080p CS_occ_f16` | `0.0418 -> 0.0346` | `-16.01%` | `-12.55%` | `100.0000%` (`0`, `0.00098`, `0`) |
| `1080p CS_occ_f32` | `0.1141 -> 0.1010` | `-9.83%` | `+0.06%` | `100.0000%` (`0`, `0.00024`, `0`) |
| `1440p LM_f16` | `0.0896 -> 0.0656` | `-27.19%` | `-27.57%` | `100.0000%` (`3`, `0.00105`, `0`) |
| `1440p LM_f32` | `0.0973 -> 0.0835` | `-16.91%` | `-16.07%` | `100.0000%` (`0`, `0.00006`, `0`) |
| `1080p LM_f16` | `0.0716 -> 0.0566` | `-27.85%` | `-28.24%` | `100.0000%` (`1`, `0.00100`, `0`) |
| `1080p LM_f32` | `0.0535 -> 0.0464` | `-14.66%` | `-15.59%` | `100.0000%` (`0`, `0.00006`, `0`) |

(`1080p CS_open_f32` measured `0.0448 -> 0.0444 ms` net median `+11.74%`, `100.0000% <= 1e-3`, `gt=0`, `max=0.00024`.)

Browser WebGPU suite on Metal 3 (`chromium-isolated --no-file-parallelism`):
- `src/lagoon-manta/pass.browser.test.ts` (3 tests): `p50=0.1067 ms`, `p95=0.1088 ms` (`f16=true`, `sw=false`, `drawn=128`, `calls=1`)
- `src/cliff-spray/pass.browser.test.ts` (3 tests): `p50=0.2109 ms`, `p95=0.2276 ms` (`f16=true`, `sw=false`, `drawn=38`, `calls=1`)
- `src/ocean-dolphins/pass.browser.test.ts` (3 tests): `p50=0.0905 ms`, `p95=0.1071 ms` (`f16=true`, `sw=false`, `drawn=128`, `calls=1`)
- `src/wgsl/wgsl-compile.browser.test.ts` (1 test): PASS (`4/4` files, `10/10` tests in `1.95s`)

## Checks

- `./node_modules/.bin/biome check` across `ocean-dolphins`, `cliff-spray`, `lagoon-manta`: PASS (`0` fixes)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/ocean-dolphins/ src/cliff-spray/ src/lagoon-manta/`: `3/3` files, `12/12` tests PASS
- `node tools/check/src/cli.ts`: all 17 checks PASS
- `pnpm --filter @arcward/web run build`: PASS (`1,871` modules)
