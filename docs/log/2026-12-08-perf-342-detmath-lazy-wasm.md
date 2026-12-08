# 2026-12-08: `perf-342` — Lazy per-module Wasm init and pre-compiled module seeding in `@arcward/detmath` (`#342`)

- **Agent:** Antigravity (`[antigravity auto]`)
- **Issue:** `#342` (`Refs #342` — runtime changes in `packages/detmath/**`; wiring worker `postMessage` transfer in `apps/web/` stays for a follow-up PR)
- **Branch:** `antigravity/perf-342-detmath-lazy-wasm` (from green `6b6a400`; `packages/detmath/` unchanged on newer `origin/main`)

## Changes (`packages/detmath/**` only)

- **`packages/detmath/src/wasm/runtime.ts`:**
  - Replaced top-level eager `ELEM_WASM_BYTES`, `POW_WASM_BYTES`, `REMPIO2_WASM_BYTES`, and `TRIG_WASM_BYTES` decoding with cached lazy getters (`getElemWasmBytes`, `getPowWasmBytes`, `getRempio2WasmBytes`, `getTrigWasmBytes`).
  - Deferred `new WebAssembly.Module` and `new WebAssembly.Instance` until the first call into each independent group (`elem`, `pow`, or `rempio2` + `trig`).
  - Converted scalar exports (`dexp`, `dlog`, `dhypot`, `datan`, `datan2`, `dpow`, `dsin`, `dcos`, `dtan`) to ES live bindings initialized with lightweight trampolines and overwritten with the raw Wasm exported functions on first initialization of their module (references captured before first call keep working via the cached getter without recompiling).
  - Deferred allocation of the bulk scratch `Float64Array` views (`elemViews`, `powViews`, `trigViews`) until the first call to a `*Batch` function in that group, reusing them thereafter.
  - Added `DetmathWasmModules`, `getDetmathWasmModules()` (returns all four compiled modules without instantiating unused instances or allocating scratch views), and `seedDetmathWasmModules(modules)` (fills any not-yet-compiled module slot with a pre-compiled `WebAssembly.Module`, e.g. from `postMessage` structured clone).
- **`packages/detmath/src/index.ts`:** Re-exported `type DetmathWasmModules`, `getDetmathWasmModules`, and `seedDetmathWasmModules`.
- **`packages/detmath/src/wasm.test.ts` & `packages/detmath/src/wasm.browser.test.ts`:** Updated internal imports from `*_WASM_BYTES` to `get*WasmBytes()`.
- **`packages/detmath/src/wasm-lazy.test.ts`:** Added 6 instrumentation tests verifying zero work on import, per-group lazy compilation (`pow`, `elem`, `rempio2 + trig`), live-binding patching + pre-init function reference safety, lazy cached batch scratch `Float64Array` view allocation, `getDetmathWasmModules()` avoiding instantiation, and `seedDetmathWasmModules()` initializing a fresh realm with `0` `atob` and `0` `WebAssembly.Module` calls and bit-identical results.

## Measurements (Node, `darwin-arm64`, 15 fresh subprocesses)

- Importing `@arcward/detmath` performs `0` `atob`, `0` `WebAssembly.Module`, `0` `WebAssembly.Instance`, and `0` scratch `Float64Array` allocations (asserted in `src/wasm-lazy.test.ts`).
- `getDetmathWasmModules()` (decode base64 + compile all 4 modules, excluding Node's ~32 ms TS-stripping module load): median **`0.506 ms`**, mean `0.529 ms`, max `0.878 ms`.
- Instantiating the 4 pre-compiled `WebAssembly.Module` objects (`seedDetmathWasmModules()` worker path): median **`0.076 ms`**, mean `0.089 ms`, max `0.149 ms`.
- Warm scalar `dsin` via live binding (`2,000,000` calls in Node): **`5.95 ns/call`**.
- **Not measured / deferred:** Chromium `main.loaf` cold script-eval savings on desktop/mobile and forwarding `DetmathWasmModules` across `apps/web` workers (deferred to keep this PR strictly inside `packages/detmath/**` and free of overlap with in-flight `apps/web` work).

## Checks

- `pnpm --filter @arcward/detmath lint`: PASS (`33` files, `0` errors).
- `pnpm --filter @arcward/detmath typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/detmath exec vitest run --project node`: PASS (`6/6` files, `67/67` tests, incl. golden vectors & fdlibm bit-equality).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- Chromium browser tests (`src/*.browser.test.ts`): running on Linux CI `PR checks/check` (skipped local Mac Chromium launch to keep the GPU benchmark queue clear).
