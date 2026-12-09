# Session Log: InscriptionPass Apple Metal 3 Phase 2 (`#736`, `#2280`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-736-render-inscriptions-phase2-metal3`
- **Issue Refs:** `Refs #736, #2280`
- **Owns / Scope:**
  - `packages/render/src/inscriptions/inscriptions.wgsl`
  - `packages/render/src/inscriptions/pass.ts`
  - `packages/render/src/inscriptions/inscriptions.test.ts`
  - `docs/log/2026-12-09-perf-736-render-inscriptions-phase2-metal3.md`

## Summary of Changes

1. **16-Slot Lazy Async Pipeline Specialization (`packages/render/src/inscriptions/pass.ts`, `inscriptions.wgsl`)**
   - Added WGSL fragment pipeline overrides:
     - `INSC_USE_SPEC: bool = false`
     - `INSC_HAS_NR: bool = true`
     - `INSC_HAS_DECODED: bool = true`
     - `INSC_REDUCED_MOTION: bool = false`
     - `INSC_SUN_LIT: bool = true`
   - `init()` keeps compiling only the `1` generic baseline pipeline (`INSC_USE_SPEC: 0`) via `createRenderPipelineAsync`.
   - `encode()` computes the active 4-bit key from `(hasNr, decodedConcepts.size > 0, reducedMotion, lightAtInto(...).sunVisible > 1e-4)`, serves cached specialized pipelines from preallocated `#specPipes[16]` with zero steady-state `encode()` allocations, lazily compiles missing variants via `#pipelineFor()` with `#initToken` / `#destroyed` cancellation and `#pipeline` fallback, and clears `#specPipes` / `#specPending` / `#module` / `#pipelineLayout` in `destroy()`.

2. **Fragment Alpha Early-Out Order & Sun/Pulse Trims (`packages/render/src/inscriptions/inscriptions.wgsl`, `pass.ts`)**
   - Raised the SDF early reject from `sdf <= 0.30` to `sdf <= 0.32` (since `bevelRing = smoothstep(0.32, 0.50, sdf)` and `grooveMask = smoothstep(0.46, 0.56, sdf)` both evaluate to `0.0` for `sdf <= 0.32`) and moved `grooveMask`, `bevelRing`, `weatherCut`, and `alpha <= 0.01` `discard;` ahead of the `sdfR` / `sdfB` SDF gradient fetches, `normalRoughTex` `textureLoad`, `octDecode`, and `chiselN` `inverseSqrt`.
   - Gated the SDF gradient taps, `normalRoughTex` load, `octDecode`, and sun diffuse dot product inside `if (!INSC_USE_SPEC || INSC_SUN_LIT)` so night frames (`sunLit == false`) drop all normal/sun gradient texture & ALU work cleanly without non-uniform control-flow overhead on daytime frames.
   - Precomputed `pulseTrig: vec4<f32> = [sin(wt), sin(wt + 0.7), sin(wt + 1.4), sin(wt + 2.1)]` once per changed `timeS` in `#paramsData` (`PARAMS_BYTES = 32`, using `-Infinity` sentinel in `#lastTrigWt` so inactive->active transitions always upload), eliminating the per-fragment SFU `sin()` call inside `if (isDecoded)`.
   - Checked `#5060` TBDR dependency: `InscriptionsPass` accesses `depthTex` and `normalRoughTex` strictly in `GPUShaderStage.FRAGMENT` (never in vertex stage).

3. **Ablated & Explicitly Rejected Alternatives (Apple Metal 3)**
   - **`shader-f16` (`v3_f16` / `v5_f16hdr`):** `f16` SDF `smoothstep` caused `101` `gt1e3` errors (`maxAbs = 0.00293`); even `f16` restricted strictly to final HDR color accumulation (`v5_f16hdr`) regressed Metal 3 latency (`+1.0%`..`+1.6%` vs `f32`) with `89k..130k` diff pixels. Kept pure `f32` for both Metal 3 and SwiftShader.
   - **`invHalf` flat varying (`v4_invhalf`):** Passing pre-inverted OBB half-extents as a `vec3<f32>` flat varying regressed Metal 3 fragment latency (`+4.1%`..`+5.6%`) due to increased VS output / interpolant footprint. Kept `dot(rel, ...) / max(..., 1e-4)` directly in `fs`.
   - **Dynamic `if (sunVis > 0.0)` texture gating (`v3_nightgate`):** Wrapping `textureSampleLevel(glyphAtlas)` and `textureLoad(normalRoughTex)` inside a non-uniform fragment `if (sunVis > 0.0)` branch hurt daytime Metal 3 execution by `+5.6%..+11%` vs compile-time `INSC_SUN_LIT`.

4. **Unit Tests (`packages/render/src/inscriptions/inscriptions.test.ts`)**
   - Added coverage verifying `INSC_*` WGSL overrides, `pulseTrig: vec4<f32>`, lazy async specialization keying across `(hasNr, hasDecoded, reducedMotion, sunLit)`, `pulseTrig` uniform upload across inactive->active transitions, rejection retry recovery, and stale compile cancellation across `destroy()` + re-`init()`.

## Apple Metal 3 Measurements (`origin/main` vs `HEAD`)

Measured with `final-verify-inscriptions.mts` in headless Chromium WebGPU on Apple Metal 3 (solo `[gpu-lock]`, timestamp-query quantization disabled, `12` warmup draws + `4` `ABBA` cycles × `12` timed draws per turn = `48` samples/variant):

| Scenario | `2560x1440` (`main -> HEAD`, p10) | `2560x1440` (p50) | `1920x1080` (`main -> HEAD`, p10) | `2560x1440` Parity (`rgba16float`) |
| :--- | :--- | :--- | :--- | :--- |
| `wall16_day_nr_dec` (`NR=1, DEC=1, RED=0, SUN=1`) | `0.1126 -> 0.1028 ms` (**`-8.70%`**) | `-9.47%` | `0.0951 -> 0.0869 ms` (**`-8.59%`**) | `diffPx=0`, `gt1e3=0`, `maxAbs=0` (bit-exact) |
| `wall16_day_nr_red` (`NR=1, DEC=1, RED=1, SUN=1`) | `0.1458 -> 0.1292 ms` (**`-11.35%`**) | `-10.87%` | `0.0798 -> 0.0697 ms` (**`-12.64%`**) | `diffPx=0`, `gt1e3=0`, `maxAbs=0` (bit-exact) |
| `wall16_day_nonr_undec` (`NR=0, DEC=0, RED=0, SUN=1`) | `0.0966 -> 0.0755 ms` (**`-21.83%`**) | `-21.94%` | `0.0621 -> 0.0508 ms` (**`-18.17%`**) | `diffPx=0`, `gt1e3=0`, `maxAbs=0` (bit-exact) |
| `wall16_night_nr_dec` (`NR=1, DEC=1, RED=0, SUN=0`) | `0.1499 -> 0.0948 ms` (**`-36.75%`**) | `-35.31%` | `0.0716 -> 0.0482 ms` (**`-32.69%`**) | `gt1e3=0`, `maxAbs=2.44e-4` |
| `big4_day_nr_dec` (`NR=1, DEC=1, RED=0, SUN=1`) | `0.1101 -> 0.0987 ms` (**`-10.37%`**) | `-8.39%` | `0.0677 -> 0.0609 ms` (**`-10.04%`**) | `diffPx=0`, `gt1e3=0`, `maxAbs=0` (bit-exact) |

## Verification

- `pnpm --filter @arcward/render exec biome check src/inscriptions/`: PASS (`12` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/inscriptions/`: PASS (`3/3` files, `18/18` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/inscriptions/pass.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `1.04s`, `laptop p50=0.0575 ms`, `hero p50=0.0783 ms`, `0` validation errors)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS (`1.69s`)
