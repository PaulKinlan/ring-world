# 2026-12-09 — Metal 3 Optimization & Pass Hygiene: `ambient`, `avatars`, `river-rapids`, `cloud-lightning` (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`@render-sky` worker)
- **Branch:** `antigravity/perf-736-render-ambient-avatars-rapids-lightning-metal3`
- **Base / Target `origin/main`:** Rebased cleanly onto `origin/main` (`3ecb7f629`, `MT_RC=0`, `0` upstream overlaps)
- **Scope (`10` files):**
  - Kept Metal 3 WGSL wins (`>= 5%` speedup, `100.0000%` parity, `0` NaNs):
    - `packages/render/src/ambient/horizon.wgsl`
    - `packages/render/src/ambient/gtao.wgsl`
    - `packages/render/src/ambient/pass.ts`
  - Pareto-skipped WGSL (`0` edits to `avatars.wgsl`, `river-rapids.wgsl`, `cloud-lightning.wgsl`, `ambient-at.wgsl`), landing pre-`writeBuffer` / sync-fallback / coalescing pass hygiene + unit tests:
    - `packages/render/src/avatars/{pass.ts,pass.test.ts}`
    - `packages/render/src/river-rapids/{pass.ts,pass.test.ts}`
    - `packages/render/src/cloud-lightning/{pass.ts,pass.test.ts}`
    - `docs/log/2026-12-09-perf-736-render-ambient-avatars-rapids-lightning-metal3.md`
- **Strict Exclusions Honored (`0` edits):** `horizon.ts`, `gtao.ts`, `resources.ts`, `ambient/{gtao,horizon,resources}.test.ts`, `avatars.ts`, `placement.ts`, `model.ts`, `types.ts`, `wasm/*`, `index.ts`, `packages/core`, `pnpm-lock.yaml`.

---

## 1. Kept Metal 3 Optimizations (`>= 5%`, Bit-Exact Parity)

All timings were collected with balanced `ABBA`/`BAAB` quads (`10` quads = `40` passes, `8` warmup iterations, `--enable-unsafe-webgpu`, `--enable-dawn-features=disable_timestamp_query_quantization`, `channel: 'chromium'`, `adapter: "metal-3"`, `hasTs: true`, `hasF16: true`, `gpuErrors: []`).

### `ambient/horizon.wgsl` (`csHorizon`, preserves `@workgroup_size(8, 8)`)
- **Change:** When `useLut` is active and `params.steps == HORIZON_LUT_STEPS` (`7u`), unroll the 7 `HORIZON_OFFSETS` texture loads so Metal 3 issues all 7 `loadHeight` reads concurrently and reduces constant power-of-two weights `(h1, h2 * 0.5, ..., h7 * 0.015625)` before multiplying `invTexel` once. The `else` loop remains intact for any non-7 `params.steps`.
- **Measurements (`xray-w65-r3`, post-warmup):**
  - `65x65` tile (`AA = -0.26%`, `p10 = -0.31%`, `K=16`): **`0.0128 -> 0.0052 ms`** (**`-59.73%` paired**, **`-60.05%` p10**), **`gt = 0`, `maxD = 0`**, `0` NaNs.
  - `257x257` tile (`AA = -0.18%`, `p10 = -1.71%`, `K=6`): **`0.0345 -> 0.0192 ms`** (**`-44.29%` paired**, **`-44.39%` p10**), **`gt = 0`, `maxD = 0`**, `0` NaNs.
- **Live `HorizonOcclusionBaker` vs CPU parity (`verify-w65-live`, `65x65` `border=1`):**
  - Metal 3 (`f16=true`): `gt = 0`, `maxD = 0`, `nans = 0`, `gpuErrors = []`.
  - SwiftShader (`f16=false`): `gt = 0`, `maxD = 0`, `nans = 0`, `gpuErrors = []`.

### `ambient/gtao.wgsl` (`csGtao`) + `ambient/pass.ts`
- **Change:** Reshape `csGtao` workgroup from `@workgroup_size(8, 8)` (`64` threads) to **`@workgroup_size(8, 32)`** (`256` threads = 8 Metal SIMDgroups; within baseline WebGPU limits `maxComputeInvocationsPerWorkgroup = 256`), updating `ambient/pass.ts` `csGtao` dispatch Y count to `(halfH + 31) >> 5` while keeping `csTemporalBilateral` at `@workgroup_size(16, 8)` (`groupsY = (halfH + 7) >> 3`). Pure-`f32` fallback (`buildGtaoShaderWgsl(false)`) and `shader-f16` variant (`buildGtaoShaderWgsl(true)`) share the reshaped dispatch identically.
- **Measurements (`xray-w65-r3`, `K=6`, `AA +0.24%` `1440p` / `-0.01%` `1080p` in R1):**
  - `2560x1440` (half-res `1280x720`): **`0.1415 -> 0.1145 ms`** (**`-19.18%` paired**, **`-19.18%` p10**); bit-exact **`100.0000%` (`gt = 0`, `maxD = 0`, `0` NaNs)**.
  - `1920x1080` (half-res `960x540`): **`0.0834 -> 0.0668 ms`** (**`-20.01%` paired**, **`-20.01%` p10**); bit-exact **`100.0000%` (`gt = 0`, `maxD = 0`, `0` NaNs)**.
- **Workgroup & Live Parity Comparison (`f32` vs `f16`):**
  - `csGtao` shapes tested: `wg8x4` `+17.06%`/`+18.01%` (regression), `wg16x2` `+30.92%`/`+32.08%`, `wg4x16` `+6.05%`/`+6.07%`, `wg16x8` `-8.25%`/`-9.00%`, `wg8x16` `-10.02%`/`-11.87%`, `wg16x16` `-18.51%`/`-18.35%`, **`wg8x32` `-19.18%`/`-20.01%`**.
  - Live `verify-w65-live` (`1280x720` half-res `640x360`, `buildGtaoShaderWgsl(false)` vs `buildGtaoShaderWgsl(true)`): **`pct = 100%`, `gt = 0`, `maxD = 0`, `nans = 0`**.

---

## 2. Pareto-Optimal Rejections (Reverted / Untouched `.wgsl`)

All sub-5% or `< 99.99% <= 1e-3` parity WGSL variants were left unapplied so those `.wgsl` files carry zero diff:

- **`ambient/csGtao` ALU f16 & `csTemporalBilateral` / `csPackR8` (`0` further `.wgsl` edits):**
  - `f16Trig`: `-0.11%` (`1440p`) / `-0.22%` (`1080p`), failed parity (`98.45%` / `98.40%`, `maxD = 0.007324`).
  - `tapF16`: `+1.15%` / `+1.33%`, failed parity (`97.93%` / `97.80%`, `maxD = 0.007813`).
  - `csTemporalBilateral` `f16math`: `-1.37%` / `-1.25%` (`< 5%`), failed parity (`97.65%` / `97.57%`, `maxD = 0.043945`).
  - `csGtao singleSlice`: `-3.02%` / `-1.87%` (`< 5%`), `100%` parity (`maxD = 0.000488`).
  - `csPackR8`: `0.0130 ms` (`1440p`) / `0.0077 ms` (`1080p`).
- **`avatars/avatars.wgsl` (`0` `.wgsl` edits):**
  - Baseline `avatars_ro`: `0.0509 ms` (`1440p`) / `0.0292 ms` (`1080p`).
  - `avF16` (all-`f16` varyings & FS): `-9.33%` (`1440p`) / `-9.66%` (`1080p`), failed parity (`97.42%`, `maxD = 0.02002`) due to `14x` SDF gradient sensitivity and `exp2` ULP quantization.
  - `avSafeA` (`f32` UV/SDF + `f16` color/info): `+4.49%` / `+4.35%` slower, `99.9421%` / `99.9406%`.
  - `avSafeB` (`f32` linear diffs + `f16` `exp2`/`mix`): `+1.16%` / `+0.86%` slower, `99.7488%` / `99.7490%`.
- **`river-rapids/river-rapids.wgsl` (`0` `.wgsl` edits, ROP alpha-blend bound):**
  - `noDiscard`: `+0.02%` (`1440p`) / `+0.32%` (`1080p`), `100%` parity.
  - `nd+f16`: `-0.02%` (`1440p`) / `-0.32%` (`1080p`), `99.9408%` / `99.9457%`.
  - `tight95`: `-0.18%` (`1440p`) / `-0.02%` (`1080p`), `96.82%` parity.
- **`cloud-lightning/cloud-lightning.wgsl` (`0` `.wgsl` edits, additive ROP blend bound):**
  - `noDiscard`: `+0.05%` (`1440p`) / `+0.19%` (`1080p`), `100%` parity.
  - `nd+f16`: `-0.44%` (`1440p`) / `-0.60%` (`1080p`), `99.42%` parity.
  - `vsOpt` (VS `swellGain <= 0.002` cull + pre-mixed `anvilTint`): `-0.02%` (`1440p`) / `-0.10%` (`1080p`), `99.9997%` / `99.9999%`.

---

## 3. Pass Hygiene & Unit Regression Tests

- **`packages/render/src/avatars/pass.ts` + `pass.test.ts`:**
  - Moved standalone `!colorView || typeof ctx.encoder.beginRenderPass !== 'function'` validation ahead of `device.queue.writeBuffer(...)` so malformed standalone frames skip with `0` buffer uploads; reset `this.lastCoalesced = false` on standalone draws.
- **`packages/render/src/river-rapids/pass.ts` + `pass.test.ts`:**
  - Enabled coalescing when `sharedColorPass.encoder && (sharedColorPass.hasDepth || sharedColorPass.hasReadOnlyDepth)` even without standalone `ctx.colorView`/`ctx.depthView`, and guarded standalone view/encoder requirements ahead of `writeBuffer`.
- **`packages/render/src/cloud-lightning/pass.ts` + `pass.test.ts`:**
  - Added sync `device.createRenderPipeline(...)` fallback when `createRenderPipelineAsync` is absent, gated `useShared` on `shared.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)`, and moved `!ctx?.view || !ctx.frameUniforms || !ctx.encoder` plus standalone view/`beginRenderPass` checks ahead of `packCloudLightningInto` / `writeBuffer`.

---

## 4. Verification Summary

### GPU & Sequential Browser Verification (Apple Metal 3, `hasF16: true`, `sw: false`)
- `verify-w65-live.mjs` (`adapter: "metal-3"`, `gpuErrors: []`):
  - `ambStats: { enabled: true }`, `avStats: { skip: "ok", instances: 3 }`, `clStats: { skip: "ok", cells: 32 }`
  - `horParityVsCpu: { gt: 0, maxD: 0, nans: 0 }`
  - `parityGtaoF32VsF16: { pct: 100, gt: 0, maxD: 0, nans: 0 }`
- Sequential `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism`:
  - `src/ambient/pass.browser.test.ts`: **7/7** passed (`683ms`, `2.28s`; `footAo=0.737`, `openAo=1.000`, `behindEdgeAo=1.000`)
  - `src/ambient/wiring.browser.test.ts`: **4/4** passed (`902ms`, `2.22s`)
  - `src/avatars/pass.browser.test.ts`: **1/1** passed (`34ms`, `1.49s`)
  - `src/river-rapids/pass.browser.test.ts`: **2/2** passed (`79ms`, `1.70s`; `p50 = 0.1051 ms`, `p95 = 0.1088 ms`)
  - `src/cloud-lightning/pass.browser.test.ts`: **3/3** passed (`105ms`, `1.57s`; `normalised=0.095 ms`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: **1/1** passed (`43ms`, `923ms`)
  - Total: **6/6 files, 18/18 tests PASS**.

### Post-Rebase Off-GPU Final Verification
- **Rebase & Merge-tree:** Rebased onto `origin/main` (`3ecb7f6298740d9f4b52a141a5fab3b4c8718941`, `git merge-tree --write-tree origin/main HEAD` = `exit 0`).
- **Scope & Hygiene:** `10` strictly owned files; `EXPECT_ADD=16 EXPECT_REM=0`; `BAN_CLEAN=true` (`0` skipped/focused test directives, unseeded random calls, raw wall-clock timers, legacy ring helpers, or local workspace paths); `IP_CLEAN=true`.
- **`biome check --vcs-enabled=false` (`7` `.ts` files):** clean (`0` errors, `0` warnings).
- **`tsc -p packages/render/tsconfig.json --noEmit`:** clean (`RC=0`).
- **Targeted `vitest run --project node src/ambient src/avatars src/river-rapids src/cloud-lightning`:** `7/7` files, `46/46` tests passed (`Duration 1.64s`).
- **Full `@arcward/render` `vitest run --project node`:** `281/281` files, `1,779/1,779` tests passed (`Duration 14.15s`).
- **`node --experimental-strip-types tools/check/src/cli.ts`:** all `17/17` checks passed.
- **`@arcward/tool-check` Vitest:** `10/10` files, `68/68` tests passed.
- **`@arcward/web` Vite build:** `2,089` modules transformed (`built in 1.72s`).

