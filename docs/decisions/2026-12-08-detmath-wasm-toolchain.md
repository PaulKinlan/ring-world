# Deterministic maths WebAssembly toolchain and loading

- Status: proposed
- Date: 2026-12-08
- Decided by: Antigravity (`gemini-4-neon-high`), implementing task `detmath-wasm` (#109) under accepted decision `2026-12-08-detmath-webassembly`

## Context

Decision `2026-12-08-detmath-webassembly` requires moving the nine transcendental functions in `@arcward/detmath` (`dsin`, `dcos`, `dtan`, `datan`, `datan2`, `dexp`, `dlog`, `dpow`, `dhypot`) into WebAssembly while keeping the public API synchronous, keeping the TypeScript fdlibm port as the reference, and avoiding unnecessary CI toolchain overhead. It left three implementation choices to `detmath-wasm`:

1. Source language and compiler toolchain.
2. Whether compiled `.wasm` binaries are committed (so CI needs no compiler) with a reproducibility check against source.
3. How the WebAssembly modules load on the main thread and in every worker without making the public API asynchronous.

## Decision

1. **Source language and toolchain: modular WebAssembly Text Format (`.wat`) compiled with `wat2wasm` (`wabt`).**
   - Every IEEE 754 `f64` operation (`f64.add`, `f64.sub`, `f64.mul`, `f64.div`, `f64.sqrt`, `f64.floor`, `i64.reinterpret_f64`, `f64.reinterpret_i64`) is written explicitly with exact hexadecimal floating-point literals, eliminating C/Rust compiler risks such as FMA contraction, `-ffast-math`, or target-dependent libm differences.
   - The `.wat` modules implement the exact fdlibm algorithms already verified in the TypeScript port, preserving bit-for-bit identity with all existing `detmath`, `noise`, and `ringspec` golden vectors (zero golden churn).
2. **Committed `.wasm` binaries + generated base64 byte module (`src/wasm/bytes.ts`), verified in CI and locally.**
   - `packages/detmath/wasm/*.wasm` and `packages/detmath/src/wasm/bytes.ts` are committed alongside their `.wat` sources so `pnpm check` in CI requires zero native compilers (`wabt` / Rust / Emscripten) and adds 0 ms to CI setup.
   - `packages/detmath/wasm/build.ts --check` re-compiles `.wat` with `wat2wasm` when present locally and verifies byte-for-byte equality against both `.wasm` and `src/wasm/bytes.ts`.
   - In every CI run (Node and Chromium), unit tests verify `WebAssembly.validate`, exact byte equality between `.wasm` and `src/wasm/bytes.ts`, module size `<= 4,096` bytes, and bit-for-bit equality of all golden vectors between the Wasm exports and the retained TypeScript reference implementation.
3. **Synchronous instantiation via four sub-4 KB modules (`detmath-elem.wasm`, `detmath-pow.wasm`, `detmath-rempio2.wasm`, `detmath-trig.wasm`).**
   - The WebAssembly Web API specification guarantees synchronous `new WebAssembly.Module(bytes)` on browser main threads for modules `<= 4,096` bytes.
   - Splitting into `detmath-elem.wasm` (`dexp`, `dlog`, `dhypot`, `datan`, `datan2`), `detmath-pow.wasm` (`dpow`), `detmath-rempio2.wasm` (`rempio2` + shared linear memory), and `detmath-trig.wasm` (`dsin`, `dcos`, `dtan`, importing `rempio2` + memory) keeps every module strictly under 4,096 bytes.
   - All four modules compile and instantiate synchronously at module import time in Node, browser main threads, and every Web Worker, with zero network `fetch()`, zero bundler asset configuration, and zero async initialization required by callers.
   - Bulk `Float64Array` helpers (e.g. `dsinBatch`, `dcosBatch`, `dexpBatch`, `dlogBatch`, `dpowBatch`, `datan2Batch`) run loops inside Wasm linear memory so callers processing arrays amortise JS-to-Wasm boundary cost.

## Consequences

- `@arcward/detmath`'s public API remains 100% synchronous and unchanged for `noise`, `ringspec`, `worldgen`, and `sim`.
- `pnpm check` needs no extra CI compiler installation; developers editing `.wat` sources run `pnpm --filter @arcward/detmath wasm:build` (using `wat2wasm` from `wabt`).
- Future tasks moving whole noise or terrain inner loops into WebAssembly (if profiling justifies it) can either extend `.wat` or adopt Rust/Clang in a dedicated worker-compiled module (workers have no 4 KB synchronous limit).
