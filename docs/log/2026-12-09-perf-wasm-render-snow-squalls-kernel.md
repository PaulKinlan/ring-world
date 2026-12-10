# Session Log: `render/snow-squalls` WAT/WASM Placement Kernel

- **Tool / Model**: Antigravity
- **Branch**: `antigravity/perf-wasm-render-snow-squalls-kernel`
- **Issue**: `Refs #736, #3111` (swarm assignment `#9450`, Step 1)

## Changes

- Added zero-import WAT/WASM module `packages/render/src/snow-squalls/wasm/snow-squalls-kernel.wat`, compiled binary `snow-squalls-kernel.wasm` (**1,921 B <= 4,096 B**, 0 imports, static 1-page 65,536 B `(memory (export "mem") 1 1)`), base64 bundle `bytes.ts`, deterministic builder `build.ts` (`--check` verified against `wat2wasm`), and zero-dependency linear-memory runtime `runtime.ts` (pure-JS `Int16Array(128)` `B64_LOOKUP`, pure-TS `ArrayBuffer` fallback).
- Exported 3 WASM functions alongside `"mem"`:
  - `prepSquallCells()`: concentric offset scan, cell bounds & hash filtering, jittered `(worldS, worldU)`, and pre-probe O'Neill Option B glass window strip exclusion (`bands = 6` -> 3 pairs & `bands = 3` -> 3 pairs, `1.5% + halfWidthM` margin).
  - `evalSquallCell(candIdx, hC, minH, count)`: non-finite/threshold guard + per-curtain hash properties stored directly into linear memory.
  - `packSquallCurtains(squallCount, camS, camU, circ, windShearOverride)`: wrap-safe `deltaS`, `deltaU`, and slant packing directly into `scratch.instances` (`Float32Array` view over WASM memory).
- Hooked `packages/render/src/snow-squalls/placement.ts` with parity-preserving `prepSquallCellsTs`, `evalSquallCellTs`, and `packSquallCurtainsTs` fallbacks, in-place `syncSquallsPool` (`0` warm heap allocations), and safe int32-range grid fallback for astronomical ring circumferences.
- Added `packages/render/src/snow-squalls/wasm/wasm.test.ts` covering size/import/static-memory/hygiene invariants, bounds/`NaN` guards, 0-ULP `Uint32Array` & `Object.is` parity across biomes/caps/seams/O'Neill Option B strips, dual interleaved scratches + mid-stream TS fallback toggle, missing/throwing `WebAssembly` fallback, and Rule-9 `measureBudget` timing.

## Measurements & Verification

- **WASM size**: `1,921 B` (`<= 4,096 B`), `0` imports, `1` static page (`65,536 B`).
- **Warm & cold speedup (`measureBudget`, 64-curtain `glacial-icecap-v1`, 1,000-iter warm / 64-iter cold batches)**:
  - Warm: WASM `0.00052 ms/frame` (`norm=0.00052 ms`) vs TS `0.00516 ms/frame` (`norm=0.00516 ms`) -> **9.92x speedup** (`Rule-9 10x cap = 0.50 ms`).
  - Cold: WASM `0.0115 ms/frame` (`norm=0.0115 ms`) vs TS `0.0282 ms/frame` (`norm=0.0282 ms`) -> **2.46x speedup** (`Rule-9 10x cap = 1.50 ms`).
  - Existing warm pass test (`pass.test.ts`): `cpu.snow-squalls warm packSnowSquallsInto = 0.0027 ms/frame` (`Rule-9 10x cap = 0.50 ms`).
- **Checks**:
  - `node packages/render/src/snow-squalls/wasm/build.ts --check` -> PASS (`1921 bytes`).
  - `biome check` on `packages/render/src/snow-squalls` + log -> PASS (`0` errors).
  - `#8544` IP regex check -> `0` hits.
  - `pnpm --filter @arcward/render run typecheck` -> PASS (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node` -> PASS (`261` test files, `1,613` tests passed).
  - `node tools/check/src/cli.ts` -> `0` errors in our files (18 pre-existing `origin/main` errors outside scope).
  - `pnpm --filter @arcward/web run build` -> PASS (`1.12s`).
