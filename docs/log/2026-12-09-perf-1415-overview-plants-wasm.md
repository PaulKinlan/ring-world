# 2026-12-09 — `perf-1415-overview-plants-wasm` (`packages/worldgen/src/overview/plants/**`)

**Agent:** `[antigravity gemini-flash-next]`
**Closes:** `#1415`

## Summary

Implemented a hand-written WebAssembly Text (`.wat` -> `.wasm`) kernel accelerating `@arcward/worldgen` whole-ring overview plant-cover blending (`applyOverviewPlants`) while keeping bit-exact (`0`-ULP) RGBA8 & `changed` boolean parity against the retained pure-TypeScript reference path (`applyOverviewPlantsTs`), zero temporary per-call JS allocations, and strict `<= 4,096 B` synchronous compilation without external imports.

## Files Changed

- `packages/worldgen/src/overview/plants/wasm/plants-kernel.wat` — hand-written WAT kernel compiled via `wat2wasm` to **`1,943 bytes`** (`<= 4,096 B` synchronous main-thread/worker cap, zero external imports, 12 pages = 768 KiB initial linear memory growing dynamically for wide grids):
  - **`fillStripRow` & `blendRowStrip`:** accumulates `[totalWeight, sumR, sumG, sumB]` across active producer slots (`<= 32`) for each ecology row `r` and vertically blends sliding 2-row strips inside Wasm linear memory.
  - **`applyPlantsRow`:** performs branch-minimal altitude/shoreline `smoothstep`, biomass saturation `maxBlend * B / (B + halfSat)`, packed 32-bit RGBA loads/stores (`0xAABBGGRR`), exact `Math.round(clamped * 255)` half-to-`+Infinity` rounding, and dirty-byte change detection with zero internal function calls.
- `packages/worldgen/src/overview/plants/wasm/plants-kernel.wasm` — compiled binary (`1,943 B`, `WebAssembly.validate` PASS).
- `packages/worldgen/src/overview/plants/wasm/build.ts` — reproducible `wat2wasm` builder with `--check` parity verifier and `<= 4,096 B` cap guard.
- `packages/worldgen/src/overview/plants/wasm/bytes.ts` — generated base64 embedding for bundle-free synchronous compilation on browser main threads, Web Workers, and Node.
- `packages/worldgen/src/overview/plants/wasm/runtime.ts` — cached synchronous `WebAssembly.Module`/`Instance`, contiguous dirty-band transfers, dynamic linear memory growth, and clean `-1` fallback for environments without dynamic Wasm compilation (`workerd`).
- `packages/worldgen/src/overview/plants/apply.ts` — routes `applyOverviewPlants` through `applyOverviewPlantsWasm` with transparent fallback to `applyOverviewPlantsTs` (`src/index.ts` unchanged).
- `packages/worldgen/src/overview/plants/wasm.test.ts` — verifies `<= 4,096 B` size & `WebAssembly.validate`, bit-exact RGBA8 + `changed` parity across all 5 ring classes (`great`, `orbital`, `small`, `tuned`, `bishop`), row slices, `dirtyRows`, idempotent re-application, in-place `target === base`, stale-target water-only copy, and `@arcward/perfkit` `measureBudget` speedup (`0` `performance.now()`).

## Measurements

All timings measured with `@arcward/perfkit` `measureBudget` (`16,384 × 32 = 524,288 texels`, `32` species, `budget = 40 ms`):

| Run | Pure TS (`applyOverviewPlantsTs`) | WAT/WASM (`applyOverviewPlants`) | `plants.test.ts` best | Speedup |
| --- | ---: | ---: | ---: | ---: |
| Baseline TS (`plants.test.ts`) | — | — | `16.51 ms` | — |
| Isolated `src/overview/plants/` (`runner 1.00`) | `23.98 ms` | **`14.16 ms`** | **`8.74 ms`** | **`1.69x`** (`1.89x` vs baseline) |
| Full `@arcward/worldgen` Node suite (`runner 1.00` / `1.73`) | `30.67 ms` | **`14.94 ms`** | **`9.48 ms`** norm (`10.11 ms` raw) | **`2.05x`** |

## Verification

- `node packages/worldgen/src/overview/plants/wasm/build.ts --check`: `plants-kernel.wasm: 1943 bytes (<= 4096)`, PASS
- `pnpm exec biome check packages/worldgen/src/overview/plants/`: `8 files`, `0` errors/warnings
- `node tools/check/src/cli.ts`: `layers, imports, determinism, task files, wgsl, lockfile, decisions` PASS
- `pnpm exec turbo run typecheck lint --affected --concurrency=4`: `6/6` PASS (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/plants/`: `2/2` (`11/11`) PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `46 passed | 1 skipped (47)` (`261 passed | 1 skipped (262)`, `16.02 s`, pre-existing skip in `src/overview/picture.test.ts`) PASS
- `pnpm --filter @arcward/web build`: `527 ms`, PASS
