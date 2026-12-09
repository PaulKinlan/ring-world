# `water-caustics/wasm` Kernel Acceleration (`caustics-kernel`, `#736`)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Date:** 2026-12-09
- **Refs:** `#736`, `#2799`
- **Branch:** `antigravity/perf-wasm-render-water-caustics-kernel`

## What changed

- Added `packages/render/src/water-caustics/wasm/`:
  - `caustics-kernel.wat` & compiled `caustics-kernel.wasm` (**`2,055 B <= 4,096 B`**, `0` WASM imports, static `1`-page `65,536 B` linear memory, `0` `memory.grow`):
    - `prepareCells`: `17x17` shallow-seabed candidate scan with exact `i64` Great Ringworld wrap (`totalCellsS = 3.93e10 > 2^31`), exact 32-bit `cellHash`, and O'Neill Option B window-strip + patch-radius exclusion.
    - `buildPatches`: seabed filter (`[-10.0, -0.3] m`), wrap-safe distance cutoff (`192 m`), zero-alloc insertion sort keeping nearest `128` patches, and clarity / mod-256 lattice phase evaluation.
    - `packInstances`: wrap-safe `wrapDeltaS` + `hypot2` fade + `f32` GPU instance buffer packing (`8` floats/instance) on both cold and warm frames.
  - `build.ts` & generated `bytes.ts` (self-contained `resolveWat2Wasm()` + `--check`).
  - `runtime.ts` (lazy synchronous init, pure-JS `B64_LUT` `atob`-free decode, multi-scratch isolation via `ownerScratch`, and automatic pure-TS fallback).
  - `wasm.test.ts` (`.wasm`/`1`-page/`0`-import/`build.ts --check`, `WebAssembly` undefined & CSP compile-throw fallback, `0` Float32 bit diffs via `Uint32Array` & exact `groundSampler` call parity across Open Ringworld, Great Ringworld `942,477,796,076 m`, O'Neill Option A & Option B `bands: 6 & 3`, wrap seams, `NaN`/`±Infinity`/`-0`, multi-scratch isolation, and `@arcward/perfkit` `measureBudget`).
- Minimal wiring in `packages/render/src/water-caustics/placement.ts` (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`).

## Measurements & Verification

- **Binary budget:** `caustics-kernel.wasm` = **`2,055 B`** (`<= 4,096 B`), `0` WASM imports, static `1` page (`65,536 B`).
- **CPU budget (`@arcward/perfkit` `measureBudget`, `factor = 1.00`):**
  - Warm cache-hit pack: **`0.0089 ms`** (`< 2.5 ms` Rule-9 `10x` CI cap).
  - Cold cache-miss pack: **`0.0473 ms`** (`< 20.0 ms` Rule-9 `10x` CI cap).
- **Checks run on final commit:** `build.ts --check`, `biome check`, `@arcward/render tsc --noEmit`, `vitest --project node src/water-caustics/`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web run build`.
