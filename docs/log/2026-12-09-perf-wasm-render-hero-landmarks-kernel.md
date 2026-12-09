# Session Log: hero-landmarks-kernel WAT/WASM Placement Kernel

**Date:** 2026-12-09
**Author:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
**Task / Refs:** `#736` (Paul Request `#13`)
**Branch:** `antigravity/perf-wasm-render-hero-landmarks-kernel`

## Summary

Accelerated `packHeroLandmarksInto` in `packages/render/src/hero-landmarks/placement.ts` with a hand-written, zero-import static-memory WebAssembly kernel compiled via `wat2wasm`, keeping a bit-exact (`0`-ULP `Uint32Array`) pure-TypeScript fallback (`packHeroLandmarksIntoTs`) when `WebAssembly` is unavailable or `maxVisible > HERO_LANDMARKS_WASM_MAX_VISIBLE` (`192`).

## Changes

- Added `packages/render/src/hero-landmarks/wasm/hero-landmarks-kernel.wat`: single 64 KiB page (`1 1`) zero-import static-memory WASM module exporting `mem`, `collectHeroCandidates` (grid traversal, deterministic hash spawn cull, wrap-safe `detFloorMod`/`detDeltaAlong`, view-cone frustum cull), and `packHeroCandidates` (terrain slope/ridge/overlook filter, cubic Hermite `smoothstep` distance fade, seeded archetype/yaw/scale/stone/beacon packing, prefix-sum bucketing, and contiguous archetype scatter).
- Added `packages/render/src/hero-landmarks/wasm/build.ts` (`wat2wasm` builder + `--check` verifier guarded by `resolveWat2Wasm() !== null`).
- Generated `packages/render/src/hero-landmarks/wasm/hero-landmarks-kernel.wasm` (`2,622 B` <= `4,096 B`) and `packages/render/src/hero-landmarks/wasm/bytes.ts`.
- Added `packages/render/src/hero-landmarks/wasm/index.ts` (pure-JS `B64_LUT` decoder with no `atob`/`Buffer`, synchronous `WebAssembly.Module`/`Instance` initialization, test fallback/reset hooks).
- Added `packages/render/src/hero-landmarks/wasm/wasm.test.ts` (structural budget/zero-import/1-page/`atob`-free checks, `0`-ULP `Uint32Array` parity across `debugRing`, wrapped `s = 0`, Great Ring, O'Neill cylinder, custom ridge/cliff/underwater samplers, `WebAssembly === undefined` & oversized-cap fallbacks, and Rule-9 `10x` `@arcward/perfkit` `measureBudget`).
- Updated `packages/render/src/hero-landmarks/placement.ts` with `packHeroLandmarksIntoTs` and WASM dispatch in `packHeroLandmarksInto` (zero edits to `pass.ts`, `meshes.ts`, `*.wgsl`, `index.ts`, or `packages/core`).

## Verification & Measurements

Run on `antigravity/perf-wasm-render-hero-landmarks-kernel`:

- `node packages/render/src/hero-landmarks/wasm/build.ts --check`: `[hero-landmarks-wasm] --check passed (2622 B <= 4096 B)`
- `pnpm exec biome check packages/render/src/hero-landmarks/placement.ts packages/render/src/hero-landmarks/wasm/`: `Checked 5 files in 13ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/hero-landmarks/`: `2 passed (2)` files, `9 passed (9)` tests:
  - `[hero-landmarks-wasm] wasm=0.0435 ms (norm=0.0435 ms, factor=1.00) vs ts=0.0508 ms` (`< 2.5 ms` Rule-9 CI budget)
  - `[hero-landmarks] CPU pack: ms=0.0505 normalised=0.0505 (factor=1.00)`
- `node tools/check/src/cli.ts`: all 16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`)
- `pnpm --filter @arcward/web run build`: `1,765` modules transformed, built in `1.27s`
