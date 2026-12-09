# Log — 2026-12-09 — WAT/WASM kernel for render/landing-beacons slope, culling, sort & packing

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-render-landing-beacons-kernel`
- **Refs:** `#736`

## Summary

Added a hand-written WebAssembly text (`wat2wasm`) kernel for `@arcward/render`'s `landing-beacons` slope evaluation, cylindrical culling, back-to-front `f32` sorting, and uniform block packing (`packages/render/src/landing-beacons/beacons.ts`):

- **WAT/WASM Module (`packages/render/src/landing-beacons/wasm/beacons-kernel.wat` & `.wasm`):**
  - Compiled size: `2,953` bytes (`<= 4,096 B` synchronous `new WebAssembly.Module` cap).
  - Imports: `0`.
  - Memory: fixed 1-page `(memory (export "mem") 1 1)` (`65,536 B`, `0` `memory.grow`).
  - Implements exact IEEE-754 `$frem`, `@arcward/core`-exact `$deltaPosS`, 3-limb Cody-Waite `pi/2` + fdlibm `$kernelSin`/`$kernelCos` with large-angle overflow guard, `pi/6`+`pi/2`-reduced `$atanNonNeg` (`<= 1e-12 deg` vs `Math.atan`), cancellation-free `$cylinderCamRelPosTo`, chunked `$filterBeaconChunk` (`512` beacons/chunk, `7` f64 stride), descending `f32` insertion sort + camera basis `$sortAndPackBeacons`, and `$slopeDegFromSamples`.

- **Runtime & Minimal Wiring (`wasm/runtime.ts`, `beacons.ts`):**
  - Pure-JS `B64_LUT` `atob`-free decoder over generated `bytes.ts`.
  - Automatic pure-TS fallback when `WebAssembly` is unavailable or `setBeaconsWasmFallbackForTest(true)` is active.
  - Preserves exact `outUniforms` partial-write bounds and `0` edits to `pass.ts`, `beacons.wgsl`, `index.ts`, or `public.ts`.

## Verification & Measurements

- `node packages/render/src/landing-beacons/wasm/build.ts --check`: `beacons-kernel.wasm: 2,953 bytes (<= 4096)`
- `pnpm exec biome check packages/render/src/landing-beacons/beacons.ts packages/render/src/landing-beacons/wasm/ docs/log/2026-12-09-perf-wasm-render-landing-beacons-kernel.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/landing-beacons/`: `2/2` files, `7/7` tests PASS
  - `@arcward/perfkit` `measureBudget` (`600` beacons, `runner=1.00`, Rule-9 `10x` cap `5.0 ms` on `0.5 ms` real budget): `wasmObj=0.0080 ms`, `wasmFlat=0.0051 ms`, `tsObj=0.0128 ms`.
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
