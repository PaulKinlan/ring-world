# Session Log: Zero-Import WASM Kernel for `@arcward/render` `canyon-shimmer` Placement

- **Date:** 2026-12-09
- **Agent / Tool:** `[antigravity gemini-flash-next]` (`worldgen-terrain` swarm worker)
- **Branch:** `antigravity/perf-wasm-render-canyon-shimmer-kernel`
- **Task:** `#9675` Step 3 — zero-import `<= 4,096 B` WAT/WASM placement kernel for `packages/render/src/canyon-shimmer/`

## Summary of Changes

1. **Hand-written WAT/WASM placement kernel (`packages/render/src/canyon-shimmer/wasm/canyon-shimmer-kernel.wat`)**
   - Binary size: **`1,899 B`** (`<= 4,096 B` synchronous compilation cap), **`0` imports**, **`2` static memory pages** (`131,072 B`, fixed min=max=2).
   - Exports `mem`, `prepCanyonCells`, `evalCanyonVeils`, `packCanyonVeils`.
   - `prepCanyonCells` supports staged batch scanning (`startOff`, `offsetCount`, `candBase`, `maxBatch`) with cursor persisted at byte `18432`, executing wrap-safe `floor_mod`, `hash2u` jitter/filtering, strict pre-probe O'Neill Option B even/odd strip margin checks (`1.5% / bands + halfWidthM`), and `TILE_BASE_M` probe coordinates `(ts0, sOffsetM, worldU)`.
   - `evalCanyonVeils` filters probed terrain heights (`>= 2.0 m`, finite) up to `cap` (`64` high / `32` low) and populates 64-byte AoS veil state (`veilsF64`).
   - `packCanyonVeils` wraps toroidal `deltaS` and writes `f32` instance records (`8` floats / `32 B` stride) to `outF32` without heap allocation.

2. **Zero-dependency loader & CI-safe build script (`wasm/index.ts`, `wasm/build.ts`, `wasm/bytes.ts`)**
   - `wasm/index.ts` decodes `CANYON_SHIMMER_KERNEL_WASM_B64` with a pure-JS `Int16Array(128)` lookup table (`B64_LUT`) and pre-slices `veilSlices` (`0..256`) and `outSlices` (`0..256`).
   - `wasm/build.ts` exports `resolveWat2Wasm(): string | null` and cleanly validates committed `.wasm` + `bytes.ts` under `--check` even when `wat2wasm` is absent in CI.

3. **Zero-alloc WeakMap resident tracking & TS fallback (`packages/render/src/canyon-shimmer/placement.ts`)**
   - Added `packCanyonShimmerIntoTs` alongside `packCanyonShimmerInto`.
   - Avoids `WeakMap.get` overhead on steady-state warm frames via `activeVeilOwner` / `activeVeilKernel` resident tracking, lazily syncs JS `scratch.veils` objects only when pure-TS fallback runs (`tsVeilsStale`), and guards `cellU` / `totalCellsS` range limits before dispatching WASM.

4. **Parity, invariant, and Rule-9 budget tests (`packages/render/src/canyon-shimmer/wasm/canyon-shimmer.test.ts`)**
   - Verifies `1,899 B <= 4,096 B` size, `0` imports, `131,072 B` fixed 2-page linear memory (`mem.grow(1)` throws `RangeError`), pure-JS `B64_LUT` decode with global base64 helper stubbed, and `build.ts --check` parity.
   - Verifies `0`-ULP `Uint32Array` bitwise parity across all 5 arid generators, non-arid skip, seam wrapping, O'Neill Option B `6`-even / `3`-odd land & window borders, `NaN`/low-ground multi-batch probing, `syntheticHeightAt`, interleaved multi-scratch instances, TS fallback toggle, and cache reload.

## Measurements

### Standalone Node v25.3.0 V8-JIT (`64` veils, median of 5 rounds)

| Case | WASM | TS | Speedup |
| --- | --- | --- | --- |
| Warm (`badlandsSampler`, `sunElevRad: 0.52`) | `0.1763 us` | `0.5025 us` | `2.85x` |
| Cold (`badlandsSampler`, `sunElevRad: 0.52`) | `2.4619 us` | `4.3798 us` | `1.78x` |
| Warm (`flatHighSampler`, `sunElevRad: 0.52`) | `0.2246 us` | `0.5097 us` | `2.27x` |
| Cold (`flatHighSampler`, `sunElevRad: 0.52`) | `2.6316 us` | `6.0639 us` | `2.30x` |
| Warm (`syntheticHeightAt`, `sunElevRad: 0.52`) | `0.1976 us` | `0.5120 us` | `2.59x` |
| Cold (`syntheticHeightAt`, `sunElevRad: 0.52`) | `8.3523 us` | `10.3552 us` | `1.24x` |

### Vitest `measureBudget` (`src/canyon-shimmer/wasm/canyon-shimmer.test.ts`)

| Metric | Real Budget | Rule-9 CI 10x Cap | WASM | TS | Ratio |
| --- | --- | --- | --- | --- | --- |
| Warm pack (`128` calls) | `< 0.05 ms` | `< 0.50 ms` | `0.77 us` | `1.80 us` | `2.35x` |
| Cold rebuild (`32` calls) | `< 0.20 ms` | `< 2.00 ms` | `5.78 us` | `15.26 us` | `2.64x` |
