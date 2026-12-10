# 2026-12-10 — `@arcward/detmath` + `@arcward/noise` WASM runtime recovery, seeding & mid-batch fallback hardening

- **Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-detmath-noise-wasm-recovery-hardening`
- **Scope:**
  - `packages/detmath/src/wasm/runtime.ts`
  - `packages/detmath/src/workerd.ts`
  - `packages/detmath/src/wasm-lazy.test.ts`
  - `packages/noise/src/wasm/runtime.ts`
  - `packages/noise/src/wasm/wasm.test.ts`
  - `packages/noise/src/wasm/warp.test.ts`

## What changed

1. **`@arcward/detmath` (`packages/detmath/src/wasm/runtime.ts`, `packages/detmath/src/workerd.ts`):**
   - **Pre-compiled module recovery after dynamic-compile / OOM failure:** Extracted the 9 lazy scalar live-binding thunks (`lazyDexp`, `lazyDlog`, `lazyDhypot`, `lazyDatan`, `lazyDatan2`, `lazyDpow`, `lazyDsin`, `lazyDcos`, `lazyDtan`). When `seedDetmathWasmModules(modules)` installs a valid own-property pre-compiled `WebAssembly.Module` (`Object.hasOwn`), it now clears the corresponding `*Failed` flag (`elemFailed`, `powFailed`, `remFailed`, `trigFailed`) and restores the lazy live-binding thunk(s) when `*Exports === null`, so workers whose dynamic `new WebAssembly.Module(bytes)` failed earlier cleanly recover onto WebAssembly once pre-compiled modules arrive via `postMessage`.
   - **Prototype-safe seeding & `workerd` signature parity:** Guarded `seedDetmathWasmModules` with `Object.hasOwn` on each slot (`elem`, `pow`, `rempio2`, `trig`), and aligned `workerd.ts`'s `seedDetmathWasmModules` parameter type to `Partial<DetmathWasmModules>`.
   - **Mid-batch in-place & overlap-safe TS fallback:** Tracked chunk `offset` in `runUnaryBatch` and `runBinaryBatch` and added `startIndex` to `runUnaryTsBatch` / `runBinaryTsBatch`. If a WASM batch call traps on chunk `k > 0`, fallback resumes strictly from `offset` using `safeSrc` / `safeA` / `safeB` instead of restarting from `0` (which previously double-transformed in-place `dst[0..offset-1]` elements or read overwritten forward-overlap inputs).

2. **`@arcward/noise` (`packages/noise/src/wasm/runtime.ts`):**
   - **Missing `globalThis.WebAssembly` guard:** Added `hasWasmRuntime()` and applied it in `compileModule`, `matchesModuleSignature`, `getWarpExports`, `getFractalExports`, and `getTileExports` so `seedNoiseWasmModules` and eval entry points never throw `ReferenceError` when `globalThis.WebAssembly` is absent.
   - **Prototype-safe module seeding:** Guarded `seedNoiseWasmModules` with `Object.hasOwn` on `fractal`, `tile`, and `warp`.
   - **Mid-batch in-place fallback & scratch-view OOM isolation:** Tracked `offset` across `evalBatchCore` (`fbm2Batch` / `ridged2Batch`) and `warp2Batch` so mid-batch traps resume bit-exact TS fallback from `offset` without double-hashing already-written in-place elements; moved `getViews(...)` / `getWarpViews(...)` inside `try` blocks across `fillTileCore`, `evalBatchCore`, `warp2Batch`, and `warp2Tile` so scratch-view allocation OOM falls back seamlessly to bit-identical TS.

## Verification

- `./node_modules/.bin/biome check packages/detmath/src/wasm/runtime.ts packages/detmath/src/workerd.ts packages/detmath/src/wasm-lazy.test.ts packages/noise/src/wasm/runtime.ts packages/noise/src/wasm/wasm.test.ts packages/noise/src/wasm/warp.test.ts`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/detmath/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p packages/noise/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/detmath --project node`: **7/7 files, 83/83 PASS (`337 ms`)**
- `./node_modules/.bin/vitest run --root packages/noise --project node`: **6/6 files, 60/60 PASS (`2.35 s`)**
  - `fbm2Tile` 65×65 (8 oct): `0.071 ms/tile` (`48.22x` vs TS `3.444 ms`, budget `0.25 ms`)
  - `ridged2Tile` 65×65 (8 oct): `0.076 ms/tile` (`46.48x` vs TS `3.528 ms`, budget `0.25 ms`)
  - `warp2Tile` 65×65: `0.3889 ms` (`26.17x` vs TS `10.1785 ms`, budget `1.0 ms`)
  - `warp2Batch` 4096: `0.6189 ms` (`14.16x` vs TS `8.7646 ms`, budget `1.0 ms`)
  - `warp2Wasm` scalar: `210.5 ns` (`9.98x` vs TS `2100.6 ns`)
