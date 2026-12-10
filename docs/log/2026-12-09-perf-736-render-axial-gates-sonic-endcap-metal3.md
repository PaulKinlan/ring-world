# Session Log: Metal 3 Profiling & Optimization for `endcap-veil`, `axial-beams`, `craft-boost-gates`, and `craft-sonic-cone`

- **Date:** 2026-12-09
- **Agent / Model:** `render-terrain` (`[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-736-render-axial-gates-sonic-endcap-metal3`
- **Issue Refs:** `Refs #736, #2280`
- **Scope:** `packages/render/src/{axial-beams,craft-boost-gates,craft-sonic-cone,endcap-veil}/{*.wgsl,*pass*.ts,*pass*.test.ts}` and this log (`0` edits to `placement.ts`, `model.ts`, `mesh.ts`, `types.ts`, `courses.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`).

## Methodology

All GPU measurements were run serialized under `[gpu-lock]` on native Apple Silicon Metal 3 Chromium (`adapter: apple metal-3`, `shader-f16: true`, `timestamp-query: true`) with `--enable-dawn-features=disable_timestamp_query_quantization`, preceded by `--dry` Vite transform and `--swift` SwiftShader validation/parity preflights (`errors: []`). Each ABBA candidate benchmark executed a `512`-workgroup (`64`-iter) compute clock-lock warmup pass followed by 26 `[A, B, B, A]` / `[B, A, A, B]` frames (discarding the first 6 warmup frames -> `n = 40` pass samples) at `2560x1440` Open (`occ=false`), `2560x1440` half-occluded (`occ=true`, reversed-Z `0.25` lower half), and `1920x1080` Open (`occ=false`). Image parity was checked on `rgba16float` readbacks against both live `f16` baseline and pure-`f32` reference (`>= 99.99% <= 1e-3`, `0` occlusion bleeds, `0` NaNs).

Per task acceptance rules, WGSL changes were retained **only** where Apple Metal 3 measured a verified `>= 5%` speedup with `>= 99.99% <= 1e-3` parity; empirically Pareto / sub-5% passes kept `0` `.wgsl` diff while receiving safe `pass.ts` encode/lifecycle hygiene and unit test coverage.

## 1. Kept Optimization (`>= 5%` Win): `EndcapVeilPass` (`endcap-veil`)

- **Files:** `packages/render/src/endcap-veil/{endcap-veil.wgsl,pass.ts,pass.test.ts}`
- **What changed:**
  1. **Hardware Early-Z specialization (`EV_HW_DEPTH`):** Added `override EV_HW_DEPTH: bool = false;` in `endcap-veil.wgsl`, specialized `endcap-veil (ro-depth)` in `EndcapVeilPass.init` with `fragment.constants = { EV_HW_DEPTH: 1 }` and `depthStencil = { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' }` while keeping the `depthless` pipeline (`EV_HW_DEPTH: 0`) for non-depth coalescing / standalone color passes (`if (!EV_HW_DEPTH)` guards `textureLoad(depthTex)` after `if (!hit.valid)`). Supports synchronous `createRenderPipeline` fallback when `createRenderPipelineAsync` is absent.
  2. **VS ray + flat trig hoisting (`VsOut` compact `vec4<ev_f>`):** Moved camera view-ray reconstruction and wrapped spoke/mist phase math (`cos(spokeOff)`, `sin(spokeOff)`, wrapped `mistOff`, `strength`) into `vs_main`.
  3. **Zero-`atan2`, zero-FS-`cos`, `6x exp2`, lazy `sqrt(rayLen2)`:** Replaced per-pixel `normalize(in.ray)` and `atan2(qx, -qz)` + `cos(6 * phi + off)` with lazy `t * sqrt(rayLen2)` inside `evIntersectEndcap`, fast single-cap evaluation for `|u0Norm| <= 1.0`, complex 6th-power `(c6, s6)` spoke math from `inverseSqrt(q2)`, `6x exp2(... * EV_LOG2E)` with radial cutoffs (`r2 < 0.48`, `abs(dr1) < 0.13`, `abs(dr2) < 0.20`), and `ev_f` (`f16` / pure-`f32` fallback) shading preserving literal `smoothstep(lo, hi, ...)` invariants.
  4. **`pass.ts` encode guards:** Guarded missing `ctx.frameUniforms` and non-callable standalone `ctx.encoder.beginRenderPass` before `device.queue.writeBuffer`.

### Measured Apple Metal 3 Results (`EndcapVeilPass`, Live Commit vs `HEAD` Baseline, `batch = 16`, `errors = []`)

| Case | `a.iqm` -> `b.iqm` | IQM Delta | p10 Delta | p50 Delta | Paired Med | Parity `ro` (`f16`) | Parity `dl` (`f16`) | Parity `f32` Fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `2560x1440` Open (`occ=false`) | `0.33495 -> 0.30516 ms` | **`-8.89%`** | `-37.15%` | `-14.34%` | **`-8.83%`** | **`100%`** (`max=0.000488`) | **`100%`** (`max=0.000488`) | **`100%`** (`max=0.000122`) |
| `2560x1440` Occ (`occ=true`) | `0.25745 -> 0.21453 ms` | **`-16.67%`** | `-62.18%` | `-26.74%` | **`-16.86%`** | **`100%`** (`0` bleeds) | **`100%`** (`max=0.000488`) | **`100%`** (`max=0.000122`) |
| `1920x1080` Open (`occ=false`) | `0.19084 -> 0.17343 ms` | **`-9.12%`** | `-36.62%` | `-14.52%` | **`-8.82%`** | **`100%`** (`max=0.000488`) | **`100%`** (`max=0.000488`) | **`100%`** (`max=0.000122`) |

Depthless (`EV_HW_DEPTH: 0`) ABBA in R3 measured `-6.97%` (`1440p` Open), `-9.35%` (`1440p` Occ), and `-7.22%` (`1080p` Open) IQM at `100% <= 1e-3` parity.

## 2. Empirically Verified Pareto Passes (`0` `.wgsl` Edits + `pass.ts` Hygiene & Tests)

1. **`AxialBeamsPass` (`axial-beams.wgsl` unchanged; `pass.ts`, `pass.test.ts` updated):**
   - Already reconstructs `out.ray` in VS, runs `exp2` and pre-wrapped `ab_f` accumulators. Metal 3 R1/R2 experiments (`skip_win` `+0.11%..+0.97%`, `skip_hoist` `+0.75%..+1.25%`, `all_f32` `+2.15%..+4.60%` regression, `nowrap_f16` `-0.67%..+0.05%`, `fast_atan_f16` `-1.44%/-1.56%/+3.56%` `pairMed=-0.68%`) confirmed `< 5%` headroom without degrading sample count or `<= 1e-3` noise parity.
   - `pass.ts` adds missing `ctx.frameUniforms` and non-callable standalone `ctx.encoder.beginRenderPass` guards before `writeBuffer`; `pass.test.ts` covers those guards.
2. **`CraftBoostGatesPass` (`gates.wgsl` unchanged; `pass.ts`, `pass.test.ts` updated):**
   - Metal 3 R1–R3 testing across 16 close-up overlapping gates (`~59%` screen fill) showed ALU/no-discard/`exp2` (`nodisc_exp2`) at `+0.04%..+1.93%` IQM; adding HW depth + `16 B` `GateVOut` (`cbg_r3_16b`) yielded `-3.67%` IQM (`1440p` Open), `-4.66%` (`1080p` Open), and `-10.85%` (`1440p` Occ) at `99.960% <= 1e-3` vs live `f16` (`< 99.99%` bar, with baseline `f16` vs `f32` already differing due to `gf16` annulus arithmetic). With Open frames below `5%` and `draw(4, instanceCount)` contractually fixed, `gates.wgsl` stays untouched.
   - `pass.ts` adds `#destroyed`, `usingF16`, and pre-`writeBuffer` missing `colorView` / non-callable standalone `beginRenderPass` checks; `pass.test.ts` covers these paths.
3. **`CraftSonicConePass` (`sonic-cone.wgsl` unchanged; `pass.ts`, `pass.test.ts` updated):**
   - Already uses `scf16`, `depthWriteEnabled: false`, `depthCompare: 'greater-equal'`, `0` `discard;`, and uniform fast-skips. Metal 3 R1–R3 experiments showed `hoist_f16` regressed `+5.28%` IQM (`VOut` growth `18 B -> 34 B`), `compact14b_f16` stayed within noise (`pairMed -3.17% / +1.58% / -3.28%`), `all_f32` lost `+2.01%..+4.94%` paired, and `sc_r3_vs1trig` measured `-0.89% / +0.01% / -1.41%` IQM.
   - `pass.ts` tightens `coalesced = Boolean(shared?.encoder && shared.hasDepth)` and guards non-coalesced missing `beginRenderPass` before `writeBuffer`; `pass.test.ts` verifies `0` encode `writeBuffer` calls.

## Code-Freeze Verification (Observed Run Outputs Prior to Final Log)

- `biome check --vcs-enabled=false` (`8` modified `.ts` files): `0` errors (`24ms`).
- `tsc -p packages/render/tsconfig.json --noEmit`: `exit 0`.
- Targeted `@arcward/render` node tests (`src/axial-beams`, `src/craft-boost-gates`, `src/craft-sonic-cone`, `src/endcap-veil`): `5/5` files, `24/24` PASS (`1.11s`); `packEndcapVeilInto` `0.03333 ms` (`33,333.0 ns/frame`), `packAxialBeamsInto` `640.6 ns/frame`, `craft-sonic-cone` `packUniforms(64f)` `0.0539 ms`.
- Full `@arcward/render` node suite (`vitest run --project node`): `277/277` files, `1,730/1,730` tests PASS (`14.52s`).
- Sequential single-file WebGPU browser suites (`vitest run --project chromium-isolated --no-file-parallelism` on Apple Metal 3 `f16=true, sw=false`):
  - `src/endcap-veil/pass.browser.test.ts`: `2/2` PASS (`296ms` tests, `2.92s`, `1080p CPU encode: 0.0500 ms`)
  - `src/axial-beams/pass.browser.test.ts`: `3/3` PASS (`138ms` tests, `1.48s`, `1080p CPU encode: 0.0600 ms`, `GPU p50=1.1007ms p95=1.2697ms`)
  - `src/craft-boost-gates/pass.browser.test.ts`: `1/1` PASS (`143ms` tests, `1.39s`)
  - `src/craft-sonic-cone/pass.browser.test.ts`: `2/2` PASS (`158ms` tests, `1.58s`, `1080p GPU p50=0.4948 ms p95=0.5495 ms`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`42ms` tests, `899ms`)
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` repo checks PASS.
- `pnpm --filter @arcward/web build`: `✓ built in 1.30s`.
- `#8544` IP diff check on `+` lines vs `HEAD`: `0` hits (`HEAD_IP_ADDED_CLEAN=0`).
