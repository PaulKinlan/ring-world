# Session Log: `render/langmuir-foam` WAT/WASM Placement Kernel

- **Tool / Model**: Antigravity
- **Branch**: `antigravity/perf-wasm-render-langmuir-foam-kernel`
- **Issue**: `Refs #736, #3111` (swarm assignment `#9450`, Step 2)

## Changes

- Added zero-import WAT/WASM module `packages/render/src/langmuir-foam/wasm/langmuir-foam-kernel.wat`, compiled binary `langmuir-foam-kernel.wasm` (**2,644 B <= 4,096 B**, 0 imports, static 2-page 131,072 B `(memory (export "mem") 2 2)`), base64 bundle `bytes.ts`, deterministic builder `build.ts` (`--check` verified against `wat2wasm`), and zero-dependency linear-memory runtime `runtime.ts` (pure-JS `Int16Array(128)` `B64_LOOKUP`, pure-TS `ArrayBuffer` fallback).
- Exported 3 WASM functions alongside `"mem"`:
  - `prepFoamCells()`: concentric square outward shell iteration (`gridRadius` up to `18`, `1,376` cell capacity), 32-bit coordinate hashing (`hashCell`), width bounds & jittered `(absS, absU)`, and pre-probe O'Neill Option B glass window-strip exclusion (`1.5% + maxExtentS / circ` margin across both even `6` and odd `3` bands).
  - `evalFoamAnchor(candIdx, h, maxWaterHM, anchorCount)`: in-place compaction (`aIdx <= candIdx`), shoreline depth fade (`smoothstep(-2.5, -9.0, h)`), small-angle `sin/cos` polynomial precomputation on `[-0.08, +0.08]` rad (`error < 1.2e-16`), and static linear-memory anchor record storage.
  - `packFoamInstances(...)`: warm-frame wrap-safe `deltaS`, distance-squared culling, wind-vector convergence rotation (`0` warm trig calls), and 48 B GPU instance packing into `instances`.
- Hooked `packages/render/src/langmuir-foam/placement.ts` (`LangmuirFoamCellCache` and `packLangmuirFoamInto`) with 0-ULP parity TS fallbacks (`prepFoamCellsTs`, `evalFoamAnchorTs`, `packFoamInstancesTs`), pooled `syncAnchorsPool` (`0` warm heap allocations), and safe TS fallback for custom `> 128` instance buffers or astronomical `int32`-overflow circumferences.
- Added `packages/render/src/langmuir-foam/wasm/wasm.test.ts` verifying size/import/static-memory/hygiene invariants, bounds/`NaN` guards, 0-ULP `Uint32Array` & `Object.is` parity across ocean/fjord/atoll biomes, `low=48`/`high=96`/`maxInstances=160`/`gridRadius=18`, seam wraps, Option B glass strips, dual interleaved caches + mid-stream TS toggle, missing/throwing `WebAssembly`, and Rule-9 `measureBudget` timing.

## Measurements & Verification

- **WASM size**: `2,644 B` (`<= 4,096 B`), `0` imports, `2` static pages (`131,072 B`).
- **Warm & cold speedup (`measureBudget`, 96-instance `ring-v1`, 500-iter warm / 24-iter cold batches)**:
  - Warm: WASM `0.00098 ms/frame` (`norm=0.00098 ms`) vs TS `0.00733 ms/frame` (`norm=0.00646 ms`) -> **7.50x speedup** (`Rule-9 10x cap = 2.00 ms`).
  - Cold: WASM `0.0512 ms/frame` (`norm=0.0512 ms`) vs TS `0.1029 ms/frame` (`norm=0.1029 ms`) -> **2.01x speedup** (`Rule-9 10x cap = 5.00 ms`).
  - Existing warm pass test (`pass.test.ts`): `warm CPU packLangmuirFoamInto = 0.0237 ms/frame` (`Rule-9 10x cap = 2.00 ms`).
- **Checks**:
  - `node packages/render/src/langmuir-foam/wasm/build.ts --check` -> PASS (`2644 bytes`).
  - `biome check` on `packages/render/src/langmuir-foam` + log -> PASS (`0` errors).
  - `#8544` IP regex check -> `0` hits.
  - `pnpm --filter @arcward/render run typecheck` -> PASS (`0` errors).
  - `pnpm --filter @arcward/render exec vitest run --project node` -> PASS (`261` test files, `1,615` tests passed).
  - `node tools/check/src/cli.ts` -> `0` errors in our files (18 pre-existing `origin/main` errors outside scope).
  - `pnpm --filter @arcward/web run build` -> PASS.
