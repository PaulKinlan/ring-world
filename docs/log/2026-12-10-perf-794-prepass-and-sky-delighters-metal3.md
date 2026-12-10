# Performance Log — Metal 3 `prepass` Audit & `sky-delighters` Optimization (`#794`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-794-prepass-and-sky-delighters-metal3`
- **Issue:** `Closes #794` (strictly scoped to `packages/render/src/sky-delighters/**` after read-only audit of `packages/render/src/prepass/**`)

## `packages/render/src/prepass/pass.ts` Audit

Inspected `packages/render/src/prepass/pass.ts` against `GPU_PASS_BUDGETS_MS` (`prepass: 0.4` ms). Earlier `#794` changes (`#1272`, `#1427`, `#1640`, `#2689`, `#3734`) already establish:

1. Four-phase TBDR HSR ordering (sky-proxy `0..99`, terrain `100..299`, water `300..499`, remaining `>= 500`), maximizing early-Z / hidden-surface rejection.
2. Single-pass `hasPrepassWork` scan avoiding extra allocations when no prepass work is active.
3. Zero per-frame descriptor allocations and depthless dry-`waterSurface` clear.

Remaining `gpu.prepass` cost in full-scene captures comes from participant `.prepass()` geometry shaders (`TerrainPass`, `WaterPass`, etc.), outside `prepass/` ownership. No edits were needed in `packages/render/src/prepass/`.

## `packages/render/src/sky-delighters/` Changes

1. **`delighters.wgsl` (Metal 3 `f16` ALU + branch/division reduction):**
   - Converted normalized shading and color blending in `evalSisterQuad`, `evalMeteorQuad`, and `evalStormQuad` to `sdf16` / `sdvec3` (`f16` on `shader-f16` devices, `f32` fallback otherwise), while keeping squared-radian distances (`< 6.1e-5` `f16` subnormal floor) and `exp` cutoffs (`< 16.0`) in `f32` to preserve precision and avoid subnormal underflow.
   - In `evalCoronaQuad`, gated `px`/`py`/`rP2`/`invRP`/`cp`/`sp` trig evaluation behind `needOuterAng` / `inFlareCone`, hoisted reciprocals (`invBloomW2`, `invSpikeW2`, `invSpikeL2`, `invRayW2`, `invRayL2`) out of inner evaluations, and moved `limbBand`, `outerHalo`, `penumbraRim`, `jewel`, `burntBloom`, `diffraction`, and `openSide` accumulation to `sdf16`.
2. **`pass.ts` (tighter cone bounds & pre-`writeBuffer` guards):**
   - Tightened arch storm frustum cone bound from `rad * 3.4` to `rad * 2.66` (matching the WGSL `xGlow >= 6.9077553` `~2.6283 * rad` glow extinction threshold).
   - Tightened non-flare eclipse corona cone (`diamondFlare <= 0.005`) from `alpha * 14.0 + 0.025` to `alpha * 11.5 + 0.02`.
   - Moved `!this.#layout`, `!ctx.frameUniforms`, and `sharedColorPass.encoder` / standalone `(encoder, colorView, depthView)` checks before `device.queue.writeBuffer` and `device.createBindGroup`.
3. **`pass.test.ts` & `pass.browser.test.ts`:**
   - Added unit coverage verifying incomplete `encode` contexts skip `queue.writeBuffer` and `device.createBindGroup`.
   - Added a `tierForAdapter`-guarded dusk/eclipse corona `measureBudget` WebGPU benchmark and parity test.

## Verification

- **Off-GPU checks (pre-`[gpu-lock]`):**
  - `biome check --vcs-enabled=false packages/render/src/sky-delighters/`: 7 files checked, 0 fixes
  - `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: pass
  - `pnpm --filter @arcward/render exec vitest run --project node --repeats 25 src/sky-delighters/pass.test.ts src/sky-delighters/bounds.test.ts src/sky-delighters/schedule.test.ts src/prepass/pass.test.ts`: 4/4 files, 31/31 tests x25 repeats pass
  - `pnpm --filter @arcward/render test:node`: 292/292 files, 2025/2025 tests pass
  - `node tools/check/src/cli.ts`: all 17 repo checks pass
- **Metal 3 WebGPU (`pass.browser.test.ts`, `chromium-isolated`, `6/6` pass):**
  - Standalone run (`1.25 s`, `222 ms` suite): `[sky-delighters] warm frame CPU 0.117 ms (raw=0.117 ms, factor=1.00x)`, `[sky-delighters-polish] f16=true sw=false frozenDiffBytes=0 draws=1`, `[sky-delighters-dusk] f16=true sw=false size=1920x1080 frames=24 draws=2 frameRawMs=0.119 frameNormMs=0.119 factor=1.00x`
  - Under uncached `pnpm check` (`6c56733ba`, `185 ms` suite): `[sky-delighters] warm frame CPU 0.063 ms (raw=0.063 ms, factor=1.00x)`, `[sky-delighters-dusk] f16=true sw=false size=1920x1080 frames=24 draws=2 frameRawMs=0.130 frameNormMs=0.130 factor=1.00x`
- **`pnpm check` (on `6c56733ba`, uncached full code + `origin/main` `4c4a9c3e5`):**
  - `pnpm check passed on 6c56733ba in 54 s` (`repo checks` `17/17` in `3.1 s`; `7/7` affected typecheck/lint/Node/build tasks in `20.5 s`: `@arcward/render:test:node` `292/292` `2027/2027`, `@arcward/web:test:node` `248/248` `1438/1438`; `@arcward/render:test:browser` `177 passed | 1 skipped (178)` files / `525 passed | 1 skipped (526)` tests in `27.6 s`, `1` pre-existing skip in `src/models/material/screenshots.browser.test.ts`).
