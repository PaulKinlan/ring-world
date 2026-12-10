# Log: Zero-import WAT/WASM Placement Kernel for `@arcward/render/brash-ice`

- **Agent:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-wasm-render-brash-ice-kernel` (off `origin/main` `ab313f79`)
- **Date:** 2026-12-09

## What Was Done

Added a zero-import WebAssembly spatial spiral-prep, bathymetry-eval, and warm-frame instance-packing kernel for `packages/render/src/brash-ice/`, eliminating per-anchor heap allocations and speeding up both cold 441-cell scans and warm 60 Hz frame packing with transparent pure-TS fallback:

- `packages/render/src/brash-ice/wasm/brash-kernel.wat` + `brash-kernel.wasm`: `2,751` bytes (`<= 4,096 B`), zero host imports, static 2-page (`131,072 B`) memory (`0` `memory.grow`), exports `memory`, `prep_cells`, `eval_cells`, and `pack_instances`, matching 32-bit `hashCell`, Veltkamp `floorMod` / `wrapDeltaS`, Option B cylinder glass window exclusion (`0.015 + halfSpanM / C`), degree-13 reduced `sin`/`cos` polynomials (`0`-ULP `Uint32Array` `Float32Array` parity), and packed SoA `f32` anchor buffers.
- `packages/render/src/brash-ice/wasm/build.ts` & `bytes.ts`: `wat2wasm` compilation + `resolveWat2Wasm() !== null`-guarded `--check`.
- `packages/render/src/brash-ice/wasm/runtime.ts`: pure-JS `B64_LUT` decoder (zero `atob`/`Buffer`), `WeakMap` multi-cache SoA ownership + lazy `readBrashIceAnchorsForCache` materialization, `beginBrashIceColdScanWasm`, `packBrashIceWasm`, and transparent pure-TS fallback.
- `packages/render/src/brash-ice/placement.ts`: lazy `get anchors()` getter on `BrashIceCellCache` (zero anchor object allocations during WASM frames, full compatibility with callers inspecting `.anchors`), routing cold `sync` and warm `packBrashIceInto` through WASM with pure-TS fallback (`0` edits to `pass.ts` or `brash-ice.wgsl`).
- `packages/render/src/brash-ice/wasm/wasm.test.ts`: binary cap (`<= 4,096 B`), zero-import & static 2-page memory assertions, `0`-ULP `Uint32Array` bit-parity across glacial/great/seam/Option B land & glass bands, missing/throwing `WebAssembly` fallback + multi-cache isolation, and Rule-9 `measureBudget` benchmarks.

## Measurements (`@arcward/perfkit` `measureBudget`)

- Binary size: `2,751` bytes (`<= 4,096 B`, `0` imports, `131,072` B static 2-page memory)
- Warm 60 Hz frame pack (`packBrashIceInto`): WASM `0.591 us` vs TS `1.623 us` (`2.75x` speedup; 10x Rule-9 CI cap `2000 us`)
- Cold 441-cell spiral scan (`packBrashIceInto` after `cache.clear()`): WASM `17.170 us` vs TS `47.276 us` (`2.75x` speedup; 10x Rule-9 CI cap `5000 us`)

## Checks Verified

- `node packages/render/src/brash-ice/wasm/build.ts --check`: passed (`2751 bytes (<= 4096)`)
- `pnpm --filter @arcward/render exec biome check src/brash-ice`: passed (`8` files clean)
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed
- `pnpm --filter @arcward/render exec vitest run --project node src/brash-ice`: passed (`2` files, `8` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: passed (`272 passed (272)`, `1687 passed (1687)`)
- `node tools/check/src/cli.ts`: passed (`17/17` checks)
- `pnpm --filter @arcward/web build`: built cleanly (`1.17s`)
