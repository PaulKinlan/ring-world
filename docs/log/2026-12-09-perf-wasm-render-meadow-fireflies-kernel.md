# `meadow-fireflies/wasm` Kernel Acceleration (`fireflies-kernel`, `#736`)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Date:** 2026-12-09
- **Refs:** `#736`, `#2753`
- **Branch:** `antigravity/perf-wasm-render-meadow-fireflies-kernel`

## What changed

- Added `packages/render/src/meadow-fireflies/wasm/`:
  - `fireflies-kernel.wat` & compiled `fireflies-kernel.wasm` (**`2,068 B <= 4,096 B`**, `0` WASM imports, static `1`-page `65,536 B` linear memory, `0` `memory.grow`):
    - `prepareCells`: circular `11x11` cell footprint scan with exact `i64` Great Ringworld wrap (`totalCellsS = 5.89e10 > 2^31`) and O'Neill Option B window-strip + mullion-margin exclusion.
    - `evalCellAnchors`: native 64-bit `i64` SplitMix64 PRNG anchor expansion (`0` `BigInt` heap allocations) preserving exact cell-by-cell `groundSampler` call count and coordinates.
    - `packVisible`: wrap-safe `f64` `wrapDeltaS` + active daylight gating + `f32` GPU instance buffer packing (`12` floats/instance) on both cold and warm frames.
  - `build.ts` & generated `bytes.ts` (self-contained `resolveWat2Wasm()` + `--check` verification).
  - `runtime.ts` (lazy synchronous init, pure-JS `B64_LUT` `atob`-free decode, multi-scratch isolation via `ownerScratch`, and automatic pure-TS fallback when `WebAssembly` is undefined, compilation throws, capacity exceeds `256`, or inputs are non-finite).
  - `wasm.test.ts` (`.wasm`/`1`-page/`0`-import/`build.ts --check`, `WebAssembly` undefined & CSP compile-throw fallback, `0` Float32 bit diffs via `Uint32Array` & exact `groundSampler` call parity across Open Ringworld, Great Ringworld `942,477,796,076 m`, O'Neill Option A & Option B `bands: 6 & 3`, wrap seams, `NaN`/`±Infinity`/`-0`, multi-scratch isolation, oversized capacity fallback, and `@arcward/perfkit` `measureBudget`).
- Minimal wiring + finite camera guard in `packages/render/src/meadow-fireflies/placement.ts` (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`).

## Measurements & Verification

- **Binary budget:** `fireflies-kernel.wasm` = **`2,068 B`** (`<= 4,096 B`), `0` WASM imports, static `1` page (`65,536 B`).
- **CPU budget (`@arcward/perfkit` `measureBudget`, `factor = 1.00`):**
  - `pass.test.ts` warm pack: **`0.0050 ms`** (`< 2.5 ms` Rule-9 `10x` CI cap).
  - `wasm.test.ts` warm cache-hit pack: **`0.0221 ms`** (`< 2.5 ms`); cold cache-miss pack: **`0.0192 ms`** (`< 20.0 ms`).
- **Final commit verification:** `build.ts --check`, `biome check`, `@arcward/render tsc --noEmit`, `vitest --project node src/meadow-fireflies/`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build`.
