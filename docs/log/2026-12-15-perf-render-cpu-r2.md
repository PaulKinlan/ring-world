# 2026-12-15 perf-render-cpu-r2: accelerate inscriptions 768x512 SDF glyph atlas

Who: `[antigravity render-taa]`. Issue #6683 (Refs #5376).

Started on `origin/main@9b29da4c9`.

## Root cause & optimization target

Profiling `pnpm --filter @arcward/render bench` on `origin/main@9b29da4c9` identified **`inscriptions.glyphAtlas 768x512 (TS)` (`51.3457 ms`)** as the #1 remaining CPU hot path in `@arcward/render` (35× slower than the next largest benchmark):

1. **`packages/render/src/inscriptions/atlas.ts` (`rasterizeGlyphAtlasIntoTs`, `51.3457 ms`)**:
   - Evaluated every stroke across all `393,216` atlas pixels with per-pixel `Math.hypot` (overflow-checked varargs helper), per-pixel `vx/vy/lenSq`/`Math.cos`/`Math.sin`/angle wrapping, and zero AABB or annular rejection even though `minSdf >= 0.066` (`SDF_SPREAD_UV = 0.065`) always clamps to `0`.
2. **`packages/render/src/inscriptions/wasm/atlas-kernel.wat` + `wasm.ts` (`2,381 B`, `0.3498 ms`, `8` bounded pages)**:
   - Unconditionally cleared `65,536 B` of `CELL_SDF` and invoked `$quantize4` `4,096×` per non-empty cell (`98,304` calls/atlas), used full rectangle AABBs on diagonal lines rather than per-row `t`-slab bounds, evaluated partial-arc endpoint distances even when all 4 lanes lay inside the angular span, and packed 80-byte `f64` stroke structs (`f32.demote_f64` in WASM).

## Changes (strictly inside `packages/render/src/inscriptions/**`)

- **`packages/render/src/inscriptions/atlas.ts` (`438 <= 600` LOC)**:
  - Cached module-level constants (`CELL_PX`, `ATLAS_W`, `INV_CELL_PX`) and reusable `Float64Array(16384)` cell scratch (`CELL_SDF_SCRATCH`, reset in-place over the active cell union `[ux0..ux1] x [uy0..uy1]`).
  - Precomputed per-stroke geometry once per stroke (`dot`, `line` with per-row `t`-slab `x`-narrowing, `arc` with per-row outer chord & inner hollow-disk jump and squared-distance/annular rejection before `Math.atan2`), replacing `Math.hypot` with `Math.sqrt(dx * dx + dy2)` while keeping exact float quantization (`0` LSB diff vs unoptimized scalar oracle).
- **`packages/render/src/inscriptions/wasm/atlas-kernel.wat`, `bytes.ts`, `wasm.ts` (`268 <= 600` LOC)**:
  - Compacted stroke staging to `40 B` (`10 * f32`, eliminating `10` `f32.demote_f64` per stroke) + active row union `CELL_UY0`/`CELL_UY1` at `192..239`.
  - Zeroed rows outside `[uy0..uy1]` directly via `$zeroCellRows`, initialized `CELL_SDF` & inlined `$quantize4` only across `[uy0..uy1]`, added per-row `t`-slab narrowing on lines, per-row circle chord narrowing on arcs, and `i32x4.all_true` endpoint-skip when all 4 lanes fall inside the arc span.
- **`packages/render/src/inscriptions/wasm.test.ts` (`299 <= 600` LOC)**:
  - Added oracle test comparing both `rasterizeGlyphAtlasIntoTs` (`0` LSB max diff) and `rasterizeGlyphAtlasInto` (`<= 1` LSB max diff) against the unoptimized `Math.hypot` scalar formula across styles, `(0, 0)` corner dot, axis-aligned & diagonal lines, and partial arcs.

## Design 70 WASM Budget & Residency

- Binary size: **`2,864 B`** (`<= 4,096 B` cap; verified by `node packages/render/src/inscriptions/wasm/build.ts --check`).
- ISA: Fixed-Width `v128` SIMD (`f32x4`, `i8x16.narrow_i16x8_u`), `0` Relaxed SIMD (`relaxed_*`), `0` external imports.
- Memory residency: **`8` bounded pages (`512 KiB`, `mem.grow` throws `RangeError`)**.
- Cold `WebAssembly.Module` + `WebAssembly.Instance`: **`0.1321 ms`** (`N_amortize = 1` call; a single call saves `~1.00 ms` over `1.3441 ms` TS).

## Benchmarks & Tests (`origin/main@9b29da4c9` -> this branch)

| Benchmark (`pnpm --filter @arcward/render bench`) | Baseline (`origin/main@9b29da4c9`) | After (`antigravity/perf-render-cpu-r2`) | Speedup |
| --- | --- | --- | --- |
| `inscriptions.glyphAtlas 768x512 (TS)` | `51.3457 ms` | **`1.3441 ms`** | **`38.20x`** |
| `inscriptions.glyphAtlas 768x512 (WASM)` | `0.3498 ms` | **`0.2875–0.3442 ms`** | `~1.02–1.22x` (`3.90x` vs after-TS) |

- `pnpm --filter @arcward/render exec vitest run --project node src/inscriptions/wasm.test.ts src/inscriptions/inscriptions.test.ts src/inscriptions/workbench.test.ts`: `3/3` files, `25/25` tests passed (`[inscriptions-wasm] 768x512 atlas norm=0.65 ms, factor=1.00, real budget 8 ms`).

## Checks

- `node packages/render/src/inscriptions/wasm/build.ts --check`: PASS (`2864 bytes <= 4096`).
- `npx biome check packages/render/src/inscriptions`: PASS (`13` files, `0` warnings, `0` errors).
- Stage 1 (`pnpm --filter @arcward/tool-check test` + `pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict` after Chromium slot grant): recorded in commit/PR check comments below once run on the committed SHA.
