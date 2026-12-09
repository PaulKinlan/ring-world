# Log: sim/atlas WAT/WASM projection & ray-snap kernel (`perf-wasm-sim-atlas-projection-kernel`)

- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-sim-atlas-projection-kernel`
- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, `player-controller`)
- **Refs:** `#736`

## What Was Done

1. **Built a `2,574`-byte (`<= 4,096 B`) zero-import float64 WAT/WASM kernel (`packages/sim/src/atlas/wasm/atlas-kernel.wat` -> `atlas-kernel.wasm`):**
   - `0` host imports (`WebAssembly.Module.imports(mod).length === 0`), synchronous `new WebAssembly.Module` instantiation, static 1-page (`65,536 B`) linear memory (`0` `memory.grow`), and explicit finiteness / `NaN` / occlusion / cone guards.
   - Implements self-contained IEEE-754 `$fmod`, wrap-exact `$deltaPosS_core`, overflow/underflow-safe `$hypot3`, `<= 1`-ULP `$cos_0_pi` on `[0, pi]` (via fdlibm `$kernel_sin`/`$kernel_cos`), `$query_rad_core`, `$within_height_core`, `projectFeaturesBatch`, and `snapFeatureBatch`.
2. **Created build tooling and runtime bridge (`build.ts`, `bytes.ts`, `runtime.ts`):**
   - `build.ts`: compiles `atlas-kernel.wat` via `wat2wasm`, enforces `WebAssembly.validate` & `<= 4,096 B`, writes `bytes.ts`, and supports `--check`.
   - `runtime.ts`: `B64_LUT` `atob`-free base64 decoder (`decodeAtlasKernelBase64`), cached synchronous instantiation with `setForceAtlasTsFallback`, and automatic pure-TS fallback when `WebAssembly` is unavailable.
3. **Integrated cleanly into `packages/sim/src/atlas/{snap.ts,atlas.ts}` (`0` edits outside owned files):**
   - `snap.ts`: routed `surveySnapQueryRadiusM` & `snapFeatureOnRay` (w/ `> 512` chunking) through `atlas-kernel`, kept pure-TS references (`surveySnapQueryRadiusMTs`, `snapFeatureOnRayTs`), and added zero-alloc `projectAtlasFeaturesBatch` and `snapFeatureSoABatch`.
   - `atlas.ts`: routed `withinArrivalHeight` through `atlas-kernel`, kept `withinArrivalHeightTs`, and added `withinArrivalHeightBatch`.
4. **Added parity, fallback, binary budget, and `measureBudget` tests (`packages/sim/src/atlas/wasm/wasm.test.ts`).**

## Measured Results (`vitest --project node src/atlas/`)

- **Binary size & imports:** `atlas-kernel.wasm = 2,574 B <= 4,096 B`, `imports = 0`, linear memory `= 65,536 B` (`1` page, static `(1, 1)`).
- **Precision parity (`wasm.test.ts`):**
  - `surveySnapQueryRadiusM`, `withinArrivalHeight`, `withinArrivalHeightBatch`: exact `0`-ULP (`Object.is`) match vs pure TS.
  - `projectAtlasFeaturesBatch`: exact `0`-ULP `Object.is` on `(ds, du, dh)` and `< 1e-12` on `dist` across wrap seams (`s = 0`) and `> 512` chunks.
  - `snapFeatureOnRay` & `snapFeatureSoABatch`: exact winner index & feature id match across all `@arcward/ringspec` ring & closed O'Neill cylinder presets, wrap seams, occlusion bounds, deterministic tie-breakers (`score` -> `cosAngle` -> `dist` -> `id`), extreme vectors (`1e200`/`1e-200`), `NaN` entries, `> 512` chunks, and `WebAssembly === undefined` cold fallback.
- **Throughput (`@arcward/perfkit` `measureBudget`, `512`-item batches x `200` repeats, Rule-9 `10x` upper-bound `normalisedMs` caps):**
  - `projectAtlasFeaturesBatch(512)`: **TS `0.0165 ms` -> WASM `0.0048 ms` (`3.46x` speedup)**
  - `snapFeatureSoABatch(512)`: **TS `0.0210 ms` -> WASM `0.0092 ms` (`2.28x` speedup)**
  - `snapFeatureOnRay(512)`: **TS `0.0187 ms` -> WASM `0.0108 ms` (`1.73x` speedup)**
  - `withinArrivalHeightBatch(512)`: **TS `0.0012 ms` -> WASM `0.0013 ms` (`0.92x`, `1.3 us/batch`)**

## Verification Checks

- `node packages/sim/src/atlas/wasm/build.ts --check`: PASS (`atlas-kernel.wasm: 2574 bytes (<= 4096)`).
- `pnpm exec biome check packages/sim/src/atlas/ docs/log/2026-12-09-perf-wasm-sim-atlas-projection-kernel.md`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/sim exec vitest run --project node src/atlas/`: PASS (`2/2` files, `20/20` tests).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS (`1,464` modules).
