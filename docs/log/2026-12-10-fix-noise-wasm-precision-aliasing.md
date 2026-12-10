# 2026-12-10 — `@arcward/noise` WASM `i64.shl` Overflow, `warp2Batch` Forward-Aliasing, Safe-Integer Bounds & Hoisted TS Fallback

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-noise-wasm-precision-aliasing`
- **Scope:** `packages/noise/src/{fractal.ts,wasm/runtime.ts,wasm/wasm.test.ts,wasm/warp.test.ts}`

## What changed

1. **Fix silent unsigned 64-bit `i64.shl` bit-63 overflow in `canRunPeriodsInWasm` (`packages/noise/src/wasm/runtime.ts`):**
   - The binary shift-subtract `floorMod` loop in `noise-fractal.wat` / `noise-warp.wat` doubles `$rem < $p` via `i64.shl $rem 1` before subtracting `$p` for `|x| >= 2^52`.
   - Previously `canRunPeriodsInWasm` allowed scaled periods `< 2^64` (`TWO_64`), so any period in `[2^63, 2^64)` (such as `firstPeriodX = 1.5 * 2^63 + 2^12` at `x = 1.25 * 2^64 + 2^13`) silently dropped bit 63 on `i64.shl` and returned a different value from TypeScript `fbm2`/`ridged2`/`warp2` (reproduced: TS `-0.692684547541643` vs WASM `0.08482778749478664`).
   - Tightened the guard to `TWO_63` (`0x8000_0000 * 0x1_0000_0000`), guaranteeing `2 * $rem < 2 * $p < 2^64` (zero 64-bit shift overflow) while keeping every real-world ring period (`<= 2^31` across all 32 octaves -> `<= 2^62 < 2^63`) on the WASM fast path and falling back bit-identically to TS for `>= 2^63`.
2. **Fix `warp2Batch` forward-overlap aliasing on `outWx` and `outWy` (`packages/noise/src/wasm/runtime.ts`):**
   - Previously `warp2Batch` only guarded `xs` and `ys` against forward-overlapping `dst`, ignoring `outWx` and `outWy`. Forward-shifted views sharing a backing `ArrayBuffer` (e.g., `outWx = buf.subarray(2, n + 2)` over `xs = buf.subarray(0, n)`) corrupted unread elements across the `8,192`-element WASM chunk boundary and at every element in TS fallback (`workerd`).
   - Added `anyOverlapsForward(src, chunkSize, dst, outWx, outWy)` and applied it in both WASM (`WARP_CHUNK`) and TS fallback (`1`, including the `catch` fallback path), with zero allocations for non-overlapping buffers.
3. **Align `warp2Tile` dimension bounds to `Number.isSafeInteger` (`packages/noise/src/wasm/runtime.ts`):**
   - `warp2Tile` previously checked `Number.isInteger(width)` / `Number.isInteger(height)` instead of `Number.isSafeInteger` (unlike `fbm2Tile`/`ridged2Tile`), accepting e.g. `width = 1e20, height = 0`.
4. **Hoist validation & displacement seeds on TS fallback and `warp2` (`packages/noise/src/fractal.ts`, `packages/noise/src/wasm/runtime.ts`):**
   - Added internal (non-public-entry) `fbm2Unchecked`, `ridged2Unchecked`, `warp2Unchecked`, `warp2SeedX`, and `warp2SeedY` helpers plus a module-scoped `warpTsTmp` triplet so `warp2`, `fillTileTs`, `evalBatchTs`, `warp2Batch` TS fallback, and `warp2Tile` TS fallback validate `Octaves` and derive displacement seeds once per call instead of per sample, with 0-ULP bit-exact parity.

## Verification & measurements

- `./node_modules/.bin/biome check packages/noise/src/` — `16` files, `0` errors
- `./node_modules/.bin/tsc -p packages/noise/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/noise --project node` — `6/6` files, `58/58 PASS`:
  - `golden.test.ts` (`golden/noise.json`): **PASS** (100% bit-exact)
  - `wasm.test.ts`: `10/10 PASS` (`fbm2Tile` `0.072 ms/tile`, `46.21x` vs TS `3.316 ms`; `ridged2Tile` `0.084 ms/tile`, `39.38x` vs TS `3.302 ms`)
  - `warp.test.ts`: `5/5 PASS` (`tile65=0.3788 ms` `26.21x` vs TS; `batch4k=0.6496 ms` `14.43x` vs TS; `scalar=218.5 ns` `10.59x` vs TS)
- `./node_modules/.bin/vitest run packages/worldgen/src/terrain/golden.test.ts` — `1/1 PASS` (`golden/1-dev/terrain.json`)
