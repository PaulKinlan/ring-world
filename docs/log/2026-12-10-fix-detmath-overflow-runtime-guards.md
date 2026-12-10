# 2026-12-10 — `@arcward/detmath` Overflow, `scalbn` & WASM Runtime Resilience Hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-detmath-overflow-runtime-guards`
- **Scope:** `packages/detmath/src/{basic.ts,bits.ts,wasm/runtime.ts,basic.test.ts,wasm-lazy.test.ts}`

## What changed

1. **Fix `smoothstep` huge-range `f64` overflow (`packages/detmath/src/basic.ts`):**
   - Previously `smoothstep(-1e308, 1e308, 0)` overflowed `edge1 - edge0` to `+Infinity`, returning `0` instead of `0.5` (and `NaN` at `x = 1e308`).
   - When `edge1 - edge0` overflows to `±Infinity`, halve `edge0`, `edge1`, and `x` once (`* 0.5`, exact IEEE-754 exponent shift) before computing the clamped ratio, matching `lerp`'s existing huge-endpoint overflow guard with 0-ULP bit-exact parity on all normal finite ranges.
2. **Guard `scalbn` against non-integer exponents (`packages/detmath/src/bits.ts`):**
   - Tightened the `POW2` table fast path to `(n | 0) === n` and truncated finite non-integer exponents via `Math.trunc(n)` so fractional inputs (e.g., `scalbn(1.5, 2.5)`) never index `POW2[1076.5]` (`undefined` -> `NaN`) or shift non-integer bits into `fromWords`.
3. **Pure-JS `B64_LUT` fallback in `decodeBase64` (`packages/detmath/src/wasm/runtime.ts`):**
   - Preserves `atob(b64)` when present (maintaining full `wasm-lazy.test.ts` instrumentation parity) and falls back to a zero-dependency `B64_LUT` decoder when `globalThis.atob` is absent, allowing all four WASM modules to compile cleanly in minimal JS runtimes.
4. **Guard `matchesModuleSignature` against missing `WebAssembly` global (`packages/detmath/src/wasm/runtime.ts`):**
   - Checked `hasWasmRuntime()` before `mod instanceof WebAssembly.Module` so `seedDetmathWasmModules` never throws `ReferenceError` when `globalThis.WebAssembly` is undefined.
5. **Resilient `try/catch` TS fallback across all 7 WASM batch functions (`packages/detmath/src/wasm/runtime.ts`):**
   - Wrapped `get*Views(...)` + `run*Batch(...)` inside `try/catch` across `dsinBatch`, `dcosBatch`, `dtanBatch`, `dexpBatch`, `dlogBatch`, `dpowBatch`, and `datan2Batch`, falling back bit-identically to `runUnaryTsBatch` / `runBinaryTsBatch` (with `overlapsForward(..., 0)` forward-aliasing protection) on runtime view/OOM failures.

## Verification & measurements

- `./node_modules/.bin/biome check packages/detmath/src/` — `27` files, `0` errors
- `./node_modules/.bin/tsc -p packages/detmath/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/detmath --project node` — `7/7` files, `81/81 PASS` (`329 ms`; `golden.test.ts` 24/24, `accuracy.test.ts` 10/10, `wasm.test.ts` 5/5, `workerd.test.ts` 4/4, `wasm-lazy.test.ts` 13/13, `basic.test.ts` 23/23, `coefficients.test.ts` 2/2)
- `./node_modules/.bin/vitest run packages/noise/src/golden.test.ts packages/worldgen/src/terrain/golden.test.ts` — `2/2` files PASS (`golden/noise.json` + `golden/1-dev/terrain.json` 100% bit-exact)
