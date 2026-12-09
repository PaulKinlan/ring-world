# 2026-12-09 — WAT/WASM Plant Tile Packer & Tree Vertex Interleaver (`#1937`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1937` (Refs `#1715`)
- **Branch:** `antigravity/perf-render-trees-wasm`

## Summary

Added a synchronous zero-import **`2,159 B` (`<= 4,096 B`)** WAT/WASM kernel (`packages/render/src/trees/wasm/`) accelerating both:
1. **`packPlantTile`** (`packages/render/src/trees/residency.ts`): level-2 plant tile 16-byte GPU instance quantization (`ds`, `du`, `yaw` via exact `floorMod`, `scale`, `tint`, 12-bit rank, `variantSlot`, 64-bit `variantMaskLo`/`variantMaskHi`, `minH`/`maxH`) with resumable unseen-`(species, variant)` pause/LUT caching so each unique pair invokes `variantSlotOf(species, variant)` at most once in exact first-encounter row order while grass/shrub (`-1`) instances skip inline.
2. **`interleaveTreeVertices`** (`packages/render/src/trees/meshes.ts`): parallel `TreeMesh` `positions`/`normals`/`attrs` interleaving (`[px,py,pz,nx,ny,nz,ax,ay]`, 32 B/vert) with pointer-stepped fast path and bounds-checked short-array fallback.

## Changes

- **`packages/render/src/trees/wasm/trees-kernel.wat`**, **`trees-kernel.wasm` (`2,159 B`)**, **`build.ts`**, **`bytes.ts`**:
  - Zero external host imports (`WebAssembly.Module.imports(mod).length === 0`), zero per-row helper calls (all `Math.round`, `clampU16`, `floorMod`, and fast-path `yaw in (0, 2*pi)` checks are inlined for maximum V8 TurboFan throughput).
  - `build.ts --check` skips rebuild when `wat2wasm` is absent (`resolveWat2Wasm()`), while verifying byte parity and the `<= 4,096 B` cap locally.
- **`packages/render/src/trees/wasm.ts`**:
  - Synchronously compiles inline base64 bytecode once per realm via `new WebAssembly.Module`; exposes `packPlantTileWasm`, `interleaveTreeVerticesWasm`, and `setTreesWasmEnabledForTests` (`workerd`/CSP fallback verification).
- **`packages/render/src/trees/residency.ts` & `meshes.ts`**:
  - Dispatches `packPlantTile` / `interleaveTreeVertices` through WASM with pure-TS `packPlantTileTs` / `interleaveTreeVerticesTs` fallbacks and shared validation (`packPlantTileCore`).
- **`packages/render/src/trees/wasm.test.ts`**:
  - 5 tests covering byte/base64/0-import checks, bit-exact `Uint32`/`Float32` parity across empty/full/overflow tiles, negative `floorMod`, `NaN`/`+-Inf`, `-0.2` vs `-0.6` rounding, `maskHi` (> 31 slots), species `>= 128`, short/partial mesh arrays, `workerd` fallback, and Rule-9 `measureBudget` (`5.0 ms` / `3.0 ms` 10x CI ceilings).

## Node Benchmarks (`500` warmups, WASM vs pure-TS reference)

- **`packPlantTile`** (pure math A/B with pre-inlined callback overhead excluded):
  - `N = 512`: TS `7.14 us` -> WASM **`5.04 us` (`1.42x` speedup)**
  - `N = 2,048`: TS `28.54 us` -> WASM **`20.83 us` (`1.37x` speedup)**
  - `N = 4,096`: TS `59.28 us` -> WASM **`41.45 us` (`1.43x` speedup)**; `measureBudget`: `0.0967 ms` (`norm`)
- **`interleaveTreeVertices`**:
  - `1,024` verts: TS `3.61 us` -> WASM **`2.27 us` (`1.59x` speedup)**
  - `4,096` verts: TS `12.13 us` -> WASM **`9.26 us` (`1.31x` speedup)**; `measureBudget`: `0.0257 ms` (`norm`)
  - `8,192` verts: TS `23.40 us` -> WASM **`17.46 us` (`1.34x` speedup)**

## Verification

- Verified below on final commit (`biome`, `build.ts --check`, `@arcward/render lint` + `typecheck` + full Node test suite, `tools/check`, `@arcward/web build`).
