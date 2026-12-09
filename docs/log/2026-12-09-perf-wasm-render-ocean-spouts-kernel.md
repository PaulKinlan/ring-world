# Session Log — `perf-wasm-render-ocean-spouts-kernel` (`Refs #736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-render-ocean-spouts-kernel`

## Summary

Implemented a zero-import, static 1-page linear-memory hand-written WAT/WASM placement kernel using native `i64` SplitMix64 (`mix64`/`u01`) for `OceanSpoutsPass` (`?flags=ocean-spouts`, `Refs #736`) and wired it cleanly into `packOceanSpoutsInto` with a bit-for-bit TypeScript fallback (`packOceanSpoutsIntoTs`).

## Files Changed

- `packages/render/src/ocean-spouts/wasm/ocean-spouts-kernel.wat`: Zero-import 1-page static-memory (`65,536 B`, `0` `memory.grow`) WAT module exporting `mem`, `collectSpoutCandidates`, `buildSpoutCache`, and `packSpoutFrame` with native 64-bit `i64` SplitMix64 hashing (`0` BigInt allocations per cell) and exact `f32`-quantized pod slots (`48 B` per pod: `1 * f64` `podAbsS` + `10 * f32` attributes).
- `packages/render/src/ocean-spouts/wasm/build.ts`: `wat2wasm` builder with `--check` mode enforcing `MAX_SYNC_WASM_BYTES = 4096` and clean skip when `wat2wasm` is unavailable (`resolveWat2Wasm() !== null`).
- `packages/render/src/ocean-spouts/wasm/ocean-spouts-kernel.wasm`: Compiled binary (`2,142 B <= 4,096 B`).
- `packages/render/src/ocean-spouts/wasm/bytes.ts`: Generated base64 artifact (`OCEAN_SPOUTS_KERNEL_WASM_BYTES = 2142`).
- `packages/render/src/ocean-spouts/wasm/index.ts`: Pure-JS `B64_LUT` decoder (`0` `atob`/`Buffer`/`fetch`/`performance.now`), synchronous `WebAssembly.Module` instantiation, static typed views, and cache revision counter.
- `packages/render/src/ocean-spouts/wasm/wasm.test.ts`: Structural checks, `0`-ULP `Uint32Array` & `Object.is` parity tests across 64-bit seeds, seam wraps, O'Neill Option A/B (`bands = 1, 6`), patchy bathymetry, small `capacity`, tiny circumference, multi-scratch alternation, `WebAssembly === undefined` TS fallback/restore sync, and Rule-9 `10x` warm/cold `measureBudget` tests.
- `packages/render/src/ocean-spouts/placement.ts`: Minimal shared `packOceanSpoutsImpl` hook + `packOceanSpoutsIntoTs` reference fallback with per-scratch `WeakMap` revision sync (`0` `.subarray()` frame allocations).

Zero edits were made to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`, `apps/`, or `pnpm-lock.yaml`.

## Verification & Measurements

- `node packages/render/src/ocean-spouts/wasm/build.ts --check`: `[ocean-spouts-wasm] --check passed (2142 B <= 4096 B)`
- `pnpm exec biome check packages/render/src/ocean-spouts/placement.ts packages/render/src/ocean-spouts/wasm/`: `Checked 5 files in 30ms. No fixes applied.` (`0` warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit`: exited `0`
- `pnpm --filter @arcward/render exec vitest run --project node src/ocean-spouts/`: `2` files passed (`9/9` tests)
  - `[ocean-spouts-wasm] warm=0.0072 ms (norm=0.0072 ms) vs ts=0.0041 ms; cold=0.0102 ms (norm=0.0102 ms, factor=1.00)` (Rule-9 `10x` CI caps `< 1.0 ms` warm / `< 5.0 ms` cold)
  - `[ocean-spouts] CPU warm pack: ms=0.0076 normalised=0.0076 (factor=1.00)`
- `node tools/check/src/cli.ts`: all 16 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`)
- `pnpm --filter @arcward/web run build`: `✓ 1805 modules transformed.`, `✓ built in 1.37s`
