# Session Log — `perf-wasm-render-sun-glitter-kernel` (`Refs #736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-render-sun-glitter-kernel`

## Summary

Implemented a zero-import, static 1-page linear-memory hand-written WAT/WASM placement kernel for `SunGlitterPass` (`?flags=sun-glitter`, `Refs #736`) and wired it cleanly into `packSunGlitterInto` with a bit-for-bit TypeScript fallback (`packSunGlitterIntoTs`).

## Files Changed

- `packages/render/src/sun-glitter/wasm/sun-glitter-kernel.wat`: Zero-import 1-page static-memory (`65,536 B`, `0` `memory.grow`) WAT module exporting `mem`, `collectGlitterCandidates`, `buildGlitterCache`, and `packGlitterFrame`.
- `packages/render/src/sun-glitter/wasm/build.ts`: `wat2wasm` builder with `--check` mode enforcing `MAX_SYNC_WASM_BYTES = 4096` and clean skip when `wat2wasm` is unavailable (`resolveWat2Wasm() !== null`).
- `packages/render/src/sun-glitter/wasm/sun-glitter-kernel.wasm`: Compiled binary (`1,778 B <= 4,096 B`).
- `packages/render/src/sun-glitter/wasm/bytes.ts`: Generated base64 artifact (`SUN_GLITTER_KERNEL_WASM_BYTES = 1778`).
- `packages/render/src/sun-glitter/wasm/index.ts`: Pure-JS `B64_LUT` decoder (`0` `atob`/`Buffer`/`fetch`/`performance.now`), synchronous `WebAssembly.Module` instantiation, static typed views, and cache revision counter.
- `packages/render/src/sun-glitter/wasm/wasm.test.ts`: Structural checks, `0`-ULP `Uint32Array` & `Object.is` parity tests across seam wraps, O'Neill Option A/B (`bands = 1, 6`), patchy bathymetry, live `lightAtInto`, multi-scratch alternation, `WebAssembly === undefined` TS fallback/restore sync, and Rule-9 `10x` warm/cold `measureBudget` tests.
- `packages/render/src/sun-glitter/placement.ts`: Minimal shared `packSunGlitterImpl` hook + `packSunGlitterIntoTs` reference fallback with per-scratch `WeakMap` revision sync (`0` `.subarray()` frame allocations).

Zero edits were made to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`, `apps/`, or `pnpm-lock.yaml`.

## Verification & Measurements

- `node packages/render/src/sun-glitter/wasm/build.ts --check`: `[sun-glitter-wasm] --check passed (1778 B <= 4096 B)`
- `pnpm exec biome check packages/render/src/sun-glitter/placement.ts packages/render/src/sun-glitter/wasm/`: `Checked 5 files in 29ms. No fixes applied.` (`0` warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit`: exited `0`
- `pnpm --filter @arcward/render exec vitest run --project node src/sun-glitter/`: `2` files passed (`7/7` tests)
  - `[sun-glitter-wasm] warm=0.0180 ms (norm=0.0180 ms) vs ts=0.0074 ms; cold=0.0178 ms (norm=0.0178 ms, factor=1.00)` (Rule-9 `10x` CI caps `< 1.0 ms` warm / `< 5.0 ms` cold)
- `node tools/check/src/cli.ts`: all 16 repo checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`)
- `pnpm --filter @arcward/web run build`: `✓ 1802 modules transformed.`, `✓ built in 1.42s`
