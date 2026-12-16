# 2026-12-16 — `packages/render/src/trees/wasm` Fixed-Width v128 SIMD + Idle Disposal (#6756, Refs #5376)

Vectorized all three exports of `trees-kernel.wat` (`pack_plant_tile_step`, `interleave_tree_vertices`, `select_plant_tiles`) with fixed-width 128-bit WASM SIMD (`f32x4`, `f64x2`, `i32x4`, `i8x16`, `v128`), tightened linear memory limits from `(memory 4 512)` (`256 KiB..32 MiB`) to `(memory 2 64)` (`128 KiB..4 MiB`), and wired `createWasmIdleController` (`RENDER_WASM_TIER1_IDLE_MS = 1,000 ms`, `.unref()`, zero `Date.now()`) idle disposal in `packages/render/src/trees/wasm.ts`.

## Summary of Changes

1. **Fixed-width v128 WASM SIMD kernel (`3,611 B <= 4,096 B`, `130` SIMD opcodes, `0` Relaxed SIMD, `0` imports, `0 memory.grow`):**
   - `packages/render/src/trees/wasm/trees-kernel.wat`:
     - Tightened static memory declaration to `(memory (export "memory") 2 64)` (`128 KiB` initial / `4 MiB` cap, preserving fail-closed oversized guards).
     - **`pack_plant_tile_step`**: Added `$clampU16Pair` (`f64x2` min/max clamp + exact `Math.round` + `i32x4.trunc_sat_f64x2_s_zero` lane pack for `(qDs, qDu)` and `(qYaw, qScale)`), `f64x2` `Math.round` for `(species, variant)`, and `f32x4.abs` + `f32x4.lt` + `i32x4.all_true` finite checks across `[ds, du, h, rawYaw]`.
     - **`interleave_tree_vertices`**: Added 4-vertex (`128 B/iter`) `v128` SIMD fast loop loading packed `pos`, `normal`, and `attr` vectors and transposing via `i8x16.shuffle` + `v128.store` with a scalar tail for `< 4` remainder vertices.
     - **`select_plant_tiles`**: Hoisted circumferential `ts` wrapping out of `$u_loop` into `$s_loop` and vectorized `(s, u)` clamping (`clampSU`), corner bounds (`farSU`), `[minDistM, maxDistCorner]` `f64x2.sqrt`, frustum left/right dot products (`lrMax` with `v128.any_true`), and `v128.store` record writes.
   - Rebuilt `trees-kernel.wasm` and `bytes.ts` via `packages/render/src/trees/wasm/build.ts`.
2. **Bounded memory + idle disposal (`packages/render/src/trees/wasm.ts`, `491 <= 600` LOC):**
   - Tightened `MAX_WASM_MEMORY_BYTES` from `512 * 65_536` (`32 MiB`) to `64 * 65_536` (`4 MiB`).
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref()`, zero `Date.now()`) + `disposeTreesWasmInstance()`, `getTreesWasmMemoryBytesForTest()`, and `resetTreesWasmForTests()`, calling `idleController.touch()` on active WASM dispatch and keeping the compiled `WebAssembly.Module` cached when linear memory drops to `0 B`.
3. **Tests (`packages/render/src/trees/wasm.test.ts`, `499 <= 600` LOC):**
   - Asserted fixed-width v128 opcodes in `.wat`, `0xfd` prefix in decoded `.wasm` bytes, zero `relaxed_*` opcodes, zero `memory.grow`, `(memory (export "memory") 2 64)`, and zero `atob`/`Buffer`/`Date.now` in `wasm.ts`.
   - Updated linear-memory growth test (`131,072 B` initial, `mem.grow(63)` throws `RangeError`, `interleaveTreeVerticesWasm(..., 1_500_000, ...)` returns `-1`).
   - Added fake-timer (`999 ms` retained, `1,000 ms` disposed) + explicit `disposeTreesWasmInstance()` test verifying `0 B` linear memory while preserving `WebAssembly.Module` and bit-exact `0-ULP` post-idle output.

## Measurements (15-Round Vite SSR Pure-Node Median)

| Kernel / Benchmark | Pure TS (ms) | Baseline Scalar WASM (ms) | Post-SIMD WASM (ms) | TS / SIMD |
| --- | ---: | ---: | ---: | ---: |
| `packPlantTile(4096)` | 0.8547 | 0.0444 | 0.0426 | 20.1x |
| `interleaveTreeVertices(4096)` | 0.0360 | 0.0214 | 0.0125 | 2.9x |
| `selectPlantTilesInto(3000m)` | 0.1828 | 0.0408 | 0.0395 | 4.6x |

Targeted Vitest `measureBudget` (`src/trees/wasm.test.ts`):
- `packPlantTile(4096)`: `norm=0.0713 ms` (Rule-9 ceiling `5.0 ms`)
- `interleaveTreeVertices(4096)`: `norm=0.0171 ms` (Rule-9 ceiling `3.0 ms`)
- `selectPlantTilesInto(3000m)`: `norm=0.0798 ms` (Rule-9 ceiling `1.0 ms`)

## Checks (Stage-1 Off-GPU, Zero Chromium)

- `node packages/render/src/trees/wasm/build.ts --check`: passed (`3,611 B <= 4,096 B`, `130` SIMD opcodes, `0` Relaxed SIMD).
- `pnpm --filter @arcward/render exec biome check --write src/trees/wasm.ts src/trees/wasm.test.ts`: passed cleanly.
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/ src/wasm-idle.test.ts`: `12/12` files, `81/81` tests passed.
- Full Stage-1 `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run recorded on PR commit before Draft PR handoff.
