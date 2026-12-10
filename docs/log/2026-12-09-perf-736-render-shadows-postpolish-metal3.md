# 2026-12-09 — Core `shadows/` Post-Polish Apple Metal 3 Profiling & Guard Hardening (`#736`, `#2280`)

- **Tool / Model:** Antigravity (`light`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-shadows-postpolish-metal3`
- **Issue Refs:** `Refs #736, #2280`
- **Scope (`owns`):** `packages/render/src/shadows/{contact.wgsl,contact.ts,contact-pass.ts,pass.ts,heightfield.ts,cascade-part.ts,producers.test.ts,lifecycle.test.ts}` and this log (`0` edits to `heightfield-march.wgsl`, `heightfield-blit.wgsl`, `shadow-sample.wgsl`, `packages/core`, or `pnpm-lock.yaml`).

## Summary

Profiled `packages/render/src/shadows/` on Apple Metal 3 (`chromium`, `shader-f16`, timestamp queries) post-`#3558`, testing workgroup layouts, `textureGather` vs `textureLoad` bilinear fetch, and loop-invariant hoisting across `HeightfieldPart` and `ContactShadowPass`, alongside defensive encode-guard hardening across the shadow passes:

1. **Verified `>= 5%` Win Kept — `ContactShadowPass` `@workgroup_size(8, 8)` (`contact.wgsl`, `contact.ts`):**
   - Shrinking `csContact` threadgroups from `(16, 16)` (`256` threads) to `(8, 8)` (`64` threads) and matching host `dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8))` reduces register/occupancy pressure and improves 2D tile locality on Apple Metal 3 without altering a single ULP of output (`100%` within `1e-3`, `maxAbsDiff = 0`, `0` NaNs across all specializations).
   - Pure-`f32` fallback (`!shader-f16`) also runs `-6.42%` faster at `2560x1440` (`-9.67%` on SwiftShader `320x180`), with `100%` parity (`maxAbsDiff = 0`).
2. **Pareto No-Churn Confirmed on `heightfield-march.wgsl`:**
   - R1 (`#3558` `f16` vs `f32`, `textureGather`, `8x16`/`16x4`/`32x2`) and R2 (loop-invariant `rayH`/`w` recurrence hoisting `-1.16%`) all fell below the `>= 5%` keep bar on production `16`-row dispatches, so `heightfield-march.wgsl`, `heightfield-blit.wgsl`, and `shadow-sample.wgsl` were left untouched (`0` `.wgsl` churn).
3. **Pre-`writeBuffer` / Null-Context / `#blitBind` Guards Hardened:**
   - `ContactShadowPass.encode`: guards `this.#destroyed || !encoder || !resources || resources.destroyed || !frameUniforms || !depthView` cleanly.
   - `ContactShadowsRenderPass.encode`: guards `!resources || resources.destroyed || !contact || !baseCtx?.encoder`, releases target safely if `!ctx.prepassRan || !targets`, and guards `!ctx.frameUniforms || !ctx.depthView` ahead of `contact.encode`.
   - `ShadowsPass.encode`: guards `!resources || resources.destroyed || !ctx?.encoder || !ctx.view || !ctx.ring`.
   - `HeightfieldPart.encode`: guards `!device || !ring || !resources || resources.destroyed || !ctx?.encoder || !ctx.view`, and checks `source.generation !== this.#sourceGeneration || !this.#blitBind` so initial `generation === -1` terrain sources still build `#blitBind` before dispatching.
   - `CascadeShadowPart.encode`: guards `!device || !casterBuffer || !resources || resources.destroyed || !ctx?.encoder || !ctx.view || !ctx.ring` plus finite positive `circumferenceM` and finite `ts0`/`s`/`u`/`h` before mutating uniforms or writing `casterBuffer`.

## Apple Metal 3 Timestamp & Parity Measurements

Method: isolated WebGPU compute passes on Apple Metal 3 (`channel: 'chromium'`, `shader-f16`), serialized ABBA interleaving (`6` rounds, `4` warmups, `8 ms` cool-down between timed passes; single-pass-per-submit cold clocks), calibrated with `SELF_START`/`SELF_END` identity gates, and verified pixel-by-pixel on GPU (`maxAbsDiff`, `within1e3`, `nanCount`).

### R1 & R2 Shader Ablations (`packages/render/src/shadows/`)

| Probe | Resolution / Specialization | Baseline (`p10 ms`) | Candidate (`p10 ms`) | `p10` Delta | Paired Median Delta | Parity (`<=1e-3` / `maxAbsDiff` / `NaN`) | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| `HF_SELF_START` | `256x256` `16`-row | `0.2043` | `0.2048` | `+0.25%` | `+0.22%` | — | Calibration OK |
| `HF_f16_vs_f32_16rows` | `256x256` `16`-row | `0.2034` | `0.2055` | `+1.04%` | — | `100%` / `0` / `0` | Parity OK |
| `HF_wg8x16_16rows` | `256x256` `16`-row | `0.2045` | `0.2042` | `-0.12%` | `-0.82%` | — | Drop (`< 5%`) |
| `HF_wg16x4_16rows` | `256x256` `16`-row | — | — | `+3.36%` | — | — | Drop (slower) |
| `HF_wg32x2_16rows` | `256x256` `16`-row | — | — | `+11.02%` | — | — | Drop (slower) |
| `HF_gather_16rows` | `256x256` `16`-row (`textureGather`) | — | — | `-2.02%` | `-2.75%` | `100%` / `0` / `0` | Drop (`< 5%`) |
| `HF_gather_256rows` | `256x256` `256`-row (`textureGather`) | — | — | `-3.85%` | `-4.81%` | — | Drop (`< 5%`) |
| `HF_hoist_16rows` | `256x256` `16`-row recurrence hoist | `0.2048` | `0.2024` | `-1.16%` | `-1.13%` | `100%` / `0` / `0` | Drop (`< 5%`) |
| `CS_wg8x8_1440` | `2560x1440` `f16` `(8,8)` vs `(16,16)` | `2.7970` | `2.6157` | **`-6.48%`** | **`-6.40%`** | `100%` / `0` / `0` | **KEEP** |
| `CS_wg8x8_1080` | `1920x1080` `f16` `(8,8)` vs `(16,16)` | `1.5791` | `1.4676` | **`-7.06%`** | **`-7.12%`** | `100%` / `0` / `0` | **KEEP** |
| `CS_wg16x8_1440` | `2560x1440` `f16` `(16,8)` vs `(16,16)` | — | — | `+0.63%` | — | — | Drop |
| `CS_wg32x8_1440` | `2560x1440` `f16` `(32,8)` vs `(16,16)` | — | — | `+7.74%` | — | — | Drop |
| `CS_8x4_vs_8x8_1440` | `2560x1440` `f16` `(8,4)` vs `(8,8)` | `2.6181` | `2.7468` | `+4.92%` | `+5.38%` | `100%` / `0` / `0` | Confirm `(8,8)` |
| `CS_4x8_vs_8x8_1440` | `2560x1440` `f16` `(4,8)` vs `(8,8)` | `2.6135` | `2.7165` | `+3.94%` | `+4.31%` | `100%` / `0` / `0` | Confirm `(8,8)` |
| `CS_quad_vs_8x8_1440` | `2560x1440` `f16` `3x4` quad batch vs `(8,8)` | `2.6152` | `2.6959` | `+3.09%` | `+3.13%` | `100%` / `0` / `0` | Confirm `(8,8)` |

### Live Built Export Verification (`CONTACT_SHADER_WGSL` & `CONTACT_SHADER_F16_WGSL` vs `origin/main` post-`#4065`)

- Calibration: `SELF_START_1440` `+0.01%` p10 (`-0.02%` paired); `SELF_END_1440` `+0.06%` p10 (`+0.11%` paired); `0` GPU errors.
- `LIVE_f16_1440` (`CS_HAS_NR=1, CS_SAME_DIMS=1, CS_REDUCED_MOTION=0`): `2.8061 -> 2.6257 ms p10` (**`-6.43%`**, `p50 2.8095 -> 2.6303 ms`, `3,686,400 px`, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)
- `LIVE_f16_1080` (`CS_HAS_NR=1, CS_SAME_DIMS=1, CS_REDUCED_MOTION=0`): `1.5833 -> 1.4712 ms p10` (**`-7.08%`**, `p50 1.5860 -> 1.4740 ms`, `2,073,600 px`, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)
- `LIVE_f16_noNr_1440` (`CS_HAS_NR=0, CS_SAME_DIMS=0`): `2.0038 -> 1.9126 ms p10` (`-4.55%`, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)
- `LIVE_f16_scaled_1440` (`CS_HAS_NR=1, CS_SAME_DIMS=0`): `3.0385 -> 2.8092 ms p10` (**`-7.55%`**, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)
- `LIVE_f16_rm_1440` (`CS_HAS_NR=1, CS_SAME_DIMS=1, CS_REDUCED_MOTION=1`): `2.8177 -> 2.6407 ms p10` (**`-6.28%`**, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)
- `LIVE_f32_1440` (pure-`f32` fallback): `2.8594 -> 2.6828 ms p10` (**`-6.18%`**, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)
- SwiftShader (`LIVE_f32_swift_320x180`): `1.6174 -> 1.4610 ms p10` (`-9.67%`, `57,600 px`, `100% <= 1e-3`, `maxAbsDiff = 0`, `0` NaNs)

## Verification

- Sequential WebGPU browser suites (`vitest run --project chromium-isolated --no-file-parallelism`):
  - `src/shadows/contact.browser.test.ts`: `2/2` passed
  - `src/shadows/heightfield.browser.test.ts`: `7/7` passed
  - `src/shadows/cascade-part.browser.test.ts`: `8/8` passed
  - `src/shadows/pass.browser.test.ts`: `3/3` passed
  - `src/shadows/lit-wiring.browser.test.ts`: `3/3` passed
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` passed
- Repo/package checks executed after final rebase + log commit: see git branch tip checks.
