# Session Log: `render/valley-inversion` WAT/WASM Placement Kernel

- **Tool / Model**: Antigravity
- **Branch**: `antigravity/perf-wasm-render-valley-inversion-kernel`
- **Issue**: `Refs #736, #3111` (swarm assignment `#9450`, Step 3)

## Changes

- Added zero-import WAT/WASM module `packages/render/src/valley-inversion/wasm/valley-inversion-kernel.wat`, compiled binary `valley-inversion-kernel.wasm` (**2,705 B <= 4,096 B**, 0 imports, static 1-page 65,536 B `(memory (export "mem") 1 1)`), base64 bundle `bytes.ts`, deterministic builder `build.ts` (`--check` verified against `wat2wasm`), and zero-dependency linear-memory runtime `runtime.ts` (pure-JS `Int16Array(128)` `B64_LOOKUP`, pure-TS `ArrayBuffer` fallback).
- Exported 3 WASM functions alongside `"mem"`:
  - `prepBasinCells()`: `[-gridRadius..gridRadius]^2` (`gridRadius <= 12`, `640` cell capacity) scan filtering band width, cell hash spawn, pre-probe O'Neill Option B glass centers & span edges (`1.5% + halfSpanS / circ` across both even `6` and odd `3` bands), and precomputing wrap-safe neighbor longitudes `(sPlus, sMinus)`.
  - `evalBasinCell(candIdx, h, hSp, hSm, hUp, hUm, anchorCount)`: valley floor band gating (`[18, 220] m`), ridge relief (`>= 40 m`) & `>= 2` enclosing wall checks, Cody-Waite PI/2 range reduction + degree-15/14 `sin/cos` polynomial (`error < 1.2e-15` over `[0, 2*PI]`) precomputing static `(cosYaw, sinYaw)`, and in-place compacted `f64` storage (`aIdx <= candIdx`).
  - `packBasinInstances(...)`: warm-frame distance-squared culling, wrap-safe `ds/du`, `0` trig calls, and 48 B GPU instance packing into `instances`.
- Hooked `packages/render/src/valley-inversion/placement.ts` (`ValleyInversionCellCache` and `packValleyInversionInto`) preserving exact neighbor probe short-circuit counts, `#syncResult`/`#packResult` object identities, pooled `syncBasinsPool` (`0` warm heap allocations), 0-ULP parity TS fallbacks (`prepBasinCellsTs`, `evalBasinCellTs`, `packBasinInstancesTs`), and large-grid (`gridRadius > 12`) JS fallback.
- Added `packages/render/src/valley-inversion/wasm/wasm.test.ts` verifying size/import/static-page/hygiene invariants, bounds/`NaN` guards, 0-ULP `Uint32Array` & `Object.is` parity across basins/caps/seams/Option B glass strips, dual interleaved caches + mid-stream TS toggle, missing/throwing `WebAssembly`, and Rule-9 `measureBudget` timing.

## Measurements & Verification

- **WASM size**: `2,705 B` (`<= 4,096 B`), `0` imports, `1` static page (`65,536 B`).
- **Warm & cold speedup (`measureBudget`, 64-instance `ring-v1`, 500-iter warm / 24-iter cold batches)**:
  - Warm: WASM `0.00076 ms/frame` (`norm=0.00076 ms`) vs TS `0.00216 ms/frame` (`norm=0.00216 ms`) -> **2.86x speedup** (`Rule-9 10x cap = 0.50 ms`).
  - Cold: WASM `0.0445 ms/frame` (`norm=0.0445 ms`) vs TS `0.0785 ms/frame` (`norm=0.0785 ms`) -> **1.76x speedup** (`Rule-9 10x cap = 2.50 ms`).
- **Checks**:
  - `node packages/render/src/valley-inversion/wasm/build.ts --check` -> PASS (`2705 bytes`).
  - `biome check` on `packages/render/src/valley-inversion` + log -> PASS (`0` errors).
  - `#8544` IP regex check -> `0` hits.
  - `pnpm --filter @arcward/render run typecheck` -> PASS (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node` -> PASS (`261` test files, `1,615` tests passed).
  - `node tools/check/src/cli.ts` -> `0` errors in our files (18 pre-existing `origin/main` errors outside scope).
  - `pnpm --filter @arcward/web run build` -> PASS (`1.19s`).
