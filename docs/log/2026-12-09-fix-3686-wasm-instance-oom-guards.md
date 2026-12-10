# 2026-12-09 — Fix #3686: Guard `WebAssembly.Instance` OOM in `@arcward/detmath` and `@arcward/worldgen/life/shapes`

- **Tool / Model:** Antigravity swarm (`render-trees`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-3686-wasm-instance-oom-guards`
- **Base (`origin/main`):** `cd7f68e95`
- **Issue:** `Closes #3686`
- **Files (`5`):**
  - `packages/detmath/src/wasm/runtime.ts`
  - `packages/detmath/src/wasm-lazy.test.ts`
  - `packages/worldgen/src/life/shapes/wasm/runtime.ts`
  - `packages/worldgen/src/life/shapes/wasm/wasm.test.ts`
  - `docs/log/2026-12-09-fix-3686-wasm-instance-oom-guards.md`

## Static Audit Across `packages/{detmath,noise,worldgen,sim,audio}`

- Audited all `157` WASM runtime `.ts` files across `packages/{detmath,noise,worldgen,sim,audio}`:
  - Zero runtime files instantiate `WebAssembly.Module` or `WebAssembly.Instance` eagerly at module import time.
  - Only two runtime files lacked `try/catch` / complete OOM fallback around `new WebAssembly.Instance(...)` (and lazy `new WebAssembly.Module(...)` inside instantiation):
    1. `packages/detmath/src/wasm/runtime.ts` (`getElem`, `getPow`, `getRem`, `getTrig`, and all seven batch helpers) — previously had no `try/catch` and no pure-TS fallback, so V8 `RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance` crashed workers outright.
    2. `packages/worldgen/src/life/shapes/wasm/runtime.ts` (`instantiateKernel`) — had no `try/catch` directly inside `instantiateKernel`, so partial `shapes` + `frond` instantiation failures relied solely on the outer wrapper in `getRuntimeState()`.

## Changes Made

1. **`packages/detmath/src/wasm/runtime.ts`:**
   - Wired `try { ... } catch` around WebAssembly runtime checks, lazy `get*Module()`, and `new WebAssembly.Instance(...)` across `getElem()`, `getPow()`, `getRem()`, and `getTrig()`.
   - Added cached per-module failure flags (`elemFailed`, `powFailed`, `remFailed`, `trigFailed`) so an OOM `RangeError` (or missing/disallowed WebAssembly runtime) is caught once without retry storms.
   - Switched exported scalar live bindings (`dexp`, `dlog`, `dhypot`, `datan`, `datan2`, `dpow`, `dsin`, `dcos`, `dtan`) — plus pre-init captured references and `runUnaryTsBatch` / `runBinaryTsBatch` (including forward-overlapping subarrays) — transparently to the bit-exact pure-TS `fdlibm` implementations in `../{atan,exp,hypot,log,pow,trig}.ts`.
   - Cleared `remExports = null; remFailed = true;` if `getRem()` succeeded but `getTrig()` threw OOM so unused memory is eligible for GC immediately.
   - Preserved lazy instantiation, zero-allocation steady-state live bindings, and the `getDetmathWasmModules()` / `seedDetmathWasmModules()` worker-seeding contract.

2. **`packages/worldgen/src/life/shapes/wasm/runtime.ts`:**
   - Guarded `typeof WebAssembly`, `new WebAssembly.Module(...)`, and `new WebAssembly.Instance(...)` directly inside `instantiateKernel`, returning `KernelViews<TExports> | null`.
   - Updated `getRuntimeState()` to bail cleanly (`stateCache = null; return null;`) if either `shapes` or `frond` returns `null`, preserving `initialized = true` so subsequent calls never retry WASM allocation and cleanly fall back to pure TS in `geom.ts` and `foliage.ts`.

3. **Regression Tests (`packages/detmath/src/wasm-lazy.test.ts`, `packages/worldgen/src/life/shapes/wasm/wasm.test.ts`):**
   - `wasm-lazy.test.ts`: Added full-OOM and partial-OOM (`rempio2` succeeds, `trig` OOMs) unit tests verifying zero uncaught throws, bit-exact `fdlibm` parity across scalars (including pre-init captured bindings), all `7` batch APIs (including forward-overlapping subarrays), and cached failure with `0` retries.
   - `wasm.test.ts`: Added full-OOM (`failAtAttempt = 1`) and partial-OOM (`shapes` succeeds, `frond` OOMs, `failAtAttempt = 2`) unit tests verifying `isShapesWasmSupported() === false`, `getShapesWasmModules() === { shapes: null, frond: null }`, bit-exact `growTree` pure-TS parity (`fingerprintTreeMesh`), and zero retry storms.

## Post-Log Verification Scope

Re-run post-log `biome check`, `tsc --noEmit` (`@arcward/detmath` & `@arcward/worldgen`), full `@arcward/detmath` and `@arcward/worldgen` node Vitest suites, `tools/check`, `@arcward/tool-check`, `@arcward/web` Vite build, `#8544` IP / banned-token / `expect(` delta checks, and `git merge-tree --write-tree origin/main HEAD` on the committed final `5`-file SHA.
