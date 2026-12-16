# 2026-12-16 — Perf: Fixed-Width SIMD & Idle Disposal for Fauna `batch-kernel.wat` (`#6752`, `Refs #5376`)

## Goal
Vectorize `packages/render/src/fauna/wasm/batch-kernel.wat` (`2,451 B`, `0` SIMD ops) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), tighten linear memory bounds `(memory 4 512)`, wire `createWasmIdleController` (`RENDER_WASM_TIER1_IDLE_MS`) + `disposeFaunaWasmInstance()`, preserve exact parity against `packFaunaBatchIntoTs`, and benchmark `1,024` and `4,096` fauna batches.

## Baseline (`origin/main`)
- `batch-kernel.wasm`: `2,451 B <= 4,096 B`, `0` SIMD ops, `0` imports, `(memory 4 512)` (`256 KiB` initial / `32 MiB` ceiling), no idle instance disposal.
- Vitest `pack 1024 fauna`: `0.0230 ms`; `pack 2048 fauna`: `0.0200 ms`.
- Isolated WASM `pack_fauna`: `N=1024` (`packed=829`) `0.0150 ms`, `N=4096` (`packed=3360`) `0.0672 ms`.

## Changes
1. **Fixed-width WASM SIMD vectorization (`packages/render/src/fauna/wasm/batch-kernel.wat`)**:
   - Vectorized Pass 1 candidate culling into a 2-wide `f64x2` loop (`v128.load` on `uPtr`/`sPtr`/`ts0Ptr`, `f64x2.promote_low_f32x4(v128.load64_zero)` on `hPtr`, `f64x2.trunc` + `v128.bitselect` seam-wrap across tiles and circumference, `i64x2.bitmask` early-out, plus scalar tail for odd `limit` / `cap - 1`).
   - Replaced scalar `$det_trig` & `$det_atan_unit` with paired 2-lane `f64x2` `$det_sincos2` (single Horner pass computing `[cos, sin]`) and `$det_atan_unit2` (`[atan(gAlong), atan(gCross/hypot)]`), and packed 64-byte (`16 x f32`) GPU instances via `4 x v128.store` in Pass 2 (`0` Relaxed SIMD opcodes, `0` imports).
   - Tightened linear memory bounds from `(memory (export "memory") 4 512)` to `(memory (export "memory") 2 64)` (`128 KiB` baseline -> `4 MiB` ceiling).
2. **Idle WASM disposal & 16-byte buffer alignment (`packages/render/src/fauna/wasm.ts`)**:
   - Exported `FAUNA_WASM_INITIAL_PAGES = 2`, `FAUNA_WASM_MAX_PAGES = 64`, `disposeFaunaWasmInstance()`, `getFaunaWasmMemoryBytesForTest()`, and `resetFaunaWasmForTests()`.
   - Wired `createWasmIdleController(..., RENDER_WASM_TIER1_IDLE_MS)` (`1,000 ms`, `0` `Date.now()`) to release `cachedRunner` / linear memory to `0 B` while retaining compiled `WebAssembly.Module`.
   - Switched buffer pointer alignment from `align8` to `align16`.
3. **Tests (`packages/render/src/fauna/wasm.test.ts`)**:
   - Added fixed-width SIMD opcode presence, zero-Relaxed-SIMD, zero-`Date.now()`, `memory.grow`-free, and `build.ts --check` checks.
   - Updated linear-memory cap test to `64` pages (`4 MiB`) and verified `cap = 500_000` still returns `-1`.
   - Added `vi.useFakeTimers()` idle disposal & `0-ULP` re-instantiation parity test, plus `1,024` / `2,048` / `4,096` fauna batch `measureBudget` benchmarks vs `packFaunaBatchIntoTs`.

## After Measurements
- `batch-kernel.wasm`: **`3,462 B <= 4,096 B`**, **`180` fixed-width SIMD ops** (`wasm-objdump -d`), **`0` Relaxed SIMD**, **`0` imports**.
- Max `.ts` LOC in `owns`: `503 <= 600` (`wasm.ts`).
- **Vitest Node (`measureBudget`)**:
  - `N=1,024` (`packed=529`): `wasm=0.0162 ms (norm=0.0136 ms)` vs `ts=0.1132 ms` (**`~6.98x`** vs TS; baseline WASM `0.0230 ms` -> **`1.42x`** faster).
  - `N=2,048` (`packed=1079`): `wasm=0.0185 ms (norm=0.0185 ms)` (budget `0.35 ms`, Rule-9 10x cap `3.5 ms`).
  - `N=4,096` (`packed=2069`): `wasm=0.0530 ms (norm=0.0530 ms)` vs `ts=0.4575 ms` (**`~8.64x`** vs TS).
- **Isolated `pack_fauna` micro-benchmark (`BEFORE -> AFTER`)**:
  - `N=1,024` (`packed=829`): `0.0150 ms -> 0.0133 ms` (**`1.13x`**).
  - `N=4,096` (`packed=3360`): `0.0672 ms -> 0.0543 ms` (**`1.24x`**).

## Stage-1 Checks (`0` Chromium)
- `biome check --write`: `4` files clean.
- `node packages/render/src/fauna/wasm/build.ts --check`: passed (`3,462 B <= 4,096 B`).
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/`: `7/7` test files, `46/46` tests passed (`952 ms`).

## Stage-2 Visual Ref Gate (`@arcward/tool-bench test:browser`, `apple · metal-3`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser`: **`17/17` tests passed** (`23.55s`):
  - `ref-first-light`: `0.02%` changed (`mean Δ=0.18`)
  - `ref-from-the-ridge`: `1.24%` changed (`mean Δ=0.67`)
  - `ref-high-day`: `0.67%` changed (`mean Δ=2.96`)
  - `ref-into-the-ground`: `0.03%` changed (`mean Δ=3.35`)
  - `ref-into-the-star`: `0.17%` changed (`mean Δ=0.26`)
  - `ref-long-dusk`: `0.04%` changed (`mean Δ=0.18`)
  - `ref-under-the-plate`: `0.02%` changed (`mean Δ=0.34`)
