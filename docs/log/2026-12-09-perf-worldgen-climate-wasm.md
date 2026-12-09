# Log: `perf-worldgen-climate-wasm` (`#1479`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Issue:** `#1479` (`enhancement`, `size-M`)
- **Branch:** `antigravity/perf-worldgen-climate-wasm`

## Summary of Changes

Implemented a compact (`3,980 B <= 4,096 B`) synchronous hand-written WAT/WASM climate grid and sampling kernel for `@arcward/worldgen`:

- [`packages/worldgen/src/climate/wasm/climate-kernel.wat`](../../packages/worldgen/src/climate/wasm/climate-kernel.wat):
  - `fillHeightGrid`: separable 3-octave builder `fbm2` (column-invariant hashes/weights + row-invariant `yB`/`bands`/`evalRimScale`) filling `MEM_HEIGHT` (`f32`).
  - `marchAndBlurGrid`: cyclic fixed-point row moisture march (up to `400` convergence laps), bidirectional cross-ring onshore march (`marchColumnBoth`), and two `[1, 2, 1] / 4` row blur passes in linear memory using `@arcward/detmath`'s exact `env.dexp` import.
  - `evalClimateSample`: bilinear grid interpolation (`readGrid` respecting `floorMod`/boundary clamping) + 2-octave province `fbm2` + lapse/rim cooling + `dexp` precipitation and Thornthwaite wetness into `OUT_SAMPLE` (`f64[3]`).
- [`packages/worldgen/src/climate/wasm/build.ts`](../../packages/worldgen/src/climate/wasm/build.ts), `climate-kernel.wasm`, and [`bytes.ts`](../../packages/worldgen/src/climate/wasm/bytes.ts): Automated `wat2wasm` build & `--check` verifier enforcing `<= 4,096 B` (`3,980 B`).
- [`packages/worldgen/src/climate/wasm/index.ts`](../../packages/worldgen/src/climate/wasm/index.ts) & [`packages/worldgen/src/climate/climate.ts`](../../packages/worldgen/src/climate/climate.ts): Synchronous `WebAssembly.Module` instantiation with zero-copy active grid cache and transparent fallback to pure-TypeScript paths when dynamic codegen is disabled (`workerd` / test toggle).
- [`packages/worldgen/src/climate/wasm/wasm.test.ts`](../../packages/worldgen/src/climate/wasm/wasm.test.ts): Validates byte budget, 0-ULP bitwise parity across all 5 ring presets, `u = +-1` rim boundaries, `s < 0` / `s >= 1` seam wrapping, `groundM` overrides, and `measureBudget` CPU speedup.

## Verification & Measurements

| Check | Result | Notes |
| --- | --- | --- |
| `node packages/worldgen/src/climate/wasm/build.ts --check` | PASS | `climate-kernel.wasm: 3980 bytes (<= 4096)` |
| `biome check` (`packages/worldgen/src/climate/`) | PASS | `0` errors, `0` warnings |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism, task files, wgsl, lockfile, decisions, models |
| `pnpm --filter @arcward/worldgen typecheck` | PASS | `tsc --noEmit` |
| `@arcward/worldgen` Node (`vitest run --project node`) | PASS (`49/50` files, `271/272` tests; `1` pre-existing skipped) | All `climate`, `terrain`, `water/network`, `caves`, `fauna` golden tests PASS (0-ULP exact) |
| `@arcward/worldgen` Chromium (`src/climate/golden.browser.test.ts`) | PASS (`1/1`, `18 ms`, `987 ms` total) | Matches `golden/1-dev/climate.json` |
| `@arcward/perfkit` (`great` `1024x25` grid & `climateInto`) | PASS | Great grid: `3.24 ms WASM` vs `11.43 ms TS` (`3.52x` under full suite; `0.33–1.40 ms` vs `2.37–10.47 ms` TS baseline `~6.8x–8.1x`); `climateInto`: `55.6 ns WASM` vs `219.9 ns TS` (`3.96x` under full suite) |
| `pnpm --filter @arcward/web build` | PASS | `633 ms` client/worker Vite build |
