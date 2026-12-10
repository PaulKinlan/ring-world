# 2026-12-10 — Refs #173: Hand-Written Zero-Import WAT/WASM Physics Kernel for `packages/sim/src/hydro-skimmer/`

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`render-sky`)
- **Branch:** `antigravity/perf-wasm-sim-hydro-skimmer`
- **Issue:** `Refs #173` (Mechanic #5: River Hydro-Skimmers & Continental River-Current Physics)

## Summary of Changes

1. **Hand-written zero-import WAT/WASM kernel (`packages/sim/src/hydro-skimmer/wasm/`):**
   - `hydro-skimmer-kernel.wat` -> `hydro-skimmer-kernel.wasm` (**`2,698 B <= 4,096 B`** synchronous compilation cap, `0` WASM imports, static 1-page `65,536 B` linear memory, `0` `memory.grow`, exports `memory` and `solve_run`).
   - Implements the complete multi-step midpoint trajectory integrator for `solveRiverSkimRun` using native IEEE-754 `f64.sqrt`, overflow-safe `$hypot2`, register-resident evaluation globals (zero memory traffic inside the midpoint loop), a Stage-1 force-only fast path (`$full = 0`) that skips dead telemetry work before the midpoint evaluation, NaN-safe parameter guards (`eqz(gt)` and `ne(x, x)`), and exact strided sample downsampling (`<= 128` samples at `72 B/sample` starting at byte `512`, matching JS `Math.round((j / (cap - 1)) * (steps - 1))` without allocating a 2,000-element intermediate array).
   - `build.ts` compiles `.wat -> .wasm` via `wat2wasm`, enforces `<= 4,096 B`, `0` imports, `65,536 B` static memory, and generates `bytes.ts` with a pure-JS RFC-4648 base64 LUT decoder (`decodeBase64Pure`, `0` runtime `atob`/`Buffer` dependencies).
   - `runtime.ts` lazily compiles and caches the kernel, guards missing/throwing `WebAssembly`, and provides zero-allocation scratch summary extraction (`solveRiverSkimRunWasmInto`).

2. **Transparent wiring & public controls (`model.ts`, `public.ts`):**
   - Wired `solveRiverSkimRun` in `packages/sim/src/hydro-skimmer/model.ts` to execute via `solveRiverSkimRunWasmInto` when enabled and available, preserving exact `offsetHydroSkimmerPosInPlace` seam-wrap behavior (`ts0 = 1e308`, `s = 0`) and falling back transparently to the identical pure-TS midpoint loop whenever `WebAssembly` is absent/throws or `setHydroSkimmerWasmEnabled(false)` is set.
   - Exported `isHydroSkimmerWasmAvailable`, `setHydroSkimmerWasmEnabled`, and `isHydroSkimmerWasmEnabled` from `packages/sim/src/hydro-skimmer/public.ts` (automatically re-exported via `packages/sim/src/index.ts`, which was not modified).

3. **Parity, invariant & budget tests (`packages/sim/src/hydro-skimmer/wasm.test.ts`):**
   - Verified binary size (`2,698 B <= 4,096 B`), `0` imports, static 1-page memory, zero `memory.grow`, pure-JS base64 decoder (`0` runtime `atob`/`Buffer`), and bit-exact `build.ts --check` vs `wat2wasm`.
   - Verified `<= 1e-12` max abs/rel parity vs pure-TS across all 5 ring presets (`bishop`, `small`, `orbital`, `tuned`, `great`), spinward/anti-spinward, downstream/upstream, displacement/planing/foil-borne/cavitation/glider-launch/cascade/braking regimes, `ts0 = 1e308` & `s = 0` seam wraps, and sample counts (`0`, `10`, `12`, `15`, `64`, `128` across up to `2,000` steps).
   - Verified direct WASM invalid-parameter rejection (`-1`) and transparent fallback under explicit disable, undefined `WebAssembly`, and throwing `WebAssembly.Module`.

## Measurements (Node.js v25.3.0, Apple Silicon, median of 9 rounds after 3 warmups)

| Scenario | Pure-TS (`ms/solve`) | WAT/WASM (`ms/solve`) | Speedup |
| --- | --- | --- | --- |
| Default 60-step run (`recordSamples = 0`, 2,000 iters/round) | `0.0199 ms` | `0.0049 ms` | **`4.04x`** |
| Medium 240-step run (`recordSamples = 16`, 500 iters/round) | `0.0791 ms` | `0.0184 ms` | **`4.31x`** |
| Max 2,000-step run (`recordSamples = 32`, 100 iters/round) | `0.6435 ms` | `0.1579 ms` | **`4.08x`** |

- Rule-9 `measureBudget` (`hydro-skimmer.test.ts` eval + solve): `0.0072–0.0087 ms/call` (`<= 0.05 ms` real, `<= 0.50 ms` 10x cap).
- Rule-9 `measureBudget` (`wasm.test.ts` 2,000-step solve): `0.1485 ms` raw / `0.1403 ms` norm (`<= 0.20 ms` real, `<= 2.0 ms` 10x cap).

## Verification

### Off-GPU checks (passed)
- `node --experimental-strip-types packages/sim/src/hydro-skimmer/wasm/build.ts --check` — `OK: hydro-skimmer-kernel.wasm (2698 B <= 4096 B) and bytes.ts match hydro-skimmer-kernel.wat`
- `pnpm exec biome check --vcs-enabled=false packages/sim/src/hydro-skimmer/` — clean (`8` files, `0` warnings)
- `pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json` — clean (`0` errors)
- `pnpm --filter @arcward/sim exec vitest run --project node --repeats 5 src/hydro-skimmer/hydro-skimmer.test.ts src/hydro-skimmer/wasm.test.ts` — `2/2` files, `10/10` tests × 5 passed
- `pnpm check --browser=none --no-shared-browser` — passed (`17/17` repo checks including `wasm-budget`, `test-hygiene`, `pr-quality-guards`)

### Full `[gpu-lock]` verification (passed)
- Merged latest `origin/main` (`b792aa2c8`), `0` edits in `packages/sim/src/hydro-skimmer/` beyond Part-1 PASS `e852ed8d7`.
- `node --experimental-strip-types packages/sim/src/hydro-skimmer/wasm/build.ts --check` — `OK: hydro-skimmer-kernel.wasm (2698 B <= 4096 B) and bytes.ts match hydro-skimmer-kernel.wat`.
- `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached on merge commit `f02c9525d`, identical code to final pushed commit): **`pnpm check passed on f02c9525d in 35 s`** (`17/17` repo checks `3.6 s`, `11/11` affected tasks `25.4 s` across `@arcward/sim`, `@arcward/web`, and `@arcward/collector` `37/37` `286/286`, plus uncached `@arcward/sim:test:browser` **`1 passed (1)` file / `3 passed (3)` tests in `3.28 s`**).
