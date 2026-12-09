# `ResolvePass` Metal 3 Phase 3 Investigation & Optimization (`Refs #736, #2280`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
**Branch:** `antigravity/perf-736-render-resolve-f16-phase3-metal3`
**Target:** Scoreboard v3's #3 `1440p` bottleneck (`ResolvePass`, baseline `gpu.resolve` `0.565–0.70 ms` on Apple Metal 3).

---

## Summary of Kept Changes (Pure `f32`, Zero Allocation Regressions)

All kept optimizations are strictly scoped to `packages/render/src/resolve/*` with zero API, `packages/core`, lockfile, or workflow changes:

1. **Parallel Unconditional `sampleHistory` Fetch (`packages/render/src/resolve/resolve.wgsl:203-218`)**
   - Removed the four sequential `if (abs(w*) >= 0.045)` conditional branches around the outer 4 bilinear `textureSampleLevel` fetches (`cL, cR, cU, cD`).
   - All 4 outer bilinear taps now issue unconditionally in parallel and accumulate as `sum = centre.rgb * wc + cL * wl + cR * wr + cU * wu + cD * wd`.
   - Eliminates Metal 3 subgroup branch-mask serialization stalls around `sampleHistory` (the `5`-tap Catmull-Rom filter accounted for `~30%` of `csResolve` execution time in X-ray ablation `X_bilinear = -30.09%`, whereas `mean`/`sigma` ALU was `~0%`, `X_noSigma = -0.2%`) and restores exact 1:1 parity with `cubicWeights` / `cubicGain` in `packages/render/src/resolve/reproject.ts`.
2. **Sequential `toWorkFast` Neighborhood Accumulation (`packages/render/src/resolve/resolve-compute.wgsl:79-91`)**
   - Issues all 7 `sceneColor` `textureLoad`s (`rawC..rawD1`) up front so memory latency overlaps cleanly, then converts and accumulates `sum1`, `sum2`, `lo`, and `hi` one `{ let c = toWorkFast(...); ... }` scope at a time rather than keeping 7 `vec3<f32>` values (`21` VGPRs) live simultaneously (`0`-diff bit-exact).
3. **`@workgroup_size(16, 4, 1)` Dispatch Tile (`packages/render/src/resolve/resolve-compute.wgsl:8,123`, `packages/render/src/resolve/pass.ts:54-55`, `packages/render/src/resolve/pass.test.ts:354-358,461,471`)**
   - Updated `WG_SIZE_X = 16`, `WG_SIZE_Y = 4` for both `csResolve` and `csUpscale` and updated dispatch dimension expectations in `pass.test.ts`.

---

## Rejected Hypotheses & Empirical `shader-f16` Evidence (Real Apple Metal 3)

Five rounds (`R1`–`R5`) of real Apple Metal 3 X-ray and ABBA ablations (`compileErrors: []`, `gpuErrors: []`) ruled out `shader-f16` and several non-`f16` changes on `ResolvePass`:

- **Why `shader-f16` was rejected on `ResolvePass`:**
  1. **Tone-mapped HDR precision collapse:** `toWorkFast` maps HDR sky/star radiance (`0..4500+`) into `[0, 8.0)` (`TONE_KNEE = 8.0`), and `fromWork` inverts via `1.0 / max(1.0 - mx * INV_TONE_KNEE, 1.0 / 65536.0)`. Near `8.0`, `f16` `ULP = 0.003906` (and up to `0.5` ULP on `m2` near `576`) caused severe HDR sun/star error (`maxAbs = 518..5302`, `158k–2.8M` `gt1Lsb` in `R1`–`R3`). Even centered delta `f16` (`dc = vec3<f16>(c - centre)`) hit `maxAbs = 596` on HDR checkerboard edges.
  2. **Isolating `f16` to `sampleHistory` (`V7_combo_16x4_f16h`) was slower than pure `f32` `V5_combo_16x4` AND introduced `f16` quantization error:**
     - `1440p_scale1_mix` (`R5`, cool-paced 60 Hz ABBA): `V5_combo_16x4` (`f32`) hit `0.5386 ms p10` / `0.5598 ms p50` (`-19.13%` paired), whereas `V7_combo_16x4_f16h` hit `0.7468 ms p10` / `0.8509 ms p50` (`-14.55%` paired) with `maxAbs: 0.00390625`, `gt1e3: 477789`, `gt1Lsb: 77`, `nan: 0` vs `V5_f32`. (`V8_combo_8x4_f16h`: `0.5643 ms p10` / `0.5873 ms p50`, `-17.72%` paired, `gt1Lsb: 77`.)
     - `1440p_scale075_mix` (`R5`): `V5_combo_16x4` hit `0.5484 ms p10` / `0.5544 ms p50` (`-19.42%` paired); `V7_combo_16x4_f16h` hit `0.5794 ms p10` / `0.6265 ms p50` (`-20.90%` paired, `gt1Lsb: 208`).
     - `1080p_scale1_mix` (`R5`): `V5_combo_16x4` hit `0.3132 ms p10` / `0.3232 ms p50` (`-23.66%` paired); `V7_combo_16x4_f16h` hit `0.3169 ms p10` / `0.3394 ms p50` (`-21.97%` paired, `gt1Lsb: 943`).
- **Rejected non-`f16` experiments:**
  - Precomputing `prevViewProj * invViewProj` in a 1-thread `csReproj` pre-dispatch (`R2` `V_prereproj_m`/`nom`): `0.0%` (`-0.12% .. +0.14%`), hidden behind `sceneDepth`/`motionTex` fetches while introducing `maxAbs = 0.016–0.032` drift.
  - Reordering `reproject` before `toWorkFast` (`R3` `V_reprojFirst`): regressed `+2.93%` (`scale1`) / `+23.08%` (`scale075`).
  - Alternative workgroup shapes: `(32, 1)` regressed `+15.67%`; `(16, 2)` only yielded `-1.24%`.

---

## Final Real Apple Metal 3 Verification (`origin/main` vs `HEAD`)

Measured with `verify-resolve-final.mts` on Chromium with `--use-angle=metal` (`f16: true`, `gpuErrors: []`):

| Scenario | `origin/main` p10 | `HEAD` p10 | `origin/main` p50 | `HEAD` p50 | Paired ABBA Med Delta | `nonFinite` / `neg` |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `1440p_scale1_mix` | `0.6896 ms` | `0.5508 ms` | `0.9961 ms` | `0.8008 ms` | **`-18.06%`** | `0 / 0` |
| `1440p_scale075_mix` | `0.7146 ms` | `0.5779 ms` | `0.9634 ms` | `0.8971 ms` | **`-11.34%`** | `0 / 0` |
| `1440p_nomotion` | `0.6485 ms` | `0.4930 ms` | `0.7010 ms` | `0.5437 ms` | **`-24.19%`** | `0 / 0` |
| `1080p_scale1_mix` | `0.3996 ms` | `0.3121 ms` | `0.4205 ms` | `0.3292 ms` | **`-21.03%`** | `0 / 0` |
| `1080p_scale075_mix` | `0.5043 ms` | `0.3962 ms` | `0.6178 ms` | `0.5042 ms` | **`-12.15%`** | `0 / 0` |
| `1440p_upscale_16x4` | `0.2685 ms` | `0.1991 ms` | `0.3944 ms` | `0.2106 ms` | **`-31.77%`** | `0 / 0` |

**R5 Cool-Paced 60 Hz Clock-Locked ABBA Summary (`ablate-resolve-r5.mts`, `f16: true`, `gpuErrors: []`):**
- `1440p_scale1_mix`: `V0_motion` control `-2.35%` (`1.0336 -> 0.9798 ms p50`); `V1_noCutoff_8x4` `-5.76%` (`0.6860 -> 0.5698 ms p50`); `V4_combo_8x4` `-19.60%` (`0.6952 -> 0.5661 ms p50`); `V5_combo_16x4` **`-19.13%`** (`0.6653 -> 0.5386 ms p10`, `0.6934 -> 0.5598 ms p50`).
- `1440p_scale075_mix`: `V0_motion` control `-0.44%`; `V5_combo_16x4` **`-19.42%`** (`0.6753 -> 0.5484 ms p10`, `0.6891 -> 0.5544 ms p50`).
- `1080p_scale1_mix`: `V0_motion` control `-3.14%`; `V5_combo_16x4` **`-23.66%`** (`0.4041 -> 0.3132 ms p10`, `0.4113 -> 0.3232 ms p50`).

---

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts` (real Apple Metal 3): **PASS** (`2/2` files, `15/15` tests in `5.33s` — `pass.browser.test.ts` `13/13`, `rebase.browser.test.ts` `2/2`).
- `pnpm exec biome check packages/render/src/resolve/`: PASS (verified post-edit).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (verified post-edit).
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/`: PASS (`4/4` files, `52/52` tests — `jitter.test.ts`, `reproject.test.ts`, `pass.test.ts`, `dynres.test.ts`).
- `node tools/check/src/cli.ts`: PASS (verified post-edit).
- `pnpm --filter @arcward/web run build`: PASS (verified post-edit).
