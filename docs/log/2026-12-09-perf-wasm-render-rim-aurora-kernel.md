# Log — 2026-12-09 — WAT/WASM kernel for render/rim-aurora cylindrical culling & packing

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-render-rim-aurora-kernel`
- **Refs:** `#736`

## Summary

Added a hand-written WebAssembly text (`wat2wasm`) kernel for `@arcward/render`'s `rim-aurora` curtain culling and GPU uniform/storage packing (`packages/render/src/rim-aurora/aurora.ts`):

- **WAT/WASM Module (`packages/render/src/rim-aurora/wasm/aurora-kernel.wat` & `.wasm`):**
  - Compiled size: `2,256` bytes (`<= 4,096 B` synchronous `new WebAssembly.Module` cap).
  - Imports: `0`.
  - Memory: fixed 1-page `(memory (export "mem") 1 1)` (`65,536 B`, `0` `memory.grow`).
  - Implements exact IEEE-754 `$frem` matching JS `%`, `@arcward/core`-exact `$deltaPosS`, 3-limb Cody-Waite `pi/2` + fdlibm `$kernelSin`/`$kernelCos` with large-angle overflow guard, cancellation-free `$cylinderCamRelPosTo` (`sincSafe`), overflow-safe `$hypot3`, chunked `$packAuroraChunk` (`512` curtains/chunk, `10` f64 stride), and `$packAuroraUniforms`.

- **Runtime & Minimal Wiring (`wasm/runtime.ts`, `aurora.ts`):**
  - Pure-JS `B64_LUT` `atob`-free decoder over generated `bytes.ts`.
  - Automatic pure-TS fallback when `WebAssembly` is unavailable or `setAuroraWasmFallbackForTest(true)` is active.
  - Preserves exact original-index default `phaseOffset` via bit-2 flag on `paletteFlags`, exact `storageOut` slice writes, and zero edits to `pass.ts`, `aurora.wgsl`, `index.ts`, or `public.ts`.

## Verification & Measurements

- `node packages/render/src/rim-aurora/wasm/build.ts --check`: `aurora-kernel.wasm: 2,256 bytes (<= 4096)`
- `pnpm exec biome check packages/render/src/rim-aurora/aurora.ts packages/render/src/rim-aurora/wasm/ docs/log/2026-12-09-perf-wasm-render-rim-aurora-kernel.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/rim-aurora/`: `2/2` files, `8/8` tests PASS
  - `@arcward/perfkit` `measureBudget` (`600` curtains, `runner=1.00`, Rule-9 `10x` cap `5.0 ms` on `0.5 ms` real budget): `wasmObj=0.0222 ms`, `wasmFlat=0.0135 ms`, `tsObj=0.0359 ms`.
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
