# Log: sim/core WAT/WASM pos/path/look kernel (`perf-wasm-sim-core-pos-path-kernel`)

- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-sim-core-pos-path-kernel`
- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, `player-controller`)
- **Refs:** `#736`

## What Was Done

1. **Built a `2,631`-byte (`<= 4,096 B`) zero-import float64 WAT/WASM kernel (`packages/sim/src/core/wasm/core-math-kernel.wat` -> `core-math-kernel.wasm`):**
   - `0` host imports (`WebAssembly.Module.imports(mod).length === 0`), synchronous `new WebAssembly.Module` instantiation, static 1-page (`65,536 B`) linear memory (`0` `memory.grow`), non-trapping conversions, and full `0`-ULP IEEE-754 edge handling (`-0`, `NaN`, `+-Infinity`, `+-1e308`, subnormal `circumferenceM`).
   - Implements self-contained IEEE-754 `$fmod`, `$floorMod`, `$wrapPos_core` (mirrors `pos.ts` + `@arcward/core` `normalisePos`), `$deltaPosS_core`, `$wrapAngle_core`, `$clampPitch_core`, `$lerpAngle_core`, `$lerpFinite_core`, and `$eval_segment_core`.
   - Exported scalar & `512`-item chunked batch entry points: `wrapPos`, `deltaPosS`, `wrapAngle`, `clampPitch`, `evalPathSegment`, `wrapPosBatch`, `wrapAngleBatch`, `integrateLookBatch`, and `evalPathTrajectoryBatch`.
2. **Created build tooling and runtime bridge (`build.ts`, `bytes.ts`, `runtime.ts`):**
   - `build.ts`: compiles `core-math-kernel.wat` via `wat2wasm`, verifies `WebAssembly.validate` & `<= 4,096 B`, writes `bytes.ts`, and supports `--check`.
   - `runtime.ts`: `B64_LUT` `atob`-free base64 decoder (`decodeCoreKernelBase64`), cached synchronous instantiation with `setForceCoreTsFallback`, and clean automatic pure-TS fallback when `WebAssembly` is unavailable.
3. **Integrated cleanly into `packages/sim/src/core/{pos.ts,look.ts,path.ts}` (`0` edits outside owned files):**
   - `pos.ts`: kept clean zero-alloc no-wrap fast path in `wrapPos`, routed wrapping through `core-math-kernel`, exposed `wrapPosTs` and `wrapPosBatch`.
   - `look.ts`: routed `wrapAngle` & `clampPitch` through `core-math-kernel`, exposed `wrapAngleTs`, `clampPitchTs`, `applyLookTs`, `wrapAngleBatch`, and `integrateLookBatch`.
   - `path.ts`: routed `stepPath` through WASM `evalPathSegment` (`0` intermediate `{ ts0, s, u, h }` allocations per tick), exposed `stepPathTs` and `evalPathTrajectoryBatch`.
4. **Added exhaustive parity, fallback, binary budget, and `measureBudget` tests (`packages/sim/src/core/wasm/wasm.test.ts`).**

## Measured Results (`vitest --project node src/core/`)

- **Binary size & imports:** `core-math-kernel.wasm = 2,631 B <= 4,096 B`, `imports = 0`, linear memory `= 65,536 B` (`1` page, static `(1, 1)`).
- **Precision parity (`wasm.test.ts`):** `0`-ULP (`Object.is === true`) across all `@arcward/ringspec` ring & closed O'Neill cylinder presets, `1e12 m` great-ring wrap seams, tiny negative carries (`-1e-15`), `1e308`/`-1e308` keyframes & coordinates, subnormal `Number.MIN_VALUE` circumference, `(-pi, pi]` wrap boundaries, `-0`, `NaN`, `+-Infinity`, `> 512` chunked batches, and `WebAssembly === undefined` cold fallback.
- **Throughput (`@arcward/perfkit` `measureBudget`, `512`-item batches x `200` repeats, Rule-9 `10x` upper-bound `normalisedMs` caps):**
  - `wrapPosBatch(512)`: **TS `0.0379 ms` -> WASM `0.0021 ms` (`17.98x` speedup)**
  - `evalPathTrajectoryBatch(512)`: **TS `0.1144 ms` -> WASM `0.0140 ms` (`8.17x` speedup)**
  - `integrateLookBatch(512)`: **TS `0.0266 ms` -> WASM `0.0039 ms` (`6.85x` speedup)**
  - `wrapAngleBatch(512)`: **TS `0.0027 ms` -> WASM `0.0040 ms` (`0.68x`, `4.0 us/batch`)**

## Verification Checks

- `node packages/sim/src/core/wasm/build.ts --check`: PASS (`core-math-kernel.wasm: 2631 bytes (<= 4096)`).
- `pnpm exec biome check packages/sim/src/core/ docs/log/2026-12-09-perf-wasm-sim-core-pos-path-kernel.md`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/sim exec vitest run --project node src/core/`: PASS (`6/6` files, `38/38` tests).
- `pnpm test sim`: PASS (`60` passed / `1` pre-existing skipped `water/capture.test.ts`, `490` passed / `1` skipped incl. `worker.browser.test.ts`).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`1,464` modules).
