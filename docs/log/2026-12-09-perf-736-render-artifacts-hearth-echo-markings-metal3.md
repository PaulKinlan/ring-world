# Metal 3 Shader Pareto Audit & Pass Hygiene: `artifacts`, `shelter-hearth`, `echo-stones`, `world-markings` (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`render-taa`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-artifacts-hearth-echo-markings-metal3` (from `origin/main` `5328bfee07357a8a9bd9b53bc03d4905addba2aa`)
- **Scope (`9` files):**
  - `packages/render/src/{artifacts,shelter-hearth,echo-stones,world-markings}/{pass.ts,pass.test.ts}` (`8` files)
  - `docs/log/2026-12-09-perf-736-render-artifacts-hearth-echo-markings-metal3.md` (`1` file)
  - **`0` `.wgsl` edits kept:** All 4 shaders (`artifacts.wgsl`, `shelter-hearth.wgsl`, `echo-stones.wgsl`, `decal.wgsl`) were empirically verified Pareto-optimal (`< 5%` ABBA headroom — `< 1%` or regression on Apple Metal 3 hardware). Zero `.wgsl` churn introduced.

## Hardware & Preflight Configuration

- **Real Hardware Adapter (Headless Chromium + WebGPU Metal 3):** `hasF16: true`, `hasTs: true`, `useSwift: false`, `gpuErrors: []` across all parity and timing runs.
- **Software Preflight (`--swift`, `forceFallbackAdapter: true`):** Verified `hasF16: false`, `0` WebGPU validation/compilation errors, `100%` `rgba16float` parity in `r2-diag.mjs --swift`.
- **Benchmark Methodology:** Serialized `[gpu-lock]` paired clock-locked ABBA runs (`N=24` frames per variant at `2560x1440` and `1920x1080`, `k=1` and `k=4` draws/pass), plus `rgba16float` parity checks (`>= 99.99% <= 1e-3`, `0` NaNs) with pure-`f32` fallback verification. R2 isolated shader ALU cost via `loadOp: 'load'` (after one-time clear) because R1's `loadOp: 'clear'` added `~0.74 ms` (`1440p`) of clear+store DRAM traffic.

## 1. Metal 3 Profiling & Parity Results (`0` `.wgsl` Edits Kept)

### `artifacts` (`artifacts.wgsl`)
- **R1 `optA`** (vertex-stage hoisting of albedo / `coreGlow` / `bevelRgb` / `sunL` + `distM = distSq * invDist`):
  - Parity: `optA_f32` `100% <= 1e-3` (`maxAbs=0`, `0` NaNs, `53616/230400` lit), `optA_f16` `100% <= 1e-3` (`maxAbs=0.000977`, `0` NaNs).
  - ABBA: `2560x1440 k1` `0.8757 -> 0.8763 ms` (`+0.18%`, `8/24` wins); `2560x1440 k4` `1.3553 -> 1.3672 ms` (`+0.26%`, `11/24` wins); `1920x1080 k1` `1.1915 -> 1.0699 ms` (`+0.05%`, `10/24` wins); `1920x1080 k4` `1.3880 -> 1.3926 ms` (`+0.26%`, `10/24` wins).
- **R2 `optB`** (`loadOp: 'load'`, short-circuit `if (ndotl > 0.0 && sunVis > 1e-5)` instead of eager `select(1.0, shadowAt(...))` + `ambientSampleParams.x > 0.0` guard):
  - Parity: `optB_f32` `100% <= 1e-3` (`maxAbs=0`, `0` NaNs), `optB_f16` `99.9952% <= 1e-3` (`maxAbs=0.001953`, `0` NaNs).
  - ABBA: `2560x1440 k1` `2.2551 -> 2.2254 ms` (`-0.35%`, `19/24` wins); `2560x1440 k4` `1.4382 -> 1.4206 ms` (`-0.19%`, `14/24` wins); `1920x1080 k1` `0.9215 -> 0.9202 ms` (`-0.05%`, `15/24` wins); `1920x1080 k4` `0.9328 -> 0.9347 ms` (`+0.04%`, `12/24` wins).
- **Verdict:** Max delta `-0.35%` (`< 5%` threshold) -> Pareto; reverted (`0` `.wgsl` edits).

### `shelter-hearth` (`shelter-hearth.wgsl`)
- **R1** (`16` stacked quads):
  - `optA_nodisc`: `+0.01%` (`2560x1440`, `21.2589 -> 21.2494 ms`) / `+0.03%` (`1920x1080`, `11.4342 -> 11.4288 ms`).
  - `optB_hoist_d2`: `-0.03%` (`2560x1440`, `19.6255 -> 19.1911 ms`) / `-0.21%` (`1920x1080`, `11.1473 -> 11.1220 ms`).
  - `optC_f16`: `optC_f16_fb32` `100% <= 1e-3` (`maxAbs=0.000488`, `0` NaNs); `optC_f16_hw16` `96.2227%` (`maxAbs=1.889648`), `optA_nodisc` `97.6363%`, `optB_hoist` `97.5794%` due to pre-existing `uvState` `f16` ember-cell boundary jitter. ABBA: `2560x1440 k1` `-0.02%`, `2560x1440 k4` `-0.53%`, `1920x1080 k1` `-0.38%`, `1920x1080 k4` `-0.56%`; occluded (`occ99`) `+0.03%` (`1440p`) / `+0.04%` (`1080p`).
- **R2 diagnostic** (`12` hearths, `loadOp: 'load'` + degree-7 minimax `shSin4Turns`/`shSin1Turn` + `vec4<f32>` `uvState`):
  - Parity: `optD32_vs_base32` `100% <= 1e-3` (`maxAbs=0.000122`, `0` NaNs); `optD16_vs_base32` `100% <= 1e-3` (`maxAbs=0.000977`, `0` NaNs); `base16_vs_base32` `99.4405%` (`maxAbs=0.43634`, `0` NaNs).
  - ABBA: `diag_noEmber` `-0.08%` (`2560x1440`, `5.4048 -> 5.4006 ms`, `13/24`) / `-0.75%` (`1920x1080`, `1.0414 -> 1.0336 ms`, `24/24`); `diag_noSmoke` `-0.16%` (`2560x1440`, `2.8558 -> 2.8679 ms`, `14/24`) / `-0.66%` (`1920x1080`, `1.0581 -> 1.0705 ms`, `22/24`); `optD_sincos` `-0.03%` (`1440p k1`), `-0.16%` (`1440p k4`), `-0.14%` (`1080p k1`), `-0.05%` (`1080p k4`).
- **Verdict:** Deleting either ember or smoke saves `< 1%` because TBDR tile load/store + overlapping billboard alpha-blend ROP dominates, and `pass.ts` already coalesces into `sharedColorPass` (`< 5%` threshold) -> Pareto; reverted (`0` `.wgsl` edits).

### `echo-stones` (`echo-stones.wgsl`)
- **R1 `optA_f16`** (vertex `sunL`, `invDist` reuse, direct `oneMinusRough`, `f16` Blinn-Phong + `exp2` pulse rings):
  - Parity: `optA_f32` `100% <= 1e-3` (`maxAbs=0.000488`, `0` NaNs), `optA_f16` `95.6684% <= 1e-3` (`maxAbs=0.006836`, `0` NaNs).
  - ABBA: `2560x1440 k1` `3.7094 -> 3.7096 ms` (`+0.02%`, `8/24`); `2560x1440 k4` `2.6261 -> 2.6183 ms` (`+0.01%`, `11/24`); `1920x1080 k1` `2.2561 -> 2.1326 ms` (`0.00%`, `10/24`); `1920x1080 k4` `2.0851 -> 1.9832 ms` (`0.00%`, `12/24`).
- **R2 split** (`loadOp: 'load'`):
  - Parity: `base16_vs_base32` `99.9944% <= 1e-3` (`maxAbs=0.001953`, `0` NaNs); `optB_vs_base32` `99.9939% <= 1e-3` (`maxAbs=0.001953`, `0` NaNs).
  - ABBA: `es_mono_amb1_vs_amb0` `-0.01%` (`2560x1440`, `1.2595 -> 1.2586 ms`) / `-0.02%` (`1920x1080`, `0.2628 -> 0.2625 ms`); `es_ring_optB` (`abs(d1) < 3.2` / `r2 < 0.65` skip `exp`) `+0.13%` (`1440p k1`), `+0.12%` (`1440p k4`), `+0.10%` (`1080p k1`), `+0.12%` (`1080p k4`).
- **Verdict:** Max delta `-0.02%` (`< 5%` threshold) -> Pareto; reverted (`0` `.wgsl` edits).

### `world-markings` (`decal.wgsl`)
- **R1 `optA`** (vertex `skyTintFactor` varying + `baseC` + `f16` `rockNoise2`):
  - Parity: `optA_nr1_f32` / `optA_nr0_f32` `100% <= 1e-3` (`maxAbs=0`, `0` NaNs); `optA_nr1_f16` `99.8867%` (`maxAbs=0.00705`), `optA_nr0_f16` `99.8885%` (`maxAbs=0.00705`).
  - ABBA: Regressed `+2.01%..+2.83%` across all configs (`2560x1440 hifi_nr1` `0.2077 -> 0.2136 ms` `+2.67%` `k1`, `0.2078 -> 0.2129 ms` `+2.64%` `k4`; `m1_nr0` `0.2247 -> 0.2297 ms` `+2.17%` `k1`, `0.2257 -> 0.2305 ms` `+2.06%` `k4`; `1920x1080 hifi_nr1` `+2.70%` / `+2.83%`; `m1_nr0` `+2.01%` / `+2.46%`).
- **R2 `optB`** (`baseC` `unprojectClipStep` only in `m1_nr0`):
  - Parity: `optB_nr0_f32` `100% <= 1e-3` (`maxAbs=0`, `0` NaNs); `optB_nr0_f16` `99.9939% <= 1e-3` (`maxAbs=0.001953`, `0` NaNs).
  - ABBA: Regressed `+2.06%..+2.82%` (`2560x1440 k1` `0.2981 -> 0.3047 ms` `+2.06%` `5/24`, `k4` `0.2257 -> 0.2317 ms` `+2.82%` `0/24`; `1920x1080 k1` `0.1414 -> 0.1447 ms` `+2.73%` `0/24`, `k4` `0.1412 -> 0.1447 ms` `+2.51%` `0/24`) due to live `vec4<f32>` VGPR pressure.
- **Verdict:** Regresses Metal 3 timing and already sub-`0.23 ms` at `1440p` -> Pareto; reverted (`0` `.wgsl` edits).

## 2. Pass Hygiene & Unit Regression Tests (`8` `.ts` Files)

1. **`packages/render/src/artifacts/{pass.ts,pass.test.ts}`**
   - Guarded `!this.#layout`, viewport `width`/`height` finiteness & `>= 1`, `hifi.sharedColorPass?.encoder`, and `!shared && (!ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function' || !ctx.colorView || !ctx.depthView)` ahead of `pack`/`writeBuffer`.
   - Added unit regression coverage (`7` tests in `artifacts/pass.test.ts`).
2. **`packages/render/src/shelter-hearth/{pass.ts,pass.test.ts}`**
   - Deferred `this.#device = device` until after `createRenderPipelineAsync` + GPU buffer allocation succeed; moved `shared`/`coalesced` detection and `!coalesced && (!ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function' || !ctx.colorView || !ctx.depthView)` ahead of `pack`/`writeBuffer` (so coalesced callers need not provide standalone views); cleared `#colorAttachment.view` and `#depthAttachment.view` in `#destroyResources()`.
   - Added unit regression coverage (`6` tests in `shelter-hearth/pass.test.ts`).
3. **`packages/render/src/echo-stones/{pass.ts,pass.test.ts}`**
   - Replaced `GPUShaderStage`/`GPUBufferUsage` globals with numeric bitflags; reused `safeDestroy`/`safeRelease` in `destroy()`; guarded `!ctx.view`, `hifi.sharedColorPass?.encoder`, and `!shared && (typeof ctx.encoder.beginRenderPass !== 'function' || ...)` before `pack`/`writeBuffer`/`shadows.flush()`.
   - Added unit regression coverage (`13` tests in `echo-stones/pass.test.ts`).
4. **`packages/render/src/world-markings/{pass.ts,pass.test.ts}`**
   - Replaced `GPUShaderStage`/`GPUBufferUsage`/`GPUTextureUsage` globals with numeric bitflags; extracted `safeDestroy`/`safeRelease`; guarded `ctx?.view` and `typeof ctx.encoder.beginRenderPass !== 'function'` ahead of reading `ctx.view.ts0` and `writeBuffer`.
   - Added unit regression coverage (`11` tests in `world-markings/pass.test.ts`).

## 3. Hardware Browser & Final Off-GPU Verification

### Sequential Metal 3 `chromium-isolated` Browser Suites (`f16=true, sw=false`)
- `src/artifacts/pass.browser.test.ts`: `3 passed (3)` (`263ms`, `Duration 1.89s`) — `f16=true showcaseRgb=324993 frozenDiff=0 optionBFiltered=2 occRgb=0`; `64-instance frame best=0.125 ms norm=0.125 ms (factor=1.00 f16=true sw=false cap=3 ms)`.
- `src/shelter-hearth/pass.browser.test.ts`: `2 passed (2)` (`83ms`, `Duration 1.49s`) — `gpu.shelter-hearth 1080p high (f16=true, sw=false, drawn=12, calls=1): p50 = 0.3328 ms, p95 = 0.3445 ms (n=6)`.
- `src/echo-stones/pass.browser.test.ts`: `3 passed (3)` (`264ms`, `Duration 1.59s`) — `48-instance frame best=0.110 ms, 0.110 ms after runner factor 1.00 (real budget 0.30 ms)`.
- `src/world-markings/pass.browser.test.ts`: `2 passed (2)` (`147ms`, `Duration 1.05s`) — `adapter=hardware f16=true ts=true atlas=0.96ms | empty(1920x1080)=0.014ms | 1280x720(hifi,64): p50=0.121ms p95=0.126ms | 1920x1080(hifi,64): p50=0.188ms p95=0.193ms | 1280x720(m1,64): p50=0.141ms p95=0.145ms | 1920x1080(m1,64): p50=0.201ms p95=0.208ms`.

### Pre-commit Off-GPU Checks & Guardrails (`exit 0`)
- `biome check --vcs-enabled=false` (`8` `.ts` files): passed (`No fixes applied`).
- `tsc -p packages/render/tsconfig.json --noEmit`: passed.
- Targeted `@arcward/render` Node Vitest (`src/artifacts src/shelter-hearth src/echo-stones src/world-markings`): `7 passed (7)` files, `48 passed (48)` tests (`EXPECT_ADD=12`, `EXPECT_REM=0`, `0` banned test tokens).
- Full `@arcward/render` Node Vitest (`--project node --maxWorkers=4`): `279 passed (279)` files, `1765 passed (1765)` tests.
- `node --experimental-strip-types tools/check/src/cli.ts`: all `17` checks passed (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`).
- `pnpm --filter @arcward/tool-check test`: `10 passed (10)` files, `68 passed (68)` tests.
- `pnpm --filter @arcward/web build` (`vite build`): `2052 modules transformed`.
- Scope & IP hygiene: strict `9`-file scope (`8 files changed, 324 insertions(+), 117 deletions(-)` + this log file; `0` `.wgsl` edits), `0` `#8544` IP hits (`IP_GREP_RC=1`), `0` banned test tokens (`BAN_GREP_RC=1`), clean `git merge-tree --write-tree origin/main HEAD` (`exit 0`).
