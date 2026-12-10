# Session Log: `render/gorge-spraybows` WAT/WASM Placement Kernel

- **Tool / Model**: Antigravity
- **Branch**: `antigravity/perf-wasm-render-gorge-spraybows-kernel`
- **Issue**: `Refs #736, #3111` (swarm dispatch `#9527`, Step 1)

## Changes

- Added zero-import WAT/WASM module `packages/render/src/gorge-spraybows/wasm/gorge-spraybows-kernel.wat`, compiled binary `gorge-spraybows-kernel.wasm` (**2,613 B <= 4,096 B**, 0 imports, static 2-page 131,072 B `(memory (export "mem") 2 2)`), base64 bundle `bytes.ts`, deterministic builder `build.ts` (`--check` verified against `wat2wasm`), and zero-dependency linear-memory runtime `runtime.ts` (pure-JS `Int16Array(128)` `B64_LOOKUP`, pure-TS `ArrayBuffer` fallback).
- Exported 3 WASM functions alongside `"mem"`:
  - `prepGorgeCells()`: concentric square outward shell traversal (`gridRadius` up to `16`, `1,104` cell capacity), 32-bit coordinate hashing, width bounds, pre-probe O'Neill Option B glass strip exclusion (`1.5% + halfWidthM / circ` across even `6` and odd `3` bands), and wrap-safe neighbor probe longitudes `(sPlus, sMinus)`.
  - `evalGorgeCell(candIdx, h0, hPS, hMS, hPU, hMU, anchorCount)`: 5-point gorge floor/cliff relief validation (`-12 m <= minH <= 85 m`, `h0 <= 120 m`, `reliefM >= 12 m`), normalized down-slope cliff drift vector, and in-place compacted anchor storage (`aIdx <= candIdx`).
  - `packGorgeInstances(...)`: warm-frame wrap-safe `deltaS/deltaU`, distance-squared culling, and 48 B GPU instance packing into `instances`.
- Hooked `packages/render/src/gorge-spraybows/placement.ts` (`GorgeSpraybowsCellCache` and `packGorgeSpraybowsInto`), eliminating all per-frame heap allocations via reused `syncStats` and `result` objects plus pooled `syncGorgePool` anchors, with 0-ULP parity TS fallbacks (`prepGorgeCellsTs`, `evalGorgeCellTs`, `packGorgeInstancesTs`).
- Added `packages/render/src/gorge-spraybows/wasm/wasm.test.ts` verifying size/import/static-memory/hygiene invariants, bounds/`NaN` guards, 0-ULP `Uint32Array` & `Object.is` parity across biomes/caps/`gridRadius=16`/`maxInstances=160`/seam wraps/Option B strips, warm `0`-alloc result identity, dual interleaved caches + mid-stream TS fallback toggle, missing/throwing `WebAssembly`, and Rule-9 `measureBudget` timing.

## Measurements & Verification

- **WASM size**: `2,613 B` (`<= 4,096 B`), `0` imports, `2` static pages (`131,072 B`).
- **Warm & cold speedup (`measureBudget`, 48-instance `karst-towers-v1`, 500-iter warm / 24-iter cold batches)**:
  - Warm: WASM `0.00056 ms/frame` (`norm=0.00056 ms`) vs TS `0.00436 ms/frame` (`norm=0.00436 ms`) -> **7.73x speedup** (`Rule-9 10x cap = 2.00 ms`).
  - Cold: WASM `0.0798 ms/frame` (`norm=0.0798 ms`) vs TS `0.1403 ms/frame` (`norm=0.1403 ms`) -> **1.76x speedup** (`Rule-9 10x cap = 5.00 ms`).
  - Existing warm pass test (`pass.test.ts`): `warm CPU packGorgeSpraybowsInto = 0.0142 ms/frame` (`Rule-9 10x cap = 2.00 ms`).
- **Checks**:
  - `node packages/render/src/gorge-spraybows/wasm/build.ts --check` -> PASS (`2613 bytes`).
  - `biome check` on `packages/render/src/gorge-spraybows` + log -> PASS (`0` errors).
  - `#8544` IP regex check -> `0` hits.
  - `pnpm --filter @arcward/render run typecheck` -> PASS (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node` -> PASS (`261` test files, `1,615` tests passed).
  - `node tools/check/src/cli.ts` -> PASS (**17/17 checks passed**, `0` errors).
  - `pnpm --filter @arcward/web run build` -> PASS (`1.57s`).
