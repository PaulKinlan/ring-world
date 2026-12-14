# perf(render): Stroke AABB Rejection & Fixed-Width v128 SIMD in `inscriptions/atlas-kernel.wat` (#6115)

- **Issue:** #6115 (`perf(render): add stroke AABB rejection and Fixed-Width v128 SIMD to inscriptions/atlas-kernel.wat (3.4 ms hotspot)`)
- **Scope:** `packages/render/src/inscriptions/**` + this log file

## Summary

1. **Inverted Stroke-Outer Pipeline with Tight Per-Stroke AABB Rejection (`atlas-kernel.wat`):**
   - Uses the unused 8th memory page tail (`458752..524287`, exact `128 * 128 * 4 = 65,536 B`) as a per-cell `f32` SDF scratch buffer (`CELL_SDF`), keeping total module memory strictly unchanged at `8` bounded pages (`524,288 B`, zero `memory.grow`).
   - Eliminates the full-atlas `393 KB` pre-clear pass: empty concept cells zero only their `128x128` region via `16 B` `v128.store`s, while non-empty cells reset `CELL_SDF` with `f32x4.splat(1.0)` and overwrite every texel of `OUT_ATLAS` during quantization.
   - For each stroke (`dot`, `line`, `arc`, and degenerate zero-length line), computes the clipped integer pixel bounding box `[x0..x1] x [y0..y1]` in `[0..127]` (`hi < 0 || lo > 127` skips off-cell strokes cleanly without clamping) aligned to 4-texel horizontal chunks `[ax0..ax1]`.

2. **Fixed-Width `v128` SIMD Rasterization & `16`-Texel Output Quantization:**
   - Added 4-lane `f32x4` horizontal evaluation (`$dotY/$dotX`, branchless `$lineY/$lineX`, annular-rejected `$arcY/$arcX` with branchless `f32x4` `$atan2_4`) and `f32x4.min` accumulation into `CELL_SDF` — zero `relaxed_*` opcodes, zero external imports.
   - Added `$quantize4` + `i16x8.narrow_i32x4_u` / `i8x16.narrow_i16x8_u` packing to convert 16 SDF texels per iteration into a single `16 B` `v128.store` in `OUT_ATLAS`.
   - Compiled artifact (`node packages/render/src/inscriptions/wasm/build.ts`): **`2,381 B <= 4,096 B`** synchronous compilation budget (`new WebAssembly.Module` + `new WebAssembly.Instance`: **`0.1688 ms`** in Node).
   - Extended `packages/render/src/inscriptions/wasm.test.ts` to assert Fixed-Width `f32x4.` / `i8x16.narrow_i16x8_u` presence, zero `relaxed_` ops, off-cell AABB skip parity, and edge-clipping partial arc `<= 1` LSB parity against TS.

## Verification & Measurements

- **WASM Build & Sync Check (`node packages/render/src/inscriptions/wasm/build.ts --check`):**
  - `atlas-kernel.wasm`: **2,381 bytes** (`<= 4,096 B` sync cap; up from `1,585 B`), `0` imports, `8` fixed pages (`524,288 B`).
  - Cold sync compile + instance (`new WebAssembly.Module` + `new WebAssembly.Instance`): **`0.1688 ms`**.
- **Unit & Parity Tests (`pnpm --filter @arcward/render exec vitest run --project node src/inscriptions/`):**
  - `3/3` test files, **24/24** tests passed (`<= 1` LSB vs `rasterizeGlyphAtlasIntoTs` across all 4 builder families, edge cases, off-cell strokes, overflow fallback, 8-page bound):
    - `[inscriptions-wasm] 768x512 atlas norm`: **`1.48 ms` (raw `7.29 ms`) -> `0.50 ms` (raw `0.69 ms`)** (`10.5x` raw speedup; real budget `8 ms`).
- **Benchmarks (`inscriptions.glyphAtlas 768x512`, pure Node):**
  - Baseline WASM (`origin/main`):
    - Issue `#6115` `bench:logic`: **`3.428 ms`** WASM vs `49.02 ms` TS.
    - `vitest bench --project "node (bench)" src/geometry-and-atlases.bench.ts -t "render-cold: atlases"`: `239.28 Hz`, `min = 3.4822 ms`, `mean = 4.4813 ms`, `p75 = 5.1309 ms` (`75.7068 ms` TS).
  - After (`#6115` SIMD + AABB):
    - `pnpm --filter @arcward/tool-bench run bench:logic -- --filter geometry-and-atlases`:
      - **`inscriptions.glyphAtlas 768x512` (WASM):** **`p50 = 363.88 us` (`0.364 ms`)**, **`p95 = 656.43 us`**, `IQR = [363.2, 365.4] us`, `Rate = 2.6k/s` (**`9.4x`** faster vs `3.428 ms` baseline).
      - **`inscriptions.glyphAtlas 768x512` (pure-TS):** `p50 = 51.52 ms`, `p95 = 133.68 ms` -> **`141.57x`** speedup (`WASM_WINS`, `Overlap = no`).
    - `vitest bench --project "node (bench)" src/geometry-and-atlases.bench.ts -t "render-cold: atlases"`: `2,368.99 Hz` (`9.9x`), `min = 0.3598 ms`, `p75 = 0.3689 ms`, `mean = 1.0853 ms`.
