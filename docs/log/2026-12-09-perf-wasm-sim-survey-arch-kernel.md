# Log: sim/survey WAT/WASM arch-kernel (`perf-wasm-sim-survey-arch-kernel`)

- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-sim-survey-arch-kernel`
- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, `player-controller`)
- **Refs:** `#736`

## What Was Done

1. **Built a `4,063`-byte (`<= 4,096 B`) zero-import float64 WAT/WASM kernel (`packages/sim/src/survey/wasm/arch-kernel.wat` -> `arch-kernel.wasm`):**
   - `0` host imports (`WebAssembly.Module.imports(mod).length === 0`), synchronous `new WebAssembly.Module` instantiation, static 1-page (`65,536 B`) linear memory (`0` `memory.grow`), non-trapping `i32.trunc_sat_f64_s`, and explicit finiteness / `NaN` / `-0` guards.
   - Implements self-contained IEEE-754 float64 math:
     - Exact binary `$fmod` / `$floorMod` + fast `$floorMod1` (`a - trunc(a)`).
     - 4-chunk Cody-Waite (`P1..P4`, `116` bits of `pi/2`) + fdlibm `$kernel_sin` / `$kernel_cos` for `< 1e-14` accuracy across `|x| < 1e9` (`|x| >= 1e9` delegates cleanly to pure TS `Math.cos`/`Math.sin`).
     - Overflow-safe `<= 2`-ULP `$atan_unit` + `$datan2` (`pi/6` identity reduction + degree-25 odd polynomial).
     - Cancellation-free Vieta float64 ring-cylinder intersection (`$intersect_pre`, `$tryRoot`) with rescaling-safe `hypot3` normalization.
     - Single-query and `512`-item chunked batch exports: `viewDirection`, `bandRaySpan`, `intersectRingArch`, `viewDirectionBatch`, `bandRaySpanBatch`, `intersectRingArchBatch`, and `sweepArchYawPitchBatch` (single-pass `(yaw, pitch) -> viewDirection -> intersectRingArch -> sector(i, j)` in linear memory).
2. **Created build tooling and runtime bridge (`build.ts`, `bytes.ts`, `runtime.ts`):**
   - `build.ts`: compiles `arch-kernel.wat` via `wat2wasm`, validates `WebAssembly.validate`, enforces `<= 4,096 B`, regenerates `bytes.ts`, and supports `--check`.
   - `runtime.ts`: `B64_LUT` `atob`-free base64 decoder (`decodeArchKernelBase64`), cached synchronous instantiation with `setForceArchTsFallback`, and clean automatic pure-TS fallback when `WebAssembly` is unavailable.
3. **Integrated into `packages/sim/src/survey/{arch.ts,survey.ts}` (`0` edits outside owned files):**
   - `arch.ts`: routed `viewDirection` and `intersectRingArch` through WASM with exported `viewDirectionTs` / `intersectRingArchTs` / `sectorCoordsAtTs` references and zero-alloc `viewDirectionBatch`, `intersectRingArchBatch`, and `sweepArchYawPitchBatch` helpers.
   - `survey.ts`: exported WASM-backed `bandRaySpan`, `bandRaySpanTs`, and `bandRaySpanBatch` and wired `surveyViewWithHit` cleanly.
4. **Added exhaustive parity, fallback, binary budget, and `measureBudget` tests (`packages/sim/src/survey/wasm/wasm.test.ts`).**

## Measured Results (`vitest --project node src/survey/`)

- **Binary size & imports:** `arch-kernel.wasm = 4,063 B <= 4,096 B`, `imports = 0`, linear memory `= 65,536 B` (`1` page, static `(1, 1)`).
- **Precision parity (`wasm.test.ts`):**
  - `viewDirection` / `viewDirectionBatch`: `< 1e-14` vs `viewDirectionTs` (exact `Object.is` for `+-0`, `NaN`/`Infinity` -> `[1, 0, 0]`, `1e12` fallback verified).
  - `bandRaySpan` / `bandRaySpanBatch`: bitwise `0`-ULP (`Object.is === true`) vs `bandRaySpanTs`.
  - `intersectRingArch` / `intersectRingArchBatch` / `sweepArchYawPitchBatch`: `< 1e-13` relative error across all `@arcward/ringspec` ring presets & closed O'Neill cylinders (`islandThree`, `islandThreeBanded`, `rama`), wrap seams (`ts0 = tiles - 1`, `ts0 = 1e308`), grazing/miss rays, unnormalized extreme vectors (`1e200` / `1e-200`), and sector `(i, j)` matching `sectorCoordsAt`.
- **Throughput (`@arcward/perfkit` `measureBudget`, `512`-ray batches x `200` sweeps, Rule-9 `10x` CI ceiling):**
  - `sweepArchYawPitchBatch(512)` (incl. trig + arch intersection + sector lookup): **TS `0.0553 ms` -> WASM `0.0155 ms` (`3.57x` speedup)**.
  - `intersectRingArchBatch(512)`: **TS `0.0445 ms` -> WASM `0.0116 ms` (`3.82x` speedup)**.
  - `viewDirectionBatch(512)`: **TS `0.0107 ms` -> WASM `0.0069 ms` (`1.56x` speedup)**.
  - `bandRaySpanBatch(512)`: **TS `0.0024 ms` -> WASM `0.0021 ms` (`1.12x` speedup)**.

## Verification Checks

- `node packages/sim/src/survey/wasm/build.ts --check`: PASS (`arch-kernel.wasm: 4063 bytes (<= 4096)`).
- `pnpm exec biome check packages/sim/src/survey/ docs/log/2026-12-09-perf-wasm-sim-survey-arch-kernel.md`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `pnpm --filter @arcward/sim exec vitest run --project node src/survey/`: PASS (`2/2` files, `18/18` tests).
- `pnpm test sim`: PASS (`59` test files passed / `1` pre-existing skipped `water/capture.test.ts`, `485` tests passed / `1` skipped, incl. browser worker test).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
