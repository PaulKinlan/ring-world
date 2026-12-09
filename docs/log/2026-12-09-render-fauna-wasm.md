# 2026-12-09 — WAT/WASM Fauna Cull, Body-Plan Bucketing & Instance Packing Kernel (`#1904`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1904` (Refs `#1304`)
- **Branch:** `antigravity/perf-render-fauna-wasm`

## Summary

Added a synchronous zero-import **`1,603 B` (`<= 4,096 B`)** WAT/WASM kernel (`packages/render/src/fauna/wasm/`) for `packFaunaBatchInto` (`packages/render/src/fauna/batch.ts`), accelerating per-frame float64 toroidal seam wrapping (`dt`, `ds`), spherical draw-distance & behind-camera culling, 5-plan body-plan bucketing (`grazer..construct`), prefix-sum offset computation, and contiguous 64-byte GPU instance packing with transparent `workerd`-safe TypeScript fallback (`packFaunaBatchIntoTs`).

## Changes

- **`packages/render/src/fauna/wasm/batch-kernel.wat`**, **`batch-kernel.wasm` (`1,603 B`)**, **`build.ts`**, **`bytes.ts`**:
  - Zero external host imports (`WebAssembly.Module.imports(mod).length === 0`), IEEE-754 finite checks (`abs(x) < +inf`), JS-parity `$fmod_f64` wrap, `f64` overflow-free `hypot(velS, velU)` speed computation, prefix-sum offsets, and cache-friendly single-array candidate pass writing directly to bucketed 64-byte output slots.
  - `build.ts --check` gracefully skips rebuild verification when `wat2wasm` is not installed (`resolveWat2Wasm()`), while compiling and validating the `4,096 B` cap when present.
- **`packages/render/src/fauna/wasm.ts`**:
  - Compiles the inline base64 bytecode synchronously once per realm via `new WebAssembly.Module`.
  - Uses dynamic memory growth, cached typed-array views (`0` per-frame heap allocations), bulk native `TypedArray.set()` marshaling across optional `Int32Array`/`Float64Array`/`Float32Array` inputs, inline species write for small catalogs (`<= 16`), and WeakMap-cached palette memcpy for large synthetic catalogs.
- **`packages/render/src/fauna/batch.ts`**:
  - Extracts shared validation via `packFaunaBatchCore`, dispatches `packFaunaBatchInto` to `packFaunaBatchIntoWasm`, and exports `packFaunaBatchIntoTs` as both the reference oracle and `workerd`/CSP fallback (`setFaunaWasmEnabledForTests` for deterministic test coverage).
- **`packages/render/src/fauna/wasm.test.ts`**:
  - 5 parity, edge-case (`NaN`/`Infinity`, partial arrays, `Int32Array` `ts0`, `Float32Array` `s`, out-of-bounds species), `workerd` fallback, and Rule-9 `measureBudget` (`3.5 ms` CI ceiling = `10x` real `0.35 ms` budget) tests, with zero raw `performance.now()` calls.

## Node Benchmarks (`generateProceduralFaunaBatch`, `maxVisible=2048`, `500` warmups)

- `N = 512` (`244` packed): TS `12.18 us` -> WASM **`4.25 us` (`2.86x` speedup)**
- `N = 1,024` (`546` packed): TS `44.97 us` -> WASM **`9.78 us` (`4.60x` speedup)**
- `N = 2,048` (`1,057` packed): TS `102.39 us` -> WASM **`66.49 us` (`1.54x` speedup)**; `measureBudget` `0.2429 ms` -> **`0.0463 ms`** (`46.3 us`)
- `N = 4,096` (`2,048` packed): TS `160.45 us` -> WASM **`42.26 us` (`3.80x` speedup)**

## Verification

- `node packages/render/src/fauna/wasm/build.ts --check`: PASS (`1,603 B <= 4,096 B`)
- `pnpm --filter @arcward/render lint` (`biome check .`, `466` files): PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/`: PASS (`2/2` files, `11/11` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: verified below on final commit
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/web build`: verified below on final commit
