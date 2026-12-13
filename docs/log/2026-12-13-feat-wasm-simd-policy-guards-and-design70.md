# 2026-12-13 — WASM SIMD Policy: Static Relaxed-SIMD Guard, No-SIMD Fallback + Edge-Case Parity Gate, and Design 70 Section 2.6

Tool / model: Antigravity (Gemini)

## What changed

- **`tools/check/src/wasm-budget.ts`** (`586` LOC, `<= 600` max-loc cap):
  - Added full pure-TS WebAssembly Code-section (id `10`) instruction-stream decoder (`scanWasmSimdOpcodes`) that walks every function body and accurately skips immediates (`memarg`, `v128.const` 16B payloads, `i8x16.shuffle`, lane indices, `br_table`, `0xfc`/`0xfe` prefixes) without false positives on numeric constant payloads.
  - Added WAT Relaxed-SIMD scanner (`scanWatRelaxedSimd`) stripping `;;` line comments, nested `(; ... ;)` block comments, and string literals so comments/identifiers never false-positive.
  - Wired deterministic Relaxed-SIMD enforcement into `checkWasmBudget`: strictly bans Relaxed SIMD (`0xfd 0x100..0x114` / `*.relaxed_*`) across all deterministic packages (`packages/core`, `packages/detmath`, `packages/noise`, `packages/worldgen`, `packages/sim`, `packages/light`, `packages/ringspec`, `packages/rng`) while explicitly allowing deterministic Fixed-Width 128-bit `v128` SIMD (`0xfd 0x00..0xff`).
  - Verified against all `175` checked-in `.wasm` binaries under `packages/`: `0` decode errors, `0` Relaxed SIMD violations, and exact detection of all `8` shipped Fixed-Width `v128` SIMD kernels.
- **`tools/check/src/wasm-and-dom.test.ts`**:
  - Added positive unit tests rejecting valid synthetic `f32x4.relaxed_madd` (`0xfd 0x105`) binaries and `.wat`-only `i32x4.relaxed_trunc_f32x4_s` sources on deterministic packages.
  - Added negative unit tests confirming deterministic packages accept Fixed-Width `v128` SIMD (`f32x4.add`, `i32x4.mul`, and a `v128.const` payload containing decoy `0xfd 0x85 0x02` bytes with zero false positives).
  - Verified WAT comment/nested-block-comment/string/`$identifier` exclusion, non-deterministic package scoping, and repo-wide `checkWasmBudget(REPO_ROOT)` returning `0` violations.
- **`tools/check/src/wasm-simd-fallback.test.ts`** (`386` LOC, `<= 400` LOC budget):
  - **No-SIMD fallback verification:** Confirmed Node `v26.8.2` (and Node `v22` / `v20`) retired V8's legacy `--no-experimental-wasm-simd` flag because Fixed-Width `v128` SIMD is core WebAssembly 2.0. Launches an isolated child Node process (using `--no-experimental-wasm-simd` natively if supported, or a `scanWasmSimdOpcodes`-backed SIMD-rejecting `WebAssembly.Module`/`validate` shim that rejects `0xfd` binaries with `WebAssembly.CompileError` while keeping scalar `.wasm` modules compiling cleanly).
  - Verifies all `8` shipped Fixed-Width `v128` SIMD kernels fail `WebAssembly.validate` / throw `CompileError` under no-SIMD while scalar siblings (`noise-fractal.wasm`, `pass2-prep-prov.wasm`) remain valid, confirms all Node-loadable SIMD loaders (`noise`, `atmosphere-hifi`, `shadows`, `sim/fauna`, `sim/presence`) degrade cleanly to pure-TS fallback without crashing (plus static `try/catch` verification on Vite-glob consumer `pass2-batch/runtime.ts`), and confirms bit-exact parity between live SIMD kernels (`noise-tile.wasm`, `presence-kernel.wasm`) and no-SIMD pure-TS fallbacks.
  - **Fixed-Width `v128` IEEE-754 & integer edge-case parity:** Runs a self-contained synthetic Fixed-Width `v128` WASM module verifying bit-exact `Object.is` / IEEE-754 parity against pure JS reference on `-0.0` preservation, `NaN` propagation & comparisons, `f64`/`f32` subnormals (no FTZ/DAZ), `i32` wraparound & mod-32 shifts, `i32x4.trunc_sat_f32x4_s` saturation, symmetric `min`/`max` vs. asymmetric `pmin`/`pmax` (`b < a ? b : a` / `a < b ? b : a`), and horizontal lane reduction order (`(((l0+l1)+l2)+l3)` vs. `(l0+l1)+(l2+l3)` on `[1, 2^25, -2^25, 1]`).
- **`docs/design/70-llm-wasm-decision-framework.md`**:
  - Added Section 2.6 (`Fixed-Width v128 SIMD vs. Relaxed SIMD & 3-Way Evaluation`), comparing `Pure JS/TS`, `Scalar WASM`, `Fixed-Width v128 SIMD`, and `Relaxed SIMD`, documenting why Relaxed SIMD is banned on deterministic packages and statically enforced in CI, and laying out the required SIMD testing checklist.
  - Updated the Section 3 5-stage Mermaid flowchart, stage rules, Stage 4 JSON verdict (`simdTier`, `relaxedSimdOpcodes`), and Section 6 external team adoption checklist for 3-way `Pure JS/TS -> Scalar WASM vs. Fixed-Width v128 SIMD` evaluation.

## Verification

- `pnpm biome check tools/check/src/wasm-budget.ts tools/check/src/wasm-and-dom.test.ts tools/check/src/wasm-simd-fallback.test.ts`: PASS (`0` errors/warnings)
- `pnpm --filter @arcward/tool-check run typecheck && lint`: PASS (`0` errors across `71` files)
- `pnpm --filter @arcward/tool-check exec vitest run src/wasm-and-dom.test.ts src/wasm-simd-fallback.test.ts`: PASS (`9/9` tests: `7/7` in `wasm-and-dom.test.ts` `305 ms`, `2/2` in `wasm-simd-fallback.test.ts` `457 ms`)
- `TURBO_FORCE=true pnpm check --strict`: PASS (`22/22` repo checks in `3.8 s`, `22/22` test files / `174/174` tests in `@arcward/tool-check`, `3/3` Turbo tasks `0` cached, `0` Chromium/browser suites launched, total `15 s`)
