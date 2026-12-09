# Perf Log: `@arcward/worldgen` Context WAT/WASM Kernel (`#736`)

- **Author:** `[antigravity hydrogen-l-tf-high]` (`player-controller`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-worldgen-context-kernel` (`Refs #736`)

## 1. Investigation Summary

Evaluated `@arcward/sim` `survey/` and `gear/` plus `@arcward/worldgen` `context/` for deterministic pure-numeric inner loops without `.wat` acceleration:
- `packages/sim/src/survey/`: pure single-ray orchestration triggered on discrete survey input (`system.ts`), scalar quadratic arch lookup (`arch.ts`), `<= 24`-segment bitmask relay scan (`artificial-state.ts`), and `water.waterAt(...)` callback march (`survey.ts`).
- `packages/sim/src/gear/`: catalog lookup (`catalog.ts`) and `WeakMap`/`Set`/snapshot runtime (`system.ts`).
- `packages/worldgen/src/context/ring-context.ts`: identified **`calibrateSeaOffset`** (evaluates a stratified `64 x 17 = 1,088`-point `evalBuilderRaw` grid + sorts + interpolates quantile synchronously on every `ringContext(spec)` call) and **`sampleProvinceInto` / `sampleProvinceBatch`** (3x3 Voronoi jittered-grid partition, CDF lookup, smoothstep blending, and weighted amplitude/ridge summation).

## 2. Changes (`packages/worldgen/src/context/`)

1. **`packages/worldgen/src/context/wasm/context-kernel.wat`** + **`build.ts`** + **`bytes.ts`** + **`context-kernel.wasm`**:
   - Hand-written synchronous zero-import WAT/WASM module compiled with `wat2wasm`: **`3,888 B`** (`<= 4,096 B` cap, `WebAssembly.Module.imports(mod).length === 0`, 1 WebAssembly memory page = `65,536 B`).
   - Implements bit-exact xxHash32 (`hashSeed`, `hashLane`, `hashY`), fdlibm `kernel_sin` / `kernel_cos` + Cody-Waite `rempio2_medium` (`dcos_medium`), 3-octave builder `fbm2`, tail-recursive Hoare quicksort over `1,088` samples (`calibrate_sea_offset`), and `sample_province_core` (`sample_province_scalar` + `sample_province_batch` up to `1,024` points per chunk).
2. **`packages/worldgen/src/context/wasm/runtime.ts`** & **`packages/worldgen/src/context/ring-context.ts`**:
   - Lazy synchronous compilation/instantiation (`new WebAssembly.Module` + `new WebAssembly.Instance(mod, {})`) with `setForceContextTsFallback` and automatic pure-TS fallback.
   - Wired `calibrateSeaOffsetWasm` into `calibrateSeaOffset`, `sampleProvinceWasm` into `sampleProvinceInto`, and exported `sampleProvinceBatch` backed by `sampleProvinceBatchWasm`.
   - Pre-populates `GXY` gradient table once on init using `@arcward/detmath` (`dcos`, `dsin`) and caches per-`RingContext` octave hash states and province CDF/style tables by reference.
3. **`packages/worldgen/src/context/wasm/wasm.test.ts`**:
   - Verifies `.wasm` binary size (`<= 4,096 B`), zero imports, base64/disk `Buffer.compare === 0`, `0`-ULP (`Object.is === true`) parity vs pure TS across all `presets`, ocean fractions (`0`, `0.25`, `0.5`, `1`), `builderPeriodS = 4096`, `2,500` `sampleProvinceBatch` + `300` scalar `sampleProvinceInto` queries, seam/non-finite/short-style edge cases, and Rule-9 `@arcward/perfkit` `measureBudget` speedups.

## 3. Verification & Measurements (`@arcward/perfkit` `measureBudget`)

- `node packages/worldgen/src/context/wasm/build.ts --check`: `context-kernel.wasm: 3888 bytes (<= 4096)`, `Buffer.compare === 0`.
- `npx biome check packages/worldgen/src/context docs/log/2026-12-09-perf-wasm-worldgen-context-kernel.md`: clean (`0` errors, `0` warnings).
- `pnpm --filter @arcward/worldgen typecheck`: PASS.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/context/`: `2/2` files, `9/9` tests PASS:
  - `[context-wasm] ringContext: TS=0.6286ms -> WASM=0.2215ms (2.84x, factor=1.21)` (Rule-9 10x CI ceiling `5.0 ms`; warm low-noise run `0.1188ms`, `4.91x`)
  - `[context-wasm] sampleProvinceBatch(1024): TS=0.2526ms -> WASM=0.0456ms (5.54x, factor=1.00)` (Rule-9 10x CI ceiling `5.0 ms`)
  - `[context-wasm] sampleProvinceInto scalar x1024: TS=0.2257ms, WASM=0.1103ms (2.05x)`
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`.
- `pnpm --filter @arcward/web build`: PASS (`1003` modules).
