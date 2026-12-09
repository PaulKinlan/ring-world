# Session log: WASM kernel for `packages/render/src/frame/camera.ts`

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-wasm-render-frame-camera-kernel`
- **Issue:** `Refs #736` (swarm task `#7275`)

## What was done

1. Authored zero-import hand-written WebAssembly text kernel in
   `packages/render/src/frame/wasm/camera-kernel.wat` (`camera-kernel.wasm` = **3,373 bytes** <= 4,096 B,
   fixed static 2-page linear memory `131,072` B, `0` WASM imports, `0` `memory.grow`):
   - Scalar exports: `view_projection`, `invert_mat4`, `transform_vec4`, `apply_jitter`,
     `build_prev_view_proj`.
   - Chunked batch exports (`MAX_BATCH_MAT4 = 256`, `MAX_BATCH_VEC4 = 1024`):
     `view_projection_batch`, `invert_mat4_batch`, `transform_batch`, `apply_jitter_batch`,
     `build_prev_view_proj_batch`.
   - Implements 4-stage Cody-Waite `mod pi/2` range reduction + fdlibm degree-13/14 `sin`/`cos`
     minimax polynomials (`~1 ULP` accuracy across `|x| <= 1e6`) plus `cot(fov/2) = cos/sin`,
     small-angle `sincSafe64` Taylor branch, `0`-preserving finite guards on all 16 inverse
     elements without modifying `out` on singular/overflow/subnormal failure, and `out === src`
     aliasing safety.
2. Added `packages/render/src/frame/wasm/build.ts` (compiling `.wat` -> `.wasm` via `wat2wasm`,
   verifying `WebAssembly.validate`, `0` imports, `<= 4,096` bytes, generating `bytes.ts`, and
   supporting `--check`).
3. Added `packages/render/src/frame/wasm/runtime.ts` with an `atob`-free `B64_LUT` base64
   decoder, lazy synchronous instantiation, pre-bound static TypedArray views, automatic pure-TS
   fallback when `WebAssembly === undefined` or instantiation fails, and test reset/disable hooks.
4. Wired `packages/render/src/frame/camera.ts` (`viewProjection`, `invert`, `transform`,
   `applyJitter`, `buildPrevViewProj`) to the WASM kernel with pure-TS reference implementations
   preserved (`*Ts` exports), transparent fallback when angles exceed `1e6` (`|yaw|`, `|pitch|`,
   `|dTheta| > 1e6`), and exported chunked batch entry points (`viewProjectionBatch`,
   `invertBatch`, `transformBatch`, `applyJitterBatch`, `buildPrevViewProjBatch`).
5. Added comprehensive verification and `@arcward/perfkit` `measureBudget` tests in
   `packages/render/src/frame/wasm/wasm.test.ts` (byte-for-byte `bytes.ts` == `.wasm` == `B64_LUT`,
   `0` imports, `WebAssembly === undefined` fallback, bit-exact parity for `invert`/`transform`/
   `applyJitter` + `<= 1e-12` trig parity for `viewProjection`/`buildPrevViewProj`, aliasing,
   extreme ring radii, singular/overflow preservation, multi-chunk batches, Rule-9 constant `10x`
   budget bounds with `0` relative speedup assertions).

## Measurements & Verification

- **WASM binary:** `camera-kernel.wasm` = `3,373 bytes` (`<= 4,096`), `0` WASM imports, static `2` pages (`131,072 bytes`).
- **`node packages/render/src/frame/wasm/build.ts --check`:** PASS.
- **`pnpm exec biome check packages/render/src/frame/camera.ts packages/render/src/frame/wasm/`:** PASS.
- **`pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`:** PASS.
- **`pnpm --filter @arcward/render exec vitest run --project node src/frame/`:** PASS (`11` test files, `76` tests passed, including `8` tests in `src/frame/wasm/wasm.test.ts` and `6` tests in `src/frame/camera.test.ts`).
- **`@arcward/perfkit` `measureBudget` (`src/frame/wasm/wasm.test.ts`):**
  - Scalar (500 iterations of `viewProjection` + `invert` + `applyJitter` + `buildPrevViewProj` + `transform`): WASM `0.215ms` (`normalisedMs=0.215ms`) vs TS `0.156ms` (`0.72x`; overhead of copying 16 f64s per scalar call, well within `2ms * 10` ceiling).
  - Batch (8 rounds of `256`-matrix `viewProjectionBatch` + `invertBatch` + `applyJitterBatch` + `buildPrevViewProjBatch` + `1024`-vec4 `transformBatch`): WASM `0.309ms` (`normalisedMs=0.309ms`) vs TS `0.631ms` (**2.04x speedup**, well within `2ms * 10` ceiling).
- **`node tools/check/src/cli.ts`:** PASS (all 15 repo checks).
- **`pnpm --filter @arcward/web run build`:** PASS (`vite build` succeeded, 1,464 modules).
