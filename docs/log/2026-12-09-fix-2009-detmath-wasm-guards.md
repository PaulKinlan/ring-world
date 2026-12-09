# 2026-12-09 — fix-2009-detmath-wasm-guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
**Issue:** `#2009`
**Branch:** `antigravity/fix-2009-detmath-wasm-guards`

## Summary

Hardened `@arcward/detmath` WebAssembly runtime (`packages/detmath/src/wasm/runtime.ts`) without changing any `.wat`/`.wasm` binary or scalar/batch output bits:

1. **Module signature validation in `seedDetmathWasmModules()`:**
   - Verifies both `WebAssembly.Module.imports(mod)` and `WebAssembly.Module.exports(mod)` against each slot's exact contract (`elem`, `pow`, `rempio2`, `trig`) before caching.
   - Swapped or foreign `WebAssembly.Module` instances are ignored instead of poisoning the slot and overwriting live bindings (`dexp`, `dpow`, `dsin`, etc.) with `undefined` or throwing `LinkError`.
2. **Pre-allocation & pre-WASM-init batch validation:**
   - Added `resolveUnaryOut()` / `resolveBinaryOut()` so all 7 `*Batch` entry points (`dsinBatch`, `dcosBatch`, `dtanBatch`, `dexpBatch`, `dlogBatch`, `dpowBatch`, `datan2Batch`) validate `a.length === b.length` and `out.length >= a.length` *before* allocating default `new Float64Array(a.length)` and *before* lazily compiling/instantiating WASM or allocating 32 KB scratch views.
   - Short-circuits `length === 0` batches without triggering lazy WASM initialization.
3. **Defensive `mem.buffer` refresh in `get*Views()`:**
   - Re-binds batch scratch `Float64Array` views if `mem.buffer` ever changes.

## Verification

- **TDD before fix:** `src/wasm-lazy.test.ts` failed 2/9 tests (`TypeError: getElem(...).dexp is not a function` on swapped modules; `{ atob: 4, module: 4, instance: 4, scratchViews: 8 }` on invalid/empty batches).
- **After fix:**
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
  - `pnpm --filter @arcward/detmath typecheck`: PASS (`tsc --noEmit`, 0 errors).
  - `pnpm exec biome check packages/detmath/src/`: PASS (0 issues).
  - `pnpm --filter @arcward/detmath exec vitest run --project node`: PASS (all Node unit, golden, accuracy, and WASM-parity tests green).
