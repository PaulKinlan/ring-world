# Log — 2026-12-09 — WAT/WASM kernel for render/resolve reprojection, jitter & dynres

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-render-resolve-reproject-kernel`
- **Refs:** `#736`

## Summary

Added a hand-written WebAssembly text (`wat2wasm`) kernel for `@arcward/render`'s `resolve` subsystem (`reproject.ts`, `jitter.ts`, `dynres.ts`):

- **WAT/WASM Module (`packages/render/src/resolve/wasm/reproject-kernel.wat` & `.wasm`):**
  - Compiled size: `3,666` bytes (`<= 4,096 B` synchronous `new WebAssembly.Module` cap).
  - Imports: `0`.
  - Memory: fixed 1-page `(memory (export "mem") 1 1)` (`65,536 B`, `0` `memory.grow`).
  - Exports scalar & chunked batch kernels: `reprojectFromDepth`, `reprojectFromDepthBatch`, `toWork`, `toWorkBatch`, `fromWork`, `fromWorkBatch`, `cubicWeights`, `cubicWeightsBatch`, `sampleWeight`, `sampleWeightBatch`, `accumulate`, `halton`, `applyJitter`, and `dynresEvalStep` (insertion sort + percentile hysteresis).
  - Includes IEEE-754 `f64` `$expF64` via Cody-Waite `ln(2)` range reduction + degree-13 polynomial (`<= 2e-15` vs `Math.exp`), and strict left-to-right matrix-vector dot products matching JavaScript `f64` evaluation order (`0`-ULP `Object.is` parity).

- **Runtime & Minimal Wiring (`wasm/runtime.ts`, `reproject.ts`, `jitter.ts`, `dynres.ts`):**
  - Pure-JS `B64_LUT` `atob`-free base64 decoder over generated `bytes.ts`.
  - Automatic pure-TS fallback when `WebAssembly` is missing/unavailable or test fallback is enabled (`setResolveWasmFallbackForTest`).
  - Additive batch exports (`reprojectFromDepthBatch`, `toWorkBatch`, `fromWorkBatch`, `cubicWeightsBatch`, `sampleWeightBatch`) in `reproject.ts`; `0` edits to `pass.ts`, `resolve.wgsl`, `index.ts`, or `public.ts`.

## Verification & Measurements

- `node packages/render/src/resolve/wasm/build.ts --check`: `reproject-kernel.wasm: 3,666 bytes (<= 4096)`
- `pnpm exec biome check packages/render/src/resolve/ docs/log/2026-12-09-perf-wasm-render-resolve-reproject-kernel.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/`: `5/5` files, `58/58` tests PASS
  - `resolve/wasm` `@arcward/perfkit` `measureBudget` (`4,096` items, `runner=1.00`, Rule-9 `10x` cap `10 ms` on `1.0 ms` real budget): `reproject=0.0293 ms vs TS 0.0595 ms`; `toWork=0.0261 ms vs TS 0.0153 ms`; `sampleWeight=0.0241 ms vs TS 0.0215 ms`.
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
