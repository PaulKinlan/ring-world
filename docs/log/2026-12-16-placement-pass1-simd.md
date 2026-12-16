# 2026-12-16 — Placement Pass-1 & Placement-Noise Fixed-Width WASM SIMD + 1 s Idle Disposal (#6776)

Refs `#5376`, Closes `#6776`.

## What changed

- **Vectorized `packages/worldgen/src/life/placement/wasm/placement-pass1.wat` -> `placement-pass1.wasm` (`3,547 B <= 4,096 B`):**
  - Added `$hash_lane4` and `$hash_y4` (`i32x4` murmur/xxhash mixing).
  - Vectorized `prepare_tile_rank` (`$cols` 4 columns/iter storing 4 `i32` rank hashes via `v128.store`).
  - Inlined `hash_y4` in `$cells` row prefilter (`i32x4.le_u` + `i32x4.bitmask` into 4-word `HASH_SCRATCH[4]` at byte offset `4896..4911`), emitting dense cell indices (`cy`, `cx`, `hpos`) cleanly while skipping rejected cells in 4-wide batches.
  - Vectorized `$eval_cached_oct` with column-major `[top, bot]` (`[gx00, gx01]`, `[gx10, gx11]`, `[gy00, gy01]`, `[gy10, gy11]`), `i64x2.all_true` (`f64x2.eq`) cache hit check, and `f64x2` dot/lerp math (`0` shuffles), plus `v128.store` survivor writes (`ds, du` and `preW, preC`).
  - Zero `relaxed_*` ops, zero imports, zero `memory.grow` (static 4-page `262,144 B` memory).
- **Vectorized `packages/worldgen/src/life/placement/wasm/placement-noise.wat` -> `placement-noise.wasm` (`3,785 B <= 4,096 B`):**
  - Converted 208-byte center cache slots and all 3 noise kernels (`$eval_series_center`, `$eval_series_dx`, `$eval_series_dy`) to column-major `[top, bot]` `f64x2` gradient pairs with `i32x4` corner hashing (`$hash_y4`), `i64x2.all_true` cache hit checks, and `f64x2` dot/bilinear/derivative lanes without `i8x16.shuffle`.
  - Zero `relaxed_*` ops, zero imports, zero `memory.grow` (static 1-page `65,536 B` memory).
- **Deterministic 1 s idle memory disposal & runtime hardening (`packages/worldgen/src/life/placement/wasm/runtime.ts`):**
  - Integrated `createWasmIdleController` (`1,000 ms` idle timeout, `.unref()`, zero `Date.now()`).
  - Cached compiled `WebAssembly.Module` objects separately from live `WebAssembly.Instance` / `WebAssembly.Memory` handles; added `disposePlacementWasmInstances()`, `getPlacementWasmMemoryBytesForTest()`, `resetPlacementWasmForTest()`, and `PLACEMENT_PASS1_WASM_MAX_PAGES` (`4`) / `PLACEMENT_NOISE_WASM_MAX_PAGES` (`1`).
  - Kept `idleController.touch()` on coarse entrypoints (`getPlacementNoiseKernel`, `prepareTileRank`, `scanSpeciesPass1`) rather than per-sample `evalCenter`/`evalDxPair`/`evalDyPair` micro-calls.
  - Replaced `decodePlacementWasmBase64` with bounded LUT base64 decoding (supporting both `atob` and `atob`-absent workers).
- **Build & test coverage (`build.mjs`, `bytes.ts`, `placement-wasm.test.ts`):**
  - Added `/opt/homebrew/bin/wat2wasm` fallback in `build.mjs` (`--check` verified).
  - Added SIMD opcode / zero-Relaxed-SIMD / zero-`memory.grow` / zero-import / static `mem.grow(1)` `RangeError` / `atob`-absent decode / fake-timer `1,000 ms` idle disposal (`327,680 B -> 0 B` and re-instantiation `0-ULP` parity) tests in `placement-wasm.test.ts` (`600` LOC).

## Measurements & Verification

- **Artifact & opcode counts (`wasm-objdump -d` / `build.mjs --check`):**
  - `placement-pass1.wasm`: `3,083 B` -> `3,547 B` (`<= 4,096 B`), `0` imports, `0` `memory.grow`, `0` relaxed ops, `4` pages (`262,144 B`) static.
  - `placement-noise.wasm`: `3,711 B` -> `3,785 B` (`<= 4,096 B`), `143` fixed-width SIMD instructions, `0` imports, `0` `memory.grow`, `0` relaxed ops, `1` page (`65,536 B`) static.
  - Idle disposal: `327,680 B` (`4 + 1` pages) active -> `327,680 B` at `999 ms` -> `0 B` at `1,000 ms`, re-instantiating back to `327,680 B` with byte-identical `placePlants` output.
- **Paired microbenchmark (`origin/main` scalar WASM vs HEAD SIMD WASM, same Node process, median of 101 runs):**
  - `placement-noise` (`64 x 3` evals): `0.0653 ms` -> `0.0623 ms` (`1.05x` faster).
  - `placement-pass1` (`sparse 0x04000000` prefilter): `0.0072 ms` -> `0.0035 ms` (`2.08x` faster).
- **End-to-end `placePlants` golden-tile benchmark (isolated Vite SSR, median of 25 batches of 12 tiles, plus 50-tile steady):**
  - `tuned`: `0.4388 ms` WASM vs `1.1388 ms` TS fallback (`2.60x`), steady `0.4530 ms/tile`.
  - `small`: `0.2087 ms` WASM vs `0.5143 ms` TS fallback (`2.46x`), steady `0.1900 ms/tile`.
  - `great`: `0.2714 ms` WASM vs `0.9337 ms` TS fallback (`3.44x`), steady `0.2668 ms/tile`.
- **Tests run:**
  - `node packages/worldgen/src/life/placement/wasm/build.mjs --check` (passed).
  - `pnpm exec biome check packages/worldgen/src/life/placement/wasm` (10 files clean).
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/placement/ src/wasm-idle.test.ts src/wasm-memory-bounds.test.ts` (10 files, 51 tests passed, including `0-ULP` parity across all golden/extra cases).
